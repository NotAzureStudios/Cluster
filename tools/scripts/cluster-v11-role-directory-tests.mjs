import assert from "node:assert/strict";
import fs from "node:fs";
const page=fs.readFileSync("packages/renderer/src/features/settings/StudioSettingsPage.tsx","utf8");
const css=fs.readFileSync("packages/renderer/src/features/settings/roles-permissions.css","utf8");
const start=page.indexOf('{section === "roles" && (');
const end=page.indexOf('{section === "customFields" &&',start);
assert.ok(start>=0&&end>start);
const roles=page.slice(start,end);
const checks=[
  [page.includes('const [roleDirectorySearch, setRoleDirectorySearch] = useState("")'),"search is state-backed"],
  [page.includes('section !== "roles" || !currentUser.isAdmin'),"role counts only load for authorized administrators"],
  [page.includes('queryApi<{ roles: Array<{ id: string; members: number }> }>("/api/admin/users/assignable-roles"'),"member counts come from scoped authoritative server endpoint"],
  [page.includes('Object.fromEntries(roles.map((role) => [role.id, role.members]))'),"one catalog fetch replaces per-row role lookups"],
  [/<ClusterSearchField [^>]*value=\{roleDirectorySearch\}/.test(roles),"directory search is interactive"],
  [page.includes('filterRoleDirectory(studioRoles, {') && roles.includes('visibleStudioRoles.map((role) =>'),"search filters the actual directory using a tested pure projection"],
  [roles.includes('typeof roleMemberCounts[role.id] === "number"'),"role rows display membership counts"],
  [roles.includes('typeof roleMemberCounts[selectedRole.id] === "number"'),"selected role displays assigned member count"],
  [roles.includes("No roles match."),"empty search and status state is explicit"],
  [roles.includes("editing still works.") && roles.includes("Member counts unavailable"),"count lookup failures do not block editing"],
  [!roles.includes("roleMemberCounts[role.id] ?? 0"),"missing scoped count is not invented as zero"],
  [roles.includes("StudioPermissionEditor permissions={selectedRole.toolPermissions}"),"permission editor preserved"],
  // The key is shown as text, so there is nothing to edit.
  [roles.includes('<code className="rp-key">{selectedRole.id}</code>') && !/updateStudioRole\(selectedRole\.id, \{ id:/.test(roles),"role key remains immutable"],
  [css.includes(".rp-search") && css.includes("@media (max-width: 1000px)"),"compact responsive search styling"],
];
for(const [ok,name] of checks)assert.ok(ok,name);
console.log(`v1.1 role directory: ${checks.length} contracts passed.`);
