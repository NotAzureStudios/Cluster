import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { CLUSTER_PROJECT_TYPE_TEAMS, CLUSTER_TEAM_PRESETS, clusterAreaKey } from "@cluster/shared";
import { createHttpError } from "../../core/http-errors.js";
import { applyCrewAccess, syncProjectTeam } from "./project-membership.js";

/*
 * A project's crew: the teams it has (studio team presets), and who holds which of their
 * roles. A person can hold several roles; access adds up across them. Team and role keys
 * name the stages they own (project types' stage owners) and the work they pick up.
 */

const seeded = new Set<string>();

/** Studio team presets exist: the built-in ones (unless removed) plus the studio's own teams. */
export async function ensureTeamPresets(db: any, workspaceId: string) {
  if (seeded.has(workspaceId)) return;
  for (const preset of CLUSTER_TEAM_PRESETS) {
    let team = await db.studioTeam.findFirst({ where: { workspaceId, key: preset.key }, select: { id: true } });
    if (!team) {
      // A team the studio already made with this name becomes the preset.
      const named = await db.studioTeam.findFirst({ where: { workspaceId, projectId: null, name: { equals: preset.name, mode: "insensitive" } }, select: { id: true, key: true } });
      team = named
        ? await db.studioTeam.update({ where: { id: named.id }, data: { key: preset.key, areas: JSON.stringify(preset.areas) }, select: { id: true } })
        : await db.studioTeam.create({ data: { workspaceId, name: preset.name, key: preset.key, color: preset.color, areas: JSON.stringify(preset.areas), description: "Team preset" }, select: { id: true } });
      for (const [position, role] of preset.roles.entries()) {
        await db.teamRole.upsert({
          where: { teamId_name: { teamId: team.id, name: role.name } },
          update: { key: role.key, accessLevel: role.accessLevel, position },
          create: { workspaceId, teamId: team.id, name: role.name, key: role.key, accessLevel: role.accessLevel, position },
        });
      }
    }
  }
  seeded.add(workspaceId);
}

const parseAreas = (value: unknown): string[] => { try { const list = JSON.parse(String(value || "[]")); return Array.isArray(list) ? list.map(String) : []; } catch { return []; } };

function serializePreset(team: any) {
  return {
    id: team.id, key: team.key || null, name: team.name, color: team.color || null, areas: parseAreas(team.areas),
    roles: (team.roles || []).filter((role: any) => !role.archived).sort((a: any, b: any) => a.position - b.position || a.name.localeCompare(b.name))
      .map((role: any) => ({ id: role.id, key: role.key || null, name: role.name, accessLevel: role.accessLevel })),
  };
}

export async function loadCrew(db: any, projectId: string) {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true, workspaceId: true, projectType: true,
    memberships: { where: { status: "active" }, select: { userId: true, isLead: true } } } });
  if (!project) throw createHttpError("PROJECT_NOT_FOUND", "Project not found.", 404);
  if (project.workspaceId) await ensureTeamPresets(db, project.workspaceId);
  const [presets, crewTeams, assignments] = await Promise.all([
    db.studioTeam.findMany({ where: { workspaceId: project.workspaceId, projectId: null, archived: false }, include: { roles: true }, orderBy: { name: "asc" } }),
    db.projectCrewTeam.findMany({ where: { projectId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }),
    db.projectCrewRole.findMany({ where: { projectId }, select: { userId: true, teamRoleId: true } }),
  ]);
  const byPreset = new Map(presets.map((team: any) => [team.id, serializePreset(team)]));
  const holders = new Map<string, string[]>();
  for (const row of assignments) holders.set(row.teamRoleId, [...(holders.get(row.teamRoleId) || []), row.userId]);
  const suggested = new Set(CLUSTER_PROJECT_TYPE_TEAMS[String(project.projectType || "general")] || CLUSTER_PROJECT_TYPE_TEAMS.general);
  const teams = crewTeams.map((row: any) => byPreset.get(row.teamId)).filter(Boolean).map((team: any) => ({
    ...team, roles: team.roles.map((role: any) => ({ ...role, userIds: holders.get(role.id) || [] })),
  }));
  return {
    projectId,
    leadUserId: project.memberships.find((row: any) => row.isLead)?.userId || null,
    memberIds: project.memberships.map((row: any) => row.userId),
    teams,
    presets: [...byPreset.values()].map((team: any) => ({ ...team, suggested: Boolean(team.key && suggested.has(team.key)) })),
  };
}

export const crewInput = z.object({
  leadUserId: z.string().min(1).max(160),
  memberIds: z.array(z.string().min(1).max(160)).max(500).default([]),
  teamIds: z.array(z.string().min(1).max(160)).max(60),
  assignments: z.array(z.object({ userId: z.string().min(1).max(160), roleId: z.string().min(1).max(160) })).max(2000),
}).strict();

/**
 * Replaces a project's crew. Members are everyone given a role, plus the lead and anyone
 * listed without a role; access is the highest of their roles' (the lead manages).
 */
export async function saveCrew(db: any, projectId: string, input: z.infer<typeof crewInput>) {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true, workspaceId: true } });
  if (!project) throw createHttpError("PROJECT_NOT_FOUND", "Project not found.", 404);
  const roles = await db.teamRole.findMany({ where: { id: { in: [...new Set(input.assignments.map((row) => row.roleId))] }, archived: false, team: { workspaceId: project.workspaceId, projectId: null } }, select: { id: true, teamId: true } });
  const roleTeam = new Map<string, string>(roles.map((role: any) => [role.id, role.teamId]));
  const unknown = input.assignments.find((row) => !roleTeam.has(row.roleId));
  if (unknown) throw createHttpError("PROJECT_CREW_ROLE_INVALID", "That role isn't one of the studio's team roles.", 400);
  const teams = await db.studioTeam.findMany({ where: { id: { in: input.teamIds }, workspaceId: project.workspaceId, projectId: null }, select: { id: true } });
  if (teams.length !== new Set(input.teamIds).size) throw createHttpError("PROJECT_CREW_TEAM_INVALID", "That team isn't one of the studio's teams.", 400);
  const users = await db.user.findMany({ where: { id: { in: [...new Set([input.leadUserId, ...input.memberIds, ...input.assignments.map((row) => row.userId)])] }, archived: false }, select: { id: true } });
  const known = new Set(users.map((user: any) => user.id));
  if (!known.has(input.leadUserId)) throw createHttpError("PROJECT_LEAD_INVALID", "Choose an active person as the project lead.", 400);
  const assignments = input.assignments.filter((row) => known.has(row.userId));
  // A role's team is on the project, even if the list forgot it.
  const teamIds = [...new Set([...input.teamIds, ...assignments.map((row) => roleTeam.get(row.roleId)!)])];
  const memberIds = [...new Set([input.leadUserId, ...input.memberIds.filter((id) => known.has(id)), ...assignments.map((row) => row.userId)])];

  await db.$transaction(async (tx: any) => {
    await tx.projectCrewTeam.deleteMany({ where: { projectId, teamId: { notIn: teamIds } } });
    for (const [position, teamId] of teamIds.entries()) {
      await tx.projectCrewTeam.upsert({ where: { projectId_teamId: { projectId, teamId } }, update: { position }, create: { projectId, teamId, position } });
    }
    await tx.projectCrewRole.deleteMany({ where: { projectId } });
    if (assignments.length) await tx.projectCrewRole.createMany({ data: assignments.map((row) => ({ projectId, userId: row.userId, teamRoleId: row.roleId })), skipDuplicates: true });
    await tx.projectMembership.updateMany({ where: { projectId, userId: { notIn: memberIds }, status: "active" }, data: { status: "inactive", endsAt: new Date() } });
    for (const userId of memberIds) {
      const isLead = userId === input.leadUserId;
      await tx.projectMembership.upsert({
        where: { projectId_userId: { projectId, userId } },
        update: { isLead, roleKey: isLead ? "lead" : "member", status: "active", endsAt: null },
        create: { projectId, userId, isLead, roleKey: isLead ? "lead" : "member", roleLabel: isLead ? "Project Lead" : "Contributor", accessLevel: isLead ? "manage" : "contribute", allocationPercent: 100, status: "active" },
      });
    }
    await applyCrewAccess(tx, projectId);
  });
  await syncProjectTeam(db, projectId);
  return loadCrew(db, projectId);
}

/**
 * The people who own a stage or area: holders of a role whose key matches, or of any role
 * in a team whose key or areas match. Keys come from project types' stage owners.
 */
export async function crewOwners(db: any, projectId: string, keys: string[], area?: string | null): Promise<string[]> {
  const wanted = new Set(keys.map(clusterAreaKey).filter(Boolean));
  const areaKey = area ? clusterAreaKey(area) : "";
  if (!wanted.size && !areaKey) return [];
  const held = await db.projectCrewRole.findMany({ where: { projectId }, select: { userId: true, teamRole: { select: { key: true, team: { select: { key: true, areas: true } } } } } });
  const owners = held.filter((row: any) => wanted.has(String(row.teamRole.key || "")) || wanted.has(String(row.teamRole.team.key || ""))
    || (areaKey && parseAreas(row.teamRole.team.areas).map(clusterAreaKey).includes(areaKey)));
  return [...new Set<string>(owners.map((row: any) => String(row.userId)))];
}

/** The one person who owns a stage or area, or null when it's nobody or several (people pick then). */
export async function soleCrewOwner(db: any, projectId: string, keys: string[], area?: string | null) {
  const owners = await crewOwners(db, projectId, keys, area);
  return owners.length === 1 ? owners[0] : null;
}

type Dependencies = {
  app: FastifyInstance;
  prisma: any;
  enforceTargetAccess: (...args: any[]) => Promise<any>;
  /** Whether the signed-in person manages this project (loaded with its memberships). */
  canManageProject: (request: FastifyRequest, project: any) => Promise<boolean>;
};

export function registerProjectCrewRoutes({ app, prisma, enforceTargetAccess, canManageProject }: Dependencies) {
  const params = z.object({ projectId: z.string().min(1).max(160) });
  const load = async (projectId: string) => {
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { memberships: { where: { status: "active" } } } });
    if (!project) throw createHttpError("PROJECT_NOT_FOUND", "Project not found.", 404);
    return project;
  };

  app.get("/api/projects/:projectId/crew", async (request, reply) => {
    const { projectId } = params.parse(request.params);
    const project = await load(projectId);
    if (!(await enforceTargetAccess(request, reply, "project", project.id, project, "view"))) return;
    return { ok: true, canManage: await canManageProject(request, project), ...(await loadCrew(prisma, projectId)) };
  });

  app.put("/api/projects/:projectId/crew", async (request, reply) => {
    const { projectId } = params.parse(request.params);
    const project = await load(projectId);
    if (!(await enforceTargetAccess(request, reply, "project", project.id, project, "manage"))) return;
    return { ok: true, canManage: true, ...(await saveCrew(prisma, projectId, crewInput.parse(request.body || {}))) };
  });
}
