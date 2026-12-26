// The metrics around the app: trends for work, hours and tickets, server speed
// history, and the Home widgets drawn from them.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const load = (file) => tsImport(`../../${file}`, import.meta.url);
const trends = await load("apps/server/src/core/trend-series.ts");
const work = await load("apps/server/src/domains/trends/work-trend-routes.ts");
const { createPerformanceHistory } = await load("apps/server/src/core/performance-history.ts");
const shared = await load("packages/shared/src/cluster-manifest.ts");
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

const now = new Date("2026-12-24T03:30:00Z");
const at = (value) => new Date(value);

await check("a day is the viewer's day, not the server's", () => {
  assert.equal(trends.dayIn(now, "UTC"), "2026-12-24");
  assert.equal(trends.dayIn(now, "America/New_York"), "2026-12-23");
  assert.equal(trends.trendWindow(7, "America/New_York", now).last, "2026-12-23");
  assert.equal(trends.trendWindow(7, "Asia/Tokyo", now).buckets.length, 7);
});
await check("days group into weeks from Monday, then months", () => {
  assert.deepEqual([7, 28, 90, 365].map(trends.trendUnit), ["day", "day", "week", "month"]);
  assert.equal(trends.bucketOf("2026-12-24", "week"), "2026-12-21");
  assert.equal(trends.bucketOf("2026-12-20", "week"), "2026-12-14");
  assert.equal(trends.bucketOf("2026-12-24", "month"), "2026-12-01");
});
await check("only sensible periods and real time zones are accepted", () => {
  assert.deepEqual(trends.trendQuery.parse({}), { days: 28, tz: "UTC" });
  assert.throws(() => trends.trendQuery.parse({ days: "5000" }));
  assert.throws(() => trends.trendQuery.parse({ tz: "Mars/Base" }));
});
await check("a trend counts this stretch, the one before, and nothing else", () => {
  const window = trends.trendWindow(7, "UTC", now);
  const groups = new Map([["a", { label: "A", slot: 1 }], ["b", { label: "B", color: "#123456" }]]);
  const rows = [["2026-12-24T01:00Z", "a", 2], ["2026-12-18T12:00Z", "b", 3], ["2026-12-17T12:00Z", "a", 5], ["2026-12-10T12:00Z", "a", 90], ["2026-12-25T12:00Z", "a", 90], ["2026-12-20T12:00Z", null, 4]].map(([when, key, value]) => ({ at: at(when), key, value }));
  const trend = trends.buildTrend(rows, groups, window, "UTC");
  assert.equal(trend.total, 9); assert.equal(trend.previous, 5);
  assert.deepEqual(trend.lines.map((line) => line.key), ["a", "b", "other"]);
  assert.deepEqual(trend.lines[1], { key: "b", label: "B", color: "#123456", slot: null, values: [3, 0, 0, 0, 0, 0, 0] });
  assert.equal(trend.lines.flatMap((line) => line.values).reduce((sum, value) => sum + value, 0), trend.total);
});
await check("a crowded chart keeps the biggest and folds the rest into Other, and no two lines share a color", () => {
  const window = trends.trendWindow(7, "UTC", now);
  const groups = new Map(Array.from({ length: 12 }, (_, index) => [`p${index}`, { label: `P${index}`, slot: (index % 8) + 1 }]));
  const trend = trends.buildTrend([...groups.keys()].map((key, index) => ({ at: now, key, value: index + 1 })), groups, window, "UTC");
  assert.equal(trend.lines.length, 6);
  assert.equal(trend.lines.at(-1).key, "other");
  assert.equal(trend.lines.at(-1).values.at(-1), 1 + 2 + 3 + 4 + 5 + 6 + 7);
  const slots = trend.lines.slice(0, -1).map((line) => line.slot);
  assert.equal(new Set(slots).size, slots.length);
});
await check("a project keeps its place in the palette when others are left out", async () => {
  const prisma = { project: { findMany: async () => [{ id: "one", name: "One", color: null }, { id: "two", name: "Two", color: "#abcdef" }, { id: "three", name: "Three", color: null }] } };
  const groups = await trends.projectGroups(prisma, ["three", "two"]);
  assert.deepEqual([...groups.keys()], ["two", "three"]);
  assert.equal(groups.get("three").slot, 3); assert.equal(groups.get("two").color, "#abcdef");
});
await check("finished means dated, or sitting in a Done column", () => {
  const entered = at("2026-12-01T00:00Z"), done = at("2026-12-05T00:00Z");
  assert.equal(+work.finishedAt({ completedAt: done, stateEnteredAt: entered, list: { isDone: false } }), +done);
  assert.equal(+work.finishedAt({ completedAt: null, stateEnteredAt: entered, list: { isDone: true } }), +entered);
  assert.equal(work.finishedAt({ completedAt: null, stateEnteredAt: entered, list: { isDone: false } }), null);
});
await check("open work carries over from before the chart starts", () => {
  const window = trends.trendWindow(7, "UTC", now);
  const cards = [{ created: at("2026-01-01T00:00Z"), finished: null }, { created: at("2026-01-01T00:00Z"), finished: at("2026-12-20T09:00Z") }, { created: at("2026-12-22T09:00Z"), finished: null }];
  assert.deepEqual(work.openOverTime(cards, window.buckets, window.unit, window.last, "UTC"), [2, 2, 1, 1, 2, 2, 2]);
});
await check("the usual wait is the middle one, so one slow reply doesn't set it", () => {
  assert.equal(trends.median([]), null); assert.equal(trends.median([5, 10, 9000]), 10); assert.equal(trends.median([4, 8]), 6);
});
await check("work trends stay inside the projects and boards someone can open", async () => {
  let handler; let asked;
  const board = (id) => ({ id, name: id, projectId: `p-${id}`, project: { id: `p-${id}`, memberships: [] } });
  const prisma = { board: { findMany: async () => [board("mine"), board("hidden")] }, accessRule: { findMany: async () => [] }, project: { findMany: async () => [{ id: "p-mine", name: "Mine" }, { id: "p-hidden", name: "Hidden" }] },
    card: { findMany: async (query) => { asked = query.where.list.boardId.in; return [{ createdAt: new Date(), completedAt: new Date(), stateEnteredAt: new Date(), list: { isDone: true, boardId: "mine" } }]; } } };
  const authorization = { requireTool: async () => ({}), identityForRequest: async () => ({ user: {}, role: "member", decorated: { isAdmin: false } }), hasTargetAccess: (_user, _role, _kind, id) => !id.includes("hidden") };
  work.registerWorkTrendRoutes({ app: { get: (_path, fn) => { handler = fn; } }, prisma, authorization });
  const answer = await handler({ query: {} }, { header() {} });
  assert.deepEqual(asked, ["mine"]);
  assert.deepEqual(answer.lines.map((line) => line.label), ["Mine"]);
  assert.equal(answer.total, 1); assert.equal(answer.openNow, 0);
  authorization.requireTool = async () => null;
  assert.equal(await handler({ query: {} }, { header() {} }), undefined);
});
await check("only managers see someone else's hours", () => {
  const source = read("apps/server/src/domains/time/time-routes.ts");
  assert.match(source, /!canManage && query\.userId && query\.userId !== currentUser\.id\) return reply\.code\(403\)/);
  assert.match(source, /canManage && query\.scope === "studio" \? null : currentUser\.id/);
});
await check("server speed keeps a day of points, drops bad ones, and ends on now", () => {
  let clock = 0, reading = { requestP95Ms: 40, databaseP95Ms: Number.POSITIVE_INFINITY, totalRequests: 10 };
  const history = createPerformanceHistory(() => reading, () => clock);
  history.sample(); clock = 1; reading = { requestP95Ms: 60, databaseP95Ms: -1, totalRequests: 25 };
  assert.deepEqual(history.points(), [{ at: 0, requestP95Ms: 40, databaseP95Ms: null, requests: 10 }, { at: 1, requestP95Ms: 60, databaseP95Ms: null, requests: 15 }]);
  for (let index = 0; index < 400; index += 1) history.sample();
  assert.equal(history.points().length, 289);
  history.stop();
});
await check("server speed covers the last five minutes and names what was slow", async () => {
  const { RuntimeTelemetry } = await load("apps/server/src/core/runtime-telemetry.ts");
  const telemetry = new RuntimeTelemetry(), ago = (ms) => process.hrtime.bigint() - BigInt(ms) * 1_000_000n;
  for (let index = 0; index < 10; index += 1) telemetry.complete(ago(20), "/api/projects", 200);
  telemetry.complete(ago(2_000), "/api/youtube/overview", 200);
  assert.ok(telemetry.recent().p95Ms >= 2_000);
  assert.equal(telemetry.recent().slowest[0].route, "/api/youtube/overview");
  assert.deepEqual(telemetry.recent(5 * 60_000, Date.now() + 6 * 60_000), { p95Ms: null, slowest: [] });
  telemetry.stop();
});
await check("every chart widget is offered, drawn and held to its tool's access", () => {
  const renderer = read("packages/renderer/src/features/home-widgets/ChartHomeWidgets.tsx");
  const home = read("packages/renderer/src/features/application/modules/ApplicationDashboard.tsx");
  const tools = { workTrend: "projects", hoursTrend: "scheduler", ticketTrend: "tickets", channelViews: "youtube", channelLive: "youtube", channelLatest: "youtube", videoSteps: "youtube" };
  for (const [key, tool] of Object.entries(tools)) {
    assert.equal(shared.CLUSTER_DASHBOARD_WIDGET_MANIFEST[key].tool, tool);
    assert.match(renderer, new RegExp(`"${key}"`)); assert.match(home, new RegExp(`"${key}"`));
  }
  for (const key of ["spendTrend", "serverTrend"]) { assert.equal(shared.CLUSTER_DASHBOARD_WIDGET_MANIFEST[key].adminOnly, true); assert.match(renderer, new RegExp(`"${key}"`)); }
  assert.ok(shared.CLUSTER_DASHBOARD_WIDGET_GROUPS.some((group) => group.key === "channel"));
});
await check("one set of charts: the old server chart is gone", () => {
  assert.equal(existsSync(new URL("../../packages/renderer/src/components/TelemetryTrendChart.tsx", import.meta.url)), false);
  assert.match(read("packages/renderer/src/features/admin/OperationsSystemsPanel.tsx"), /<ServerSpeed \/>/);
});
console.log(`${passed} trend checks passed`);
