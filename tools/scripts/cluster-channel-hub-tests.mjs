// Channels inside Projects: what an upload starts with, changing many videos at
// once, the checkup, keyword facts, lining a script up with its captions, the
// next episode, and the daily report.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const load = (path) => tsImport(`../../${path}`, import.meta.url), read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const shared = await load("packages/shared/src/channel-contracts.ts"), bulk = await load("apps/server/src/domains/youtube/youtube-bulk.ts"), keywords = await load("apps/server/src/domains/youtube/youtube-keywords.ts");
const match = await load("apps/server/src/domains/youtube/youtube-script-match.ts"), series = await load("apps/server/src/domains/projects/project-series.ts"), report = await load("apps/server/src/domains/notifications/daily-report.ts");

let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log(`PASS ${name}`); };

/* ---- What an upload starts with */
await check("a series changes only what it sets, and the channel keeps the rest", () => {
  const template = shared.resolvePublishTemplate({ title: "{title}", tags: ["devlog"], visibility: "private" }, JSON.stringify({ title: "{series} #{episode}", visibility: "nonsense" }));
  assert.equal(template.title, "{series} #{episode}"); assert.deepEqual(template.tags, ["devlog"]); assert.equal(template.visibility, "private");
});
await check("words and link blocks fill in, and unknown ones stay to be noticed", () => {
  const filled = shared.fillPublishTemplate("{Series} #{episode}: {title}\n\n{Socials}\n{typo}", { series: "Raft", episode: 4, title: "Storms" }, [{ name: "Socials", text: "https://example.com" }]);
  assert.equal(filled, "Raft #4: Storms\n\nhttps://example.com\n{typo}"); assert.deepEqual(shared.unfilledWords(filled), ["typo"]);
});
await check("a missing episode or series leaves no stray marks", () => {
  const fill = (text, words) => shared.fillPublishTemplate(text, { title: "Storms", series: "Raft", episode: null, ...words });
  assert.equal(fill("{series} #{episode}: {title}"), "Raft: Storms"); assert.equal(fill("{series} #{episode}: {title}", { series: "" }), "Storms");
  assert.equal(fill("{series} Ep. {episode} | {title}"), "Raft | Storms"); assert.equal(fill("- {title}"), "- Storms");
});
await check("the next upload day skips taken ones and keeps the studio's clock through a time change", () => {
  const template = { days: [6], time: "17:00", timeZone: "America/New_York" };
  assert.equal(shared.nextPublishSlot(template, new Date("2027-01-02T10:00:00Z")).toISOString(), "2027-01-02T22:00:00.000Z");
  assert.equal(shared.nextPublishSlot(template, new Date("2027-01-02T22:30:00Z"), [new Date("2027-01-09T22:00:00Z")]).toISOString(), "2027-01-16T22:00:00.000Z");
  assert.equal(shared.nextPublishSlot(template, new Date("2027-03-14T12:00:00Z")).toISOString(), "2027-03-20T21:00:00.000Z");
  assert.equal(shared.nextPublishSlot({ ...template, days: [] }, new Date()), null);
});
await check("the first title and thumbnail are used until another is picked", () => {
  const options = shared.normalizeVideoOptions({ titles: ["One", "Two", "One"], thumbnails: ["a", "b", "../x"], title: "gone", thumbnail: "b" });
  assert.deepEqual(options.titles, ["One", "Two"]); assert.equal(options.title, "One"); assert.deepEqual(options.thumbnails, ["a", "b"]); assert.equal(options.thumbnail, "b");
});

/* ---- Many videos at once */
const now = { description: "Watch.\n\nhttps://old.example", tags: ["Devlog", "raft"], categoryId: "20", privacyStatus: "public", paidPromotion: false, embeddable: true };
await check("a bulk change only sends what differs", () => {
  assert.deepEqual(bulk.bulkPatch(now, { replace: { find: "https://old.example", with: "https://new.example" }, addTags: ["devlog", "ocean"], categoryId: "20" }), { patch: { description: "Watch.\n\nhttps://new.example", tags: ["Devlog", "raft", "ocean"] }, problem: undefined });
  assert.deepEqual(bulk.bulkPatch(now, { removeTags: ["RAFT"] }).patch, { tags: ["Devlog"] });
  const once = bulk.bulkPatch(now, { append: "Links" }).patch.description;
  assert.deepEqual(bulk.bulkPatch({ ...now, description: once }, { append: "Links" }).patch, {});
});
await check("a change YouTube would refuse is named before it's sent", () => {
  assert.match(bulk.bulkPatch({ ...now, description: "x".repeat(4990) }, { append: "More than fits" }).problem, /5,000/);
  assert.match(bulk.bulkPatch(now, { addTags: Array.from({ length: 30 }, (_, index) => `a fairly long tag ${index}`) }).problem, /500/);
  assert.equal(bulk.bulkOps.safeParse({}).success, false); assert.equal(bulk.bulkOps.safeParse({ append: "<b>" }).success, false);
});
await check("the checkup lists what's missing, most watched first, and skips private videos", () => {
  const video = (videoId, extra = {}) => ({ videoId, title: videoId, privacyStatus: "public", views: 10n, views28d: 1, impressions28d: 0, ctr28d: 0, durationSeconds: 60, description: "d".repeat(100), tags: '["a"]', hasCaptions: true, ...extra });
  const groups = bulk.channelCheckup([video("a", { tags: "[]" }), video("b", { tags: null, views28d: 9 }), video("c", { tags: "[]", privacyStatus: "private" }), video("d")], new Set(["a", "b", "d"]), [{ name: "Socials", text: "https://example.com" }]);
  assert.deepEqual(groups.map((group) => group.key), ["tags", "links"]); assert.deepEqual(groups[0].videos.map((entry) => entry.videoId), ["b", "a"]);
});
await check("undo leaves alone what someone changed since", () => assert.match(read("apps/server/src/domains/youtube/youtube-bulk.ts"), /\(item\.expect as any\)\?\.\[key\]/));

/* ---- Keywords */
await check("keyword facts are counts of real results, never a made-up score", () => {
  const at = new Date("2027-01-02T00:00:00Z"), row = (index, extra = {}) => ({ videoId: `v${index}`, title: index % 2 ? "Ocean shader in Unreal" : "Water", channelId: `c${index}`, channelTitle: "C", subscribers: 500 * (index + 1), publishedAt: "2026-12-01T00:00:00Z", views: 1000, likes: 1, durationSeconds: 600, thumbnailUrl: null, tags: ["ocean"], ...extra });
  const facts = keywords.searchFacts([row(0), row(1), row(2, { channelId: "mine" })], "ocean shader", { channelId: "mine", subscribers: 1200 }, at);
  assert.ok(keywords.mentions("Unreal Ocean Shader", "ocean shader") && !keywords.mentions("Ocean", "ocean shader"));
  assert.deepEqual([facts.smaller, facts.under10k, facts.inTitle, facts.thisYear, facts.rank], [2, 2, 1, 3, 3]); assert.deepEqual(facts.tags, [{ tag: "ocean", used: 2 }]);
  assert.equal(keywords.SEARCHES_A_DAY, 100);
});
await check("the day's searches start over at midnight in California", async () => {
  const prisma = { appSetting: { findUnique: async () => ({ value: JSON.stringify({ day: "2027-01-01", count: 40 }) }) } };
  assert.equal(await keywords.searchesLeft(prisma, new Date("2027-01-02T07:30:00Z")), 60); assert.equal(await keywords.searchesLeft(prisma, new Date("2027-01-02T08:30:00Z")), 100);
});

/* ---- Script and retention */
const script = "# Hook\nStorms used to sink every raft in ten seconds\n# The water\nThe first version was one flat plane with a texture\n> on screen\n# Ending\nNext time we add sharks so bring a spear";
await check("captions place each line of the script, with who was still watching", () => {
  const captions = [{ at: 5, text: "storms used to sink every raft in ten seconds" }, { at: 100, text: "the first version was one flat plane with a texture" }, { at: 250, text: "next time we add sharks so bring a spear" }];
  const result = match.matchScript(script, 300, captions, [{ at: 0, watching: 1 }, { at: 0.34, watching: 0.6 }, { at: 1, watching: 0.3 }]);
  assert.equal(result.matched, true); assert.equal(result.lines.length, 6);
  const line = (text) => result.lines.find((entry) => entry.text.startsWith(text));
  assert.ok(Math.abs(line("Storms").at - 5) <= 2); assert.ok(Math.abs(line("The first").at - 100) <= 3); assert.ok(line("Storms").lost > 0);
});
await check("without captions the lines are spread by length, and said so", () => assert.equal(match.matchScript(script, 300, null, []).matched, false));
await check("chapters follow YouTube's rules: from zero, three or more, ten seconds apart", () => {
  const head = (text, at) => ({ heading: true, text, at });
  assert.equal(match.scriptChapters([head("Hook", 4), head("Water", 65), head("Too soon", 70), head("End", 3700)]), "0:00 Hook\n1:05 Water\n1:01:40 End");
  assert.equal(match.scriptChapters([head("Hook", 0), head("End", 60)]), "");
});

/* ---- Series */
await check("the next episode follows the highest number, or how many there are", async () => {
  const prisma = (episode, total) => ({ project: { aggregate: async () => ({ _max: { episode } }), count: async () => total } });
  assert.equal(await series.nextEpisode(prisma(7, 3), "s"), 8); assert.equal(await series.nextEpisode(prisma(null, 2), "s"), 3);
});

/* ---- Daily report */
const wants = (extra = {}) => ({ userDailyReport: { on: true, time: "09:00", timeZone: "America/New_York", parts: ["work"], ...extra } });
await check("a report is due from its time in the person's own zone, for three hours", () => {
  assert.equal(report.reportDue(wants(), new Date("2027-01-02T13:59:00Z")), null); assert.equal(report.reportDue(wants(), new Date("2027-01-02T14:00:00Z")).day, "2027-01-02");
  assert.ok(report.reportDue(wants(), new Date("2027-01-02T16:59:00Z"))); assert.equal(report.reportDue(wants(), new Date("2027-01-02T17:00:00Z")), null);
  assert.equal(report.reportDue(wants({ on: false }), new Date("2027-01-02T14:00:00Z")), null); assert.equal(report.reportDue({}, new Date()), null);
  assert.equal(report.reportDue(wants({ time: "23:30" }), new Date("2027-01-03T05:10:00Z")).day, "2027-01-02", "after midnight it's still last night's");
});
await check("it goes out once a day, and only to people who can sign in", async () => {
  const inbox = [], people = [{ id: "u1", preferences: JSON.stringify(wants()) }, { id: "u2", preferences: JSON.stringify(wants()) }];
  const prisma = { user: { findMany: async () => people }, card: { findMany: async () => [{ title: "Cut the trailer", dueDate: new Date("2027-01-02T00:00:00Z") }] }, projectReview: { findMany: async () => [] }, project: { findMany: async () => [] },
    notificationInboxItem: { count: async ({ where }) => inbox.filter((row) => row.userId === where.userId && row.groupKey === where.groupKey).length, create: async ({ data }) => { inbox.push(data); return data; } } };
  const deps = { prisma, loadUser: async (id) => id === "u1" ? { id } : null, seesChannels: () => false, visibleProjects: async (_user, rows) => rows };
  assert.deepEqual(await report.runDailyReports(deps, new Date("2027-01-02T14:01:00Z")), { sent: 1 }); assert.deepEqual(await report.runDailyReports(deps, new Date("2027-01-02T14:02:00Z")), { sent: 0 });
  assert.equal(inbox[0].title, "Daily report"); assert.equal(inbox[0].message, "Due today: Cut the trailer"); assert.deepEqual(await report.runDailyReports(deps, new Date("2027-01-03T14:01:00Z")), { sent: 1 });
});

/* ---- Who can change what */
await check("everything that writes asks for edit or manage first", () => {
  let found = 0;
  for (const file of ["youtube-playlists", "youtube-keywords", "youtube-bulk", "channel-hub-routes"]) for (const [, method, route, body] of read(`apps/server/src/domains/youtube/${file}.ts`).matchAll(/app\.(post|put|patch|delete)\("([^"]+)"([\s\S]{0,420})/g)) {
    found += 1; assert.match(body, /(tool|projectFor)\(request, reply, .*?"(edit|manage)"\)/, `${method} ${route}`);
  }
  assert.ok(found >= 15, `found ${found}`);
});
await check("one channel is the main one, in the database too", () => assert.match(read("apps/server/prisma/migrations/20270102100000_channels_in_projects/migration.sql"), /CREATE UNIQUE INDEX [^\n]*"YouTubeChannel"[^\n]*WHERE "isMain"/));
await check("the player portal shows only public videos", () => assert.match(read("apps/server/src/domains/portal/player-routes.ts"), /youTubeVideo\.findMany\(\{ where: \{ privacyStatus: "public"/));

console.log(`\n${passed} channel checks passed`);
