/**
 * Google OAuth, YouTube Data API v3 and YouTube Analytics API v2: signing in and
 * reading. Changing anything on YouTube is in youtube-write.ts.
 * Every call takes the fetch to use, so tests can stand in for Google.
 */
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** Edit videos, comments, captions and playlists, and upload. People can leave it unticked. */
export const YOUTUBE_WRITE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
export const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/yt-analytics.readonly",
  "https://www.googleapis.com/auth/yt-analytics-monetary.readonly",
  YOUTUBE_WRITE_SCOPE,
];
export const YOUTUBE_OUTBOUND_HOSTS = ["accounts.google.com", "oauth2.googleapis.com", "www.googleapis.com", "youtubeanalytics.googleapis.com"];

/** Google refused the stored grant: the channel has to be connected again. */
export class YouTubeReauthError extends Error {}

export class YouTubeApiError extends Error {
  status: number;
  reason: string | null;
  constructor(message: string, status: number, reason: string | null) { super(message); this.status = status; this.reason = reason; }
}

/** The grant lacks a permission a report needs. Fatal for the channel's core reports, not for optional ones like revenue. */
export class YouTubeScopeError extends YouTubeApiError {}

const FRIENDLY: Record<string, string> = {
  quotaExceeded: "The Google Cloud project is out of YouTube API quota for today.",
  forbidden: "Google refused access to this channel's data.",
};

const API_NAMES: Record<string, string> = { "youtube.googleapis.com": "YouTube Data API v3", "youtubeanalytics.googleapis.com": "YouTube Analytics API" };

/** The Google Cloud project an OAuth client belongs to: its client ID starts with the project number. */
export function googleProjectNumber(clientId: string) {
  return /^(\d{6,})-/.exec(clientId.trim())?.[1] || null;
}

export function enableApiUrl(service: string, project: string | null) {
  return `https://console.cloud.google.com/apis/library/${service}${project ? `?project=${project}` : ""}`;
}

/* An API switched off for the project Cluster signs in with: say which one, in which
   project, and link straight to turning it on. Google names both in the refusal. */
function serviceDisabled(url: string, body: any) {
  const errors = body?.error?.errors || [];
  const info = (body?.error?.details || []).find((detail: any) => detail?.reason === "SERVICE_DISABLED")?.metadata;
  if (!info && errors[0]?.reason !== "accessNotConfigured") return null;
  const service = info?.service || (new URL(url).hostname === "youtubeanalytics.googleapis.com" ? "youtubeanalytics.googleapis.com" : "youtube.googleapis.com");
  const project = String(info?.consumer || "").replace(/^projects\//, "") || /project (\d+)/.exec(String(body?.error?.message || ""))?.[1] || null;
  const name = API_NAMES[service] || service;
  return `${name} is off in ${project ? `Google Cloud project ${project}` : "the Google Cloud project Cluster signs in with"}. Turn it on (${enableApiUrl(service, project)}), wait a few minutes, then Refresh.`;
}

/* The person didn't allow everything on Google's consent screen (it lets them untick boxes). */
function scopeMissing(body: any) {
  const reasons = [body?.error?.errors?.[0]?.reason, ...(body?.error?.details || []).map((detail: any) => detail?.reason)];
  return reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || reasons.includes("insufficientPermissions") || /insufficient authentication scopes/i.test(String(body?.error?.message || ""));
}

async function readJson(response: Response) {
  const text = await response.text();
  try { return text ? JSON.parse(text) : {}; } catch { return { raw: text.slice(0, 300) }; }
}

export async function googleJson(fetcher: Fetcher, url: string, init?: RequestInit) {
  const response = await fetcher(url, init);
  const body = await readJson(response);
  if (response.ok) return body;
  if (body?.error === "invalid_grant") throw new YouTubeReauthError("Google no longer accepts this connection. Connect the channel again.");
  const reason = body?.error?.errors?.[0]?.reason || body?.error?.status || (typeof body?.error === "string" ? body.error : null);
  if (response.status === 401) throw new YouTubeReauthError("Google no longer accepts this connection. Connect the channel again.");
  if (response.status === 403 && scopeMissing(body)) throw new YouTubeScopeError("Cluster wasn't allowed to read this channel's analytics. Reconnect and leave every box ticked on Google's screen.", 403, "scope_missing");
  const message = (response.status === 403 && serviceDisabled(url, body)) || (reason && FRIENDLY[reason]) || body?.error?.message || body?.error_description || `Google returned ${response.status}.`;
  throw new YouTubeApiError(String(message).slice(0, 300), response.status, reason);
}

export function authorizeUrl(input: { clientId: string; redirectUri: string; state: string }) {
  const params = new URLSearchParams({
    client_id: input.clientId, redirect_uri: input.redirectUri, response_type: "code", scope: YOUTUBE_SCOPES.join(" "),
    access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: input.state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

const form = (values: Record<string, string>) => ({ method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(values).toString() });

export async function exchangeCode(fetcher: Fetcher, input: { clientId: string; clientSecret: string; redirectUri: string; code: string }) {
  const body = await googleJson(fetcher, "https://oauth2.googleapis.com/token", form({ client_id: input.clientId, client_secret: input.clientSecret, redirect_uri: input.redirectUri, code: input.code, grant_type: "authorization_code" }));
  if (!body.refresh_token) throw new YouTubeApiError("Google didn't return a long-lived grant. Remove Cluster from your Google account's third-party access and connect again.", 400, "no_refresh_token");
  // Google's consent screen lets people untick permissions; without these Cluster can't work.
  const granted = new Set(String(body.scope || YOUTUBE_SCOPES.join(" ")).split(/\s+/));
  const missing = [["https://www.googleapis.com/auth/youtube.readonly", "your channel and videos"], ["https://www.googleapis.com/auth/yt-analytics.readonly", "your channel's analytics"]].filter(([scope]) => !granted.has(scope)).map(([, label]) => label);
  if (missing.length) throw new YouTubeApiError(`Google didn't give Cluster access to ${missing.join(" or ")}. Connect again and leave every box ticked.`, 403, "scope_missing");
  return { accessToken: String(body.access_token), refreshToken: String(body.refresh_token), expiresIn: Number(body.expires_in) || 3600, canWrite: granted.has(YOUTUBE_WRITE_SCOPE) };
}

export async function refreshAccessToken(fetcher: Fetcher, input: { clientId: string; clientSecret: string; refreshToken: string }) {
  const body = await googleJson(fetcher, "https://oauth2.googleapis.com/token", form({ client_id: input.clientId, client_secret: input.clientSecret, refresh_token: input.refreshToken, grant_type: "refresh_token" }));
  return { accessToken: String(body.access_token), expiresIn: Number(body.expires_in) || 3600 };
}

export async function revokeToken(fetcher: Fetcher, token: string) {
  await fetcher("https://oauth2.googleapis.com/revoke", form({ token })).catch(() => undefined);
}

export const bearer = (token: string) => ({ headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
export const count = (value: unknown) => { const number = Number(value); return Number.isFinite(number) ? number : 0; };

export type ChannelInfo = { channelId: string; title: string; handle: string | null; thumbnailUrl: string | null; subscriberCount: number | null; videoCount: number; viewCount: number; uploadsPlaylistId: string | null };

export function parseChannel(item: any): ChannelInfo {
  const thumbs = item?.snippet?.thumbnails || {};
  return {
    channelId: String(item.id), title: String(item?.snippet?.title || "YouTube channel").slice(0, 200),
    handle: item?.snippet?.customUrl ? String(item.snippet.customUrl).slice(0, 100) : null,
    thumbnailUrl: (thumbs.medium || thumbs.default || thumbs.high)?.url || null,
    subscriberCount: item?.statistics?.hiddenSubscriberCount ? null : count(item?.statistics?.subscriberCount),
    videoCount: count(item?.statistics?.videoCount), viewCount: count(item?.statistics?.viewCount),
    uploadsPlaylistId: item?.contentDetails?.relatedPlaylists?.uploads || null,
  };
}

/** The channel the grant was given for. */
export async function myChannel(fetcher: Fetcher, accessToken: string) {
  const body = await googleJson(fetcher, "https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics,contentDetails&mine=true", bearer(accessToken));
  const item = Array.isArray(body.items) ? body.items[0] : null;
  if (!item?.id) throw new YouTubeApiError("This Google account has no YouTube channel.", 404, "no_channel");
  return parseChannel(item);
}

export async function uploadedVideoIds(fetcher: Fetcher, accessToken: string, playlistId: string, limit = 500) {
  const ids: string[] = [];
  let pageToken = "";
  while (ids.length < limit) {
    const params = new URLSearchParams({ part: "contentDetails", playlistId, maxResults: "50", ...(pageToken ? { pageToken } : {}) });
    const body = await googleJson(fetcher, `https://www.googleapis.com/youtube/v3/playlistItems?${params}`, bearer(accessToken));
    for (const item of body.items || []) if (item?.contentDetails?.videoId) ids.push(String(item.contentDetails.videoId));
    if (!body.nextPageToken) break;
    pageToken = String(body.nextPageToken);
  }
  return ids.slice(0, limit);
}

/** ISO 8601 durations as YouTube reports them, e.g. PT1H2M3S. */
export function parseIsoDuration(value: string | null | undefined) {
  const match = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(String(value || ""));
  if (!match) return null;
  const [, days, hours, minutes, seconds] = match.map((part) => Number(part || 0));
  return days * 86400 + hours * 3600 + minutes * 60 + seconds;
}

export type VideoInfo = {
  videoId: string; title: string; publishedAt: Date | null; thumbnailUrl: string | null; durationSeconds: number | null; privacyStatus: string | null; views: number; likes: number; comments: number;
  description: string; tags: string[]; publishAt: Date | null; madeForKids: boolean | null; hasCaptions: boolean | null;
};
const date = (value: unknown) => { const parsed = value ? new Date(String(value)) : null; return parsed && !Number.isNaN(parsed.getTime()) ? parsed : null; };

export function parseVideo(item: any): VideoInfo {
  const thumbs = item?.snippet?.thumbnails || {};
  const published = item?.snippet?.publishedAt ? new Date(item.snippet.publishedAt) : null;
  return {
    videoId: String(item.id), title: String(item?.snippet?.title || "Untitled").slice(0, 300),
    publishedAt: published && !Number.isNaN(published.getTime()) ? published : null,
    thumbnailUrl: (thumbs.medium || thumbs.high || thumbs.default)?.url || null,
    durationSeconds: parseIsoDuration(item?.contentDetails?.duration),
    privacyStatus: item?.status?.privacyStatus || null,
    views: count(item?.statistics?.viewCount), likes: count(item?.statistics?.likeCount), comments: count(item?.statistics?.commentCount),
    description: String(item?.snippet?.description || "").slice(0, 5000),
    tags: Array.isArray(item?.snippet?.tags) ? item.snippet.tags.map(String).slice(0, 500) : [],
    publishAt: date(item?.status?.publishAt),
    madeForKids: typeof item?.status?.madeForKids === "boolean" ? item.status.madeForKids : null,
    hasCaptions: item?.contentDetails?.caption == null ? null : String(item.contentDetails.caption) === "true",
  };
}

export type CommentInfo = { id: string; videoId: string; authorName: string; authorChannelId: string | null; authorAvatarUrl: string | null; text: string; likeCount: number; replyCount: number; publishedAt: Date };

/** The newest top-level comments across the channel's videos, newest first. */
export async function channelComments(fetcher: Fetcher, accessToken: string, channelId: string, pages = 2, searchTerms = ""): Promise<CommentInfo[]> {
  const comments: CommentInfo[] = [];
  let pageToken = "";
  for (let page = 0; page < pages; page += 1) {
    const params = new URLSearchParams({ part: "snippet", allThreadsRelatedToChannelId: channelId, maxResults: "100", order: "time", textFormat: "plainText", ...(searchTerms ? { searchTerms } : {}), ...(pageToken ? { pageToken } : {}) });
    const body = await googleJson(fetcher, `https://www.googleapis.com/youtube/v3/commentThreads?${params}`, bearer(accessToken));
    for (const thread of body.items || []) {
      const top = thread?.snippet?.topLevelComment;
      const snippet = top?.snippet || {};
      const published = date(snippet.publishedAt);
      if (!top?.id || !published) continue;
      comments.push({
        id: String(top.id), videoId: String(thread.snippet?.videoId || snippet.videoId || ""), authorName: String(snippet.authorDisplayName || "Someone").slice(0, 200),
        authorChannelId: snippet.authorChannelId?.value ? String(snippet.authorChannelId.value) : null, authorAvatarUrl: snippet.authorProfileImageUrl || null,
        text: String(snippet.textOriginal || snippet.textDisplay || "").slice(0, 10_000), likeCount: count(snippet.likeCount), replyCount: count(thread.snippet?.totalReplyCount), publishedAt: published,
      });
    }
    pageToken = String(body.nextPageToken || "");
    if (!pageToken) break;
  }
  return comments;
}

export async function videoDetails(fetcher: Fetcher, accessToken: string, ids: string[]) {
  const videos: VideoInfo[] = [];
  for (let start = 0; start < ids.length; start += 50) {
    const params = new URLSearchParams({ part: "snippet,statistics,contentDetails,status", id: ids.slice(start, start + 50).join(","), maxResults: "50" });
    const body = await googleJson(fetcher, `https://www.googleapis.com/youtube/v3/videos?${params}`, bearer(accessToken));
    for (const item of body.items || []) if (item?.id) videos.push(parseVideo(item));
  }
  return videos;
}

/** Current view, like and comment counts. One quota unit per 50 videos. */
export async function videoCounts(fetcher: Fetcher, accessToken: string, ids: string[]) {
  const rows: Array<{ videoId: string; views: number; likes: number; comments: number }> = [];
  for (let start = 0; start < ids.length; start += 50) {
    const params = new URLSearchParams({ part: "statistics", id: ids.slice(start, start + 50).join(","), maxResults: "50" });
    const body = await googleJson(fetcher, `https://www.googleapis.com/youtube/v3/videos?${params}`, bearer(accessToken));
    for (const item of body.items || []) rows.push({ videoId: String(item.id), views: count(item.statistics?.viewCount), likes: count(item.statistics?.likeCount), comments: count(item.statistics?.commentCount) });
  }
  return rows;
}

/** Views per day split by where they came from. */
export async function trafficByDay(fetcher: Fetcher, accessToken: string, startDate: string, endDate: string) {
  const body = await analytics(fetcher, accessToken, { startDate, endDate, dimensions: "day,insightTrafficSourceType", sort: "day", metrics: "views" });
  return reportRows(body).map((row) => ({ day: String(row.day), source: String(row.insightTrafficSourceType), views: count(row.views) }));
}

/** Analytics report rows keyed by their column names. */
export function reportRows(body: any): Array<Record<string, string | number>> {
  const headers: string[] = (body?.columnHeaders || []).map((header: any) => String(header.name));
  return (body?.rows || []).map((row: unknown[]) => Object.fromEntries(headers.map((name, index) => [name, row[index] as string | number])));
}

export type DailyRow = { day: string; views: number; watchMinutes: number; avgViewSeconds: number; subscribersGained: number; subscribersLost: number; likes: number; comments: number; shares: number };

export async function channelDailyReport(fetcher: Fetcher, accessToken: string, startDate: string, endDate: string): Promise<DailyRow[]> {
  const params = new URLSearchParams({ ids: "channel==MINE", startDate, endDate, dimensions: "day", sort: "day",
    metrics: "views,estimatedMinutesWatched,averageViewDuration,subscribersGained,subscribersLost,likes,comments,shares" });
  const body = await googleJson(fetcher, `https://youtubeanalytics.googleapis.com/v2/reports?${params}`, bearer(accessToken));
  return reportRows(body).map((row) => ({
    day: String(row.day), views: count(row.views), watchMinutes: Math.round(count(row.estimatedMinutesWatched)), avgViewSeconds: Math.round(count(row.averageViewDuration)),
    subscribersGained: count(row.subscribersGained), subscribersLost: count(row.subscribersLost), likes: count(row.likes), comments: count(row.comments), shares: count(row.shares),
  }));
}

export type VideoPeriodRow = { videoId: string; views: number; watchMinutes: number; avgViewSeconds: number; avgViewPercent: number; subscribersGained: number };

export async function videoPeriodReport(fetcher: Fetcher, accessToken: string, startDate: string, endDate: string): Promise<VideoPeriodRow[]> {
  const params = new URLSearchParams({ ids: "channel==MINE", startDate, endDate, dimensions: "video", sort: "-views", maxResults: "200",
    metrics: "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained" });
  const body = await googleJson(fetcher, `https://youtubeanalytics.googleapis.com/v2/reports?${params}`, bearer(accessToken));
  return reportRows(body).map((row) => ({
    videoId: String(row.video), views: count(row.views), watchMinutes: Math.round(count(row.estimatedMinutesWatched)),
    avgViewSeconds: Math.round(count(row.averageViewDuration)), avgViewPercent: Math.round(count(row.averageViewPercentage) * 10) / 10, subscribersGained: count(row.subscribersGained),
  }));
}

const analytics = (fetcher: Fetcher, accessToken: string, params: Record<string, string>) =>
  googleJson(fetcher, `https://youtubeanalytics.googleapis.com/v2/reports?${new URLSearchParams({ ids: "channel==MINE", ...params })}`, bearer(accessToken));

export type VideoReachRow = { videoId: string; impressions: number; ctr: number };

/** Thumbnail impressions and click-through rate (percent) per video. */
export async function videoReachReport(fetcher: Fetcher, accessToken: string, startDate: string, endDate: string): Promise<VideoReachRow[]> {
  const body = await analytics(fetcher, accessToken, { startDate, endDate, dimensions: "video", sort: "-videoThumbnailImpressions", maxResults: "200",
    metrics: "videoThumbnailImpressions,videoThumbnailImpressionsClickRate" });
  return reportRows(body).map((row) => ({ videoId: String(row.video), impressions: count(row.videoThumbnailImpressions), ctr: Math.round(count(row.videoThumbnailImpressionsClickRate) * 100) / 100 }));
}

/** Views per day for one video over its first days. */
export async function videoDailyViews(fetcher: Fetcher, accessToken: string, videoId: string, startDate: string, endDate: string) {
  const body = await analytics(fetcher, accessToken, { startDate, endDate, dimensions: "day", sort: "day", metrics: "views", filters: `video==${videoId}` });
  return reportRows(body).map((row) => ({ day: String(row.day), views: count(row.views) }));
}

/** Share of viewers still watching at each point of the video (0 to 1 of its length). */
export async function videoRetention(fetcher: Fetcher, accessToken: string, videoId: string, startDate: string, endDate: string) {
  const body = await analytics(fetcher, accessToken, { startDate, endDate, dimensions: "elapsedVideoTimeRatio", metrics: "audienceWatchRatio,relativeRetentionPerformance", filters: `video==${videoId}` });
  return reportRows(body).map((row) => ({ at: count(row.elapsedVideoTimeRatio), watching: Math.round(count(row.audienceWatchRatio) * 1000) / 1000, relative: Math.round(count(row.relativeRetentionPerformance) * 1000) / 1000 }));
}

/** Where views came from (browse, suggested, search, external…), optionally for one video. */
export async function trafficSources(fetcher: Fetcher, accessToken: string, startDate: string, endDate: string, videoId?: string) {
  const body = await analytics(fetcher, accessToken, { startDate, endDate, dimensions: "insightTrafficSourceType", sort: "-views", metrics: "views,estimatedMinutesWatched", ...(videoId ? { filters: `video==${videoId}` } : {}) });
  return reportRows(body).map((row) => ({ source: String(row.insightTrafficSourceType), views: count(row.views), watchMinutes: Math.round(count(row.estimatedMinutesWatched)) }));
}

/** The YouTube searches that led to views, optionally for one video. */
export async function searchTerms(fetcher: Fetcher, accessToken: string, startDate: string, endDate: string, videoId?: string) {
  const body = await analytics(fetcher, accessToken, { startDate, endDate, dimensions: "insightTrafficSourceDetail", sort: "-views", maxResults: "25", metrics: "views",
    filters: `insightTrafficSourceType==YT_SEARCH${videoId ? `;video==${videoId}` : ""}` });
  return reportRows(body).map((row) => ({ term: String(row.insightTrafficSourceDetail), views: count(row.views) }));
}

export type ReportRow = Record<string, string | number>;

/**
 * Any Analytics report: dimensions come back as strings under their own
 * names, metrics as numbers rounded to two places.
 */
export async function report(fetcher: Fetcher, accessToken: string, query: { startDate: string; endDate: string; metrics: string[]; dimensions?: string; sort?: string; max?: number; filters?: string }): Promise<ReportRow[]> {
  const body = await analytics(fetcher, accessToken, {
    startDate: query.startDate, endDate: query.endDate, metrics: query.metrics.join(","),
    ...(query.dimensions ? { dimensions: query.dimensions } : {}), ...(query.sort ? { sort: query.sort } : {}),
    ...(query.max ? { maxResults: String(query.max) } : {}), ...(query.filters ? { filters: query.filters } : {}),
  });
  const dimensions = query.dimensions ? query.dimensions.split(",") : [];
  return reportRows(body).map((row) => {
    const out: ReportRow = {};
    for (const name of dimensions) out[name] = String(row[name]);
    for (const name of query.metrics) out[name] = Math.round(count(row[name]) * 100) / 100;
    return out;
  });
}

/** The middle value; how a typical video did. */
export function median(values: number[]) {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (!sorted.length) return 0;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function isoDay(date: Date) { return date.toISOString().slice(0, 10); }

/** Totals for a window of days, and the same-length window before it for comparison. */
export function periodTotals(rows: DailyRow[], endDay: string, days: number) {
  const end = new Date(`${endDay}T00:00:00Z`).getTime();
  const inWindow = (day: string, offset: number) => {
    const time = new Date(`${day}T00:00:00Z`).getTime();
    return time <= end - offset * 86_400_000 && time > end - (offset + days) * 86_400_000;
  };
  const sum = (offset: number) => {
    const picked = rows.filter((row) => inWindow(row.day, offset));
    const views = picked.reduce((total, row) => total + row.views, 0);
    const watchMinutes = picked.reduce((total, row) => total + row.watchMinutes, 0);
    return {
      views, watchHours: Math.round(watchMinutes / 6) / 10,
      subscribers: picked.reduce((total, row) => total + row.subscribersGained - row.subscribersLost, 0),
      avgViewSeconds: views ? Math.round(picked.reduce((total, row) => total + row.avgViewSeconds * row.views, 0) / views) : 0,
      likes: picked.reduce((total, row) => total + row.likes, 0),
    };
  };
  return { current: sum(0), previous: sum(days) };
}
