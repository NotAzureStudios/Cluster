import { secureOutboundFetch } from "../../core/outbound-http.js";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import {
  channelDailyReport, isoDay, myChannel, refreshAccessToken, uploadedVideoIds, videoDetails, videoPeriodReport,
  YOUTUBE_OUTBOUND_HOSTS, YouTubeReauthError, type Fetcher,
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
