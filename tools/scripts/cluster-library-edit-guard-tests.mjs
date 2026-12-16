// Library generic edits cannot reach Trash or retention, and live notes stop
// retrying saves for a note that is gone and save pending edits on shutdown.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { libraryEditTouchesRetention, libraryEditTouchesTrash } from "../../apps/server/src/domains/library/library-governance.ts";

const item = { status: "active", lifecycleState: "active", legalHold: true, retentionPolicyKey: "contracts", retentionUntil: new Date("2030-01-01T00:00:00.000Z") };

// Trash: entering or leaving on either field is refused; unchanged values pass through.
assert.equal(libraryEditTouchesTrash(item, { status: "trashed" }), true);
assert.equal(libraryEditTouchesTrash(item, { lifecycleState: "trashed" }), true);
assert.equal(libraryEditTouchesTrash({ status: "trashed", lifecycleState: "trashed" }, { status: "active" }), true);
assert.equal(libraryEditTouchesTrash({ status: "trashed", lifecycleState: "trashed" }, { lifecycleState: "active" }), true);
assert.equal(libraryEditTouchesTrash({ status: "trashed", lifecycleState: "trashed" }, { status: "trashed" }), false);
assert.equal(libraryEditTouchesTrash(item, { status: "archived", lifecycleState: "deprecated" }), false);
assert.equal(libraryEditTouchesTrash(item, {}), false);

// Retention: lifting a hold, changing the deadline or the policy is refused.
assert.equal(libraryEditTouchesRetention(item, { legalHold: false }), true);
assert.equal(libraryEditTouchesRetention(item, { retentionUntil: null }), true);
assert.equal(libraryEditTouchesRetention(item, { retentionUntil: "2026-01-01T00:00:00.000Z" }), true);
assert.equal(libraryEditTouchesRetention(item, { retentionPolicyKey: "" }), true);
assert.equal(libraryEditTouchesRetention({ legalHold: false }, { legalHold: true }), true);
// The same values, in any form the client sends them, pass through.
assert.equal(libraryEditTouchesRetention(item, { legalHold: true, retentionPolicyKey: "contracts", retentionUntil: "2030-01-01T00:00:00.000Z" }), false);
assert.equal(libraryEditTouchesRetention({ legalHold: false, retentionPolicyKey: null, retentionUntil: null }, { legalHold: false, retentionPolicyKey: "", retentionUntil: "" }), false);
assert.equal(libraryEditTouchesRetention(item, { title: "Renamed" }), false);

// The generic edit route uses both guards and no longer writes retention fields.
const routes = readFileSync(new URL("../../apps/server/src/domains/library/library-routes.ts", import.meta.url), "utf8");
assert.match(routes, /libraryEditTouchesTrash\(existing, body\)/);
assert.match(routes, /libraryEditTouchesRetention\(existing, body\)/);
assert.doesNotMatch(routes, /data\.legalHold = body\.legalHold/);
assert.doesNotMatch(routes, /data\.retentionUntil = body\.retentionUntil/);
assert.match(routes, /New Library items cannot start in Trash/);
// The retention route stays the one place that writes a hold.
assert.match(routes, /app\.put\("\/api\/library\/:itemId\/retention"/);

// Live notes: a missing note is dropped, failures are capped, shutdown saves pending edits.
const live = readFileSync(new URL("../../apps/server/src/domains/library/note-live-routes.ts", import.meta.url), "utf8");
assert.match(live, /if \(!current \|\| current\.type !== "note"\) \{ abandon\(id, note\); return; \}/);
assert.match(live, /note\.failedSaves >= MAX_FAILED_SAVES/);
assert.match(live, /app\.addHook\("preClose"/);
assert.match(live, /lastEditorId: note\.lastEditorId/);

// Live streams clean up when the server ends the response itself.
for (const file of ["notifications/notification-routes.ts", "collaboration/collaboration-routes.ts"]) {
  const source = readFileSync(new URL(`../../apps/server/src/domains/${file}`, import.meta.url), "utf8");
  assert.match(source, /reply\.raw\.once\("finish", cleanup\)/, file);
}
const feed = readFileSync(new URL("../../apps/server/src/domains/changes/resource-change-routes.ts", import.meta.url), "utf8");
assert.match(feed, /if \(closed\) return;\s*heartbeat = setInterval/);

console.log("Library edit guard and live stream cleanup checks passed");
