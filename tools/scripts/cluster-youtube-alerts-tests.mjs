// Channels alerts: videos taking off or running slow against the channel's own
// usual first days, subscriber milestones, and the Monday digest. No network.
import assert from "node:assert/strict";
import fs from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const alerts = await tsImport("../../apps/server/src/domains/youtube/youtube-alerts.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const now = new Date("2026-12-14T12:00:00Z");
const daysAgo = (days) => new Date(now.getTime() - days * 86_400_000);
const settled = (index, views2d, views7d) => ({ videoId: `old${index}`, title: `Old ${index}`, publishedAt: daysAgo(30 + index * 7), views2d, views7d, earlyFinal: true });
const history = [settled(1, 1000, 3000), settled(2, 1200, 3500), settled(3, 900, 2800), settled(4, 1100, 3200)];

const typical = alerts.typicalEarlyViews(history, now.getTime());
check("the usual first 48 hours and week are medians", typical.twoDays === 1050 && typical.week === 3100);
check("fewer than three earlier videos is no baseline", alerts.typicalEarlyViews(history.slice(0, 2), now.getTime()).week === null);

const fresh = { videoId: "new1", title: "Dev Log 13", publishedAt: daysAgo(4), views2d: 2600, views7d: null, earlyFinal: false };
const hot = alerts.videoAlerts("c1", [...history, fresh], now);
check("2.5× the usual 48 hours is taking off", hot.length === 1 && hot[0].groupKey === "youtube-hot:new1" && hot[0].priority === "high" && /2\.5× your usual/.test(hot[0].message) && hot[0].entityType === "youtube_video");
const week = alerts.videoAlerts("c1", [...history, { ...fresh, views2d: 1000, views7d: 7000, earlyFinal: true, publishedAt: daysAgo(11) }], now);
check("a big first week takes off too, and keeps the same key", week.length === 1 && week[0].groupKey === "youtube-hot:new1" && /first week/.test(week[0].message));
const slow = alerts.videoAlerts("c1", [...history, { ...fresh, views2d: 400, views7d: 1200, earlyFinal: true, publishedAt: daysAgo(11) }], now);
check("under half the usual week is running slow, quietly", slow.length === 1 && slow[0].groupKey === "youtube-slow:new1" && slow[0].priority === "low");
check("an ordinary video says nothing", alerts.videoAlerts("c1", [...history, { ...fresh, views2d: 1100 }], now).length === 0);
check("old videos never alert", alerts.videoAlerts("c1", [...history, { ...fresh, views2d: 9000, publishedAt: daysAgo(40) }], now).length === 0);
check("no baseline, no alert", alerts.videoAlerts("c1", [history[0], fresh], now).length === 0);

const channel = { id: "c1", title: "Azure Studios" };
check("crossing 1K subscribers is a milestone", alerts.milestoneAlert(channel, 980, 1012)?.groupKey === "youtube-milestone:c1:1000");
check("crossing two milestones reports the higher", alerts.milestoneAlert(channel, 4900, 10_200)?.groupKey === "youtube-milestone:c1:10000");
check("the first sync never claims a milestone", alerts.milestoneAlert(channel, null, 50_000) === null);
check("a hidden subscriber count says nothing", alerts.milestoneAlert(channel, 900, null) === null);
check("no crossing, no milestone", alerts.milestoneAlert(channel, 1200, 1300) === null);

check("ISO weeks", alerts.isoWeek(new Date("2026-12-14T12:00:00Z")) === "2026-W51" && alerts.isoWeek(new Date("2027-01-01T12:00:00Z")) === "2026-W53");
check("the digest is due Monday from 9", alerts.digestDue(new Date(2026, 11, 14, 9, 5)) && !alerts.digestDue(new Date(2026, 11, 14, 8, 59)) && !alerts.digestDue(new Date(2026, 11, 15, 10)));
const days = Array.from({ length: 14 }, (_, index) => ({ day: `2026-12-${String(index + 1).padStart(2, "0")}`, views: index < 7 ? 1000 : 1500, watchMinutes: 600, subscribersGained: 12, subscribersLost: 2 }));
const digest = alerts.weeklyDigest(channel, days, [{ title: "Dev Log 13", views: 4200 }, { title: "Water shader", views: 1800 }], 2, "2026-W51");
check("the digest compares the last reported week with the one before", digest.message.split("\n")[0] === "Views 10.5K (▲50%)" && digest.message.includes("Subscribers +70"));
check("and lists top videos and uploads, nothing else", digest.message.includes("Top: Dev Log 13 (4.2K), Water shader (1.8K)") && digest.message.endsWith("2 uploads") && digest.groupKey === "youtube-digest:c1:2026-W51");
check("under a week of data, no digest", alerts.weeklyDigest(channel, days.slice(0, 5), [], 0, "2026-W51") === null);

// Delivery: each alert once, to every recipient.
const sent = [];
const fakePrisma = { notificationInboxItem: {
  findMany: async ({ where }) => [...new Set(sent.map((row) => row.groupKey))].filter((key) => where.groupKey.in.includes(key)).map((groupKey) => ({ groupKey })),
  createMany: async ({ data }) => { sent.push(...data); },
} };
const notified = await alerts.deliverAlerts(fakePrisma, hot, ["u1", "u2"]);
check("an alert reaches every manager", notified.length === 2 && sent.length === 2 && sent[0].tool === "youtube" && sent[0].category === "activity");
check("and is never sent twice", (await alerts.deliverAlerts(fakePrisma, hot, ["u1", "u2"])).length === 0 && sent.length === 2);

// The scheduled sync keeps the history marker, so it doesn't refetch the whole history each time.
const sync = fs.readFileSync(new URL("../../apps/server/src/domains/youtube/youtube-sync.ts", import.meta.url), "utf8");
check("scheduled syncs load historyAt", /syncAllYouTubeChannels[\s\S]*?select: \{[^}]*historyAt: true/.test(sync));
check("alerts never fail a sync", /sendChannelAlerts\([\s\S]*?\.catch\(\(error\) => \{ if \(error instanceof YouTubeReauthError\) throw error; \}\)/.test(sync));
const server = fs.readFileSync(new URL("../../apps/server/src/app/cluster-server.ts", import.meta.url), "utf8");
check("managers are everyone with Channels manage", /const youtubeManagers = async[\s\S]*?hasToolPermission\(user, [^)]*"youtube", "manage"\)/.test(server));

console.log(`\n${passed} Channels alert checks passed`);
