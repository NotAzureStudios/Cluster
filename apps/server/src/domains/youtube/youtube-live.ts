import { isoDay, uploadedVideoIds, videoCounts, videoDailyViews, videoDetails, YouTubeApiError, YouTubeReauthError, type Fetcher } from "./youtube-api.js";
import { leaveComment } from "./youtube-write.js";
import { channelAccessToken, googleFetch, readYouTubeConfig, type YouTubeConfig } from "./youtube-sync.js";

/**
 * Near-live views. YouTube's reports run two to three days behind and its own
 * real-time numbers aren't available to apps, so Cluster notes each video's
 * public view count about once an hour and charts the difference.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Long enough to compare a video's first weeks with the ones before it. */
const KEEP_MS = 35 * DAY;
export const SHORT_SECONDS = 180;

export type Sample = { videoId: string; at: Date; views: number };

/** Note the counts that moved, pick up new uploads, and drop old samples. */
export async function sampleChannelViews(prisma: any, channel: { id: string; channelId: string; encryptedRefreshToken: string; uploadsPlaylistId?: string | null }, config: YouTubeConfig, options: { fetcher?: Fetcher; now?: Date } = {}) {
  const fetcher = options.fetcher || googleFetch, now = options.now || new Date();
  const token = await channelAccessToken(channel, config, fetcher);
  const known: Array<{ videoId: string }> = await prisma.youTubeVideo.findMany({ where: { channelId: channel.id }, orderBy: { publishedAt: "desc" }, take: 500, select: { videoId: true } });
  const ids = known.map((row) => row.videoId);
  // An upload since the last full sync shows up within the hour.
  const newest = channel.uploadsPlaylistId ? await uploadedVideoIds(fetcher, token, channel.uploadsPlaylistId, 1).catch((error) => { if (error instanceof YouTubeReauthError) throw error; return []; }) : [];
  const fresh = newest.filter((videoId) => !ids.includes(videoId));
  for (const video of fresh.length ? await videoDetails(fetcher, token, fresh) : []) await saveVideo(prisma, channel.id, video);
  const counts = await videoCounts(fetcher, token, [...fresh, ...ids]);
  const latest: Array<{ videoId: string; views: bigint }> = await prisma.youTubeViewSample.findMany({ where: { channelId: channel.id }, distinct: ["videoId"], orderBy: [{ videoId: "asc" }, { at: "desc" }], select: { videoId: true, views: true } });
  const before = new Map(latest.map((row) => [row.videoId, Number(row.views)]));
  const moved = counts.filter((row) => before.get(row.videoId) !== row.views);
  if (moved.length) await prisma.youTubeViewSample.createMany({ data: moved.map((row) => ({ videoId: row.videoId, channelId: channel.id, at: now, views: BigInt(row.views) })), skipDuplicates: true });
  for (const row of moved) await prisma.youTubeVideo.updateMany({ where: { videoId: row.videoId }, data: { views: BigInt(row.views), likes: row.likes, comments: row.comments } });
  // Each video keeps its newest expired sample: it's the starting point for the next one.
  await prisma.$executeRaw`DELETE FROM "YouTubeViewSample" old WHERE old."channelId" = ${channel.id} AND old."at" < ${new Date(now.getTime() - KEEP_MS)}
    AND EXISTS (SELECT 1 FROM "YouTubeViewSample" newer WHERE newer."videoId" = old."videoId" AND newer."at" > old."at" AND newer."at" < ${new Date(now.getTime() - KEEP_MS)})`;
  await leaveFirstComments(prisma, channel, fetcher, token, now).catch((error) => { if (error instanceof YouTubeReauthError) throw error; });
  return { videos: counts.length, moved: moved.length };
}

/** The comment a video was uploaded with, once people can see the video. */
async function leaveFirstComments(prisma: any, channel: { id: string; channelId: string }, fetcher: Fetcher, token: string, now: Date) {
  const waiting = await prisma.youTubeVideo.findMany({ where: { channelId: channel.id, firstComment: { not: null }, OR: [{ privacyStatus: { in: ["public", "unlisted"] } }, { publishAt: { lte: now } }] }, select: { videoId: true, firstComment: true }, take: 10 });
  for (const video of waiting) {
    try { await leaveComment(fetcher, token, channel.channelId, video.videoId, video.firstComment); }
    // Comments are off, or the video is gone: asking again won't help.
    catch (error) { if (!(error instanceof YouTubeApiError) || error.status >= 500 || error.reason === "quotaExceeded") throw error; }
    await prisma.youTubeVideo.updateMany({ where: { videoId: video.videoId }, data: { firstComment: null } });
  }
}

export async function sampleAllChannels(prisma: any, options: { fetcher?: Fetcher; now?: Date } = {}) {
  const config = await readYouTubeConfig(prisma);
  if (!config) return { channels: 0, failed: 0 };
  const channels = await prisma.youTubeChannel.findMany({ where: { status: { not: "reauth" } }, select: { id: true, channelId: true, encryptedRefreshToken: true, uploadsPlaylistId: true } });
  let failed = 0;
  // The full sync reports a refused grant; a missed hour just leaves a gap.
  for (const channel of channels) { try { await sampleChannelViews(prisma, channel, config, options); } catch { failed += 1; } }
  return { channels: channels.length, failed };
}

export async function saveVideo(prisma: any, channelId: string, video: Awaited<ReturnType<typeof videoDetails>>[number], extra: { projectId?: string | null } = {}) {
  const data = { channelId, title: video.title, publishedAt: video.publishedAt, thumbnailUrl: video.thumbnailUrl, durationSeconds: video.durationSeconds, privacyStatus: video.privacyStatus, views: BigInt(video.views), likes: video.likes, comments: video.comments,
    description: video.description, tags: JSON.stringify(video.tags), publishAt: video.publishAt, madeForKids: video.madeForKids, hasCaptions: video.hasCaptions, ...extra };
  await prisma.youTubeVideo.upsert({ where: { videoId: video.videoId }, create: { videoId: video.videoId, ...data }, update: data });
}

/**
 * Views gained in each of the last `hours` hours, oldest first. Samples only
 * exist when a count moved, so the last one before a moment is its count then.
 * A video's first sample is a starting point, unless it went up in the window.
 */
export function hourlyViews(samples: Sample[], now: Date, hours = 48, published: Map<string, Date | null> = new Map()) {
  const end = now.getTime(), start = end - hours * HOUR;
  const gained = new Array<number>(hours).fill(0);
  const byVideo = new Map<string, Sample[]>();
  for (const sample of samples) byVideo.set(sample.videoId, [...(byVideo.get(sample.videoId) || []), sample]);
  for (const [videoId, list] of byVideo) {
    list.sort((a, b) => a.at.getTime() - b.at.getTime());
    const wentUp = published.get(videoId)?.getTime();
    let previous: number | null = wentUp != null && wentUp >= start ? 0 : null;
    for (const sample of list) {
      const at = sample.at.getTime();
      if (at > end) break;
      if (previous != null && at > start) {
        const slot = Math.min(hours - 1, Math.floor((at - start - 1) / HOUR));
        // YouTube removes views it decides weren't real; that isn't an hour of negative views.
        gained[slot] += Math.max(0, sample.views - previous);
      }
      previous = sample.views;
    }
  }
  return gained.map((views, index) => ({ at: new Date(start + index * HOUR).toISOString(), views }));
}

type RankVideo = { videoId: string; publishedAt: Date | null; views: number; views2d: number | null; views7d: number | null; earlyFinal: boolean };

/**
 * A video's views at a given age. Uses Cluster's hourly counts when it has
 * them around that age; otherwise draws a line between the points YouTube
 * reports (day 2, day 7, today), which is an estimate.
 */
export function viewsAtAge(video: RankVideo, ageMs: number, samples: Sample[], now: Date): { views: number; estimated: boolean } | null {
  if (!video.publishedAt) return null;
  const born = video.publishedAt.getTime(), age = now.getTime() - born;
  if (age < ageMs) return null;
  if (age - ageMs < HOUR) return { views: video.views, estimated: false };
  const own = samples.map((sample) => ({ age: sample.at.getTime() - born, views: sample.views })).filter((point) => point.age >= 0).sort((a, b) => a.age - b.age);
  const points = [{ age: 0, views: 0 }, ...own, ...(video.earlyFinal && video.views2d != null ? [{ age: 2 * DAY, views: video.views2d }] : []), ...(video.earlyFinal && video.views7d != null ? [{ age: 7 * DAY, views: video.views7d }] : []), { age, views: video.views }]
    .sort((a, b) => a.age - b.age);
  const after = points.findIndex((point) => point.age >= ageMs);
  const low = points[Math.max(0, after - 1)], high = points[after];
  const share = high.age === low.age ? 1 : (ageMs - low.age) / (high.age - low.age);
  const firstSample = own[0]?.age ?? Infinity, lastSample = own.at(-1)?.age ?? -Infinity;
  return { views: Math.round(low.views + Math.max(0, high.views - low.views) * share), estimated: !(ageMs >= firstSample && ageMs <= lastSample) };
}

/** The newest public video against the nine before it in the same format, each at the same age. */
export function rankLatest<T extends RankVideo & { durationSeconds: number | null; privacyStatus: string | null }>(videos: T[], samples: Sample[], now: Date, size = 10) {
  const out = videos.filter((video) => video.publishedAt && video.privacyStatus === "public" && video.publishedAt.getTime() <= now.getTime()).sort((a, b) => b.publishedAt!.getTime() - a.publishedAt!.getTime());
  const latest = out[0];
  if (!latest) return null;
  const short = (video: T) => Boolean(video.durationSeconds && video.durationSeconds <= SHORT_SECONDS);
  const ageMs = now.getTime() - latest.publishedAt!.getTime();
  const rows = out.filter((video) => short(video) === short(latest)).slice(0, size).flatMap((video) => {
    const at = viewsAtAge(video, ageMs, samples.filter((sample) => sample.videoId === video.videoId), now);
    return at ? [{ video, ...at }] : [];
  }).sort((a, b) => b.views - a.views);
  if (rows.length < 2) return null;
  return { videoId: latest.videoId, ageHours: Math.round(ageMs / HOUR), short: short(latest), rank: rows.findIndex((row) => row.video.videoId === latest.videoId) + 1, of: rows.length, rows };
}

/** Everything the Channels overview shows about right now. */
export async function channelLive(prisma: any, channelId: string, now = new Date()) {
  const windowStart = new Date(now.getTime() - 48 * HOUR);
  const videos: any[] = (await prisma.youTubeVideo.findMany({ where: { channelId }, orderBy: { publishedAt: "desc" }, take: 500,
    select: { videoId: true, title: true, thumbnailUrl: true, publishedAt: true, privacyStatus: true, durationSeconds: true, views: true, views2d: true, views7d: true, earlyFinal: true } })).map((row: any) => ({ ...row, views: Number(row.views) }));
  const toSample = (row: any): Sample => ({ videoId: row.videoId, at: new Date(row.at), views: Number(row.views) });
  const [recent, baseline, first] = await Promise.all([
    prisma.youTubeViewSample.findMany({ where: { channelId, at: { gt: windowStart, lte: now } }, orderBy: { at: "asc" } }),
    prisma.youTubeViewSample.findMany({ where: { channelId, at: { lte: windowStart } }, distinct: ["videoId"], orderBy: [{ videoId: "asc" }, { at: "desc" }] }),
    prisma.youTubeViewSample.findFirst({ where: { channelId }, orderBy: { at: "asc" }, select: { at: true } }),
  ]);
  const samples = [...baseline, ...recent].map(toSample);
  const published = new Map<string, Date | null>(videos.map((video) => [video.videoId, video.publishedAt]));
  const hours = hourlyViews(samples, now, 48, published);
  const top = [...new Set(samples.map((sample) => sample.videoId))].map((videoId) => {
    const own = hourlyViews(samples.filter((sample) => sample.videoId === videoId), now, 48, published);
    return { videoId, views: own.reduce((sum, hour) => sum + hour.views, 0), hours: own.map((hour) => hour.views) };
  }).filter((row) => row.views > 0 && published.has(row.videoId)).sort((a, b) => b.views - a.views);
  const candidates = videos.filter((video) => video.privacyStatus === "public" && video.publishedAt).slice(0, 40).map((video) => video.videoId);
  const history = candidates.length ? (await prisma.youTubeViewSample.findMany({ where: { videoId: { in: candidates } } })).map(toSample) : [];
  const ranked = rankLatest(videos, history, now);
  const brief = (videoId: string) => { const video = videos.find((row) => row.videoId === videoId)!; return { videoId, title: video.title, thumbnailUrl: video.thumbnailUrl }; };
  return {
    since: first?.at || null, hours, total48: hours.reduce((sum, hour) => sum + hour.views, 0), lastHour: hours.at(-1)?.views || 0,
    top: top.slice(0, 5).map((row) => ({ ...brief(row.videoId), views: row.views })), byVideo: Object.fromEntries(top.map((row) => [row.videoId, row.hours])),
    ranking: ranked ? { ...brief(ranked.videoId), ageHours: ranked.ageHours, short: ranked.short, rank: ranked.rank, of: ranked.of,
      rows: ranked.rows.map((row) => ({ ...brief(row.video.videoId), views: row.views, estimated: row.estimated })) } : null,
  };
}

/* ---- Compare videos ----------------------------------------------------- */

const compared = new Map<string, { at: number; days: number[] }>();
const COMPARE_TTL = 6 * HOUR;

/** Running total of views by day since each video went up, from YouTube's reports. */
export async function compareVideos(prisma: any, ids: string[], days: number, options: { fetcher?: Fetcher; now?: Date } = {}) {
  const fetcher = options.fetcher || googleFetch, now = options.now || new Date();
  const videos = await prisma.youTubeVideo.findMany({ where: { videoId: { in: ids } }, include: { channel: { select: { channelId: true, encryptedRefreshToken: true } } } });
  const config = await readYouTubeConfig(prisma);
  if (!config) throw Object.assign(new Error("Set up the YouTube connection first."), { statusCode: 409, code: "YOUTUBE_NOT_CONFIGURED" });
  const tokens = new Map<string, Promise<string>>();
  return Promise.all(ids.flatMap((videoId) => {
    const video = videos.find((row: any) => row.videoId === videoId);
    if (!video) return [];
    return [(async () => {
      const key = `${videoId}:${days}`, hit = compared.get(key);
      let totals = hit && now.getTime() - hit.at < COMPARE_TTL ? hit.days : null;
      if (!totals && video.publishedAt) {
        const channel = video.channel;
        if (!tokens.has(channel.channelId)) tokens.set(channel.channelId, channelAccessToken(channel, config, fetcher));
        const token = await tokens.get(channel.channelId)!;
        const from = new Date(video.publishedAt), until = new Date(Math.min(from.getTime() + (days - 1) * DAY, now.getTime()));
        const rows = new Map((await videoDailyViews(fetcher, token, videoId, isoDay(from), isoDay(until))).map((row) => [row.day, row.views]));
        // Stop at the last day YouTube has reported instead of drawing a flat line to today.
        const lastDay = [...rows.keys()].sort().at(-1);
        let sum = 0; totals = [];
        for (let day = 0; day < days; day += 1) { const name = isoDay(new Date(from.getTime() + day * DAY)); if (!lastDay || name > lastDay) break; sum += rows.get(name) || 0; totals.push(sum); }
        if (compared.size > 200) compared.clear();
        compared.set(key, { at: now.getTime(), days: totals });
      }
      return { videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, publishedAt: video.publishedAt, days: totals || [], views: Number(video.views), views7d: video.views7d, ctr28d: video.ctr28d,
        avgViewPercent28d: video.avgViewPercent28d, avgViewSeconds28d: video.avgViewSeconds28d, impressions28d: video.impressions28d, subscribersGained28d: video.subscribersGained28d, likes: video.likes, comments: video.comments };
    })()];
  }));
}
