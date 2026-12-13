// Inventory attention: one list of what needs action, so the overview, the
// sidebar badges and each section agree. Pure rules, no database.
import assert from "node:assert/strict";
import fs from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const rules = await tsImport("../../apps/server/src/domains/inventory/inventory-attention.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const now = new Date("2026-12-13T12:00:00Z");
const inDays = (days) => new Date(now.getTime() + days * 86_400_000);
const empty = { renewals: [], domains: [], reclaim: [], seats: [], keys: [], secrets: [], lowStock: [], approvals: { access: 0, rotations: 0 } };
const items = (sources) => rules.attentionItems({ ...empty, ...sources }, now);

// Renewals: the case the old overview missed (two expired licenses showed "All clear").
const renewals = items({ renewals: [
  { id: "l1", title: "Unreal seats", kind: "license", renewsOn: inDays(-4) },
  { id: "l2", title: "Adobe", kind: "digital", renewsOn: inDays(20) },
  { id: "e1", title: "Camera insurance", kind: "equipment", renewsOn: inDays(3) },
] });
check("a past-due license renewal is danger in Licenses", renewals[0].id === "l1" && renewals[0].tone === "danger" && renewals[0].section === "licenses" && renewals[0].reason === "Renewal was due 4d ago");
check("equipment renewals land in Equipment", renewals.find((item) => item.id === "e1").section === "equipment" && renewals.find((item) => item.id === "e1").tone === "warning");
check("a renewal three weeks out is info, not a badge", renewals.find((item) => item.id === "l2").tone === "info" && rules.attentionBySection(renewals).licenses === 1);

const domains = items({ domains: [{ id: "d1", domain: "example.dev", expiresOn: inDays(10) }, { id: "d2", domain: "old.dev", expiresOn: inDays(-1) }] });
check("domains warn two weeks out and are danger once expired", domains[0].id === "d2" && domains[0].tone === "danger" && domains[1].tone === "warning" && domains[1].reason === "Expires in 10d");

const reclaim = items({ reclaim: [
  { assetId: "cam", assetTitle: "Camera", kind: "equipment", userName: "Alex", reason: "overdue", dueAt: inDays(-2) },
  { assetId: "seat", assetTitle: "Unreal seats", kind: "license", userName: "Jules", reason: "unused" },
  { assetId: "seat2", assetTitle: "Houdini", kind: "license", userName: "Former member", reason: "left" },
] });
check("overdue gear names the holder", reclaim.some((item) => item.id === "cam" && item.reason === "Overdue from Alex" && item.tone === "danger" && item.section === "equipment"));
check("a seat held by someone who left is danger in Licenses", reclaim.some((item) => item.id === "seat2" && item.tone === "danger" && item.section === "licenses"));
check("an unused seat is info only", reclaim.find((item) => item.id === "seat").tone === "info");

const keys = items({ keys: [
  { poolId: "p1", poolTitle: "Steam keys", expiresAt: inDays(-1) },
  { poolId: "p1", poolTitle: "Steam keys", expiresAt: inDays(2) },
  { poolId: "p1", poolTitle: "Steam keys", expiresAt: inDays(5) },
] });
check("keys are grouped into one line per pool", keys.length === 1 && keys[0].reason === "1 key expired, 2 expiring" && keys[0].tone === "danger");

const seats = items({ seats: [{ assetId: "l9", assetTitle: "Figma", userName: "Alex", expiresAt: inDays(0) }] });
check("a seat expiring today says so", seats[0].reason === "Alex's seat expires today" && seats[0].tone === "warning");

const stock = items({ lowStock: [{ id: "s1", title: "SD cards", stockOnHand: 0 }, { id: "s2", title: "Tape", stockOnHand: 2 }] });
check("out of stock is danger, low stock a warning", stock[0].id === "s1" && stock[0].tone === "danger" && stock[1].reason === "2 left");

const approvals = items({ approvals: { access: 2, rotations: 1 } });
check("pending approvals become one line", approvals.length === 1 && approvals[0].title === "3 requests to review" && approvals[0].reason === "2 access, 1 secret rotation");
check("nothing pending, no approvals line", items({}).length === 0);

const mixed = items({ renewals: [{ id: "a", title: "A", kind: "license", renewsOn: inDays(25) }], domains: [{ id: "d", domain: "z.dev", expiresOn: inDays(-3) }], lowStock: [{ id: "s", title: "Tape", stockOnHand: 1 }] });
check("danger first, then warnings, then info", mixed.map((item) => item.tone).join() === "danger,warning,info");

const twice = rules.attentionBySection(items({ reclaim: [{ assetId: "x", assetTitle: "X", kind: "equipment", userName: "A", reason: "overdue" }], lowStock: [{ id: "x", title: "X", stockOnHand: 0 }] }));
check("one item with two problems counts once", twice.equipment === 1);

check("every item carries a short badge for rows and panels", [...renewals, ...domains, ...reclaim, ...keys, ...seats, ...stock, ...approvals].every((item) => typeof item.badge === "string" && item.badge.length > 0 && item.badge.length <= 18));
check("badges read as status, not sentences", renewals[0].badge === "Renewal overdue" && reclaim.find((item) => item.id === "cam").badge === "Overdue" && stock[0].badge === "Out of stock");
const lateEvening = rules.attentionItems({ ...empty, renewals: [{ id: "d", title: "Date-only", kind: "license", renewsOn: "2026-12-09T12:00:00.000Z" }] }, new Date("2026-12-13T23:30:00Z"));
check("date-only fields count whole calendar days", lateEvening[0].reason === "Renewal was due 4d ago");

const route = fs.readFileSync(new URL("../../apps/server/src/domains/inventory/inventory-asset-extras.ts", import.meta.url), "utf8");
check("the route skips seats already listed for reclaim", /seatRows\.filter\(\(row: any\) => !reclaim\.some/.test(route));
check("key-backed secrets are not counted as Secrets", (route.match(/inventoryKey: \{ is: null \}/g) || []).length >= 2);
check("the reclaim list and attention share one query", /items: await reclaimRows\(prisma\)/.test(route) && /reclaimRows\(prisma, now\)/.test(route));

console.log(`Inventory attention: ${passed}/${passed} passed`);
