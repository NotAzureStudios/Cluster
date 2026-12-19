#!/usr/bin/env node
// Teams hold roles; a project's crew is the preset teams it uses and the people in
// each role. Roles set project access (highest wins), own stages, and default the
// assignee when exactly one person owns the work.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let count = 0;
const check = async (label, fn) => { await fn(); count += 1; console.log("PASS", label); };

const shared = await import(new URL("packages/shared/dist/index.js", root));
const { CLUSTER_TEAM_PRESETS: presets, CLUSTER_PROJECT_TYPE_TEAMS: typeTeams, clusterCrewAccessLevel, clusterAreaKey, CLUSTER_PROJECT_TOOL_IDS } = shared;

await check("Presets cover film, game and studio work with unique keys", () => {
  const keys = presets.map((team) => team.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of ["direction", "production", "writing", "editorial", "engineering", "design", "art", "qa"]) assert.ok(keys.includes(key), key);
  const roleKeys = presets.flatMap((team) => team.roles.map((role) => role.key));
  assert.equal(new Set(roleKeys).size, roleKeys.length, "role keys are unique across teams");
  for (const key of ["director", "editor", "writer", "developer"]) assert.ok(roleKeys.includes(key), key);
  for (const team of presets) {
    assert.match(team.color, /^#[0-9a-f]{6}$/i);
    for (const role of team.roles) assert.ok(["view", "contribute", "manage"].includes(role.accessLevel), role.key);
  }
});

await check("Every project type suggests only real presets", () => {
  const keys = new Set(presets.map((team) => team.key));
  for (const [type, teams] of Object.entries(typeTeams)) for (const key of teams) assert.ok(keys.has(key), `${type}: ${key}`);
});

await check("Access adds up across roles: the highest wins, no roles means contribute", () => {
  assert.equal(clusterCrewAccessLevel([]), "contribute");
  assert.equal(clusterCrewAccessLevel(["view"]), "view");
  assert.equal(clusterCrewAccessLevel(["view", "contribute"]), "contribute");
  assert.equal(clusterCrewAccessLevel(["contribute", "manage", "view"]), "manage");
  assert.equal(clusterCrewAccessLevel(["bogus"]), "contribute");
  assert.equal(clusterAreaKey(" Picture Lock "), "picture_lock");
});

await check("Crew is a project tab right after Source Control, not a settings section", () => {
  const ids = [...CLUSTER_PROJECT_TOOL_IDS];
  assert.equal(ids[ids.indexOf("source") + 1], "people");
  const page = read("packages/renderer/src/features/projects/ProjectDetailPage.tsx");
  assert.match(page, /PROJECT_SETTINGS_SECTION_IDS: readonly string\[\] = \["plan", "links", "access"\]/);
  assert.match(page, /PROJECT_SHELF_TABS: readonly string\[\] = \["media", "people"\]/);
  assert.match(page, /\{activeTab === "people" && <ProjectTeamPanel project=\{project\}/);
});

const fakeDb = (rows) => ({ projectCrewRole: { findMany: async () => rows } });
const held = (userId, roleKey, teamKey, areas = []) => ({ userId, teamRole: { key: roleKey, team: { key: teamKey, areas: JSON.stringify(areas) } } });
const { crewOwners, soleCrewOwner } = await import(new URL("apps/server/dist/domains/projects/project-crew.js", root));

await check("Stage owners match a role key, a team key, or a team's areas", async () => {
  const db = fakeDb([held("ana", "editor", "editorial", ["Picture Lock"]), held("ben", "writer", "writing"), held("ana", "assistant_editor", "editorial")]);
  assert.deepEqual(await crewOwners(db, "p", ["editor"]), ["ana"]);
  assert.deepEqual(await crewOwners(db, "p", ["writing"]), ["ben"]);
  assert.deepEqual(await crewOwners(db, "p", [], "picture lock"), ["ana"]);
  assert.deepEqual((await crewOwners(db, "p", ["editor", "writer"])).sort(), ["ana", "ben"]);
  assert.deepEqual(await crewOwners(db, "p", [], null), []);
});

await check("Work is assigned by default only when exactly one person owns it", async () => {
  assert.equal(await soleCrewOwner(fakeDb([held("ana", "qa_tester", "qa")]), "p", [], "QA"), null, "areas only count when the team lists them");
  assert.equal(await soleCrewOwner(fakeDb([held("ana", "qa_tester", "qa", ["qa"])]), "p", [], "QA"), "ana");
  assert.equal(await soleCrewOwner(fakeDb([held("ana", "qa_tester", "qa", ["qa"]), held("ben", "qa_lead", "qa", ["qa"])]), "p", [], "QA"), null);
  assert.equal(await soleCrewOwner(fakeDb([]), "p", ["editor"]), null);
});

await check("The schema and migration add crew teams and crew roles", () => {
  const schema = read("apps/server/prisma/schema.prisma");
  assert.match(schema, /model ProjectCrewTeam \{/);
  assert.match(schema, /model ProjectCrewRole \{/);
  assert.match(schema, /accessLevel\s+String\s+@default\("contribute"\)/);
  assert.match(schema, /@@unique\(\[workspaceId, key\]\)/);
  const migration = "apps/server/prisma/migrations/20261219090000_project_crew_teams/migration.sql";
  assert.ok(existsSync(new URL(migration, root)));
  const sql = read(migration);
  assert.match(sql, /CREATE TABLE "ProjectCrewTeam"/);
  assert.match(sql, /CREATE TABLE "ProjectCrewRole"/);
});

await check("Crew routes: anyone with access reads, only managers save", () => {
  const routes = read("apps/server/src/domains/projects/project-crew.ts");
  assert.match(routes, /app\.get\("\/api\/projects\/:projectId\/crew"/);
  assert.match(routes, /app\.put\("\/api\/projects\/:projectId\/crew"/);
  assert.match(routes, /PROJECT_CREW_ROLE_INVALID/);
  const team = read("apps/server/src/domains/users/team-routes.ts");
  assert.match(team, /app\.post\("\/api\/team\/teams\/:teamId\/roles"/);
  assert.match(team, /app\.patch\("\/api\/team\/roles\/:roleId"/);
  const membership = read("apps/server/src/domains/projects/project-membership.ts");
  assert.match(membership, /export async function applyCrewAccess\(tx: any, projectId: string\)/);
  assert.match(membership, /clusterCrewAccessLevel/);
});

await check("Cards and stage records default to the sole owner only when no assignee was given", () => {
  const cards = read("apps/server/src/domains/cards/card-repository.ts");
  assert.match(cards, /body\.assigneeId === undefined/);
  assert.match(cards, /soleCrewOwner\(/);
  const stages = read("apps/server/src/domains/projects/project-type-workspace-routes.ts");
  assert.match(stages, /ownerUserIds/);
  assert.match(stages, /soleCrewOwner\(/);
});

await check("People's Teams view loads studio data even when no person is selected", () => {
  const page = read("packages/renderer/src/features/people/PeoplePages.tsx");
  assert.match(page, /const studioWide = Promise\.all\(\[/);
  assert.match(page, /<TeamPresetsPanel canManage=/);
});

await check("Summaries inside a navigation row hold no nested buttons or links", () => {
  const summary = read("packages/renderer/src/components/PersonSummary.tsx");
  assert.match(summary, /contactActions && profileAction \?/);
  assert.match(summary, /profilePeek=\{avatarProfilePeek && profileAction\}/);
});

console.log(`cluster-project-crew-tests: ${count} checks passed`);
