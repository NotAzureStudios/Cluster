// Working without a connection: what's kept, what waits, and that it reaches the server as the person who made it.
import assert from "node:assert/strict";
import fs from "node:fs";
import { withWaitingCardWork, isWaitingItem } from "../../packages/renderer/src/features/boards/waiting-card-work.ts";
import { classifyOfflineMutation } from "../../packages/renderer/src/core/offline-policy.ts";

const read = (file) => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const pattern = (source, name) => new RegExp(source.match(new RegExp(`const ${name} = /(.+)/;`))[1]);

const copies = read("packages/renderer/src/core/api/offline-copy.ts");
const readable = pattern(copies, "READABLE"), secret = pattern(copies, "PRIVATE");
const kept = (path) => readable.test(path) && !secret.test(path);
for (const path of ["/api/chat/conversations/c1/messages", "/api/projects", "/api/library/n1/live", "/api/calendar/upcoming?x=1", "/api/studio-policies/required"]) assert.ok(kept(path), path);
for (const path of ["/api/admin/users", "/api/me/inventory/keys/k/reveal", "/api/my-records", "/api/search?q=a", "/api/library/f1/permissions", "/api/projects/p1/secrets", "/api/server-config", "/api/auth/csrf"]) assert.ok(!kept(path), path);

const sync = read("apps/server/src/domains/sync/sync-routes.ts");
const exact = pattern(sync, "SAFE_BATCH_PATHS"), own = pattern(sync, "BATCH_ONLY_HEADERS");
for (const path of ["/api/chat/conversations/c1/messages", "/api/studio/tickets/t1/messages", "/api/entity-comments"]) assert.ok(exact.test(path), path);
for (const path of ["/api/chat/conversations/c1", "/api/chat/messages/m1", "/api/studio/tickets/t1", "/api/time/start", "/api/admin/approvals/a/decision"]) assert.ok(!exact.test(path), path);
assert.match(sync, /"\/api\/checklist\/"/);
// Replaying as another installation, or without the request token, used to end the session.
for (const name of ["cookie", "x-cluster-csrf", "x-cluster-device-id", "user-agent", "x-forwarded-for", "origin"]) assert.ok(!own.test(name), name);
for (const name of ["content-length", "content-type", "x-cluster-idempotency-key", "x-cluster-device-proof-signature"]) assert.ok(own.test(name), name);
assert.doesNotMatch(sync, /"x-cluster-device-id": deviceId/);

assert.equal(classifyOfflineMutation({ method: "POST" }).safety, "safe");
assert.equal(classifyOfflineMutation({ method: "PATCH" }).safety, "online_only");

const row = (id, method, path, body) => ({ id: `offline-${id}`, method, path, body, createdAt: 0 });
const card = withWaitingCardWork({ checklistItems: [{ id: "a", text: "A", completed: false }, { id: "b", text: "B", completed: false }], comments: [] }, [
  row(1, "PATCH", "/api/checklist/a", { completed: true }), row(2, "DELETE", "/api/checklist/b"), row(3, "POST", "/api/cards/k/checklist", { text: "C" }), row(4, "POST", "/api/cards/k/comments", { body: "Hi" }),
], { id: "u" });
assert.deepEqual(card.checklistItems.map((item) => [item.text, item.completed]), [["A", true], ["C", false]]);
assert.ok(isWaitingItem(card.comments[0]) && card.comments[0].body === "Hi");

const worker = read("apps/web/public/cluster-sw.js");
assert.match(worker, /cluster-offline-files\.json/);
assert.match(read("apps/host-go/gateway.go"), /cluster-offline-files\.json/);
// Signing out leaves nothing to open.
assert.match(read("packages/renderer/src/core/api/cache.ts"), /forgetSession\(\);\s*setOfflineScope\("anonymous"\)/);
console.log("offline: kept copies, waiting changes and replay checks passed");
