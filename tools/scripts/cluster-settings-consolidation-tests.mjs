#!/usr/bin/env node
// Backups are part of Server settings → Storage, and the unused Sidebar item style setting is gone.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const models = read("packages/renderer/src/features/application/application-models/custom-admin-automation.ts");
const runtime = read("packages/renderer/src/features/application/application-runtime-ux.tsx");
const page = read("packages/renderer/src/features/settings/ServerConfigPage.tsx");
const utility = read("packages/renderer/src/features/admin/AdminUtilitySections.tsx");
const prefs = read("apps/server/src/domains/users/user-preference-routes.ts");
const visual = read("packages/renderer/src/core/visual-system.ts");
const settingsType = read("packages/renderer/src/features/application/application-models/settings-server.ts");

let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

check("Server settings has no separate Backups page", () => {
  assert.doesNotMatch(models, /export type ServerConfigSection = [^;]*"backups"/);
  assert.doesNotMatch(page, /section === "backups"/);
  assert.doesNotMatch(page, /section: "backups"/);
  assert.match(page, /\{ id: "storage", label: "Storage & backups", icon: "folder" \}/);
});
check("Older Backups links open Storage", () => {
  assert.match(runtime, /if \(value === "backups"\) return "storage";/);
  assert.match(page, /return normalizeServerConfigSection\(requested\)/);
  assert.match(utility, /"cluster-server-config-section", "storage"/);
});
check("Storage shows the backup schedule, list and actions", () => {
  assert.match(page, /const BACKUP_FIELD_KEYS = SERVER_CONFIG_FIELDS\.filter/);
  assert.match(page, /section === "storage" && \(\s*<div className="server-config-contained-v241 server-config-backups-v241">/);
  assert.match(page, /runServerBackupNow/);
  assert.match(page, /section === "storage" && <AdminConfigurationTransfer \/>/);
});
check("Sidebar item style is gone from the app", () => {
  assert.doesNotMatch(visual, /sidebarItemStyle|VisualSidebarItemStyle/);
  assert.doesNotMatch(settingsType, /sidebarItemStyle/);
});
check("Server accepts and drops a stored Sidebar item style", () => {
  assert.match(prefs, /sidebarItemStyle: z\.unknown\(\)\.optional\(\)/);
  assert.match(prefs, /RETIRED_PREFERENCE_KEYS = \[[^\]]*"sidebarItemStyle"/);
});
console.log(`${count}/5 settings consolidation checks passed`);
