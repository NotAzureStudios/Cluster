// Meeting countdown Live Activities: which events start one, what the push
// carries, and the upcoming → live → ended lifecycle, against a stand-in Apple.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const { createLiveActivityRunner, meetingJoinUrl, startPayload, updatePayload, upcomingOccurrences } = await tsImport("../../apps/server/src/domains/push/live-activities.ts", import.meta.url);
const { createApnsSender } = await tsImport("../../apps/server/src/domains/push/apns.ts", import.meta.url);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const now = new Date("2026-12-11T14:50:00Z");
const at = (minutes) => new Date(now.getTime() + minutes * 60_000);
const standup = { id: "e1", title: "Standup", startsAt: at(10), endsAt: at(25), allDay: false, status: "scheduled", ownerId: "u1", attendeeIds: JSON.stringify(["u2", "u3"]),
  location: "Studio B", externalUrl: "https://meet.example.com/standup", project: { name: "Azure Archipelago" }, meeting: { rsvpState: JSON.stringify({ u3: "declined" }) }, occurrenceExceptions: [] };
const later = { ...standup, id: "e2", startsAt: at(40), endsAt: at(70) };
const allDay = { ...standup, id: "e3", allDay: true };
const cancelled = { ...standup, id: "e4", status: "cancelled" };

const due = upcomingOccurrences([standup, later, allDay, cancelled], now);
check("only timed, scheduled events within 15 minutes start a countdown", due.length === 1 && due[0].event.id === "e1");
check("the join link is the event link, or a location that is a link", meetingJoinUrl(standup) === "https://meet.example.com/standup" && meetingJoinUrl({ location: "https://zoom.example/x" }) === "https://zoom.example/x" && meetingJoinUrl({ location: "Studio B" }) === null);

const row = { id: "la1", startsAt: at(10), endsAt: at(25), phase: "upcoming" };
const start = startPayload(row, standup, false, now);
const swift = (date) => (date.getTime() - Date.UTC(2001, 0, 1)) / 1000;
check("push-to-start names the attributes type and carries the event", start.aps.event === "start" && start.aps["attributes-type"] === "MeetingAttributes"
  && start.aps.attributes.key === "la1" && start.aps.attributes.title === "Standup" && start.aps.attributes.joinURL === "https://meet.example.com/standup" && start.aps.attributes.location === "Studio B");
check("times are seconds since 2001, as Swift decodes a Date", start.aps["content-state"].startsAt === swift(at(10)) && start.aps["content-state"].endsAt === swift(at(25)));
const hidden = startPayload(row, standup, true, now);
check("hidden previews keep the meeting's details off the lock screen", hidden.aps.attributes.title === "Meeting" && hidden.aps.attributes.joinURL === null && !JSON.stringify(hidden).includes("Standup"));
check("ending dismisses after five minutes", updatePayload({ ...row, phase: "ended" }, "end", now).aps["dismissal-date"] === Math.floor(now.getTime() / 1000) + 300);

// The runner against a stand-in database and Apple.
const calls = [];
const sender = createApnsSender(async (request) => { calls.push(request); return { status: 200, reason: null }; });
const events = [standup];
const devices = [
  { id: "d1", userId: "u1", token: "a".repeat(64), liveActivityToken: "b".repeat(64), environment: "production", sessionId: "s1", disabledAt: null, user: { preferences: "{}", archived: false, accountState: "ACTIVE" } },
  { id: "d2", userId: "u2", token: "c".repeat(64), liveActivityToken: "d".repeat(64), environment: "production", sessionId: "s1", disabledAt: null, user: { preferences: JSON.stringify({ liveActivityMeetings: false }), archived: false, accountState: "ACTIVE" } },
  { id: "d3", userId: "u3", token: "e".repeat(64), liveActivityToken: "f".repeat(64), environment: "production", sessionId: "s1", disabledAt: null, user: { preferences: "{}", archived: false, accountState: "ACTIVE" } },
];
const rows = [];
let id = 1;
const prisma = {
  calendarEvent: { findMany: async () => events },
  pushDevice: { findMany: async ({ where }) => devices.filter((device) => where.userId.in.includes(device.userId)), update: async () => {} },
  liveActivity: {
    findUnique: async ({ where }) => { const key = where.pushDeviceId_calendarEventId_occurrenceStartsAt; return rows.find((r) => r.pushDeviceId === key.pushDeviceId && r.calendarEventId === key.calendarEventId && r.occurrenceStartsAt.getTime() === key.occurrenceStartsAt.getTime()) || null; },
    create: async ({ data }) => { const r = { id: `la${id++}`, updateToken: null, updatedAt: now, ...data }; rows.push(r); return r; },
    findMany: async () => rows.filter((r) => r.phase !== "ended").map((r) => ({ ...r, device: devices.find((d) => d.id === r.pushDeviceId), event: events.find((e) => e.id === r.calendarEventId) || null })),
    update: async ({ where, data }) => Object.assign(rows.find((r) => r.id === where.id), data),
    deleteMany: async () => {},
  },
};
const runner = createLiveActivityRunner({
  prisma, sender, readConfig: async () => ({ teamId: "T", keyId: "K", privateKey: (await import("node:crypto")).generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ type: "pkcs8", format: "pem" }), bundleId: "dev.azurestudios.cluster", previews: "full" }),
  sessionActive: async () => true,
  wantsMeetings: (preferences) => preferences.notificationMobilePush !== "off" && preferences.liveActivityMeetings !== false,
});

const first = await runner.run(now);
check("the owner gets a countdown; people who declined or turned it off don't", first.started === 1 && rows.length === 1 && rows[0].userId === "u1");
check("it goes to the push-to-start token as a liveactivity push", calls[0].path.endsWith("b".repeat(64)) && calls[0].headers["apns-push-type"] === "liveactivity" && calls[0].headers["apns-topic"] === "dev.azurestudios.cluster.push-type.liveactivity");
await runner.run(new Date(now.getTime() + 60_000));
check("a countdown starts once", rows.length === 1 && calls.length === 1);

rows[0].updateToken = "9".repeat(64);
await runner.run(at(11));
check("at the start time it switches to now", rows[0].phase === "live" && JSON.parse(calls.at(-1).body).aps.event === "update" && JSON.parse(calls.at(-1).body).aps["content-state"].phase === "live" && calls.at(-1).path.endsWith("9".repeat(64)));
await runner.run(at(26));
check("when the event is over it ends", rows[0].phase === "ended" && JSON.parse(calls.at(-1).body).aps.event === "end");

events[0] = { ...standup, id: "e5", startsAt: at(5), endsAt: at(20) };
await runner.run(now);
events[0] = { ...events[0], status: "cancelled" };
rows.at(-1).updateToken = "8".repeat(64);
await runner.run(new Date(now.getTime() + 60_000));
check("cancelling the event ends its countdown", rows.at(-1).phase === "ended" && JSON.parse(calls.at(-1).body).aps.event === "end");

const migration = read("../../apps/server/prisma/migrations/20261211010000_live_activities/migration.sql");
const routes = read("../../apps/server/src/domains/push/push-routes.ts");
check("activities are stored per phone and survive event deletion long enough to end", /CREATE TABLE "LiveActivity"/.test(migration) && /ON DELETE SET NULL/.test(migration) && /"liveActivityToken" TEXT/.test(migration));
check("phones report their activity tokens and the sweep runs every minute", /\/api\/me\/live-activities\/:key\/token/.test(routes) && /liveActivityIntervalMs \?\? 60_000/.test(routes));

console.log(`\n${passed} Live Activity checks passed`);
