import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { tsImport } from "tsx/esm/api";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const load = (file) => tsImport(path.join(root, file), import.meta.url);
let checks = 0;
async function check(name, fn) { await fn(); checks += 1; console.log("PASS " + name); }

const policy = await load("packages/shared/src/presence-policy.ts");
const { derivePersonPresence, isPresenceConnected, PRESENCE_HEARTBEAT_INTERVAL_MS, PRESENCE_ONLINE_WINDOW_MS, PRESENCE_RECENT_WINDOW_MS } = policy;
const now = Date.parse("2026-12-16T12:00:00Z");
const ago = (ms) => new Date(now - ms).toISOString();

await check("the connection window tolerates one late heartbeat but not two", () => {
  assert.ok(PRESENCE_ONLINE_WINDOW_MS > PRESENCE_HEARTBEAT_INTERVAL_MS * 2);
  assert.ok(PRESENCE_ONLINE_WINDOW_MS < PRESENCE_HEARTBEAT_INTERVAL_MS * 3);
  assert.equal(isPresenceConnected(ago(PRESENCE_HEARTBEAT_INTERVAL_MS * 2), now), true);
  assert.equal(isPresenceConnected(ago(PRESENCE_ONLINE_WINDOW_MS + 1), now), false);
  assert.equal(isPresenceConnected(null, now), false);
});

await check("a connected person shows their declared status", () => {
  assert.equal(derivePersonPresence({ status: "available", lastSeenAt: ago(30_000) }, now), "available");
  assert.equal(derivePersonPresence({ status: null, lastSeenAt: ago(30_000) }, now), "available");
  assert.equal(derivePersonPresence({ status: "focus", lastSeenAt: ago(30_000) }, now), "focus");
  assert.equal(derivePersonPresence({ status: "busy", lastSeenAt: ago(30_000) }, now), "focus");
  assert.equal(derivePersonPresence({ status: "do_not_disturb", lastSeenAt: ago(30_000) }, now), "focus");
  assert.equal(derivePersonPresence({ status: "away", lastSeenAt: ago(30_000) }, now), "away");
});

await check("someone who left is not shown as available or in focus", () => {
  // Before: anyone seen in the last 15 minutes read as available.
  assert.equal(derivePersonPresence({ status: "available", lastSeenAt: ago(10 * 60_000) }, now), "recent");
  // Before: a declared Focus stayed red forever after the person closed Cluster.
  assert.equal(derivePersonPresence({ status: "focus", lastSeenAt: ago(2 * 60 * 60_000) }, now), "recent");
  assert.equal(derivePersonPresence({ status: "focus", lastSeenAt: ago(PRESENCE_RECENT_WINDOW_MS + 1) }, now), "offline");
  // Before: a declared Available with no signal at all read as available.
  assert.equal(derivePersonPresence({ status: "available" }, now), "offline");
});

await check("recorded activity alone never claims a live connection", () => {
  assert.equal(derivePersonPresence({ status: "available", lastActivityAt: ago(5_000) }, now), "recent");
  assert.equal(derivePersonPresence({ status: "available", lastActivityAt: ago(PRESENCE_RECENT_WINDOW_MS + 1) }, now), "offline");
});

await check("invisible, offline and archived people read as offline", () => {
  assert.equal(derivePersonPresence({ status: "available", connectionVisibility: "invisible", lastSeenAt: ago(5_000) }, now), "offline");
  assert.equal(derivePersonPresence({ status: "offline", lastSeenAt: ago(5_000) }, now), "offline");
  assert.equal(derivePersonPresence({ archived: true, lastSeenAt: ago(5_000) }, now), "offline");
  assert.equal(derivePersonPresence(null, now), "offline");
});

await check("the heartbeat answers with presence decided by the shared rule and the directory's visibility", async () => {
  const { createPresenceService } = await load("apps/server/src/domains/presence/presence-service.ts");
  const fresh = new Date(Date.now() - 20_000);
  const rows = [
    { id: "me", lastSeenAt: fresh, preferences: "{}", workforceStatus: { availability: "available", connectionVisibility: "invisible" }, workspaceMember: true },
    { id: "focused", lastSeenAt: fresh, preferences: "{}", workforceStatus: { availability: "focus", connectionVisibility: "visible" }, workspaceMember: true },
    { id: "hidden", lastSeenAt: fresh, preferences: "{}", workforceStatus: { availability: "available", connectionVisibility: "invisible" }, workspaceMember: true },
    { id: "private-status", lastSeenAt: fresh, preferences: JSON.stringify({ profileShowStatus: false }), workforceStatus: null, workspaceMember: true },
    { id: "gone", lastSeenAt: new Date(Date.now() - 3 * 60 * 60_000), preferences: "{}", workforceStatus: { availability: "focus", connectionVisibility: "visible" }, workspaceMember: true },
  ];
  const queries = [];
  const prisma = {
    user: { async update() { return {}; }, async findMany(args) { queries.push(args.where); return args.where.OR ? rows : rows.filter((row) => row.id === args.where.id); } },
    workspaceMember: { async findFirst() { return { workspaceId: "ws" }; } },
  };
  const service = createPresenceService({ prisma });
  const byId = (snapshot) => Object.fromEntries(snapshot.people.map((person) => [person.id, person]));

  const member = byId(await service.snapshot({ id: "me" }, { canSeePeople: true, canSeePrivate: false }));
  assert.equal(member.me.presence, "offline", "your own indicator shows that you appear offline");
  assert.equal(member.focused.presence, "focus");
  assert.equal(member.hidden.presence, "offline");
  assert.equal(member.hidden.lastSeenAt, null, "an invisible person's last seen time is not disclosed");
  assert.equal(member["private-status"].presence, "offline");
  assert.equal(member["private-status"].lastSeenAt, null);
  assert.equal(member.gone.presence, "recent");

  const manager = byId(await service.snapshot({ id: "me" }, { canSeePeople: true, canSeePrivate: true }));
  assert.equal(manager.hidden.presence, "available", "People managers see through invisibility, as in the workforce view");
  assert.equal(manager["private-status"].presence, "available");

  const outsider = await service.snapshot({ id: "me" }, { canSeePeople: false, canSeePrivate: false });
  assert.deepEqual(outsider.people.map((person) => person.id), ["me"], "without People access only your own presence is returned");
  assert.deepEqual(queries.at(-1), { id: "me" });
});

await check("appear offline is the one switch and keeps the old profile switch in step", async () => {
  const { createPresenceService } = await load("apps/server/src/domains/presence/presence-service.ts");
  let stored = JSON.stringify({ profileShowStatus: false, theme: "dark" });
  const writes = [];
  const prisma = {
    workforceStatus: { async upsert(args) { return { availability: "available", connectionVisibility: args.update.connectionVisibility || "visible" }; } },
    user: {
      async findUnique() { return { preferences: stored }; },
      async updateMany(args) { if (args.where.preferences !== stored) return { count: 0 }; stored = args.data.preferences; writes.push(JSON.parse(stored)); return { count: 1 }; },
      async update() { return { id: "me" }; },
    },
  };
  const service = createPresenceService({ prisma, async logActivity() {} });
  await service.update({ id: "me" }, { connectionVisibility: "visible" });
  assert.deepEqual(JSON.parse(stored), { profileShowStatus: true, theme: "dark" }, "becoming visible clears the old hidden-profile switch and keeps other preferences");
  await service.update({ id: "me" }, { connectionVisibility: "invisible" });
  assert.equal(JSON.parse(stored).profileShowStatus, false, "appearing offline also hides status on profiles");
  await service.update({ id: "me" }, { availability: "focus" });
  assert.equal(writes.length, 2, "changing availability alone leaves visibility alone");
  const settings = read("packages/renderer/src/features/settings/AccountSettingsPage.tsx");
  assert.doesNotMatch(settings, /\/api\/me\/presence|profileShowStatus/, "settings no longer has its own presence controls");
  const menu = read("packages/renderer/src/features/application/modules/ApplicationProjectTabs.tsx");
  assert.match(menu, /appearsOffline\(user\)/);
});

await check("no screen keeps its own presence thresholds", () => {
  const summary = read("packages/renderer/src/features/people/person-summary.ts");
  assert.match(summary, /derivePersonPresence/);
  assert.match(summary, /livePresence/);
  assert.doesNotMatch(summary, /FIFTEEN_MINUTES|15 \* 60/);
  const workforce = read("apps/server/src/domains/workforce/workforce-routes.ts");
  assert.match(workforce, /isPresenceConnected\(user\?\.lastSeenAt\)/);
  assert.doesNotMatch(workforce, /90_000|5 \* 60_000/);
  const avatar = read("packages/renderer/src/components/PresenceAvatar.tsx");
  assert.match(avatar, /livePresence\(userId\)/);
});

await check("the client heartbeat follows the shared interval and feeds the live store", () => {
  const hooks = read("packages/renderer/src/features/shell/runtime-hooks.ts");
  assert.match(hooks, /setInterval\(\(\) => void beat\(\), PRESENCE_HEARTBEAT_INTERVAL_MS\)/);
  assert.match(hooks, /skipCacheInvalidation: true/);
  assert.match(hooks, /applyPresenceSnapshot\(result\?\.presence\)/);
  assert.doesNotMatch(hooks, /5 \* 60 \* 1000/);
  const routes = read("apps/server/src/domains/presence/presence-routes.ts");
  assert.match(routes, /presence: await service\.snapshot\(user, \{ canSeePeople, canSeePrivate \}\)/);
});

console.log(`${checks} presence accuracy checks passed.`);
