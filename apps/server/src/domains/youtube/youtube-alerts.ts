import { median, report, type Fetcher } from "./youtube-api.js";

/**
 * Channel alerts, all from numbers Cluster already has: a video taking off or
 * running slow against the channel's own usual first days, subscriber
 * milestones, and a Monday digest. Each is sent once (groupKey).
 */

type Video = { videoId: string; title: string; publishedAt: Date | string | null; views2d: number | null; views7d: number | null; earlyFinal: boolean };
export type ChannelAlert = { groupKey: string; title: string; message: string; priority: "normal" | "high" | "low"; entityType: "youtube_channel" | "youtube_video"; entityId: string };

const MILESTONES = [100, 500, 1_000, 5_000, 10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000];
const HOT = 2, SLOW = 0.5;
/** A typical first 48 hours or week needs at least this many earlier videos. */
const BASELINE = 3;

const compact = (value: number) => Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const times = (ratio: number) => `${Math.round(ratio * 10) / 10}×`;
const DAY = 86_400_000;

/** The channel's usual 48 hours and first week, from up to 30 earlier settled videos. */
export function typicalEarlyViews(videos: Video[], before: number) {
  const settled = videos.filter((video) => video.earlyFinal && video.publishedAt && new Date(video.publishedAt).getTime() < before)
    .sort((a, b) => new Date(b.publishedAt!).getTime() - new Date(a.publishedAt!).getTime()).slice(0, 30);
  const twoDays = settled.map((video) => video.views2d).filter((value): value is number => value != null);
  const week = settled.map((video) => video.views7d).filter((value): value is number => value != null);
  return { twoDays: twoDays.length >= BASELINE ? median(twoDays) : null, week: week.length >= BASELINE ? median(week) : null };
}

export function videoAlerts(channelId: string, videos: Video[], now: Date): ChannelAlert[] {
  const alerts: ChannelAlert[] = [];
  for (const video of videos) {
    if (!video.publishedAt) continue;
    const published = new Date(video.publishedAt).getTime();
    const age = (now.getTime() - published) / DAY;
    if (age > 21) continue;
    const typical = typicalEarlyViews(videos, published);
    const base = { entityType: "youtube_video" as const, entityId: video.videoId };
    // Early: the first 48 hours are reported about four days in.
    const early = video.views2d != null && typical.twoDays ? video.views2d / typical.twoDays : null;
    const week = video.earlyFinal && video.views7d != null && typical.week ? video.views7d / typical.week : null;
    if ((early != null && early >= HOT) || (week != null && week >= HOT)) {
      const ratio = week ?? early!;
      alerts.push({ ...base, groupKey: `youtube-hot:${video.videoId}`, priority: "high", title: `${video.title} is taking off`,
        message: week != null ? `${compact(video.views7d!)} views in its first week, ${times(ratio)} your usual.` : `${compact(video.views2d!)} views in 48 hours, ${times(ratio)} your usual.` });
    } else if (week != null && week <= SLOW) {
      alerts.push({ ...base, groupKey: `youtube-slow:${video.videoId}`, priority: "low", title: `${video.title} is running slow`,
        message: `${compact(video.views7d!)} views in its first week, ${times(week)} your usual.` });
    }
  }
  return alerts;
}

export function milestoneAlert(channel: { id: string; title: string }, before: number | null, after: number | null): ChannelAlert | null {
  // Unknown on either side (first sync, hidden subscriber count): nothing to say.
  if (before == null || after == null) return null;
  const crossed = MILESTONES.filter((value) => before < value && after >= value).at(-1);
  return crossed ? { groupKey: `youtube-milestone:${channel.id}:${crossed}`, priority: "normal", entityType: "youtube_channel", entityId: channel.id,
    title: `${channel.title} reached ${compact(crossed)} subscribers`, message: `${compact(after)} subscribers now.` } : null;
}

/** ISO week, e.g. 2026-W51, so one digest goes out per week. */
export function isoWeek(date: Date) {
  const day = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  return `${day.getUTCFullYear()}-W${String(Math.ceil(((day.getTime() - yearStart.getTime()) / DAY + 1) / 7)).padStart(2, "0")}`;
}

/** Monday from 9:00 on the server's clock. */
export function digestDue(now: Date) {
  return now.getDay() === 1 && now.getHours() >= 9;
}

type DayRow = { day: string; views: number; watchMinutes: number; subscribersGained: number; subscribersLost: number };
const delta = (now: number, before: number) => before ? ` (${now >= before ? "▲" : "▼"}${Math.abs(Math.round(((now - before) / before) * 100))}%)` : "";

/** Facts only: the last reported week against the one before, top videos, uploads. */
export function weeklyDigest(channel: { id: string; title: string }, days: DayRow[], top: Array<{ title: string; views: number }>, uploads: number, week: string): ChannelAlert | null {
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  if (sorted.length < 7) return null;
  const sum = (rows: DayRow[], pick: (row: DayRow) => number) => rows.reduce((total, row) => total + pick(row), 0);
  const last = sorted.slice(-7), prior = sorted.slice(-14, -7);
  const views = sum(last, (row) => row.views), hours = Math.round(sum(last, (row) => row.watchMinutes) / 60);
  const subs = sum(last, (row) => row.subscribersGained - row.subscribersLost);
  const lines = [
    `Views ${compact(views)}${delta(views, sum(prior, (row) => row.views))}`,
    `Watch time ${compact(hours)} h${delta(hours, Math.round(sum(prior, (row) => row.watchMinutes) / 60))}`,
    `Subscribers ${subs >= 0 ? "+" : ""}${compact(subs)}`,
    ...(top.length ? [`Top: ${top.slice(0, 3).map((video) => `${video.title} (${compact(video.views)})`).join(", ")}`] : []),
    `${uploads} upload${uploads === 1 ? "" : "s"}`,
  ];
  return { groupKey: `youtube-digest:${channel.id}:${week}`, priority: "low", entityType: "youtube_channel", entityId: channel.id,
    title: `${channel.title} this week`, message: lines.join("\n") };
}

/** This week's top videos, for the digest. */
export async function topVideosLastWeek(prisma: any, fetcher: Fetcher, token: string, channelId: string, startDate: string, endDate: string) {
  const rows = await report(fetcher, token, { startDate, endDate, dimensions: "video", metrics: ["views"], sort: "-views", max: 3 });
  const titles = new Map<string, string>((await prisma.youTubeVideo.findMany({ where: { channelId, videoId: { in: rows.map((row) => String(row.video)) } }, select: { videoId: true, title: true } })).map((row: any) => [row.videoId, row.title]));
  return rows.map((row) => ({ title: titles.get(String(row.video)) || String(row.video), views: Number(row.views) || 0 }));
}

/** Send what hasn't been sent; returns who was notified. */
export async function deliverAlerts(prisma: any, alerts: ChannelAlert[], recipients: string[]) {
  if (!alerts.length || !recipients.length) return [];
  const sent = new Set<string>((await prisma.notificationInboxItem.findMany({ where: { groupKey: { in: alerts.map((alert) => alert.groupKey) } }, select: { groupKey: true }, distinct: ["groupKey"] })).map((row: any) => row.groupKey));
  const fresh = alerts.filter((alert) => !sent.has(alert.groupKey));
  if (!fresh.length) return [];
  await prisma.notificationInboxItem.createMany({ data: fresh.flatMap((alert) => recipients.map((userId) => ({
    userId, category: "activity", priority: alert.priority, title: alert.title.slice(0, 200), message: alert.message.slice(0, 1000),
    entityType: alert.entityType, entityId: alert.entityId, tool: "youtube", signal: alert.groupKey.split(":")[0], groupKey: alert.groupKey,
  }))) });
  return recipients;
}
