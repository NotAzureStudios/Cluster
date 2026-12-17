// Live notes stop retrying saves for a note that is gone and save pending
// edits on shutdown. Live streams release their resources when they end.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

console.log("Live note and live stream cleanup checks passed");
