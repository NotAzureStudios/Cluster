import { clusterCrewAccessLevel, requireClusterProjectRole, resolveClusterProjectRole } from "@cluster/shared";

export type ProjectMembershipShape = {
  userId: string;
  roleKey?: string | null;
  roleLabel?: string | null;
  allocationPercent?: number | null;
  accessLevel?: string | null;
  isLead?: boolean | null;
  status?: string | null;
  startsAt?: Date | string | null;
  endsAt?: Date | string | null;
};

export function activeProjectMemberships(project: any, now = new Date()): ProjectMembershipShape[] {
  const rows = Array.isArray(project?.memberships) ? project.memberships : [];
  return rows.filter((row: ProjectMembershipShape) => {
    if (String(row.status || "active") !== "active") return false;
    const starts = row.startsAt ? new Date(row.startsAt).getTime() : null;
    const ends = row.endsAt ? new Date(row.endsAt).getTime() : null;
    if (starts && Number.isFinite(starts) && starts > now.getTime()) return false;
    if (ends && Number.isFinite(ends) && ends <= now.getTime()) return false;
    return true;
  });
}

export function projectMembershipForUser(project: any, userId: string | null | undefined) {
  if (!userId) return null;
  return activeProjectMemberships(project).find((row) => row.userId === userId) || null;
}

export function membershipIsLead(membership: ProjectMembershipShape | null | undefined) {
  return Boolean(membership?.isLead || membership?.roleKey === "lead");
}

export type ReplaceProjectMembershipsInput = {
  projectId: string;
  memberIds: string[];
  leadId: string;
  roleLabels?: Record<string, string>;
  defaultAllocationPercent?: number;
};

/**
 * Use the caller's transaction for Project header + crew updates. Validation
 * runs before the first write so malformed roles never mutate the header.
 */
export async function writeProjectMembershipsInTransaction(tx: any, input: ReplaceProjectMembershipsInput) {
  const memberIds = Array.from(new Set(input.memberIds.filter(Boolean)));
  if (!memberIds.includes(input.leadId)) memberIds.unshift(input.leadId);
  const rows = memberIds.map((userId) => {
    const isLead = userId === input.leadId;
    const requested = requireClusterProjectRole(input.roleLabels?.[userId] || "contributor");
    const role = requireClusterProjectRole(isLead ? "lead" : requested.key === "lead" ? "contributor" : requested.key);
    return { userId, isLead, role };
  });
  await tx.projectMembership.updateMany({ where: { projectId: input.projectId, userId: { notIn: memberIds }, status: "active" }, data: { status: "inactive", endsAt: new Date() } });
  for (const { userId, isLead, role } of rows) {
    await tx.projectMembership.upsert({
      where: { projectId_userId: { projectId: input.projectId, userId } },
      update: { roleKey: role.key, roleLabel: role.label, isLead, accessLevel: role.accessLevel, status: "active", endsAt: null },
      create: { projectId: input.projectId, userId, roleKey: role.key, roleLabel: role.label, isLead, accessLevel: role.accessLevel, allocationPercent: input.defaultAllocationPercent ?? 100, status: "active" },
    });
  }
  await applyCrewAccess(tx, input.projectId);
}

/**
 * Members' access and role label follow their crew roles: the highest access of their
 * roles (the lead always manages); people without crew roles keep their project role's.
 */
export async function applyCrewAccess(tx: any, projectId: string) {
  const [memberships, held] = await Promise.all([
    tx.projectMembership.findMany({ where: { projectId, status: "active" }, select: { id: true, userId: true, isLead: true, roleKey: true } }),
    tx.projectCrewRole.findMany({ where: { projectId }, select: { userId: true, teamRole: { select: { name: true, accessLevel: true, position: true, team: { select: { name: true } } } } } }),
  ]);
  for (const membership of memberships) {
    const mine = held.filter((row: any) => row.userId === membership.userId).map((row: any) => row.teamRole);
    if (membership.isLead) {
      await tx.projectMembership.update({ where: { id: membership.id }, data: { accessLevel: "manage", roleLabel: ["Project Lead", ...mine.map((role: any) => role.name)].join(", ").slice(0, 190) } });
    } else if (mine.length) {
      const fixed = resolveClusterProjectRole(membership.roleKey);
      const levels = [...mine.map((role: any) => role.accessLevel), ...(fixed && fixed.key !== "contributor" ? [fixed.accessLevel] : [])];
      await tx.projectMembership.update({ where: { id: membership.id }, data: { accessLevel: clusterCrewAccessLevel(levels), roleLabel: mine.map((role: any) => role.name).join(", ").slice(0, 190) } });
    } else if (membership.roleKey === "member") {
      await tx.projectMembership.update({ where: { id: membership.id }, data: { accessLevel: "contribute", roleLabel: "Contributor" } });
    }
  }
  await tx.projectCrewRole.deleteMany({ where: { projectId, userId: { notIn: memberships.map((row: any) => row.userId) } } });
}


/** Standalone crew replacement for callers without a Project header update. */
export async function replaceProjectMemberships(prisma: any, input: ReplaceProjectMembershipsInput) {
  await prisma.$transaction((tx: any) => writeProjectMembershipsInTransaction(tx, input));
  return prisma.projectMembership.findMany({
    where: { projectId: input.projectId, status: "active" },
    orderBy: [{ isLead: "desc" }, { createdAt: "asc" }],
  });
}

/**
 * Every project has its own team: created with the project and kept to the
 * project's active crew, with the project lead as team lead. Teams are named
 * after the project; a clash with an existing team adds "Project".
 */
export async function syncProjectTeam(db: any, projectId: string) {
  const project = await db.project.findUnique({ where: { id: projectId }, select: { id: true, name: true, workspaceId: true, archived: true, memberships: { where: { status: "active" }, select: { userId: true, isLead: true } } } });
  if (!project?.workspaceId) return null;
  let team = await db.studioTeam.findUnique({ where: { projectId }, select: { id: true, name: true } });
  const leadUserId = project.memberships.find((row: any) => row.isLead)?.userId || null;
  if (!team) {
    const base = String(project.name || "Project").trim().slice(0, 100) || "Project";
    let name = base;
    for (let attempt = 1; await db.studioTeam.findFirst({ where: { workspaceId: project.workspaceId, name }, select: { id: true } }); attempt += 1) name = attempt === 1 ? `${base} Project` : `${base} Project ${attempt}`;
    team = await db.studioTeam.create({ data: { workspaceId: project.workspaceId, name, projectId, leadUserId, description: "The project's crew." }, select: { id: true, name: true } });
  } else await db.studioTeam.update({ where: { id: team.id }, data: { leadUserId, archived: Boolean(project.archived) } });
  const memberIds = Array.from(new Set(project.memberships.map((row: any) => String(row.userId))));
  await db.studioTeamMember.updateMany({ where: { teamId: team.id, userId: { notIn: memberIds }, archived: false }, data: { archived: true } });
  for (const userId of memberIds) {
    await db.studioTeamMember.upsert({ where: { teamId_userId: { teamId: team.id, userId } }, update: { archived: false }, create: { teamId: team.id, userId } });
  }
  return team;
}
