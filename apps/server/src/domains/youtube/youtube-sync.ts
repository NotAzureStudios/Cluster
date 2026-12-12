import { secureOutboundFetch } from "../../core/outbound-http.js";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import {
  channelDailyReport, isoDay, myChannel, refreshAccessToken, searchTerms, trafficSources, uploadedVideoIds, videoDailyViews, videoDetails, videoPeriodReport,
  videoReachReport, videoRetention, YOUTUBE_OUTBOUND_HOSTS, YouTubeReauthError, type Fetcher,
} from "./youtube-api.js";

/** The studio's own Google OAuth client. The secret is encrypted at rest. */
const CONFIG_KEY = "_internal.youtube.oauthClient";
const CLIENT_SECRET_PURPOSE = "youtube:oauth-client";
export const channelTokenPurpose = (channelId: string) => `youtube:channel:${channelId}`;

export type YouTubeConfig = { clientId: string; clientSecret: string; redirectUri: string };

export const googleFetch: Fetcher = (url, init) => secureOutboundFetch(url, init, 20_000, { purpose: "YouTube", requireHttps: true, allowedHosts: YOUTUBE_OUTBOUND_HOSTS, maxResponseBytes: 8 * 1024 * 1024 });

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

/** Pull channel stats, uploads, 90 days of daily analytics and 28-day per-video numbers. */
export async function syncYouTubeChannel(prisma: any, channel: { id: string; channelId: string; encryptedRefreshToken: string }, options: { fetcher?: Fetcher; config?: YouTubeConfig | null; now?: Date; onNotified?: (userIds: string[]) => void } = {}) {
  const fetcher = options.fetcher || googleFetch;
  const now = options.now || new Date();
  const config = options.config === undefined ? await readYouTubeConfig(prisma) : options.config;
  if (!config) throw Object.assign(new Error("Set up the YouTube connection first."), { statusCode: 409, code: "YOUTUBE_NOT_CONFIGURED" });
  try {
    const refreshToken = decryptSecuritySecret(channelTokenPurpose(channel.channelId), channel.encryptedRefreshToken);
    const { accessToken } = await refreshAccessToken(fetcher, { clientId: config.clientId, clientSecret: config.clientSecret, refreshToken });
    const info = await myChannel(fetcher, accessToken);
    await prisma.youTubeChannel.update({ where: { id: channel.id }, data: {
      title: info.title, handle: info.handle, thumbnailUrl: info.thumbnailUrl, subscriberCount: info.subscriberCount,
      videoCount: info.videoCount, viewCount: BigInt(info.viewCount), uploadsPlaylistId: info.uploadsPlaylistId,
    } });
    const ids = info.uploadsPlaylistId ? await uploadedVideoIds(fetcher, accessToken, info.uploadsPlaylistId) : [];
    for (const video of await videoDetails(fetcher, accessToken, ids)) {
      const data = { channelId: channel.id, title: video.title, publishedAt: video.publishedAt, thumbnailUrl: video.thumbnailUrl, durationSeconds: video.durationSeconds, privacyStatus: video.privacyStatus, views: BigInt(video.views), likes: video.likes, comments: video.comments };
      await prisma.youTubeVideo.upsert({ where: { videoId: video.videoId }, create: { videoId: video.videoId, ...data }, update: data });
    }
    const today = isoDay(now);
    for (const row of await channelDailyReport(fetcher, accessToken, isoDay(daysAgo(now, 90)), today)) {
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
    await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { status: "active", lastError: null, lastSyncedAt: now } });
    return { videos: ids.length };
  } catch (error) {
    const lastError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    if (error instanceof YouTubeReauthError) {
      // Only the change into "needs reconnecting" notifies, not every failed sync after it.
      const changed = await prisma.youTubeChannel.updateMany({ where: { id: channel.id, status: { not: "reauth" } }, data: { status: "reauth", lastError } }).catch(() => ({ count: 0 }));
      if (changed.count) await notifyReconnectNeeded(prisma, channel.id).then((ids) => options.onNotified?.(ids)).catch(() => undefined);
    } else {
      await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { status: "error", lastError } }).catch(() => undefined);
    }
    throw error;
  }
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

/** Retention, traffic sources and search terms for one video, cached for 12 hours. */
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
  const insights = {
    retention: await optional(() => videoRetention(fetcher, token, videoId, since, today)),
    traffic: await optional(() => trafficSources(fetcher, token, since, today, videoId)),
    search: await optional(() => searchTerms(fetcher, token, recent, today, videoId)),
  };
  await prisma.youTubeVideo.update({ where: { videoId }, data: { insightsJson: JSON.stringify(insights), insightsAt: now } });
  return { ...insights, fetchedAt: now };
}

/** How people found the channel over 28 days: traffic sources and top searches, cached for 12 hours. */
export async function channelInsights(prisma: any, id: string, options: { fetcher?: Fetcher; now?: Date } = {}) {
  const now = options.now || new Date();
  const channel = await prisma.youTubeChannel.findUnique({ where: { id } });
  if (!channel) return null;
  const cached = readCached(channel.insightsJson, channel.insightsAt, now);
  if (cached) return { ...cached, fetchedAt: channel.insightsAt };
  const config = await readYouTubeConfig(prisma);
  if (!config) throw Object.assign(new Error("Set up the YouTube connection first."), { statusCode: 409, code: "YOUTUBE_NOT_CONFIGURED" });
  const fetcher = options.fetcher || googleFetch;
  const token = await channelAccessToken(channel, config, fetcher);
  const today = isoDay(now), since = isoDay(daysAgo(now, 28));
  const insights = { traffic: await optional(() => trafficSources(fetcher, token, since, today)), search: await optional(() => searchTerms(fetcher, token, since, today)) };
  await prisma.youTubeChannel.update({ where: { id }, data: { insightsJson: JSON.stringify(insights), insightsAt: now } });
  return { ...insights, fetchedAt: now };
}

const INACTIVE_STATES = ["DISABLED", "SUSPENDED", "LOCKED", "PRIVACY_ERASED"];
export const RECONNECT_SIGNAL = "youtube_channel_reauth";

/** Tell admins, and whoever connected the channel, that Google stopped accepting it. */
export async function notifyReconnectNeeded(prisma: any, channelId: string, now = new Date()) {
  const channel = await prisma.youTubeChannel.findUnique({ where: { id: channelId }, select: { id: true, title: true, connectedById: true } });
  if (!channel) return [];
  const admins = await prisma.workspaceMember.findMany({
    where: { role: { in: ["owner", "admin"] }, user: { archived: false, accountState: { notIn: INACTIVE_STATES }, OR: [{ accessExpiresAt: null }, { accessExpiresAt: { gt: now } }] } },
    select: { userId: true }, take: 200,
  });
  const recipients = [...new Set<string>([...admins.map((row: { userId: string }) => row.userId), ...(channel.connectedById ? [channel.connectedById] : [])])];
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
export async function syncAllYouTubeChannels(prisma: any, onNotified?: (userIds: string[]) => void) {
  const config = await readYouTubeConfig(prisma);
  if (!config) return { channels: 0, failed: 0 };
  const channels = await prisma.youTubeChannel.findMany({ where: { status: { not: "reauth" } }, select: { id: true, channelId: true, encryptedRefreshToken: true } });
  let failed = 0;
  for (const channel of channels) {
    try { await syncYouTubeChannel(prisma, channel, { config, onNotified }); } catch { failed += 1; }
  }
  return { channels: channels.length, failed };
}
