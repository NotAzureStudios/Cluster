#!/usr/bin/env node
// Ctrl+K finds contacts: live reads under the Contacts page's own visibility rule.
import assert from "node:assert/strict";

const { tsImport } = await import("tsx/esm/api");
const { searchContacts } = await tsImport("../../apps/server/src/domains/search/search-contacts.ts", import.meta.url);
let passed = 0;
async function check(name, fn) { await fn(); passed += 1; console.log(`PASS ${name}`); }

const ROWS = [
  { id: "c1", name: "Maya Ortiz", company: "Brightline Audio", role: "Producer", emails: '[{"label":"work","value":"maya@brightline.test"}]', phones: "[]", shared: true, ownerId: "u2", updatedAt: new Date("2026-12-20T10:00:00Z"), createdAt: new Date("2026-12-01T10:00:00Z") },
  { id: "c2", name: "Sam Lee", company: "", role: "", emails: "[]", phones: '[{"label":"mobile","value":"+1 555 0100"}]', shared: false, ownerId: "u1", updatedAt: new Date("2026-12-21T10:00:00Z"), createdAt: new Date("2026-12-01T10:00:00Z") },
];
function harness({ enabled = true, rows = ROWS } = {}) {
  const calls = [];
  const prisma = { contact: { findMany: async (args) => { calls.push(args); return rows; } } };
  const access = { visibleWhere: async (user) => ({ OR: [{ ownerId: user.id }, { shared: true }] }) };
  return { deps: { prisma, access, enabled: async () => enabled }, calls };
}
const me = { id: "u1" };
const ask = (deps, q, scope = "all", limit = 40) => searchContacts(deps, me, { q, scope, limit });

await check("a contact's name finds them, opening the contact", async () => {
  const h = harness();
  const results = await ask(h.deps, "maya");
  assert.equal(results[0].id, "c1");
  assert.equal(results[0].kind, "contact");
  assert.deepEqual(results[0].resource, { kind: "contact", id: "c1" });
  assert.equal(results[0].detail, "Producer · Brightline Audio");
});
await check("every search goes through the Contacts visibility rule", async () => {
  const h = harness();
  await ask(h.deps, "maya");
  assert.deepEqual(h.calls[0].where.AND[0], { OR: [{ ownerId: "u1" }, { shared: true }] });
  assert.ok(!JSON.stringify(h.calls[0].select).includes("notes"), "notes are never read for Search");
});
await check("each word must match a name, company, role, email or phone", async () => {
  const h = harness();
  await ask(h.deps, "maya bright");
  assert.equal(h.calls[0].where.AND.length, 3);
  const fields = h.calls[0].where.AND[1].OR.map((entry) => Object.keys(entry)[0]);
  assert.deepEqual(fields, ["name", "company", "role", "emails", "phones"]);
});
await check("rows that don't really match are dropped", async () => {
  const results = await ask(harness().deps, "maya");
  assert.ok(!results.some((row) => row.id === "c2"));
});
await check("contacts are only searched in All and Contacts", async () => {
  const h = harness();
  assert.equal((await ask(h.deps, "maya", "person")).length, 0);
  assert.equal((await ask(h.deps, "maya", "contact")).length, 1);
  assert.equal(h.calls.length, 1);
});
await check("work filters and other types leave contacts out", async () => {
  const h = harness();
  assert.equal((await ask(h.deps, "maya status:open")).length, 0);
  assert.equal((await ask(h.deps, "maya type:card")).length, 0);
  assert.equal((await ask(h.deps, "maya type:contact")).length, 1);
});
await check("with Contacts switched off for the studio nothing is read", async () => {
  const h = harness({ enabled: false });
  assert.equal((await ask(h.deps, "maya")).length, 0);
  assert.equal(h.calls.length, 0);
});
await check("one letter is not a search", async () => {
  const h = harness();
  assert.equal((await ask(h.deps, "m")).length, 0);
  assert.equal(h.calls.length, 0);
});
console.log(`Search contacts checks: ${passed}/${passed} passed`);
