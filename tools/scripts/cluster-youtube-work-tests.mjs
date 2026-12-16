// Channels work tools: comment flags and repeated phrases, the pre-publish
// checklist, and the comments inbox sync. Rules only, no network.
import assert from "node:assert/strict";
import fs from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const rules = await tsImport("../../apps/server/src/domains/youtube/youtube-rules.ts", import.meta.url);
const api = await tsImport("../../apps/server/src/domains/youtube/youtube-api.ts", import.meta.url);
const sync = await tsImport("../../apps/server/src/domains/youtube/youtube-sync.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Flags
check("a question mark is a question", same(rules.commentFlags("Is this on Fab yet?"), ["question"]));
check("so is a question without one", same(rules.commentFlags("how did you get the foam on the waves"), ["question"]));
check("asking for a video is a request", same(rules.commentFlags("Can you make a tutorial on the water shader?"), ["question", "request"]));
check("part 2 is a request", same(rules.commentFlags("We need part 2 of this!!"), ["request"]));
check("praise is neither", same(rules.commentFlags("This looks amazing, great work"), []));

// Repeated phrases
const comments = [
  { text: "The water shader looks incredible", authorName: "A" },
  { text: "Please share the water shader settings", authorName: "B" },
  { text: "water shader water shader water shader", authorName: "A" },
  { text: "Love the stylized water shader", authorName: "C" },
  { text: "foam particles are great", authorName: "D" },
];
const phrases = rules.repeatedPhrases(comments);
check("a phrase counts people, not mentions", phrases[0].phrase === "water shader" && phrases[0].people === 3);
check("one person repeating themselves isn't a pattern", !phrases.some((entry) => entry.phrase === "foam particles"));
const longer = rules.repeatedPhrases([{ text: "stylized water shader please", authorName: "A" }, { text: "that stylized water shader", authorName: "B" }]);
check("a longer phrase replaces the shorter ones inside it", same(longer.map((entry) => entry.phrase), ["stylized water shader"]));

// Chapters
check("timestamps read like YouTube reads them", same(rules.chapterStarts("0:00 Intro\n1:30 Foam\n(12:05) Lighting\n1:02:03 Outro\nNo time here"), [0, 90, 725, 3723]));
check("valid chapters pass", rules.chapterCheck("0:00 Intro\n0:45 Setup\n3:10 Result", 400).state === "pass");
check("chapters must start at 0:00", rules.chapterCheck("0:05 Intro\n0:45 Setup\n3:10 Result", 400).state === "fail");
check("need three", /three/.test(rules.chapterCheck("0:00 Intro\n0:45 Setup", 400).detail));
check("each at least ten seconds", /10 seconds/.test(rules.chapterCheck("0:00 Intro\n0:05 Setup\n3:10 Result", 400).detail));
check("none on a long video is worth a look", rules.chapterCheck("Just words", 900).state === "warn" && rules.chapterCheck("Just words", 120).state === "info");

// Checklist
const base = { title: "Stylized Water in UE5", description: "How the water works.\n\n0:00 Intro\n0:45 Setup\n3:10 Result", tags: ["ue5", "water"], durationSeconds: 400, madeForKids: false, hasCaptions: true, privacyStatus: "public", publishAt: null };
const states = (video) => Object.fromEntries(rules.prePublishChecklist(video).map((entry) => [entry.key, entry.state]));
check("a tidy video is all clear", Object.values(states(base)).every((state) => state === "pass" || state === "info"));
check("over 70 characters warns, over 100 fails", states({ ...base, title: "x".repeat(80) }).title === "warn" && states({ ...base, title: "x".repeat(101) }).title === "fail");
check("a shouting title warns", states({ ...base, title: "THIS WATER IS INSANE" }).caps === "warn");
check("a description that starts with a link warns", states({ ...base, description: "https://example.com\nMore" }).description === "warn");
check("tags over 500 characters fail", states({ ...base, tags: Array.from({ length: 60 }, (_, index) => `tag number ${index}`) }).tags === "fail");
check("more than 15 hashtags fail", states({ ...base, description: Array.from({ length: 16 }, (_, index) => `#tag${index}`).join(" ") }).hashtags === "fail");
check("an unset audience warns", states({ ...base, madeForKids: null }).audience === "warn");
check("a scheduled private video says so", rules.prePublishChecklist({ ...base, privacyStatus: "private", publishAt: "2026-12-20T15:00:00Z" }).find((entry) => entry.key === "visibility").detail === "Scheduled.");

// YouTube data
const video = api.parseVideo({ id: "v1", snippet: { title: "T", description: "D", tags: ["a", "b"] }, status: { privacyStatus: "private", publishAt: "2026-12-20T15:00:00Z", madeForKids: false }, contentDetails: { duration: "PT5M", caption: "true" }, statistics: {} });
check("videos carry what the checklist needs", video.description === "D" && same(video.tags, ["a", "b"]) && video.publishAt.toISOString() === "2026-12-20T15:00:00.000Z" && video.madeForKids === false && video.hasCaptions === true);
const thread = (id, author, text) => ({ snippet: { videoId: "v1", totalReplyCount: 2, topLevelComment: { id, snippet: { authorDisplayName: author, authorChannelId: { value: `UC${author}` }, textOriginal: text, likeCount: 3, publishedAt: "2026-12-12T10:00:00Z" } } } });
const pages = [{ items: [thread("c1", "fan", "Part 2?"), thread("c2", "OWN", "Thanks all")], nextPageToken: "p2" }, { items: [thread("c3", "other", "Nice")] }];
let page = 0;
const fetcher = async (target) => {
  const url = new URL(target);
  assert.equal(url.searchParams.get("allThreadsRelatedToChannelId"), "UCOWN");
  return new Response(JSON.stringify(pages[page++]), { status: 200, headers: { "Content-Type": "application/json" } });
};
const fetched = await api.channelComments(fetcher, "at", "UCOWN");
check("comment threads follow pages", fetched.length === 3 && fetched[0].replyCount === 2 && fetched[0].likeCount === 3);
const rows = new Map([["c1", { id: "c1", status: "done" }]]);
const fakePrisma = { youTubeComment: { upsert: async ({ where, create, update }) => { rows.set(where.id, rows.has(where.id) ? { ...rows.get(where.id), ...update } : create); } } };
page = 0;
await sync.syncComments(fakePrisma, { id: "ch1", channelId: "UCOWN" }, fetcher, "at");
check("the channel's own comments stay out", !rows.has("c2"));
check("a re-sync never reopens a cleared comment", rows.get("c1").status === "done" && rows.get("c1").flags === "question,request");
check("new comments arrive flagged and new", rows.get("c3").flags === "" && rows.get("c3").status === undefined && rows.get("c3").channelId === "ch1");

// Wiring
const routes = fs.readFileSync(new URL("../../apps/server/src/domains/youtube/youtube-routes.ts", import.meta.url), "utf8");
check("triage needs edit access", /app\.patch\("\/api\/youtube\/comments\/:commentId"[\s\S]*?tool\(request, reply, "edit"\)/.test(routes));
const migration = fs.readFileSync(new URL("../../apps/server/src/core/storage-migrations.ts", import.meta.url), "utf8");
check("the comments migration is required", (migration.match(/REQUIRED_LATEST_MIGRATION = "(\d{14})_/)?.[1] || "") >= "20261213000000" && fs.existsSync(new URL("../../apps/server/prisma/migrations/20261213000000_youtube_planner_comments/migration.sql", import.meta.url)));

console.log(`\n${passed} Channels work-tool checks passed`);
