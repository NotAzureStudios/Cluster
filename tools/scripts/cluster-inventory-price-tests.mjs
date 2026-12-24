// Prices on inventory items and domains, and the spend made from them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const extras = await tsImport("../../apps/server/src/domains/inventory/inventory-asset-extras.ts", import.meta.url);
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

const long = new Date("2024-01-05T00:00:00Z");
const asset = (fields) => ({ kind: "equipment", status: "active", purchasedOn: null, createdAt: long, updatedAt: long, projectId: null, costPeriod: "once", ...fields });
function spendRoute(admin = async () => ({})) {
  const routes = {};
  const app = new Proxy({}, { get: (_target, verb) => (path, ...rest) => { routes[`${verb} ${path}`] = rest.at(-1); } });
  const prisma = {
    studioInventoryAsset: { findMany: async () => [asset({ costCents: 200_00 }), asset({ costCents: 999_00, status: "retired" }), asset({ costCents: 120_00, costPeriod: "year", projectId: "p1" }), asset({ costCents: 5_00, costPeriod: "month" })],
      groupBy: async () => [{ kind: "physical", _count: { _all: 2 } }, { kind: "equipment", _count: { _all: 1 } }, { kind: "license", _count: { _all: 4 } }] },
    studioManagedDomain: { findMany: async () => [{ yearlyCostCents: 24_00, createdAt: long, updatedAt: long }], count: async () => 3 },
    project: { findMany: async () => [{ id: "p1", name: "Raft" }] },
  };
  extras.registerInventoryAssetExtras({ app, prisma, admin, getCurrentUser: async () => null, runtimeRoot: "/tmp" });
  return routes["get /api/admin/inventory/spend"];
}

await check("domains count as a yearly bill beside licenses", async () => {
  const spend = await spendRoute()({}, { header() {} });
  assert.equal(spend.monthlyRecurringCents, 10_00 + 5_00 + 2_00);
  assert.equal(spend.months.at(-1).totalCents, 17_00);
  assert.deepEqual(spend.projects, [{ id: "p1", name: "Raft", monthlyCents: 10_00 }, { id: "studio", name: "Studio-wide", monthlyCents: 7_00 }]);
});
await check("bought outright covers what you still own; what's missing a price is counted by section", async () => {
  const spend = await spendRoute()({}, { header() {} });
  assert.equal(spend.ownedCents, 200_00);
  assert.deepEqual(spend.unpriced, { equipment: 3, licenses: 4, domains: 3 });
});
await check("spend is for admins", async () => { assert.equal(await spendRoute(async () => null)({}, { header() {} }), undefined); });
await check("holders never see what their items cost", () => {
  const routes = read("apps/server/src/domains/inventory/studio-inventory-vault-routes.ts");
  const mine = routes.slice(routes.indexOf('app.get("/api/me/inventory/allocations"'), routes.indexOf('app.get("/api/me/inventory/keys"'));
  assert.doesNotMatch(mine, /cost/i);
});
await check("the price shows in the list, on the item, and in the No price filter", () => {
  const catalog = read("packages/renderer/src/features/inventory/AssetCatalog.tsx");
  assert.match(catalog, /className="inv-price"/); assert.match(catalog, /<AssetPrice asset/); assert.match(catalog, /\["unpriced", "No price"\]/);
  assert.match(read("apps/server/src/domains/inventory/studio-inventory-vault-routes.ts"), /query\.unpriced \? \{ costCents: null \}/);
});
await check("the migration only adds a column", () => {
  const sql = read("apps/server/prisma/migrations/20261224193000_domain_price/migration.sql");
  assert.match(sql, /ADD COLUMN "yearlyCostCents" INTEGER;/); assert.doesNotMatch(sql, /DROP|NOT NULL/);
  assert.match(read("apps/server/prisma/schema.prisma"), /yearlyCostCents\s+Int\?/);
});
console.log(`${passed} price checks passed`);
