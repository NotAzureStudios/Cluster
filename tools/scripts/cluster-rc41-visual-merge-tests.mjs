import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { summarizeLoadedProjectHealth } from '../../packages/renderer/src/features/visual-first/loaded-view-summary.ts';
let n=0;
function check(ok, label){assert.ok(ok,label);n++;}
function equal(actual,expected,label){assert.deepEqual(actual,expected,label);n++;}
const health=summarizeLoadedProjectHealth([{health:{tone:'good'},completeness:80},{health:{tone:'warning'},completeness:20},{health:{tone:'danger'},completeness:100}]);
equal(health,{total:3,healthy:1,attention:2,averageReadiness:67},'loaded project comparison');
equal(summarizeLoadedProjectHealth([]).averageReadiness,null,'unknown average is null');
equal(summarizeLoadedProjectHealth([{health:{tone:'good'},completeness:Number.NaN}]).averageReadiness,null,'invalid average is null');
equal(summarizeLoadedProjectHealth([{health:{tone:'good'},completeness:-15},{health:{tone:'good'},completeness:500}]).averageReadiness,50,'average clamps out-of-range readiness');
const base=new URL('../../packages/renderer/src/',import.meta.url);
const src=(path)=>readFileSync(new URL(path,base),'utf8');
const inventory=src('features/inventory/AssetCatalog.tsx')+src('features/inventory/InventoryWorkspacePage.tsx');
check(src('features/inventory/InventoryOverview.tsx').includes('"/api/admin/inventory/overview"'), 'inventory overview reads server-wide totals');
check(!inventory.includes('Active shown'), 'duplicate inventory kpis removed');
check(inventory.includes('"/api/admin/inventory/attention"'), 'existing audit action preserved');
const projects=src('features/projects/ProjectsPage.tsx');
check(projects.includes('Load 80 more projects from server'), 'portfolio paging control');
check(projects.includes('onOpenProject(fact.project.id)'), 'project navigation preserved');
const home=src('features/home-widgets/BuiltInHomeWidget.tsx');
check(!home.includes('TrendIndicator'), 'no fabricated QA history');
for(const marker of ['label: "healthy"','label: "approved"','"Over capacity"','"Setup gaps"','"Awaiting you"','"Priority"']) check(home.includes(marker),`Home visual ${marker}`);
check(home.includes('const summary = (props: Parameters<typeof Summary>[0]) => scoped'), 'scoped projections guard untouched');
check(!inventory.includes('setInterval(() =>'), 'inventory visuals do not poll');
console.log(`RC41 visual merge model and integration checks passed: ${n}/${n}`);
