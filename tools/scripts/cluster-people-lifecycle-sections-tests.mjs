// Onboarding and Offboarding are one admin-only page, "Onboarding &
// offboarding", among the People pages in Admin beside Users. Each keeps its
// own panel as a tab. Older Studio settings links open the matching tab.
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (path) => fs.readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const state = read("packages/renderer/src/features/settings/studio-settings-state.ts");
const page = read("packages/renderer/src/features/settings/StudioSettingsPage.tsx");
const systems = read("packages/renderer/src/features/settings/StudioSystemsSettingsSection.tsx");
const onboarding = read("packages/renderer/src/features/settings/StudioOnboardingPanel.tsx");
const offboarding = read("packages/renderer/src/features/settings/StudioOffboardingPanel.tsx");
const lifecycle = read("packages/renderer/src/features/settings/PeopleLifecyclePanel.tsx");
const frame = read("packages/renderer/src/features/admin/AdminFrame.tsx");
const navigation = read("packages/renderer/src/core/navigation.ts");
const app = read("packages/renderer/src/features/application/ClusterApplication.tsx");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("the People pages are Users, Departments, Roles and one lifecycle page", /PEOPLE_SETTINGS_SECTIONS: readonly StudioSettingsSection\[\] = \["departments", "roles", "lifecycle"\]/.test(state) && /section: "admin", label: "Users"/.test(state) && /section: "lifecycle", label: "Onboarding & offboarding"/.test(state));
check("Studio settings no longer lists people pages", !/id: "people", label: "People & access"/.test(state));
check("Admin lists the People pages under one entry", /label: "People", icon: "users", group: "", pages: PEOPLE_ADMIN_PAGES/.test(frame));
check("the lifecycle page is admin-only in the navigation and the content", /"studioSystems", "lifecycle"\]/.test(state) && /section === "lifecycle" && currentUser\.isAdmin && <PeopleLifecyclePanel/.test(page));
check("onboarding and offboarding are tabs of one page", /<StudioOnboardingPanel \/> : <StudioOffboardingPanel \/>/.test(lifecycle));
check("old Studio links open the People page and tab", /section === "onboarding" \|\| section === "offboarding"\) return \{ section: "lifecycle", subsection: section \}/.test(state) && /route === "studioSettings" \? legacyStudioPeopleTarget\(input\.section\)/.test(navigation));
check("the People pages render inside Admin", /isPeopleSettingsSection\(routeSection\) && activeUser\.isAdmin \? adminFramed\(\s*<LazyStudioSettingsPage\s*scope="people"/.test(app));
check("Forms & policies no longer carries them", !/StudioOnboardingPanel|StudioOffboardingPanel|value: "onboarding"|value: "offboarding"/.test(systems));
check("a new onboarding version starts from the current steps", /function startNewVersion\(plan: Plan\)/.test(onboarding) && /resourceId: step\.resourceId/.test(onboarding));
check("application forms aren't offered as onboarding steps", /form\.purpose !== "application"/.test(onboarding));
check("progress loads with the plan as a read", /void loadReport\(current\.id, false, true\)\.catch\(setActionError\)/.test(onboarding));
check("offboarding still confirms with OFFBOARD and RETURN", /confirmation: "OFFBOARD"/.test(offboarding) && /confirmation: "RETURN"/.test(offboarding));
check("completing waits for equipment to be recorded", /disabled=\{busy \|\| \(selected\.equipmentStatus === "pending" && equipmentNeeded\)\}/.test(offboarding));
check("the idle Studio Save button is hidden here", /dirty \|\| section !== "lifecycle" \?/.test(page));

console.log(`People lifecycle sections: ${passed}/${passed} passed`);
