// YouTube connection: OAuth URL, API parsing, Google error mapping and period totals,
// against a stand-in for Google. No network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  authorizeUrl, channelDailyReport, exchangeCode, myChannel, parseIsoDuration, periodTotals, refreshAccessToken,
  googleProjectNumber, uploadedVideoIds, videoDetails, videoPeriodReport, YOUTUBE_SCOPES, YOUTUBE_WRITE_SCOPE, YouTubeApiError, YouTubeReauthError, YouTubeScopeError,
} from "../../apps/server/src/domains/youtube/youtube-api.ts";

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Consent URL asks to read, to edit (the one write scope), and for an offline grant.
const url = new URL(authorizeUrl({ clientId: "abc.apps.googleusercontent.com", redirectUri: "https://studio.example/api/youtube/oauth/callback", state: "s".repeat(32) }));
assert.equal(url.hostname, "accounts.google.com");
assert.equal(url.searchParams.get("access_type"), "offline");
assert.equal(url.searchParams.get("prompt"), "consent");
assert.deepEqual(url.searchParams.get("scope").split(" "), YOUTUBE_SCOPES);
assert.deepEqual(YOUTUBE_SCOPES.filter((scope) => !scope.endsWith(".readonly")), [YOUTUBE_WRITE_SCOPE], "one write scope, nothing broader");

assert.equal(parseIsoDuration("PT1H2M3S"), 3723);
assert.equal(parseIsoDuration("PT45S"), 45);
assert.equal(parseIsoDuration("P1DT1M"), 86460);
assert.equal(parseIsoDuration("bogus"), null);

// Token exchange needs a refresh token; a revoked grant means reconnect.
const calls = [];
const google = async (target, init) => {
  calls.push({ target, init });
  const { pathname, searchParams, hostname } = new URL(target);
  if (hostname === "oauth2.googleapis.com" && pathname === "/token") {
    const body = new URLSearchParams(init.body);
    if (body.get("grant_type") === "authorization_code") return json(200, { access_token: "at", refresh_token: "rt", expires_in: 3599 });
    if (body.get("refresh_token") === "revoked") return json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." });
    return json(200, { access_token: "at2", expires_in: 3599 });
  }
  if (pathname === "/youtube/v3/channels") return json(200, { items: [{ id: "UC123", snippet: { title: "Azure Studios", customUrl: "@azurestudios", thumbnails: { default: { url: "https://yt3/x.jpg" } } }, statistics: { subscriberCount: "1200", videoCount: "3", viewCount: "45000" }, contentDetails: { relatedPlaylists: { uploads: "UU123" } } }] });
  if (pathname === "/youtube/v3/playlistItems") return searchParams.get("pageToken")
    ? json(200, { items: [{ contentDetails: { videoId: "vid3" } }] })
    : json(200, { items: [{ contentDetails: { videoId: "vid1" } }, { contentDetails: { videoId: "vid2" } }], nextPageToken: "p2" });
  if (pathname === "/youtube/v3/videos") return json(200, { items: searchParams.get("id").split(",").map((id, index) => ({ id, snippet: { title: `Video ${id}`, publishedAt: `2026-11-0${index + 1}T10:00:00Z`, thumbnails: { medium: { url: `https://i.ytimg.com/${id}.jpg` } } }, contentDetails: { duration: "PT10M5S" }, status: { privacyStatus: "public" }, statistics: { viewCount: "100", likeCount: "9", commentCount: "2" } })) });
  if (pathname === "/v2/reports" && searchParams.get("dimensions") === "day") return json(200, { columnHeaders: ["day", "views", "estimatedMinutesWatched", "averageViewDuration", "subscribersGained", "subscribersLost", "likes", "comments", "shares"].map((name) => ({ name })), rows: [["2026-12-01", 50, 120.4, 180, 3, 1, 4, 1, 0], ["2026-12-02", 70, 200, 170, 5, 0, 6, 2, 1]] });
  if (pathname === "/v2/reports" && searchParams.get("dimensions") === "video") return json(200, { columnHeaders: ["video", "views", "estimatedMinutesWatched", "averageViewDuration", "averageViewPercentage", "subscribersGained"].map((name) => ({ name })), rows: [["vid2", 90, 300, 200, 41.27, 4]] });
  if (pathname === "/v2/reports") return json(403, { error: { code: 403, message: "YouTube Analytics API has not been used", errors: [{ reason: "accessNotConfigured" }] } });
  return json(404, {});
};

const grant = await exchangeCode(google, { clientId: "c", clientSecret: "s", redirectUri: "r", code: "code" });
assert.equal(grant.refreshToken, "rt");
// Leaving the edit box unticked still connects, read-only.
const readOnly = await exchangeCode(async () => json(200, { access_token: "a", refresh_token: "r", scope: YOUTUBE_SCOPES.filter((scope) => scope !== YOUTUBE_WRITE_SCOPE).join(" ") }), { clientId: "c", clientSecret: "s", redirectUri: "r", code: "k" });
assert.equal(readOnly.canWrite, false); assert.equal(grant.canWrite, true);
await assert.rejects(refreshAccessToken(google, { clientId: "c", clientSecret: "s", refreshToken: "revoked" }), YouTubeReauthError);
assert.equal((await refreshAccessToken(google, { clientId: "c", clientSecret: "s", refreshToken: "ok" })).accessToken, "at2");

const channel = await myChannel(google, "at");
assert.deepEqual([channel.channelId, channel.handle, channel.subscriberCount, channel.uploadsPlaylistId], ["UC123", "@azurestudios", 1200, "UU123"]);
assert.ok(calls.at(-1).init.headers.Authorization === "Bearer at");
assert.deepEqual(await uploadedVideoIds(google, "at", "UU123"), ["vid1", "vid2", "vid3"]);
const videos = await videoDetails(google, "at", ["vid1", "vid2"]);
assert.equal(videos[1].durationSeconds, 605);
assert.equal(videos[0].views, 100);
const days = await channelDailyReport(google, "at", "2026-11-01", "2026-12-02");
assert.deepEqual(days[0], { day: "2026-12-01", views: 50, watchMinutes: 120, avgViewSeconds: 180, subscribersGained: 3, subscribersLost: 1, likes: 4, comments: 1, shares: 0 });
assert.equal((await videoPeriodReport(google, "at", "a", "b"))[0].avgViewPercent, 41.3);

// A Google Cloud project without the Analytics API turned on gets a plain instruction.
const off = async () => json(403, { error: { code: 403, message: "raw", errors: [{ reason: "accessNotConfigured" }] } });
await assert.rejects(channelDailyReport(off, "at", "a", "b"), (error) => error instanceof YouTubeApiError && /^YouTube Analytics API is off in the Google Cloud project Cluster signs in with\. Turn it on \(https:\/\/console\.cloud\.google\.com\/apis\/library\/youtubeanalytics\.googleapis\.com\), wait a few minutes, then Refresh\.$/.test(error.message));
// Google's refusal names the project it checked: Cluster says which project and links straight to the switch.
const disabled = async () => json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "YouTube Analytics API has not been used in project 123456789012 before or it is disabled.",
  errors: [{ reason: "accessNotConfigured" }], details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "SERVICE_DISABLED", metadata: { service: "youtubeanalytics.googleapis.com", consumer: "projects/123456789012" } }] } });
await assert.rejects(channelDailyReport(disabled, "at", "a", "b"), (error) => error instanceof YouTubeApiError
  && error.message.includes("YouTube Analytics API is off in Google Cloud project 123456789012")
  && error.message.includes("Turn it on (https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com?project=123456789012)"));
const dataOff = async () => json(403, { error: { code: 403, message: "YouTube Data API v3 has not been used in project 42424242 before or it is disabled.", errors: [{ reason: "accessNotConfigured" }] } });
await assert.rejects(myChannel(dataOff, "at"), (error) => error.message.startsWith("YouTube Data API v3 is off in Google Cloud project 42424242."));
// Permissions left unticked on Google's screen: reconnect, not "turn the API on".
const unticked = async () => json(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "Request had insufficient authentication scopes.", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] } });
await assert.rejects(channelDailyReport(unticked, "at", "a", "b"), (error) => error instanceof YouTubeScopeError && /Reconnect and leave every box ticked/.test(error.message));
await assert.rejects(exchangeCode(async () => json(200, { access_token: "a", refresh_token: "r", expires_in: 3600, scope: "https://www.googleapis.com/auth/youtube.readonly" }), { clientId: "c", clientSecret: "s", redirectUri: "https://x/api/youtube/oauth/callback", code: "k" }),
  (error) => error instanceof YouTubeApiError && error.message === "Google didn't give Cluster access to your channel's analytics. Connect again and leave every box ticked.");
assert.equal(googleProjectNumber("123456789012-abc.apps.googleusercontent.com"), "123456789012");
assert.equal(googleProjectNumber("not-a-client"), null);
await assert.rejects(myChannel(async () => json(401, { error: { code: 401 } }), "at"), YouTubeReauthError);

// Totals compare the window with the same-length window before it.
const rows = Array.from({ length: 56 }, (_, index) => {
  const day = new Date(Date.UTC(2026, 10, 1 + index)).toISOString().slice(0, 10);
  return { day, views: index < 28 ? 10 : 20, watchMinutes: 60, avgViewSeconds: 100, subscribersGained: 2, subscribersLost: 1, likes: 0, comments: 0, shares: 0 };
});
const totals = periodTotals(rows, rows.at(-1).day, 28);
assert.equal(totals.current.views, 560);
assert.equal(totals.previous.views, 280);
assert.equal(totals.current.subscribers, 28);
assert.equal(totals.current.watchHours, 28);
assert.equal(totals.current.avgViewSeconds, 100);

// Wiring: encrypted grants, outbound hosts pinned, tool permission gates.
const routes = readFileSync(new URL("../../apps/server/src/domains/youtube/youtube-routes.ts", import.meta.url), "utf8");
const sync = readFileSync(new URL("../../apps/server/src/domains/youtube/youtube-sync.ts", import.meta.url), "utf8");
assert.match(routes, /encryptSecuritySecret\(channelTokenPurpose/);
assert.match(sync, /allowedHosts: YOUTUBE_OUTBOUND_HOSTS/);
assert.match(sync, /_internal\.youtube\.oauthClient/);
for (const [path, level] of [["/api/youtube/config", "manage"], ["/api/youtube/connect", "manage"], ["/api/youtube/channels/:id/sync", "manage"], ["/api/youtube/videos/:videoId", "edit"]]) {
  const at = routes.indexOf(`"${path}"`);
  assert.ok(at > 0 && routes.slice(at, at + 200).includes(`"${level}"`), `${path} requires ${level}`);
}
assert.match(readFileSync(new URL("../../apps/server/src/domains/auth/security-secret-rewrap.ts", import.meta.url), "utf8"), /rewrapYouTubeSecrets/);
// Losing access notifies once (on the change into "reauth"); reconnecting clears it.
assert.match(sync, /updateMany\(\{ where: \{ id: channel\.id, status: \{ not: "reauth" \} \}[\s\S]*?if \(changed\.count\) await notifyReconnectNeeded/);
assert.match(sync, /role: \{ in: \["owner", "admin"\] \}[\s\S]*?channel\.connectedById/);
assert.match(routes, /clearReconnectNotices\(prisma, channel\.id\)/);
assert.match(routes, /#channels`/);
// Disconnecting the studio's channel is an admin action: in Admin, and enforced by the server.
{
  const routes = readFileSync(new URL("../../apps/server/src/domains/youtube/youtube-routes.ts", import.meta.url), "utf8");
  const remove = routes.slice(routes.indexOf('app.delete("/api/youtube/channels/:id"'), routes.indexOf("app.delete(\"/api/youtube/channels/:id\"") + 600);
  assert.match(remove, /if \(!user\.isAdmin\) return reply\.code\(403\)/);
  const page = readFileSync(new URL("../../packages/renderer/src/features/youtube/YouTubeWorkspacePage.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /Disconnect/);
  const admin = readFileSync(new URL("../../packages/renderer/src/features/youtube/YouTubeConnectionAdmin.tsx", import.meta.url), "utf8");
  assert.match(admin, /overview\.canDisconnect \? <ClusterButton[^>]*onClick=\{\(\) => void disconnect\(channel\)\}>Disconnect<\/ClusterButton>/);
  assert.match(readFileSync(new URL("../../packages/renderer/src/features/admin/AdminToolControls.tsx", import.meta.url), "utf8"), /\{tool === "youtube" && <YouTubeConnectionAdmin \/>\}/);
}

console.log("YouTube connection tests: PASS");
