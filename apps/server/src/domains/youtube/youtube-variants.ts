import { isoDay, report, YouTubeReauthError, type Fetcher } from "./youtube-api.js";
import { channelAccessToken, googleFetch, readYouTubeConfig } from "./youtube-sync.js";

/**
 * Title and thumbnail tests by date. Each logged title or thumbnail was live
 * from its start until the next one of the same kind; YouTube's numbers for
 * that stretch say how it did. YouTube's own Test & Compare results aren't
 * available to apps, so this compares what was live, one stretch at a time.
 */
export type VariantKind = "title" | "thumbnail";
export type VariantStats = { views: number; impressions: number; ctr: number; avgViewPercent: number; days: number; viewsPerDay: number };
export type VariantPeriod = {
  id: string | null; kind: VariantKind; value: string; imageUrl: string | null; source: string;
  startedAt: string; endedAt: string | null; stats: VariantStats | null; note: string | null;
};

/** Analytics settle about three days after a day ends; stretches older than that are cached. */
const SETTLED_MS = 3 * 86_400_000;
const DAY_MS = 86_400_000;

/** Sync noticed a new title: log the old one from publishing (if nothing was logged yet) and the new one from now. */
export async function recordTitleChange(prisma: any, video: { videoId: string; publishedAt: Date | null }, previous: string, next: string, now = new Date()) {
  if (!previous || previous === next) return;
  const logged = await prisma.youTubeVariant.count({ where: { videoId: video.videoId, kind: "title" } });
  if (!logged) await prisma.youTubeVariant.create({ data: { videoId: video.videoId, kind: "title", value: previous, source: "sync", startedAt: video.publishedAt || now } });
  await prisma.youTubeVariant.create({ data: { videoId: video.videoId, kind: "title", value: next, source: "sync", startedAt: now } });
}

/** Each logged title and thumbnail with how it did while it was live. The video's first one is implied when only later ones were logged. */
export async function variantPeriods(prisma: any, videoId: string, options: { fetcher?: Fetcher; now?: Date } = {}): Promise<VariantPeriod[] | null> {
  const now = options.now || new Date();
  const video = await prisma.youTubeVideo.findUnique({ where: { videoId }, include: { channel: true } });
  if (!video) return null;
  const rows = await prisma.youTubeVariant.findMany({ where: { videoId }, orderBy: { startedAt: "asc" } });
  const start = video.publishedAt ? new Date(video.publishedAt) : null;
  const periods: VariantPeriod[] = [];
  for (const kind of ["title", "thumbnail"] as VariantKind[]) {
    const logged = rows.filter((row: any) => row.kind === kind);
    if (!logged.length) continue;
    // A first logged swap after publishing means something else was live before it.
    const entries: any[] = start && new Date(logged[0].startedAt).getTime() - start.getTime() > DAY_MS
      ? [{ id: null, kind, value: kind === "title" ? "Original title" : "Original thumbnail", imageUrl: null, source: "implied", startedAt: start, statsJson: null }, ...logged]
      : logged;
    entries.forEach((entry, index) => {
      const next = entries[index + 1];
      periods.push({ id: entry.id, kind, value: entry.value, imageUrl: entry.imageUrl || null, source: entry.source, startedAt: new Date(entry.startedAt).toISOString(),
        endedAt: next ? new Date(next.startedAt).toISOString() : null, stats: entry.statsJson ? safeJson(entry.statsJson) : null, note: null });
    });
  }
  const missing = periods.filter((period) => !period.stats);
  if (!missing.length) return periods;
  const config = await readYouTubeConfig(prisma);
  if (!config) { for (const period of missing) period.note = "YouTube isn't set up."; return periods; }
  const fetcher = options.fetcher || googleFetch;
  let token: string;
  try { token = await channelAccessToken(video.channel, config, fetcher); }
  catch (error) { if (error instanceof YouTubeReauthError) throw error; for (const period of missing) period.note = "Couldn't reach YouTube."; return periods; }
  for (const period of missing) {
    const from = new Date(period.startedAt);
    const until = period.endedAt ? new Date(new Date(period.endedAt).getTime() - DAY_MS) : now;
    // YouTube reports whole days; a swap reverted the same day has no day of its own.
    if (isoDay(from) > isoDay(until)) { period.note = "Live for less than a day."; continue; }
    try {
      const [row] = await report(fetcher, token, { startDate: isoDay(from), endDate: isoDay(until), dimensions: "video", filters: `video==${videoId}`,
        metrics: ["views", "videoThumbnailImpressions", "videoThumbnailImpressionsClickRate", "averageViewPercentage"] });
      const days = Math.max(1, Math.round((Date.parse(`${isoDay(until)}T00:00:00Z`) - Date.parse(`${isoDay(from)}T00:00:00Z`)) / DAY_MS) + 1);
      const views = Number(row?.views) || 0;
      period.stats = { views, impressions: Number(row?.videoThumbnailImpressions) || 0, ctr: Math.round((Number(row?.videoThumbnailImpressionsClickRate) || 0) * 100) / 100,
        avgViewPercent: Math.round((Number(row?.averageViewPercentage) || 0) * 10) / 10, days, viewsPerDay: Math.round(views / days) };
      if (period.id && period.endedAt && now.getTime() - new Date(period.endedAt).getTime() > SETTLED_MS) {
        await prisma.youTubeVariant.update({ where: { id: period.id }, data: { statsJson: JSON.stringify(period.stats) } });
      }
      if (!period.endedAt) period.note = "So far. YouTube reports about two days behind.";
    } catch (error) {
      if (error instanceof YouTubeReauthError) throw error;
      period.note = "YouTube didn't report this stretch.";
    }
  }
  return periods;
}

function safeJson(value: string) {
  try { return JSON.parse(value); } catch { return null; }
}
