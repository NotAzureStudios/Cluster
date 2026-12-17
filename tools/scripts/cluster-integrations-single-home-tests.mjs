// Integrations are set up in one place: Admin → Integrations. Email delivery,
// outbound webhooks and the public API note used to live in Server settings
// ("API & email"); old links to that page must land on the new home.
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (file) => fs.readFileSync(file, "utf8");
const integrations = read("packages/renderer/src/features/admin/ProductionIntegrationAdminPages.tsx");
const server = read("packages/renderer/src/features/settings/ServerConfigPage.tsx");
const navigation = read("packages/renderer/src/core/navigation.ts");
const app = read("packages/renderer/src/features/application/ClusterApplication.tsx");
const runtime = read("packages/renderer/src/features/application/application-runtime-ux.tsx");
const registry = read("apps/server/src/domains/integrations/integration-provider-registry.ts");
const studio = read("packages/renderer/src/features/settings/StudioSettingsPage.tsx");
let passed = 0;
function check(condition, label) { assert.ok(condition, label); passed += 1; }

for (const id of ["connected", "catalog", "discord", "email", "push", "webhooks"]) {
  check(integrations.includes(`"${id}"`), `Integrations has a ${id} section`);
}
check(integrations.includes("<SettingsWorkspaceShell") && integrations.includes("onChange={selectView}"), "Integrations sections use the shared settings navigation");
check(integrations.includes("<IntegrationEmailPanel") && integrations.includes("<IntegrationWebhooksPanel"), "email and webhook setup render inside Integrations");
check(!server.includes('id: "integrations"') && !server.includes('section: "integrations"') && !server.includes("/api/admin/mail/") && !server.includes("/api/admin/integrations/webhooks"), "Server settings no longer sets up email or webhooks");
check(!runtime.includes('"maintenance", "integrations"'), "serverConfig no longer accepts an integrations section");
check(navigation.includes('from: { route: "serverConfig", section: "integrations" }, to: { route: "integrations", section: "email" }'), "old API & email links are redirected");
check(navigation.includes("const relocated = movedNavigationTarget(route, requestedSection)"), "hash, history and saved sessions go through the redirect");
check(app.includes("const moved = movedNavigationTarget(next, options.section)"), "in-app navigation goes through the redirect");
check(!registry.includes('"server-config:email"') && !registry.includes('"server-config:webhooks"') && !registry.includes('"server-config:public-api"'), "provider registry points at Admin Integrations");
check(registry.includes('setupSurface: "administration:email"') && registry.includes('setupSurface: "administration:webhooks"'), "provider registry names the new setup sections");
check(!studio.includes("External workflow"), "Studio Automations no longer has an External workflow card");
for (const key of ["studioIntegrationPolicy", "studioGitSyncDirection", "studioCurseForgePublishingMode", "studioWebhookEventsCsv", "studioDiscordNotifyEventsCsv"]) {
  check(!studio.includes(key), `${key} is gone (nothing read it)`);
}
console.log(`Integrations single home: ${passed} source contracts passed.`);
