// Channels insights: reach, early views, outlier scores, retention, traffic
// sources and search terms, against a stand-in for Google. No network.
import assert from "node:assert/strict";

const { tsImport } = await import("tsx/esm/api");
const api = await tsImport("../../apps/server/src/domains/youtube/youtube-api.ts", import.meta.url);
const sync = await tsImport("../../apps/server/src/domains/youtube/youtube-sync.ts", import.meta.url);
const routes = await tsImport("../../apps/server/src/domains/youtube/youtube-routes.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const table = (names, rows) => ({ columnHeaders: names.map((name) => ({ name })), rows });

const queries = [];
const google = async (target) => {
  const { pathname, searchParams } = new URL(target);
  queries.push(Object.fromEntries(searchParams));
  if (pathname === "/token") return json(200, { access_token: "at", expires_in: 3599 });
  const dimensions = searchParams.get("dimensions"), filters = searchParams.get("filters") || "";
  if (dimensions === "video") return json(200, table(["video", "videoThumbnailImpressions", "videoThumbnailImpressionsClickRate"], [["v1", 12000, 5.437]]));
  if (dimensions === "day") return json(200, table(["day", "views"], [["2026-11-01", 400], ["2026-11-02", 300], ["2026-11-03", 100], ["2026-11-07", 50]]));
  if (dimensions === "elapsedVideoTimeRatio") return json(200, table(["elapsedVideoTimeRatio", "audienceWatchRatio", "relativeRetentionPerformance"], [[0.01, 1.02, 0.6], [0.5, 0.41, 0.55]]));
  if (dimensions === "insightTrafficSourceType") return json(200, table(["insightTrafficSourceType", "views", "estimatedMinutesWatched"], [["RELATED_VIDEO", 900, 3000.4], ["YT_SEARCH", 300, 800]]));
  if (dimensions === "insightTrafficSourceDetail" && filters.startsWith("insightTrafficSourceType==YT_SEARCH")) return json(200, table(["insightTrafficSourceDetail", "views"], [["unreal water shader", 120]]));
  return json(400, { error: { code: 400, message: "The query is not supported." } });
};

const reach = await api.videoReachReport(google, "at", "a", "b");
check("impressions and click-through rate per video", reach[0].videoId === "v1" && reach[0].impressions === 12000 && reach[0].ctr === 5.44);
check("retention points read as shares of viewers", (await api.videoRetention(google, "at", "v1", "a", "b"))[1].watching === 0.41);
check("traffic sources per video filter on the video", (await api.trafficSources(google, "at", "a", "b", "v1"))[0].source === "RELATED_VIDEO" && queries.at(-1).filters === "video==v1");
check("search terms come from YouTube search traffic", (await api.searchTerms(google, "at", "a", "b", "v1"))[0].term === "unreal water shader" && queries.at(-1).filters === "insightTrafficSourceType==YT_SEARCH;video==v1");
check("median of an even and odd list", api.median([4, 1, 3]) === 3 && api.median([4, 1, 3, 2]) === 2.5 && api.median([]) === 0);

// Early views: first two days and first week, settled ten days after publishing.
const updates = [];
const prisma = { youTubeVideo: {
  findMany: async ({ take }) => { check("early views are bounded per sync", take === 25); return [{ videoId: "old", publishedAt: new Date("2026-11-01T10:00:00Z") }, { videoId: "new", publishedAt: new Date("2026-12-08T10:00:00Z") }]; },
  update: async ({ where, data }) => updates.push({ id: where.videoId, ...data }),
} };
await sync.syncEarlyViews(prisma, "c1", google, "at", new Date("2026-12-12T12:00:00Z"));
const old = updates.find((row) => row.id === "old"), fresh = updates.find((row) => row.id === "new");
check("first 48 hours are the first two days", old.views2d === 700);
check("the first week sums seven days", old.views7d === 850);
check("an old video's week is settled; a new one is looked at again", old.earlyFinal === true && fresh.earlyFinal === false);

// Outliers: first week against the median of earlier settled videos.
const day = (n) => new Date(Date.UTC(2026, 9, n)).toISOString();
const scored = routes.withOutliers([
  { videoId: "a", publishedAt: day(1), views7d: 100, earlyFinal: true }, { videoId: "b", publishedAt: day(2), views7d: 200, earlyFinal: true },
  { videoId: "c", publishedAt: day(3), views7d: 300, earlyFinal: true }, { videoId: "d", publishedAt: day(4), views7d: 800, earlyFinal: true },
  { videoId: "e", publishedAt: day(5), views7d: null, earlyFinal: false },
]);
check("a video with 4× the usual first week scores 4", scored.find((video) => video.videoId === "d").outlier === 4);
check("no score without three earlier videos or early views", scored.find((video) => video.videoId === "b").outlier === null && scored.find((video) => video.videoId === "e").outlier === null);

// Video insights are cached for 12 hours.
let writes = 0;
const cachedPrisma = { youTubeVideo: {
  findUnique: async () => ({ videoId: "v1", publishedAt: new Date("2026-11-01"), insightsJson: JSON.stringify({ retention: [], traffic: [{ source: "X", views: 1 }], search: [] }), insightsAt: new Date("2026-12-12T06:00:00Z"), channel: {} }),
  update: async () => { writes += 1; },
} };
const before = queries.length;
const cached = await sync.videoInsights(cachedPrisma, "v1", { fetcher: google, now: new Date("2026-12-12T12:00:00Z") });
check("fresh insights come from the cache without asking Google", cached.traffic[0].source === "X" && queries.length === before && writes === 0);

console.log(`\n${passed} Channels insights checks passed`);
