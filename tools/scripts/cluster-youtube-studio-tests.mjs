// YouTube editing, uploads, near-live views and the video timeline, against a
// stand-in for Google. No network.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const { tsImport } = await import("tsx/esm/api");
const load = (file) => tsImport(`../../apps/server/src/${file}`, import.meta.url);
const write = await load("domains/youtube/youtube-write.ts");
const live = await load("domains/youtube/youtube-live.ts");
const upload = await load("domains/youtube/youtube-upload.ts");
const sync = await load("domains/youtube/youtube-sync.ts");
const plans = await load("domains/youtube/channel-plan-routes.ts");
const { encryptSecuritySecret } = await load("core/setting-crypto.ts");
const { secureOutboundFetch } = await load("core/outbound-http.ts");
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });
let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

const video = { id: "vid123", snippet: { title: "Old", description: "Words", tags: ["a", "b"], categoryId: "20", defaultLanguage: "en" }, status: { privacyStatus: "private", publishAt: "2027-01-02T15:00:00Z", license: "youtube", embeddable: false, publicStatsViewable: true, selfDeclaredMadeForKids: false } };

await check("changing the title keeps every other detail, and leaves the status alone", () => {
  const { parts, body } = write.videoUpdate(video, { title: "New" });
  assert.deepEqual(parts, ["snippet"]);
  assert.deepEqual(body.snippet, { title: "New", description: "Words", tags: ["a", "b"], categoryId: "20", defaultLanguage: "en" });
  assert.equal(body.status, undefined);
});
await check("changing a setting keeps the schedule; going public drops it", () => {
  const kept = write.videoUpdate(video, { embeddable: true }).body.status;
  assert.equal(kept.publishAt, "2027-01-02T15:00:00Z"); assert.equal(kept.privacyStatus, "private"); assert.equal(kept.selfDeclaredMadeForKids, false);
  const open = write.videoUpdate(video, { privacyStatus: "public" }).body.status;
  assert.equal(open.privacyStatus, "public"); assert.equal("publishAt" in open, false);
  assert.equal("publishAt" in write.videoUpdate(video, { publishAt: null }).body.status, false);
});
await check("only a private video can be scheduled", () => {
  assert.equal(write.videoUpdate(video, { publishAt: "2027-02-01T10:00:00Z" }).body.status.privacyStatus, "private");
  assert.throws(() => write.videoUpdate({ ...video, status: { ...video.status, privacyStatus: "public" } }, { publishAt: "2027-02-01T10:00:00Z" }), /never been public/);
});
await check("an empty tag list clears the tags", () => assert.deepEqual(write.videoUpdate(video, { tags: [] }).body.snippet.tags, []));
await check("empty answers from Google (204) and known lengths work through the outbound client", async () => {
  let length, chunked;
  const server = http.createServer((request, response) => { length = request.headers["content-length"]; chunked = request.headers["transfer-encoding"]; request.resume(); response.statusCode = 204; response.end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const response = await secureOutboundFetch(`http://127.0.0.1:${server.address().port}/x`, { method: "PUT", body: Buffer.alloc(300) }, 5000, { allowPrivateNetwork: true, allowHttpPrivateNetwork: true });
  server.close();
  assert.equal(response.status, 204); assert.equal(length, "300"); assert.equal(chunked, undefined);
});
await check("blocking someone only goes with hiding their comment", async () => {
  const asked = [];
  const google = async (url) => { asked.push(new URL(url).searchParams); return new Response(null, { status: 204 }); };
  await write.moderateComment(google, "t", "c1", "rejected", true); await write.moderateComment(google, "t", "c1", "published", true);
  assert.equal(asked[0].get("banAuthor"), "true"); assert.equal(asked[1].get("banAuthor"), null);
});

/* ---- Uploads */
const dir = mkdtempSync(path.join(tmpdir(), "cluster-yt-"));
const file = path.join(dir, "video.mp4");
const content = Buffer.from(Array.from({ length: 2500 }, (_, index) => index % 251));
writeFileSync(file, content);
const settings = new Map();
await sync.writeYouTubeConfig({ appSetting: { findUnique: async ({ where }) => settings.get(where.key) || null, upsert: async ({ where, create }) => settings.set(where.key, create) } }, { clientId: "cid", clientSecret: "secret", redirectUri: "https://x/api/youtube/oauth/callback" });
function studio(row = {}) {
  const state = { row: { id: "u1", channelId: "c1", libraryItemId: "l1", projectId: "p1", title: "Raft", detailsJson: JSON.stringify({ description: "D", tags: [], privacyStatus: "private", notifySubscribers: false }), status: "queued", createdById: "alex", encryptedSession: null, ...row,
    channel: { id: "c1", channelId: "UC1", encryptedRefreshToken: encryptSecuritySecret(sync.channelTokenPurpose("UC1"), "rt") } }, saved: [], notes: [] };
  const prisma = {
    appSetting: { findUnique: async ({ where }) => settings.get(where.key) || null },
    youTubeUpload: { findUnique: async () => ({ ...state.row }), updateMany: async ({ data }) => { if (state.row.status === "cancelled") return { count: 0 }; Object.assign(state.row, data); return { count: 1 }; } },
    youTubeVideo: { upsert: async ({ create }) => state.saved.push(create) },
    notificationInboxItem: { create: async ({ data }) => state.notes.push(data) },
  };
  return { state, prisma };
}
function google({ dropAt, refuse, expireFirst } = {}) {
  const got = { bytes: Buffer.alloc(0), starts: 0, pieces: 0, body: null, params: null };
  const fetcher = async (target, init = {}) => {
    const url = new URL(target);
    if (url.pathname === "/token") return json(200, { access_token: "at", expires_in: 3599 });
    if (url.pathname === "/upload/youtube/v3/videos" && init.method === "POST") {
      if (refuse) return json(400, { error: { code: 400, message: "The title is invalid.", errors: [{ reason: "invalidTitle" }] } });
      got.starts += 1; got.body = JSON.parse(init.body); got.params = url.searchParams; got.bytes = Buffer.alloc(0);
      return new Response("", { status: 200, headers: { Location: `https://www.googleapis.com/upload/youtube/v3/videos?upload_id=s${got.starts}` } });
    }
    if (init.method === "PUT") {
      if (expireFirst && got.starts === 0) return new Response("", { status: 404 });
      const range = new Headers(init.headers).get("Content-Range");
      const held = () => new Response("", { status: 308, headers: got.bytes.length ? { Range: `bytes=0-${got.bytes.length - 1}` } : {} });
      if (range.startsWith("bytes */")) return got.bytes.length === content.length ? json(200, { id: "newVideo1" }) : held();
      got.pieces += 1;
      if (got.pieces === dropAt) throw new Error("socket hang up");
      assert.equal(Number(range.split(" ")[1].split("-")[0]), got.bytes.length, "each piece starts where YouTube left off");
      got.bytes = Buffer.concat([got.bytes, init.body]);
      return got.bytes.length === content.length ? json(200, { id: "newVideo1" }) : held();
    }
    if (url.pathname === "/youtube/v3/videos") return json(200, { items: [{ id: "newVideo1", snippet: { title: "Raft" }, status: { privacyStatus: "private" }, contentDetails: {}, statistics: {} }] });
    throw new Error(`Unexpected ${target}`);
  };
  return { fetcher, got };
}
const options = (fetcher, extra = {}) => ({ fetcher, pieceBytes: 1000, retryDelayMs: 0, resolveFile: async () => ({ path: file, mimeType: "video/mp4" }), ...extra });

await check("a video goes up whole, private, and joins its project", async () => {
  const { state, prisma } = studio(), { fetcher, got } = google();
  assert.deepEqual(await upload.runYouTubeUpload(prisma, "u1", options(fetcher)), { videoId: "newVideo1" });
  assert.ok(got.bytes.equals(content)); assert.equal(got.pieces, 3);
  assert.equal(got.body.status.privacyStatus, "private"); assert.equal(got.params.get("notifySubscribers"), "false"); assert.equal(got.body.id, undefined);
  assert.equal(state.row.status, "done"); assert.equal(state.row.encryptedSession, null); assert.equal(state.saved[0].projectId, "p1"); assert.equal(state.notes.length, 1);
});
await check("a dropped connection carries on from where YouTube got to", async () => {
  const { state, prisma } = studio(), { fetcher, got } = google({ dropAt: 2 });
  await upload.runYouTubeUpload(prisma, "u1", options(fetcher));
  assert.ok(got.bytes.equals(content)); assert.equal(got.starts, 1); assert.equal(state.row.status, "done");
});
await check("a restart resumes the stored session, and starts over when YouTube dropped it", async () => {
  const session = encryptSecuritySecret("youtube:upload:u1", "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=s0");
  const kept = studio({ status: "uploading", encryptedSession: session }), held = google();
  held.got.bytes = content.subarray(0, 1000);
  await upload.runYouTubeUpload(kept.prisma, "u1", options(held.fetcher));
  assert.equal(held.got.starts, 0); assert.ok(held.got.bytes.equals(content));
  const lost = studio({ status: "uploading", encryptedSession: session }), gone = google({ expireFirst: true });
  await upload.runYouTubeUpload(lost.prisma, "u1", options(gone.fetcher));
  assert.equal(gone.got.starts, 1); assert.ok(gone.got.bytes.equals(content));
});
await check("a refusal stops with YouTube's reason; it isn't retried", async () => {
  const { state, prisma } = studio(), { fetcher } = google({ refuse: true });
  assert.deepEqual(await upload.runYouTubeUpload(prisma, "u1", options(fetcher)), { failed: true });
  assert.equal(state.row.status, "failed"); assert.equal(state.row.error, "The title is invalid."); assert.match(state.notes[0].title, /^Upload failed/);
});
await check("cancelling stops it, and a finished upload never runs twice", async () => {
  const { state, prisma } = studio(), { fetcher, got } = google();
  const find = prisma.youTubeUpload.findUnique; let looks = 0;
  prisma.youTubeUpload.findUnique = async (query) => { looks += 1; if (looks === 3) state.row.status = "cancelled"; return find(query); };
  assert.deepEqual(await upload.runYouTubeUpload(prisma, "u1", options(fetcher)), { cancelled: true });
  assert.ok(got.bytes.length < content.length);
  const done = studio({ status: "done" });
  assert.deepEqual(await upload.runYouTubeUpload(done.prisma, "u1", options(fetcher)), { skipped: true });
});
rmSync(dir, { recursive: true, force: true });

/* ---- Near-live views */
const now = new Date("2026-12-24T12:00:00Z"), HOUR = 3_600_000, DAY = 24 * HOUR;
const ago = (hours) => new Date(now.getTime() - hours * HOUR);
await check("hourly views are the differences, never negative, and a first count isn't a spike", () => {
  const hours = live.hourlyViews([{ videoId: "a", at: ago(60), views: 1000 }, { videoId: "a", at: ago(2.5), views: 1040 }, { videoId: "a", at: ago(1.5), views: 1030 }, { videoId: "a", at: ago(0.5), views: 1050 }, { videoId: "b", at: ago(3), views: 9000 }], now, 48);
  assert.equal(hours.length, 48);
  assert.deepEqual(hours.slice(-3).map((hour) => hour.views), [40, 0, 20]);
  assert.equal(hours.reduce((sum, hour) => sum + hour.views, 0), 60);
});
await check("a video that went up in the window counts from zero", () => {
  const hours = live.hourlyViews([{ videoId: "n", at: ago(4.5), views: 120 }], now, 48, new Map([["n", ago(6)]]));
  assert.equal(hours.reduce((sum, hour) => sum + hour.views, 0), 120);
});
const vid = (videoId, daysOld, extra = {}) => ({ videoId, publishedAt: new Date(now.getTime() - daysOld * DAY), privacyStatus: "public", durationSeconds: 600, views: 1000, views2d: 400, views7d: 700, earlyFinal: true, ...extra });
await check("views at an age come from hourly counts when there are any, and are marked as estimates when not", () => {
  assert.deepEqual(live.viewsAtAge(vid("a", 30), 2 * DAY, [], now), { views: 400, estimated: true });
  assert.deepEqual(live.viewsAtAge(vid("a", 30), 1 * DAY, [], now), { views: 200, estimated: true });
  const samples = [{ videoId: "a", at: new Date(now.getTime() - 29.5 * DAY), views: 300 }, { videoId: "a", at: new Date(now.getTime() - 28.5 * DAY), views: 380 }];
  assert.deepEqual(live.viewsAtAge(vid("a", 30), 1 * DAY, samples, now), { views: 340, estimated: false });
  assert.equal(live.viewsAtAge(vid("a", 1), 2 * DAY, [], now), null);
});
await check("the latest video ranks against earlier ones in its own format at the same age", () => {
  const ranked = live.rankLatest([vid("new", 2, { views: 500, earlyFinal: false }), vid("a", 20), vid("b", 30, { views2d: 900, views7d: 950 }), vid("short", 25, { durationSeconds: 40, views2d: 99999 }), vid("hidden", 1, { privacyStatus: "private" })], [], now);
  assert.equal(ranked.videoId, "new"); assert.equal(ranked.of, 3); assert.equal(ranked.rank, 2);
  assert.equal(live.rankLatest([vid("only", 2)], [], now), null);
});
await check("traffic splits into the five biggest sources and the rest", () => {
  const rows = ["A", "B", "C", "D", "E", "F", "G"].flatMap((source, index) => [{ day: "2026-12-01", source, views: 70 - index * 10 }, { day: "2026-12-03", source, views: 1 }]);
  const split = sync.trafficSeries(rows, "2026-12-01", "2026-12-07");
  assert.deepEqual(split.days, ["2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.deepEqual(split.sources.map((line) => line.source), ["A", "B", "C", "D", "E", "OTHER"]);
  assert.deepEqual(split.sources.at(-1).views, [30, 0, 2]);
  assert.equal(sync.trafficSeries(rows, "2026-01-01", "2026-12-31").unit, "week");
});

/* ---- Timeline */
await check("the timeline ends with the upload's own steps", () => {
  const steps = [{ key: "idea", label: "Idea" }, { key: "edit", label: "Edit" }];
  const early = plans.videoTimeline(steps, { idea: "2026-12-01T00:00:00Z" }, new Date("2026-12-30T12:00:00Z"), [], now.getTime());
  assert.equal(early.current, "edit"); assert.equal(early.steps.at(-1).at, "2026-12-30T12:00:00.000Z");
  const scheduled = plans.videoTimeline(steps, {}, null, [{ publishedAt: null, publishAt: new Date("2026-12-28T12:00:00Z"), privacyStatus: "private" }], now.getTime());
  assert.equal(scheduled.steps.at(-2).label, "Scheduled"); assert.equal(scheduled.steps.at(-1).done, false);
  const out = plans.videoTimeline(steps, {}, null, [{ publishedAt: ago(5), privacyStatus: "public" }], now.getTime());
  assert.equal(out.current, null); assert.ok(out.steps.every((step) => step.done));
});

/* ---- Wiring */
await check("every change on YouTube needs Channels manage and a grant that allows it", () => {
  const routes = read("apps/server/src/domains/youtube/youtube-studio-routes.ts");
  const changes = [...routes.matchAll(/app\.(post|put|patch|delete)\("([^"]+)"[\s\S]{0,140}?tool\(request, reply, "(\w+)"\)/g)];
  assert.equal(changes.length, 10);
  for (const [, , route, level] of changes) assert.equal(level, "manage", route);
  assert.match(read("apps/server/src/domains/youtube/youtube-caller.ts"), /if \(writes && !channel\.canWrite\)/);
  assert.match(read("apps/server/src/domains/youtube/youtube-routes.ts"), /canWrite: grant\.canWrite/);
  assert.match(read("apps/server/src/app/cluster-server.ts"), /action: "manage", resource: \{ kind: "tool", tool: "youtube" \}/);
});
await check("the privacy policy says Cluster can make changes", () => assert.doesNotMatch(read("apps/server/src/domains/legal/public-legal-routes.ts"), /read-only access/));
await check("the migration matches the schema", () => {
  const sql = read("apps/server/prisma/migrations/20261224180000_channel_studio/migration.sql"), schema = read("apps/server/prisma/schema.prisma");
  for (const model of ["YouTubeViewSample", "YouTubeUpload"]) { assert.match(sql, new RegExp(`CREATE TABLE "${model}"`)); assert.match(schema, new RegExp(`model ${model} \\{`)); }
  assert.match(sql, /"canWrite" BOOLEAN NOT NULL DEFAULT false/);
});
console.log(`\n${passed} YouTube studio checks passed`);
