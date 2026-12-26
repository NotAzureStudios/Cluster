// Onboarding and Offboarding are one admin-only page, "Onboarding &
// offboarding", among the People pages in Admin beside Users. Each keeps its
// own panel as a tab. Older Studio settings links open the matching tab.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const state = read("packages/renderer/src/features/settings/studio-settings-state.ts");
const page = read("packages/renderer/src/features/settings/StudioSettingsPage.tsx");
const peopleFrame = read("packages/renderer/src/features/people/PeopleFrame.tsx");
const onboarding = read("packages/renderer/src/features/settings/StudioOnboardingPanel.tsx");
const offboarding = read("packages/renderer/src/features/settings/StudioOffboardingPanel.tsx");
const lifecycle = read("packages/renderer/src/features/settings/PeopleLifecyclePanel.tsx");
const frame = read("packages/renderer/src/features/admin/AdminFrame.tsx");
const navigation = read("packages/renderer/src/core/navigation.ts");
const app = read("packages/renderer/src/features/application/ClusterApplication.tsx");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("People has its own tabs, with one page for onboarding and offboarding", /PEOPLE_SETTINGS_SECTIONS: readonly StudioSettingsSection\[\] = \["departments", "roles", "access", "lifecycle"\]/.test(state) && /"Users"/.test(peopleFrame) && /"Temporary access"/.test(peopleFrame) && /"Onboarding & offboarding"/.test(peopleFrame));
check("Studio settings no longer lists people pages", !/id: "people", label: "People & access"/.test(state));
check("Admin no longer lists people", !/PEOPLE_ADMIN_PAGES|label: "People"/.test(frame));
check("the lifecycle page is admin-only in the navigation and the content", /section === "lifecycle" && currentUser\.isAdmin && <PeopleLifecyclePanel/.test(page));
check("onboarding and offboarding are tabs of one page", /<StudioOnboardingPanel \/> : <StudioOffboardingPanel \/>/.test(lifecycle));
check("old Studio links open the People page and tab", /section === "onboarding" \|\| section === "offboarding"\) return \{ section: "lifecycle", subsection: section \}/.test(state) && /route === "studioSettings" \? legacyStudioPeopleTarget\(input\.section\)/.test(navigation));
check("the People pages render inside the People frame", /isPeopleSettingsSection\(routeSection\) && activeUser\.isAdmin \? peopleFramed\(\s*<LazyStudioSettingsPage\s*scope="people"/.test(app));
check("a new onboarding version starts from the current steps", /function startNewVersion\(plan: Plan\)/.test(onboarding) && /resourceId: step\.resourceId/.test(onboarding));
check("application forms aren't offered as onboarding steps", /form\.purpose !== "application"/.test(onboarding));
check("progress loads with the plan as a read", /void loadReport\(current\.id, false, true\)\.catch\(setActionError\)/.test(onboarding));
check("offboarding still confirms with OFFBOARD and RETURN", /confirmation: "OFFBOARD"/.test(offboarding) && /confirmation: "RETURN"/.test(offboarding));
check("completing waits for equipment to be recorded", /disabled=\{busy \|\| \(selected\.equipmentStatus === "pending" && equipmentNeeded\)\}/.test(offboarding));

console.log(`People lifecycle sections: ${passed}/${passed} passed`);
