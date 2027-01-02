import { secureOutboundFetch } from "../../core/outbound-http.js";
import { commentFlags } from "./youtube-rules.js";
import { syncPlaylists } from "./youtube-playlists.js";
import { refreshKeywords } from "./youtube-keywords.js";
import { recordTitleChange } from "./youtube-variants.js";
import { deliverAlerts, digestDue, isoWeek, milestoneAlert, topVideosLastWeek, videoAlerts, weeklyDigest, type ChannelAlert } from "./youtube-alerts.js";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import {
  channelComments, channelDailyReport, isoDay, myChannel, refreshAccessToken, searchTerms, trafficSources, uploadedVideoIds, videoDailyViews, videoDetails, videoPeriodReport,
  videoReachReport, videoRetention, report, trafficByDay, YOUTUBE_OUTBOUND_HOSTS, YouTubeReauthError, YouTubeScopeError, type Fetcher, type ReportRow,
} from "./youtube-api.js";

/** The studio's own Google OAuth client. The secret is encrypted at rest. */
const CONFIG_KEY = "_internal.youtube.oauthClient";
const CLIENT_SECRET_PURPOSE = "youtube:oauth-client";
export const channelTokenPurpose = (channelId: string) => `youtube:channel:${channelId}`;

export type YouTubeConfig = { clientId: string; clientSecret: string; redirectUri: string };

export const googleFetch: Fetcher = (url, init) => secureOutboundFetch(url, init, 20_000, { purpose: "YouTube", requireHttps: true, allowedHosts: YOUTUBE_OUTBOUND_HOSTS, maxRequestBytes: 16 * 1024 * 1024, maxResponseBytes: 8 * 1024 * 1024 });

export async function readYouTubeConfig(prisma: any): Promise<YouTubeConfig | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
  if (!row) return null;
  try {
    const value = JSON.parse(row.value);
    if (!value.clientId || !value.encryptedSecret || !value.redirectUri) return null;
    return { clientId: String(value.clientId), clientSecret: decryptSecuritySecret(CLIENT_SECRET_PURPOSE, String(value.encryptedSecret)), redirectUri: String(value.redirectUri) };
  } catch { return null; }
}

/** Public part of the config, for the setup screen. */
export async function describeYouTubeConfig(prisma: any) {
  const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
  try {
    const value = row ? JSON.parse(row.value) : {};
    return { configured: Boolean(value.clientId && value.encryptedSecret && value.redirectUri), clientId: value.clientId || "", redirectUri: value.redirectUri || "" };
  } catch { return { configured: false, clientId: "", redirectUri: "" }; }
}

export async function writeYouTubeConfig(prisma: any, input: { clientId: string; clientSecret?: string | null; redirectUri: string }) {
  const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
  let previous: any = {};
  try { previous = row ? JSON.parse(row.value) : {}; } catch {}
  const encryptedSecret = input.clientSecret ? encryptSecuritySecret(CLIENT_SECRET_PURPOSE, input.clientSecret) : previous.encryptedSecret;
  if (!encryptedSecret) throw Object.assign(new Error("Enter the client secret."), { statusCode: 400, code: "YOUTUBE_SECRET_REQUIRED" });
  const value = JSON.stringify({ clientId: input.clientId, encryptedSecret, redirectUri: input.redirectUri });
  await prisma.appSetting.upsert({ where: { key: CONFIG_KEY }, create: { key: CONFIG_KEY, value }, update: { value } });
}

/** Re-encrypt the client secret and every channel grant under the current key. */
export async function rewrapYouTubeSecrets(prisma: any) {
  let count = 0;
  const config = await readYouTubeConfig(prisma);
  if (config) { await writeYouTubeConfig(prisma, config); count += 1; }
  for (const channel of await prisma.youTubeChannel.findMany({ select: { id: true, channelId: true, encryptedRefreshToken: true } })) {
    const purpose = channelTokenPurpose(channel.channelId);
    await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { encryptedRefreshToken: encryptSecuritySecret(purpose, decryptSecuritySecret(purpose, channel.encryptedRefreshToken)) } });
    count += 1;
  }
  return count;
}

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);

/** Pull channel stats, uploads, daily analytics (full history the first time) and 28-day per-video numbers. */
export type SyncOptions = { fetcher?: Fetcher; config?: YouTubeConfig | null; now?: Date; onNotified?: (userIds: string[]) => void; managers?: () => Promise<string[]> };

export async function syncYouTubeChannel(prisma: any, channel: { id: string; channelId: string; encryptedRefreshToken: string; historyAt?: Date | null }, options: SyncOptions = {}) {
  const fetcher = options.fetcher || googleFetch;
  const now = options.now || new Date();
  const config = options.config === undefined ? await readYouTubeConfig(prisma) : options.config;
  if (!config) throw Object.assign(new Error("Set up the YouTube connection first."), { statusCode: 409, code: "YOUTUBE_NOT_CONFIGURED" });
  try {
    const refreshToken = decryptSecuritySecret(channelTokenPurpose(channel.channelId), channel.encryptedRefreshToken);
    const { accessToken } = await refreshAccessToken(fetcher, { clientId: config.clientId, clientSecret: config.clientSecret, refreshToken });
    const info = await myChannel(fetcher, accessToken);
    const before = await prisma.youTubeChannel.findUnique({ where: { id: channel.id }, select: { subscriberCount: true, connectedById: true, lastSyncedAt: true } });
    await prisma.youTubeChannel.update({ where: { id: channel.id }, data: {
      title: info.title, handle: info.handle, thumbnailUrl: info.thumbnailUrl, subscriberCount: info.subscriberCount,
      videoCount: info.videoCount, viewCount: BigInt(info.viewCount), uploadsPlaylistId: info.uploadsPlaylistId,
    } });
    const ids = info.uploadsPlaylistId ? await uploadedVideoIds(fetcher, accessToken, info.uploadsPlaylistId) : [];
    // A title that changed since the last sync is logged as a title test.
    const known = new Map<string, { title: string; publishedAt: Date | null }>((await prisma.youTubeVideo.findMany({ where: { channelId: channel.id }, select: { videoId: true, title: true, publishedAt: true } })).map((row: any) => [row.videoId, row]));
    for (const video of await videoDetails(fetcher, accessToken, ids)) {
      const stored = known.get(video.videoId);
      if (stored && stored.title !== video.title) await recordTitleChange(prisma, { videoId: video.videoId, publishedAt: stored.publishedAt }, stored.title, video.title, now);
      const data = { channelId: channel.id, title: video.title, publishedAt: video.publishedAt, thumbnailUrl: video.thumbnailUrl, durationSeconds: video.durationSeconds, privacyStatus: video.privacyStatus, views: BigInt(video.views), likes: video.likes, comments: video.comments,
        description: video.description, tags: JSON.stringify(video.tags), publishAt: video.publishAt, madeForKids: video.madeForKids, hasCaptions: video.hasCaptions };
      await prisma.youTubeVideo.upsert({ where: { videoId: video.videoId }, create: { videoId: video.videoId, ...data }, update: data });
    }
    const today = isoDay(now);
    // The whole channel history once, then the last 90 days (late corrections) on every sync.
    const history = !channel.historyAt;
    const daily = await channelDailyReport(fetcher, accessToken, history ? FIRST_DAY : isoDay(daysAgo(now, 90)), today);
    if (history) await prisma.youTubeChannelDay.createMany({ data: daily.map((row) => ({ channelId: channel.id, ...row })), skipDuplicates: true });
    for (const row of history ? daily.filter((entry) => entry.day >= isoDay(daysAgo(now, 90))) : daily) {
      const { day, ...metrics } = row;
      await prisma.youTubeChannelDay.upsert({ where: { channelId_day: { channelId: channel.id, day } }, create: { channelId: channel.id, day, ...metrics }, update: metrics });
    }
    const period = await videoPeriodReport(fetcher, accessToken, isoDay(daysAgo(now, 28)), today);
    await prisma.youTubeVideo.updateMany({ where: { channelId: channel.id }, data: { views28d: 0, watchMinutes28d: 0, avgViewSeconds28d: 0, avgViewPercent28d: 0, subscribersGained28d: 0 } });
    for (const row of period) {
      await prisma.youTubeVideo.updateMany({ where: { videoId: row.videoId, channelId: channel.id }, data: {
        views28d: row.views, watchMinutes28d: row.watchMinutes, avgViewSeconds28d: row.avgViewSeconds, avgViewPercent28d: row.avgViewPercent, subscribersGained28d: row.subscribersGained,
      } });
    }
    // Reach: impressions and click-through rate. Optional: an older channel or
    // project without these metrics still syncs everything else.
    try {
      const reach = await videoReachReport(fetcher, accessToken, isoDay(daysAgo(now, 28)), today);
      await prisma.youTubeVideo.updateMany({ where: { channelId: channel.id }, data: { impressions28d: 0, ctr28d: 0 } });
      for (const row of reach) await prisma.youTubeVideo.updateMany({ where: { videoId: row.videoId, channelId: channel.id }, data: { impressions28d: row.impressions, ctr28d: row.ctr } });
    } catch (error) { if (error instanceof YouTubeReauthError) throw error; }
    await syncEarlyViews(prisma, channel.id, fetcher, accessToken, now);
    await syncPlaylists(prisma, channel.id, fetcher, accessToken).catch((error) => { if (error instanceof YouTubeReauthError) throw error; });
    await refreshKeywords(prisma, channel, fetcher, accessToken, now).catch((error) => { if (error instanceof YouTubeReauthError) throw error; });
    await syncComments(prisma, { id: channel.id, channelId: channel.channelId }, fetcher, accessToken).catch((error) => { if (error instanceof YouTubeReauthError) throw error; });
    // Alerts are a bonus: a failure here never fails the sync.
    await sendChannelAlerts(prisma, { id: channel.id, title: info.title, connectedById: before?.connectedById || null }, {
      fetcher, token: accessToken, now, subscribersBefore: before?.lastSyncedAt ? before.subscriberCount : null, subscribersAfter: info.subscriberCount,
    }, options).catch((error) => { if (error instanceof YouTubeReauthError) throw error; });
    await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { status: "active", lastError: null, lastSyncedAt: now, ...(history ? { historyAt: now } : {}) } });
    return { videos: ids.length };
  } catch (error) {
    const lastError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    if (error instanceof YouTubeReauthError || error instanceof YouTubeScopeError) {
      // Only the change into "needs reconnecting" notifies, not every failed sync after it.
      const changed = await prisma.youTubeChannel.updateMany({ where: { id: channel.id, status: { not: "reauth" } }, data: { status: "reauth", lastError } }).catch(() => ({ count: 0 }));
      if (changed.count) await notifyReconnectNeeded(prisma, channel.id).then((ids) => options.onNotified?.(ids)).catch(() => undefined);
    } else {
      await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { status: "error", lastError } }).catch(() => undefined);
    }
    throw error;
  }
}

/** The newest comments into the inbox. Triage state is Cluster's, so a re-sync never reopens one. */
export async function syncComments(prisma: any, channel: { id: string; channelId: string }, fetcher: Fetcher, accessToken: string) {
  for (const comment of await channelComments(fetcher, accessToken, channel.channelId)) {
    if (comment.authorChannelId === channel.channelId) continue;
    const data = { videoId: comment.videoId, authorName: comment.authorName, authorChannelId: comment.authorChannelId, authorAvatarUrl: comment.authorAvatarUrl,
      text: comment.text, likeCount: comment.likeCount, replyCount: comment.replyCount, publishedAt: comment.publishedAt, flags: commentFlags(comment.text).join(",") };
    await prisma.youTubeComment.upsert({ where: { id: comment.id }, create: { id: comment.id, channelId: channel.id, ...data }, update: data });
  }
}

/** Videos taking off or running slow, subscriber milestones and the Monday digest, to channel managers. */
async function sendChannelAlerts(prisma: any, channel: { id: string; title: string; connectedById: string | null }, facts: { fetcher: Fetcher; token: string; now: Date; subscribersBefore: number | null; subscribersAfter: number | null }, options: SyncOptions) {
  const { now } = facts;
  const videos = await prisma.youTubeVideo.findMany({ where: { channelId: channel.id }, orderBy: { publishedAt: "desc" }, take: 200,
    select: { videoId: true, title: true, publishedAt: true, views2d: true, views7d: true, earlyFinal: true } });
  const alerts: ChannelAlert[] = [...videoAlerts(channel.id, videos, now)];
  const milestone = milestoneAlert(channel, facts.subscribersBefore, facts.subscribersAfter);
  if (milestone) alerts.push(milestone);
  const week = isoWeek(now);
  if (digestDue(now) && !(await prisma.notificationInboxItem.count({ where: { groupKey: `youtube-digest:${channel.id}:${week}` } }))) {
    const days = await prisma.youTubeChannelDay.findMany({ where: { channelId: channel.id }, orderBy: { day: "desc" }, take: 14 });
    const lastDay = days[0]?.day;
    const top = lastDay ? await topVideosLastWeek(prisma, facts.fetcher, facts.token, channel.id, isoDay(new Date(Date.parse(`${lastDay}T00:00:00Z`) - 6 * 86_400_000)), lastDay).catch((error) => { if (error instanceof YouTubeReauthError) throw error; return []; }) : [];
    const uploads = videos.filter((video: any) => video.publishedAt && now.getTime() - new Date(video.publishedAt).getTime() <= 7 * 86_400_000).length;
    const digest = weeklyDigest(channel, days, top, uploads, week);
    if (digest) alerts.push(digest);
  }
  if (!alerts.length) return;
  const recipients = await channelManagers(prisma, channel.connectedById, options.managers, now);
  const notified = await deliverAlerts(prisma, alerts, recipients);
  if (notified.length) options.onNotified?.(notified);
}

/** Everyone who manages Channels, plus whoever connected this one. Without a resolver: admins. */
async function channelManagers(prisma: any, connectedById: string | null, managers: SyncOptions["managers"], now: Date) {
  const base = managers ? await managers() : await adminIds(prisma, now);
  return [...new Set<string>([...base, ...(connectedById ? [connectedById] : [])])];
}

async function adminIds(prisma: any, now: Date): Promise<string[]> {
  const admins = await prisma.workspaceMember.findMany({
    where: { role: { in: ["owner", "admin"] }, user: { archived: false, accountState: { notIn: INACTIVE_STATES }, OR: [{ accessExpiresAt: null }, { accessExpiresAt: { gt: now } }] } },
    select: { userId: true }, take: 200,
  });
  return admins.map((row: { userId: string }) => row.userId);
}

/** Analytics arrive about two days late, so a video's first week is complete ten days in. */
const EARLY_SETTLED_DAYS = 10;

/**
 * Views in each video's first 2 and 7 days. A video is looked up until its
 * week is fully reported, then never again; at most 25 per sync, newest first.
 */
export async function syncEarlyViews(prisma: any, channelId: string, fetcher: Fetcher, accessToken: string, now: Date) {
  const pending = await prisma.youTubeVideo.findMany({
    where: { channelId, earlyFinal: false, publishedAt: { not: null, lte: daysAgo(now, 1) } },
    orderBy: { publishedAt: "desc" }, take: 25, select: { videoId: true, publishedAt: true },
  });
  for (const video of pending) {
    const published = new Date(video.publishedAt);
    const start = isoDay(published);
    const weekEnd = new Date(Math.min(published.getTime() + 6 * 86_400_000, now.getTime()));
    try {
      const rows = await videoDailyViews(fetcher, accessToken, video.videoId, start, isoDay(weekEnd));
      const secondDay = isoDay(new Date(published.getTime() + 86_400_000));
      const views2d = rows.filter((row) => row.day <= secondDay).reduce((total, row) => total + row.views, 0);
      const views7d = rows.reduce((total, row) => total + row.views, 0);
      const earlyFinal = now.getTime() - published.getTime() >= EARLY_SETTLED_DAYS * 86_400_000;
      await prisma.youTubeVideo.update({ where: { videoId: video.videoId }, data: { views2d, views7d, earlyFinal } });
    } catch (error) { if (error instanceof YouTubeReauthError) throw error; }
  }
}

/** A short-lived access token for a connected channel. */
export async function channelAccessToken(channel: { channelId: string; encryptedRefreshToken: string }, config: YouTubeConfig, fetcher: Fetcher) {
  const refreshToken = decryptSecuritySecret(channelTokenPurpose(channel.channelId), channel.encryptedRefreshToken);
  return (await refreshAccessToken(fetcher, { clientId: config.clientId, clientSecret: config.clientSecret, refreshToken })).accessToken;
}

const INSIGHTS_TTL_MS = 12 * 60 * 60 * 1000;
const readCached = (json: string | null, at: Date | null, now: Date) => {
  if (!json || !at || now.getTime() - new Date(at).getTime() > INSIGHTS_TTL_MS) return null;
  try { return JSON.parse(json); } catch { return null; }
};
/** One query that Google can't answer (too few views, no search traffic) leaves that part empty. */
const optional = async <T>(work: () => Promise<T[]>): Promise<T[]> => {
  try { return await work(); } catch (error) { if (error instanceof YouTubeReauthError) throw error; return []; }
};

/** Engagement metrics every channel can report. */
const ENGAGEMENT = ["views", "estimatedMinutesWatched", "averageViewDuration", "averageViewPercentage", "likes", "dislikes", "comments", "shares",
  "subscribersGained", "subscribersLost", "videosAddedToPlaylists", "videosRemovedFromPlaylists"];
const CARDS = ["cardImpressions", "cardClicks", "cardClickRate", "cardTeaserImpressions", "cardTeaserClicks", "cardTeaserClickRate"];
const REVENUE = ["estimatedRevenue", "estimatedAdRevenue", "estimatedRedPartnerRevenue", "grossRevenue", "cpm", "playbackBasedCpm", "adImpressions", "monetizedPlaybacks"];
/** The first day YouTube Analytics can report. */
const FIRST_DAY = "2005-04-23";

/** Audience reports shared by channels and single videos. */
function audienceReports(ask: (query: Omit<Parameters<typeof report>[2], "startDate" | "endDate">) => Promise<ReportRow[]>) {
  return {
    demographics: ask({ dimensions: "ageGroup,gender", metrics: ["viewerPercentage"] }),
    countries: ask({ dimensions: "country", metrics: ["views", "estimatedMinutesWatched", "subscribersGained"], sort: "-views", max: 25 }),
    devices: ask({ dimensions: "deviceType", metrics: ["views", "estimatedMinutesWatched"], sort: "-views" }),
    os: ask({ dimensions: "operatingSystem", metrics: ["views"], sort: "-views", max: 10 }),
    playback: ask({ dimensions: "insightPlaybackLocationType", metrics: ["views", "estimatedMinutesWatched"], sort: "-views" }),
    subscribed: ask({ dimensions: "subscribedStatus", metrics: ["views", "estimatedMinutesWatched", "averageViewDuration"] }),
    sharing: ask({ dimensions: "sharingService", metrics: ["shares"], sort: "-shares", max: 10 }),
  };
}
const settle = async <T extends Record<string, Promise<unknown>>>(work: T) =>
  Object.fromEntries(await Promise.all(Object.entries(work).map(async ([key, value]) => [key, await value]))) as { [K in keyof T]: Awaited<T[K]> };

/** Everything YouTube reports for one video since it went up, cached for 12 hours. */
export async function videoInsights(prisma: any, videoId: string, options: { fetcher?: Fetcher; now?: Date; refresh?: boolean } = {}) {
  const now = options.now || new Date();
  const video = await prisma.youTubeVideo.findUnique({ where: { videoId }, include: { channel: true } });
  if (!video) return null;
  const cached = options.refresh ? null : readCached(video.insightsJson, video.insightsAt, now);
  if (cached) return { ...cached, fetchedAt: video.insightsAt };
  const config = await readYouTubeConfig(prisma);
  if (!config) throw Object.assign(new Error("Set up the YouTube connection first."), { statusCode: 409, code: "YOUTUBE_NOT_CONFIGURED" });
  const fetcher = options.fetcher || googleFetch;
  const token = await channelAccessToken(video.channel, config, fetcher);
  const today = isoDay(now), since = isoDay(video.publishedAt ? new Date(video.publishedAt) : daysAgo(now, 365)), recent = isoDay(daysAgo(now, 28));
  const ask = (query: Omit<Parameters<typeof report>[2], "startDate" | "endDate">) =>
    optional(() => report(fetcher, token, { startDate: since, endDate: today, ...query, filters: [`video==${videoId}`, query.filters].filter(Boolean).join(";") }));
  const sections = await settle({
    retention: optional(() => videoRetention(fetcher, token, videoId, since, today)),
    traffic: optional(() => trafficSources(fetcher, token, since, today, videoId)),
    search: optional(() => searchTerms(fetcher, token, recent, today, videoId)),
    totals: ask({ metrics: ENGAGEMENT }),
    cards: ask({ metrics: CARDS }),
    ...audienceReports(ask),
  });
  const insights = { ...sections, totals: sections.totals[0] || null, cards: sections.cards[0] || null };
  await prisma.youTubeVideo.update({ where: { videoId }, data: { insightsJson: JSON.stringify(insights), insightsAt: now } });
  return { ...insights, fetchedAt: now };
}

export const INSIGHT_RANGES = [7, 28, 90, 365, 0] as const;

/**
 * Daily views per source as chart-ready lines: the five biggest sources and
 * the rest together, by day up to 90 days, by week up to two years, then by month.
 */
export function trafficSeries(rows: Array<{ day: string; source: string; views: number }>, since: string, until: string) {
  const last = rows.reduce((latest, row) => row.day > latest ? row.day : latest, "");
  const span = Math.round((Date.parse(until) - Date.parse(since)) / 86_400_000) + 1;
  const unit: "day" | "week" | "month" = span <= 90 ? "day" : span <= 730 ? "week" : "month";
  if (!last) return { unit, days: [] as string[], sources: [] as Array<{ source: string; views: number[] }> };
  const bucket = (day: string) => {
    if (unit === "day") return day;
    if (unit === "month") return `${day.slice(0, 7)}-01`;
    const date = new Date(`${day}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    return isoDay(date);
  };
  const days = [...new Set(Array.from({ length: Math.round((Date.parse(last) - Date.parse(since)) / 86_400_000) + 1 }, (_, index) => bucket(isoDay(new Date(Date.parse(since) + index * 86_400_000)))))];
  const position = new Map(days.map((day, index) => [day, index]));
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.source, (totals.get(row.source) || 0) + row.views);
  const biggest = [...totals].filter(([, views]) => views > 0).sort((a, b) => b[1] - a[1]).map(([source]) => source);
  const named = biggest.length > 6 ? biggest.slice(0, 5) : biggest;
  const sources = [...named, ...(biggest.length > 6 ? ["OTHER"] : [])].map((source) => ({ source, views: new Array<number>(days.length).fill(0) }));
  for (const row of rows) {
    const line = sources[named.includes(row.source) ? named.indexOf(row.source) : named.length], at = position.get(bucket(row.day));
    if (line && at != null) line.views[at] += row.views;
  }
  return { unit, days, sources };
}

/**
 * Everything YouTube reports for a channel over a range (0 = lifetime):
 * engagement against the range before, reach, audience, content types,
 * discovery and, for monetized channels, revenue. Cached per range for 12 hours.
 */
export async function channelInsights(prisma: any, id: string, options: { fetcher?: Fetcher; now?: Date; days?: number; refresh?: boolean } = {}) {
  const now = options.now || new Date();
  const days = options.days ?? 28;
  const channel = await prisma.youTubeChannel.findUnique({ where: { id } });
  if (!channel) return null;
  let store: Record<string, { at: string; data: any }> = {};
  try { store = channel.insightsJson ? JSON.parse(channel.insightsJson) : {}; } catch {}
  const hit = store[String(days)];
  if (!options.refresh && hit?.data?.trafficDaily && now.getTime() - new Date(hit.at).getTime() <= INSIGHTS_TTL_MS) return { ...hit.data, fetchedAt: hit.at };
  const config = await readYouTubeConfig(prisma);
  if (!config) throw Object.assign(new Error("Set up the YouTube connection first."), { statusCode: 409, code: "YOUTUBE_NOT_CONFIGURED" });
  const fetcher = options.fetcher || googleFetch;
  const token = await channelAccessToken(channel, config, fetcher);
  const today = isoDay(now);
  const first = days ? null : await prisma.youTubeChannelDay.findFirst({ where: { channelId: id }, orderBy: { day: "asc" }, select: { day: true } });
  const since = days ? isoDay(daysAgo(now, days - 1)) : first?.day || FIRST_DAY;
  const ask = (query: Omit<Parameters<typeof report>[2], "startDate" | "endDate">, startDate = since, endDate = today) =>
    optional(() => report(fetcher, token, { startDate, endDate, ...query }));
  const detail = (type: string) => ask({ dimensions: "insightTrafficSourceDetail", metrics: ["views"], sort: "-views", max: 10, filters: `insightTrafficSourceType==${type}` });
  const sections = await settle({
    totals: ask({ metrics: ENGAGEMENT }),
    previous: days ? ask({ metrics: ENGAGEMENT }, isoDay(daysAgo(now, days * 2 - 1)), isoDay(daysAgo(now, days))) : Promise.resolve([]),
    cards: ask({ metrics: CARDS }),
    contentType: ask({ dimensions: "creatorContentType", metrics: ["views", "estimatedMinutesWatched", "averageViewDuration", "likes", "subscribersGained"], sort: "-views" }),
    ...audienceReports(ask),
    traffic: optional(() => trafficSources(fetcher, token, since, today)),
    trafficDaily: optional(() => trafficByDay(fetcher, token, since, today)),
    search: optional(() => searchTerms(fetcher, token, since, today)),
    external: detail("EXT_URL"),
    suggested: detail("RELATED_VIDEO"),
    playlists: detail("PLAYLIST"),
    revenue: ask({ metrics: REVENUE }),
    revenueDaily: ask({ dimensions: "day", metrics: ["estimatedRevenue", "estimatedAdRevenue", "estimatedRedPartnerRevenue"], sort: "day" }),
    revenueVideos: ask({ dimensions: "video", metrics: ["estimatedRevenue", "cpm", "monetizedPlaybacks"], sort: "-estimatedRevenue", max: 10 }),
  });
  const titles = await videoTitles(prisma, fetcher, token, [...sections.suggested.map((row) => String(row.insightTrafficSourceDetail)), ...sections.revenueVideos.map((row) => String(row.video))]);
  const named = (rows: ReportRow[], key: string) => rows.map((row) => ({ ...row, title: titles.get(String(row[key]))?.title || null, thumbnailUrl: titles.get(String(row[key]))?.thumbnailUrl || null }));
  const revenue = sections.revenue[0];
  const insights = {
    days, since, until: today,
    totals: sections.totals[0] || null, previous: sections.previous[0] || null, cards: sections.cards[0] || null,
    contentType: sections.contentType, demographics: sections.demographics, countries: sections.countries, devices: sections.devices, os: sections.os,
    playback: sections.playback, subscribed: sections.subscribed, sharing: sections.sharing,
    traffic: sections.traffic, trafficDaily: trafficSeries(sections.trafficDaily, since, today), search: sections.search, external: sections.external, playlists: sections.playlists,
    suggested: named(sections.suggested, "insightTrafficSourceDetail"),
    // A channel outside the Partner Program, or a grant without revenue access, reports nothing here.
    revenue: revenue && (Number(revenue.estimatedRevenue) || Number(revenue.monetizedPlaybacks))
      ? { totals: revenue, daily: sections.revenueDaily, videos: named(sections.revenueVideos, "video") } : null,
  };
  store[String(days)] = { at: now.toISOString(), data: insights };
  await prisma.youTubeChannel.update({ where: { id }, data: { insightsJson: JSON.stringify(store) } });
  return { ...insights, fetchedAt: now.toISOString() };
}

/** Titles for video IDs: the channel's own from Cluster, anyone else's from YouTube. */
async function videoTitles(prisma: any, fetcher: Fetcher, token: string, ids: string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  const titles = new Map<string, { title: string; thumbnailUrl: string | null }>();
  if (!unique.length) return titles;
  for (const row of await prisma.youTubeVideo.findMany({ where: { videoId: { in: unique } }, select: { videoId: true, title: true, thumbnailUrl: true } })) titles.set(row.videoId, row);
  const missing = unique.filter((videoId) => !titles.has(videoId));
  if (missing.length) {
    try { for (const video of await videoDetails(fetcher, token, missing)) titles.set(video.videoId, { title: video.title, thumbnailUrl: video.thumbnailUrl }); }
    catch (error) { if (error instanceof YouTubeReauthError) throw error; }
  }
  return titles;
}

const INACTIVE_STATES = ["DISABLED", "SUSPENDED", "LOCKED", "PRIVACY_ERASED"];
export const RECONNECT_SIGNAL = "youtube_channel_reauth";

/** Tell admins, and whoever connected the channel, that Google stopped accepting it. */
export async function notifyReconnectNeeded(prisma: any, channelId: string, now = new Date()) {
  const channel = await prisma.youTubeChannel.findUnique({ where: { id: channelId }, select: { id: true, title: true, connectedById: true } });
  if (!channel) return [];
  const recipients = [...new Set<string>([...await adminIds(prisma, now), ...(channel.connectedById ? [channel.connectedById] : [])])];
  if (!recipients.length) return [];
  await prisma.notificationInboxItem.createMany({ data: recipients.map((userId) => ({
    userId, category: "system", priority: "high", title: `Reconnect ${channel.title}`,
    message: "Google stopped accepting Cluster's access to this channel. Reconnect it from Channels.",
    entityType: "youtube_channel", entityId: channel.id, tool: "youtube", signal: RECONNECT_SIGNAL, requiresAction: true, groupKey: `youtube-reauth:${channel.id}`,
  })) });
  return recipients;
}

/** A reconnected channel clears its outstanding reconnect notices. */
export async function clearReconnectNotices(prisma: any, channelId: string) {
  await prisma.notificationInboxItem.updateMany({ where: { signal: RECONNECT_SIGNAL, entityId: channelId, acknowledgedAt: null }, data: { acknowledgedAt: new Date(), readAt: new Date() } });
}

/** Scheduled: every connected channel, one failure doesn't stop the rest. */
export async function syncAllYouTubeChannels(prisma: any, options: Pick<SyncOptions, "onNotified" | "managers"> = {}) {
  const config = await readYouTubeConfig(prisma);
  if (!config) return { channels: 0, failed: 0 };
  const channels = await prisma.youTubeChannel.findMany({ where: { status: { not: "reauth" } }, select: { id: true, channelId: true, encryptedRefreshToken: true, historyAt: true } });
  let failed = 0;
  for (const channel of channels) {
    try { await syncYouTubeChannel(prisma, channel, { config, ...options }); } catch { failed += 1; }
  }
  return { channels: channels.length, failed };
}
