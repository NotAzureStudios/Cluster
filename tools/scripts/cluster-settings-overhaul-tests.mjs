// The rebuilt settings pages: policies can be edited after they exist, every setting offered is one the server knows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const contracts = read("packages/shared/src/studio-systems-contracts.ts"), routes = read("apps/server/src/domains/studio-systems/studio-systems-routes.ts");
assert.match(contracts, /export const studioPolicyUpdateSchema/);
const patch = routes.slice(routes.indexOf('app.patch("/api/studio-systems/policies/:policyId"'));
assert.ok(patch.length < routes.length && /studioPolicyUpdateSchema/.test(patch.slice(0, 900)), "policies are edited through one checked route");
const state = read("packages/renderer/src/features/settings/studio-settings-state.ts"), page = read("packages/renderer/src/features/settings/StudioSettingsPage.tsx");
for (const [, list] of state.matchAll(/sections: \[([^\]]*)\]/g)) for (const [, section] of list.matchAll(/"(\w+)"/g)) assert.ok(page.includes(`section === "${section}"`), `${section} has a page`);
for (const dead of ["studioProjectCodePrefix", "studioBuildArtifactRetentionDays", "studioQaRequiredForRelease"]) assert.ok(!page.includes(dead), `${dead} was never read and isn't offered`);
const sidebar = read("packages/renderer/src/features/application/modules/ApplicationSidebar.tsx"), frame = read("packages/renderer/src/features/people/PeopleFrame.tsx");
assert.match(sidebar, /"people"/);
for (const tab of ["Directory", "Users", "Departments", "Roles & permissions", "Temporary access", "Onboarding & offboarding"]) assert.ok(frame.includes(`"${tab}"`), `People has ${tab}`);
console.log("Settings overhaul tests: PASS");
