// Lightweight UI contract to prevent reintroducing the numbered flow rail
// or silently losing the ability to settle an already-staged network rollout.
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (file) => fs.readFileSync(file, "utf8");
const page = read("packages/renderer/src/features/settings/ServerConfigPage.tsx");
const domain = read("packages/renderer/src/features/domains/DomainConnect.tsx");
const nav = read("packages/renderer/src/components/CompactSectionNav.tsx");
const shell = read("packages/renderer/src/components/SettingsWorkspaceShell.tsx");
const layout = read("packages/renderer/src/features/settings/settings-workspace.css");
const native = read("apps/server-launcher-go/launcher_ui_windows.go");
const stateChip = read("packages/renderer/src/components/SettingsStateChip.tsx");
const stateChipStyle = read("packages/renderer/src/components/settings-state-chip.css");
const studio = read("packages/renderer/src/features/settings/StudioSettingsPage.tsx");
let passed = 0;
function check(condition, label) { assert.ok(condition, label); passed += 1; }
check(!page.includes("PipelineRail"), "no sequence/flow rail on Server Configuration");
check(page.includes('activeId={section}') && page.includes('items={sectionLabels.map((item) => ({'), "one flat navigation selects the server settings section");
check(!page.includes('section === "advanced"') && !page.includes('All settings'), "no All settings page duplicating the section editors");
const integrations = read("packages/renderer/src/features/admin/ProductionIntegrationAdminPages.tsx");
check(!page.includes('section === "integrations"') && integrations.includes('integrationView === "email" ? <IntegrationEmailPanel'), "email settings render on their own page in Admin → Integrations");
check(page.includes('onChange={(value) => selectSection(value as ServerConfigSection)}'), "the grouped navigation selects the concrete section");
check(shell.includes("st-nav__group") && shell.includes("SettingsShellHostContext"), "grouped nav supported by the shared settings shell");
check(page.includes('networkDeploymentPending') && page.includes('NETWORK_DEPLOYMENT_PENDING'), "409 staged rollout receives specific UI");
check(page.includes("authorizePendingRestart") && page.includes('method: "POST"'), "restart is explicitly operator-authorized");
check(page.includes("networkDeploymentPending || !changedFields.length"), "save is held while rollout is staged");
check(native.includes("verifyNativeNetworkDeployment(c.options.root)"), "interactive supervisor settles staged network rollout on readiness");
check(page.includes('id: item.id, label: item.label, icon: item.icon,'), "Server Configuration sections reuse curated semantic icons");
check(page.includes('SettingsStateChip tone="warning"') && page.includes('Network restart pending'), "restart-required state uses visible text and warning tone");
check(page.includes('Local startup verified'), "network verification is explicitly local rather than public/TLS proof");
check(!page.includes('section === "overview"') && !page.includes('{ id: "overview", label: "Overview"'), "Server settings has no Overview page; the Admin overview is the one overview");
check(studio.includes("SettingsStateChip") && studio.includes("Unsaved studio changes"), "shared state chips work outside server configuration");
check(stateChip.includes('SettingsStateTone') && stateChip.includes('children: ReactNode'), "shared chip has typed tone and text");
check(stateChipStyle.includes('color-mix') && stateChipStyle.includes('.tone-warning') && stateChipStyle.includes('.tone-danger'), "chips use restrained semantic colors");
check(layout.includes('.server-config-stat-head-v103'), "icon styling covers overview visuals");
check(domain.includes("Test connection") && domain.includes("dns-status"), "domain connect checks DNS and reachability explicitly");
console.log(`Cluster 1.0.3 Server Config UI: ${passed} source contracts passed.`);
