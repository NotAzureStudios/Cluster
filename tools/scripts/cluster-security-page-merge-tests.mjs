// Security is one page: Server settings > Security shows the findings and
// events that used to live in Admin's Security Center, above the policy.
// Permission checks stay exactly as strict as before.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name) => readFileSync(name, "utf8");
const server = read("packages/renderer/src/features/settings/ServerConfigPage.tsx");
const panel = read("packages/renderer/src/features/admin/SecurityCenterPanel.tsx");
const admin = read("packages/renderer/src/features/admin/AdminWorkspacePage.tsx");
const adminState = read("packages/renderer/src/features/admin/admin-workspace-state.ts");
const navigation = read("packages/renderer/src/core/navigation.ts");
const app = read("packages/renderer/src/features/application/ClusterApplication.tsx");
const manifest = read("packages/shared/src/cluster-manifest.ts");
const policyRoutes = read("apps/server/src/domains/auth/studio-security-routes.ts");
const auditRoutes = read("apps/server/src/domains/audit/audit-routes.ts");

const checks = [];
const check = (name, fn) => checks.push([name, fn]);

check("Server settings Security shows findings and events once, above the policy", () => {
  const securityBlock = server.slice(server.indexOf('{section === "security" && ('), server.indexOf('{section === "storage" && ('));
  assert.match(securityBlock, /<SecurityCenterPanel posture=\{securityPosture\} \/>\s*\{renderSectionFields\("security"\)\}/);
  assert.ok(securityBlock.indexOf("<SecurityCenterPanel") < securityBlock.indexOf("Studio security policy"));
  assert.equal((server.match(/<SecurityCenterPanel\b/g) || []).length, 1);
  assert.doesNotMatch(server, /security-findings-v504/, "findings are listed once, in the panel");
});

check("the panel reuses the page's posture instead of reading it twice", () => {
  assert.match(panel, /export type SecurityPosture = \{/);
  assert.match(server, /import \{ SecurityCenterPanel, type SecurityPosture \} from "\.\.\/admin\/SecurityCenterPanel"/);
  assert.match(panel, /external \? Promise\.resolve\(null\) : api<\{ ok: true; posture: SecurityPosture \}>\("\/api\/admin\/security\/posture"\)/);
  assert.doesNotMatch(panel, /onOpenServerConfig|cluster-server-config-section/, "no link from the page to itself");
});

check("Admin no longer has its own Security Center", () => {
  assert.doesNotMatch(admin, /SecurityCenterPanel/);
  assert.doesNotMatch(adminState, /\{ id: "security-center"/);
  assert.match(adminState, /if \(requested === "security-center" \|\| requested === "permissions"\) return "approvals";/);
});

check("old Security Center links open Server settings > Security", () => {
  assert.match(navigation, /"security-center": \{ route: "serverConfig", section: "security" \}/);
  assert.match(navigation, /permissions: \{ route: "serverConfig", section: "security" \}/);
  assert.match(navigation, /if \(route === "admin" && requestedSection && Object\.prototype\.hasOwnProperty\.call\(MOVED_ADMIN_SECTIONS, requestedSection\)\)/);
});

check("who can open the page is unchanged: admins only, in the app and on the server", () => {
  assert.match(app, /\{screen === "serverConfig" && user\.isAdmin && adminFramed\(/);
  assert.match(app, /\{screen === "admin" && user\.isAdmin && adminFramed\(/);
  assert.match(manifest, /serverConfig: \{ label: "Server Configuration", group: "control", tool: "serverConfig", adminOnly: true,/);
  for (const route of ['app.get("/api/admin/security/policy"', 'app.put("/api/admin/security/policy"', 'app.get("/api/admin/security/posture"']) {
    const start = policyRoutes.indexOf(route);
    assert.ok(start >= 0, route);
    assert.match(policyRoutes.slice(start, start + 200), /const admin = await authorization\.requireAdmin\(request, reply\);\s*if \(!admin\) return;/, route);
  }
  for (const route of ['app.get("/api/security/events"', 'app.get("/api/security/events/integrity"', 'app.get("/api/security/events/export"']) {
    const start = auditRoutes.indexOf(route);
    assert.ok(start >= 0, route);
    assert.match(auditRoutes.slice(start, start + 200), /const admin = await authorization\.requireAdmin\(request, reply\);\s*if \(!admin\) return;/, route);
  }
});

check("changing policy still needs the typed confirmation, and owner-only parts stay owner-only", () => {
  assert.match(server, /confirmedRequest<\{ ok: boolean; policy: StudioSecurityPolicy; revokedSessions: number \}>\("UPDATE SECURITY POLICY", "\/api\/admin\/security\/policy", \{ method: "PUT"/);
  assert.match(policyRoutes, /if \(!requireConfirmation\(request, reply, "UPDATE SECURITY POLICY"\)\) return;/);
  assert.match(server, /\{currentUser\.workspaceRole === "owner" && <section className="panel server-config-operations-v238">/);
});

let failed = 0;
for (const [name, fn] of checks) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}\n  ${error.message}`); }
}
console.log(`${checks.length - failed}/${checks.length} security page checks passed`);
if (failed) process.exit(1);
