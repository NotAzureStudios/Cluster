// Admin and Server settings used to each have an Overview page. The Admin
// overview is now the only one; Server settings opens at its first section.
import assert from "node:assert/strict";
import fs from "node:fs";
const read = (file) => fs.readFileSync(file, "utf8");
const server = read("packages/renderer/src/features/settings/ServerConfigPage.tsx");
const routing = read("packages/renderer/src/features/application/application-runtime-ux.tsx");
const models = read("packages/renderer/src/features/application/application-models/custom-admin-automation.ts");
const navigation = read("packages/renderer/src/core/navigation.ts");
const admin = read("packages/renderer/src/features/admin/AdminWorkspacePage.tsx");
const summary = read("packages/renderer/src/features/admin/ServerRuntimeSummary.tsx");
const app = read("packages/renderer/src/features/application/ClusterApplication.tsx");
let passed = 0;
function check(condition, label) { assert.ok(condition, label); passed += 1; }
check(!server.includes('section === "overview"') && !server.includes('id: "overview"'), "Server settings has no Overview page");
check(!/ServerConfigSection = [^;]*"overview"/.test(models), "overview is not a Server settings section");
check(routing.includes(': "performance";') && !routing.includes('["overview"'), "Server settings opens at Performance");
check(/route === "serverConfig" && safeNavigationSegment\(input\.section\) === "overview"\) return createNavigationState\("admin"\)/.test(navigation), "old Server overview links open the Admin overview");
check(admin.includes("<ServerRuntimeSummary") && admin.includes("serverDetailsOpen ?"), "Admin overview carries the server status, loaded when opened");
for (const heading of ["Effective runtime", "Security state", "Action queue", "Release and collaboration"]) check(summary.includes(heading), `${heading} kept on the Admin overview`);
check(app.includes('onOpenServerSecurity={() => setScreen("serverConfig", { section: "security" })}'), "Review security opens Server settings > Security");
console.log(`Cluster one overview: ${passed} source contracts passed.`);
