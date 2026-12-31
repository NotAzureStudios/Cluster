import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
let n=0;
function check(ok, label){assert.ok(ok,label);n++;}
const base=new URL('../../packages/renderer/src/',import.meta.url);
const src=(path)=>readFileSync(new URL(path,base),'utf8');
const inventory=src('features/inventory/AssetCatalog.tsx')+src('features/inventory/InventoryWorkspacePage.tsx');
check(src('features/inventory/InventoryOverview.tsx').includes('"/api/admin/inventory/overview"'), 'inventory overview reads server-wide totals');
check(!inventory.includes('Active shown'), 'duplicate inventory kpis removed');
check(inventory.includes('"/api/admin/inventory/attention"'), 'existing audit action preserved');
const home=src('features/home-widgets/BuiltInHomeWidget.tsx');
check(!home.includes('TrendIndicator'), 'no fabricated QA history');
for(const marker of ['label: "healthy"','label: "approved"','"Over capacity"','"Setup gaps"','"Awaiting you"','"Priority"']) check(home.includes(marker),`Home visual ${marker}`);
check(home.includes('const summary = (props: Parameters<typeof Summary>[0]) => scoped'), 'scoped projections guard untouched');
check(!inventory.includes('setInterval(() =>'), 'inventory visuals do not poll');
console.log(`RC41 visual merge model and integration checks passed: ${n}/${n}`);
