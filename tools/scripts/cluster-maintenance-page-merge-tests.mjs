// Admin's Maintenance tools and Server settings' Updates page are one page:
// Server settings > Updates & maintenance. Old Admin Maintenance links land there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (name) => readFileSync(name, "utf8");
const nav = read("packages/renderer/src/features/admin/admin-workspace-state.ts");
const admin = read("packages/renderer/src/features/admin/AdminWorkspacePage.tsx");
const server = read("packages/renderer/src/features/settings/ServerConfigPage.tsx");
const tools = read("packages/renderer/src/features/settings/ServerMaintenanceTools.tsx");
const ops = read("packages/renderer/src/features/operations/modules/operations-admin.tsx");
const app = read("packages/renderer/src/features/application/ClusterApplication.tsx");

const healthTabs = nav.slice(nav.indexOf("export const ADMIN_HEALTH_TABS"), nav.indexOf("] as const", nav.indexOf("export const ADMIN_HEALTH_TABS")));
assert.doesNotMatch(healthTabs, /id: "maintenance"/, "Admin Health has no Maintenance tab");
assert.match(nav, /if \(requested === "maintenance"\) return "maintenance";/, "old Maintenance section is kept long enough to redirect");
assert.match(admin, /if \(adminSection !== "maintenance"\) return;\s*if \(onOpenServerMaintenance\) onOpenServerMaintenance\(\);/, "Admin sends Maintenance on to Server settings");
assert.doesNotMatch(admin, /AdminMaintenanceToolsPanel/, "Admin no longer renders the tools");
assert.doesNotMatch(ops, /AdminMaintenanceToolsPanel/, "tools have one home");
assert.match(app, /onOpenServerMaintenance=\{\(\) => setScreen\("serverConfig", \{ section: "maintenance" \}\)\}/);

assert.match(server, /\{ id: "maintenance", label: "Updates & maintenance", icon: "tools" \}/, "one menu entry, same id so old links still work");
assert.equal((server.match(/<ServerMaintenanceTools /g) || []).length, 1);
const section = server.slice(server.indexOf('{section === "maintenance" && ('), server.indexOf('{section === "security" && ('));
for (const part of ["<ServerUpdateControls", 'renderSectionFields("maintenance")', "Preview saved windows", "Maintenance transition preflight", "<ServerMaintenanceTools"]) {
  assert.ok(section.includes(part), `Updates & maintenance page includes ${part}`);
}
// What the server is doing comes first; settings are folded under it.
assert.ok(section.indexOf("<ServerMaintenanceTools") < section.indexOf("settingsBlock("), "health is above the settings");
assert.ok(section.indexOf("settingsBlock(") < section.indexOf('renderSectionFields("maintenance")'), "settings are folded");
assert.equal((server.match(/settingsBlock\(/g) || []).length, 6, "five sections use it");
assert.match(tools, /label: "Back up nightly"/, "backups that are off can be turned on where that's shown");
for (const action of ["search-rebuild", "storage-verify", "data-integrity", "storage-lifecycle", "backup-create", "backup-verify", "restore-drill", "retry-failed", "media-reprocess", "integration-diagnostics", "collaboration-diagnostics", "database-optimize", "history-prune", "diagnostics"]) {
  assert.match(tools, new RegExp(`(?:"${action}"|\\b${action}): async \\(\\) =>`), `tool ${action} kept`);
  assert.ok(tools.includes(`key: "${action}"`), `tool ${action} is on the page`);
}
console.log("PASS: maintenance tools and updates are one Server settings page; old Admin Maintenance link redirects.");
