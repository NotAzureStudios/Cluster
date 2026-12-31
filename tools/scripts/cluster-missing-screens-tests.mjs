#!/usr/bin/env node
// Server health, announcement scheduling and invitations: the actions the server had and no screen did.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const operations = read("apps/server/src/app/server-services-operations.ts");
const workflow = read("apps/server/src/domains/studio-systems/studio-workflow-routes.ts");
const announcements = read("packages/renderer/src/features/chat/AnnouncementTools.tsx");
const health = read("packages/renderer/src/features/settings/ServerMaintenanceTools.tsx");
const invitations = read("packages/renderer/src/features/people/PersonInvitations.tsx");
let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

check("Backups are checked in the folder they are written to", () => {
  const info = operations.slice(operations.indexOf("async function backupArtifactInfo"), operations.indexOf("async function verifyBackupManifest"));
  assert.match(info, /path\.resolve\(DATA_LAYOUT\.backupsRoot\)/);
  assert.doesNotMatch(operations, /DATA_ROOT, "backups"/);
});
check("Server health reads backups, the schedule, jobs, the database and media work", () => {
  for (const path of ["/api/admin/backups", "/api/admin/backups/schedule", "/api/admin/operations/jobs/metrics", "/api/admin/operations/database", "/api/admin/media-processing/operations"]) assert.ok(health.includes(`"${path}"`), path);
});
check("Clearing history asks first, with the confirmation the server wants", () => {
  assert.match(health, /"history-prune": async \(\) => \{\s+if \(!await confirmCluster/);
  assert.match(health, /"\/api\/admin\/maintenance\/prune", \{\}, "PRUNE AUDIT DATA"/);
});
check("Editing a draft keeps where it's posted and its banner", () => {
  const draft = workflow.slice(workflow.indexOf('announcements/:announcementId/draft"'), workflow.indexOf('app.delete("/api/studio-systems/announcements'));
  for (const field of ["channels:", "homeBanner:", "bannerEndsAt:"]) assert.ok(draft.includes(field), field);
});
check("Only an announcement nobody has received can be deleted", () => assert.match(workflow, /studioAnnouncement\.deleteMany\(\{ where: \{ id: announcementId, status: \{ in: \["draft", "scheduled"\] \} \} \}\)/));
check("Posting a scheduled announcement now takes it off the schedule first", () => assert.match(announcements, /if \(row\.status === "scheduled"\) await unschedule\(row\); await send\("POST", path\(row\.id, "\/publish"\)/));
check("The composer says how many people will get it", () => assert.match(announcements, /audience-preview/));
check("A waiting activation link can be cancelled", () => { assert.match(invitations, /row\.status === "pending" \? <ClusterButton/); assert.match(invitations, /account-invitations\/\$\{encodeURIComponent\(id\)\}\/revoke/); });

check("Restoring a backup names the database: pg_restore refuses to run without one", () => {
  const recovery = read("apps/server/src/core/database-recovery.ts");
  assert.match(recovery, /"--dbname", env\.PGDATABASE, dumpPath/);
  assert.equal((recovery.match(/command\("pg_restore"/g) || []).length, 2, "one restore, one listing");
});

// Delivery, run against the built server with a small stand-in for the database.
const { createNotificationRepository } = await import("../../apps/server/dist/domains/notifications/notification-repository.js");
const { createNotificationService } = await import("../../apps/server/dist/domains/notifications/notification-service.js");
const { announcementRecipientIds } = await import("../../apps/server/dist/domains/access/studio-audience.js");
const people = [{ id: "lead", accountType: "employee" }, { id: "artist", accountType: "employee" }, { id: "client", accountType: "client" }].map((person) => ({ ...person, archived: false, accountState: "ACTIVE", preferences: "{}" }));
const delivered = [];
const prisma = new Proxy({
  user: { findMany: async ({ where }) => people.filter((person) => (!where.id || where.id.in.includes(person.id)) && (!where.accountType || where.accountType === person.accountType)) },
  notificationInboxItem: { createManyAndReturn: async ({ data }) => data.map((row) => { delivered.push(row); return { id: String(delivered.length), ...row }; }) },
}, { get: (target, key) => target[key] ?? { findMany: async () => [], findFirst: async () => null } });
const event = (metadata) => ({ id: `event-${delivered.length}-${Math.random()}`, userId: "lead", type: "published", entityType: "announcement", entityId: "a1", title: "Playtest", message: "Friday", metadata, createdAt: new Date() });

const recipients = await createNotificationRepository(prisma).recipientUsersForActivity(event({ userIds: ["artist"] }));
check("Recipients are found whether the details arrive as text or already read", () => assert.deepEqual(recipients.map((person) => person.id), ["artist"]));
await createNotificationService({ prisma }).materialize(event(JSON.stringify({ userIds: ["lead", "artist"], notifyInbox: true, notificationSignal: "announcement", requiresAction: true })));
check("An announcement reaches the people it's for, and not the person who posted it", () => assert.deepEqual(delivered.map((row) => [row.userId, row.requiresAction]), [["artist", true]]));
delivered.length = 0;
await createNotificationService({ prisma }).materialize(event(JSON.stringify({ userIds: ["artist"], notifyInbox: true, notificationSignal: "announcement", requiresAction: true })), { historical: true });
check("Old ones are filled in as read, asking for nothing", () => { assert.equal(delivered[0].requiresAction, false); assert.ok(delivered[0].readAt); });
const reach = (channels, audience) => announcementRecipientIds(prisma, { channels, audienceJson: JSON.stringify(audience) });
const everyone = { mode: "all", targets: [] }, byName = { mode: "include", targets: [{ kind: "user", id: "client" }] };
const [studio, clients, named] = [await reach("studio", everyone), await reach("client", everyone), await reach("studio", byName)];
check("Clients get what's posted to clients or to them by name, never the studio's own", () => { assert.deepEqual(studio, ["lead", "artist"]); assert.deepEqual(clients, ["client"]); assert.deepEqual(named, ["client"]); });
console.log(`${count} screen checks passed`);
