#!/usr/bin/env node
// Static checks: Accessibility lives inside Appearance, old links still land
// there, and the Account settings sidebar shows one line per page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const registry = read("packages/renderer/src/features/settings/account-settings-registry.ts");
const page = read("packages/renderer/src/features/settings/AccountSettingsPage.tsx");
const section = read("packages/renderer/src/features/settings/AccountAccessibilitySettingsSection.tsx");
const search = read("packages/renderer/src/features/settings/account-settings-search.ts");
const runtime = read("packages/renderer/src/features/application/application-runtime-ux.tsx");
const models = read("packages/renderer/src/features/application/application-models/time-qa-build.ts");

let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`ok - ${name}`); };

check("Accessibility is no longer its own page", () => {
  assert.doesNotMatch(registry, /key: "accessibility"/);
  assert.doesNotMatch(models.match(/export type SettingsSection =[^;]*;/)[0], /"accessibility"/);
  assert.doesNotMatch(page, /section === "accessibility"/);
});

check("Accessibility controls render inside Appearance once", () => {
  const appearanceStart = page.indexOf('{section === "appearance" && (() => {');
  const appearanceEnd = page.indexOf('{section === "appearance" && <DevicePerformanceSettingsSection />}');
  assert.ok(appearanceStart > 0 && appearanceEnd > appearanceStart);
  assert.equal((page.match(/<AccountAccessibilitySettingsSection/g) || []).length, 1);
  const inside = page.slice(appearanceStart, appearanceEnd);
  assert.match(inside, /<AccountAccessibilitySettingsSection/);
});

check("Density and motion are set in one place", () => {
  assert.doesNotMatch(section, /accessibility-density|accessibility-motion|interfaceDensity|userMotionPreference" ,/);
  assert.doesNotMatch(section, /patch\("interfaceDensity"/);
  assert.doesNotMatch(section, /patch\("userMotionPreference"/);
  assert.match(page, /segmented\("interfaceDensity"/);
  assert.match(page, /segmented\("userMotionPreference"/);
});

check("Old accessibility links and search land on Appearance", () => {
  assert.match(runtime, /accessibility: "appearance"/);
  assert.match(search, /section: "appearance"[^\n]*targetId: "appearance-accessibility-v1"/);
  assert.match(section, /id="appearance-accessibility-v1"/);
  assert.doesNotMatch(search, /section: "accessibility"/);
});

check("Sidebar items carry no second line", () => {
  assert.match(page, /buildAccountSettingsSections\(\)/);
  assert.doesNotMatch(page, /detail: item\.meta/);
  assert.doesNotMatch(registry, /meta:/);
});

console.log(`${passed}/5 account settings accessibility merge checks passed`);
