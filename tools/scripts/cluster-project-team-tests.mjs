// Every project has its own team that follows the project's crew.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { syncProjectTeam } from "../../apps/server/src/domains/projects/project-membership.ts";

const teams = [{ id: "t0", workspaceId: "w", name: "Launch", projectId: null }];
const members = [];
let project = { id: "p1", name: "Launch", workspaceId: "w", archived: false, memberships: [{ userId: "a", isLead: true }, { userId: "b", isLead: false }] };
const db = {
  project: { findUnique: async () => project },
  studioTeam: {
    findUnique: async ({ where }) => teams.find((team) => team.projectId === where.projectId) || null,
    findFirst: async ({ where }) => teams.find((team) => team.workspaceId === where.workspaceId && team.name === where.name) || null,
    create: async ({ data }) => { const team = { id: `t${teams.length}`, ...data }; teams.push(team); return team; },
    update: async ({ where, data }) => Object.assign(teams.find((team) => team.id === where.id), data),
  },
  studioTeamMember: {
    updateMany: async ({ where, data }) => { for (const row of members) if (row.teamId === where.teamId && !where.userId.notIn.includes(row.userId)) Object.assign(row, data); },
    upsert: async ({ where, update, create }) => { const row = members.find((item) => item.teamId === where.teamId_userId.teamId && item.userId === where.teamId_userId.userId); if (row) Object.assign(row, update); else members.push({ ...create, archived: false }); },
  },
};

const team = await syncProjectTeam(db, "p1");
assert.equal(team.name, "Launch Project", "a name clash adds Project");
const created = teams.find((row) => row.projectId === "p1");
assert.equal(created.leadUserId, "a");
assert.deepEqual(members.filter((row) => !row.archived).map((row) => row.userId).sort(), ["a", "b"]);

project = { ...project, memberships: [{ userId: "b", isLead: true }] };
await syncProjectTeam(db, "p1");
assert.equal(teams.filter((row) => row.projectId === "p1").length, 1, "one team per project");
assert.equal(created.leadUserId, "b");
assert.deepEqual(members.filter((row) => !row.archived).map((row) => row.userId), ["b"], "removed crew leave the team");

const routes = readFileSync(new URL("../../apps/server/src/domains/projects/project-routes.ts", import.meta.url), "utf8");
assert.match(routes, /syncProjectTeam\(prisma, params\.projectId\)/);
const provisioning = readFileSync(new URL("../../apps/server/src/domains/projects/project-provisioning.ts", import.meta.url), "utf8");
assert.match(provisioning, /syncProjectTeam\(input\.prisma, project\.id\)/);
console.log("project team tests passed");
