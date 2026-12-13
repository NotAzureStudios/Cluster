// Onboarding and Offboarding are their own Studio settings sections under
// People & Access, admin-only, and no longer tabs inside Forms & policies.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const state = read("packages/renderer/src/features/settings/studio-settings-state.ts");
const page = read("packages/renderer/src/features/settings/StudioSettingsPage.tsx");
const systems = read("packages/renderer/src/features/settings/StudioSystemsSettingsSection.tsx");
const onboarding = read("packages/renderer/src/features/settings/StudioOnboardingPanel.tsx");
const offboarding = read("packages/renderer/src/features/settings/StudioOffboardingPanel.tsx");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("both sections sit under People & Access", /sections: \["departments", "roles", "onboarding", "offboarding"\]/.test(state));
check("both are admin-only in the navigation and the content", /"studioSystems", "onboarding", "offboarding"\]\.includes\(key\)/.test(page) && /section === "onboarding" && currentUser\.isAdmin && <StudioOnboardingPanel \/>/.test(page) && /section === "offboarding" && currentUser\.isAdmin && <StudioOffboardingPanel \/>/.test(page));
check("Forms & policies no longer carries them", !/StudioOnboardingPanel|StudioOffboardingPanel|value: "onboarding"|value: "offboarding"/.test(systems));
check("a new onboarding version starts from the current steps", /function startNewVersion\(plan: Plan\)/.test(onboarding) && /resourceId: step\.resourceId/.test(onboarding));
check("application forms aren't offered as onboarding steps", /form\.purpose !== "application"/.test(onboarding));
check("progress loads with the plan as a read", /void loadReport\(current\.id, false, true\)\.catch\(setActionError\)/.test(onboarding));
check("offboarding still confirms with OFFBOARD and RETURN", /confirmation: "OFFBOARD"/.test(offboarding) && /confirmation: "RETURN"/.test(offboarding));
check("completing waits for equipment to be recorded", /disabled=\{busy \|\| \(selected\.equipmentStatus === "pending" && equipmentNeeded\)\}/.test(offboarding));
check("the idle Studio Save button is hidden here", /dirty \|\| \(section !== "onboarding" && section !== "offboarding"\) \?/.test(page));

console.log(`People lifecycle sections: ${passed}/${passed} passed`);
