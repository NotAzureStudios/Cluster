import type { FastifyRequest } from "fastify";

export type LibraryAccessLevel = "view" | "contribute" | "edit" | "manage";

export type LibraryAccessContext = {
  user: any | null;
  decorated: any;
  rules: any[];
  folderPermissions: any[];
  folderParents: Map<string, string | null>;
};

export type LibraryAccessExplanation = {
  allowed: boolean;
  required: LibraryAccessLevel;
  effectiveAccess: LibraryAccessLevel | "none";
  reasonCode: "AUTH_REQUIRED" | "ADMIN_OVERRIDE" | "OWNER" | "FOLDER_GRANT" | "TARGET_POLICY" | "DENY";
  contributors: Array<{ kind: string; id?: string | null; access?: string | null; inherited?: boolean; via?: "person" | "team" | "department"; viaName?: string | null; detail: string }>;
};

type LibraryAccessDependencies = {
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any | null>;
  decorateUserForClient: (user: any) => Promise<any>;
  hasTargetAccess: (
    user: any,
    role: string | null | undefined,
    targetKind: string,
    targetId: string,
    project: any | null | undefined,
    rules: any[],
    minimum?: string,
  ) => boolean;
};

const FOLDER_ACCESS_RANK: Record<string, number> = { none: 0, view: 1, contribute: 2, edit: 3, manage: 4 };
const ACCESS_BY_RANK: Array<LibraryAccessLevel | "none"> = ["none", "view", "contribute", "edit", "manage"];

/**
 * Canonical Library item authorization, including inherited folder ACLs.
 *
 * Cross-domain features must use this service rather than infer access from
 * paths, ownership strings, or project membership alone. 9E additionally
 * exposes explainable access evidence for the Library permission inspector.
 */
export function createLibraryAccessService({ prisma, getCurrentUser, decorateUserForClient, hasTargetAccess }: LibraryAccessDependencies) {
  const contextCache = new WeakMap<FastifyRequest, Promise<LibraryAccessContext>>();
  const itemCache = new WeakMap<FastifyRequest, Map<string, Promise<any | null>>>();

  async function contextForUser(user: any | null, db: any = prisma, options: { strict?: boolean } = {}): Promise<LibraryAccessContext> {
    // Streaming visibility is security-sensitive: a failed ACL/folder read must
    // abort delivery, not silently grant inherited project visibility.
    const decorated = await decorateUserForClient(user);
    if (options.strict && user && !decorated?.isAdmin) {
      if (typeof (db as any).accessRule?.findMany !== "function"
        || typeof (db as any).folderPermission?.findMany !== "function"
        || typeof (db as any).libraryItem?.findMany !== "function") throw new Error("Library access providers are unavailable.");
    }
    // Strict reads fail closed on errors. A missing team or department source can
    // only withhold grants, never add them, so it reads as empty.
    const read = async (query: () => Promise<any>) => {
      try { return await query(); } catch (error) { if (options.strict && !(error instanceof TypeError)) throw error; return []; }
    };
    const member = user && !decorated?.isAdmin;
    // Folder grants can name the person, a team they're on, or their department.
    const [teamRows, employmentRows] = member ? await Promise.all([
      read(() => (db as any).studioTeamMember.findMany({ where: { userId: user.id, archived: false, team: { archived: false } }, select: { teamId: true } })),
      // The primary department and any others they're in.
      read(async () => {
        const [employment, extra] = await Promise.all([
          (db as any).employment.findMany({ where: { userId: user.id, active: true }, select: { departmentId: true } }),
          (db as any).userDepartment?.findMany ? (db as any).userDepartment.findMany({ where: { userId: user.id }, select: { departmentId: true } }) : [],
        ]);
        return [...employment, ...extra].map((row: any) => row.departmentId).filter(Boolean);
      }),
    ]) : [[], []];
    const teamIds = (teamRows as any[]).map((row) => String(row.teamId));
    const departmentIds = (employmentRows as any[]).map(String);
    const [rules, folderPermissions, folderRows] = await Promise.all([
      decorated?.isAdmin
        ? Promise.resolve([])
        : (options.strict
          ? (db as any).accessRule.findMany({ where: { status: "active" } })
          : ((db as any).accessRule?.findMany?.({ where: { status: "active" } }).catch(() => []) || Promise.resolve([]))),
      member
        ? read(() => (db as any).folderPermission.findMany({
          where: { access: { not: "none" }, OR: [{ userId: user.id }, ...(teamIds.length ? [{ teamId: { in: teamIds } }] : []), ...(departmentIds.length ? [{ departmentId: { in: departmentIds } }] : [])] },
          include: { team: { select: { name: true } }, department: { select: { name: true } } },
        }))
        : Promise.resolve([]),
      member
        ? read(() => (db as any).libraryItem.findMany({ where: { type: "folder", status: { notIn: ["archived", "trashed"] } }, select: { id: true, parentId: true } }))
        : Promise.resolve([]),
    ]);
    const folderParents = new Map<string, string | null>((folderRows as any[]).map((folder) => [String(folder.id), folder.parentId ? String(folder.parentId) : null]));
    return { user, decorated, rules, folderPermissions, folderParents };
  }

  async function accessContext(request: FastifyRequest): Promise<LibraryAccessContext> {
    let pending = contextCache.get(request);
    if (!pending) {
      pending = getCurrentUser(request).then((user) => contextForUser(user));
      contextCache.set(request, pending);
    }
    return pending;
  }

  /** The strongest grant reaching this item from its folder or any ancestor, through the person, a team or their department. */
  function folderPermissionTrace(context: LibraryAccessContext, item: any) {
    if (!context.user || context.decorated?.isAdmin) return null;
    const directFolderId = item?.type === "folder" ? String(item.id) : item?.parentId ? String(item.parentId) : null;
    let folderId: string | null = directFolderId;
    const visited = new Set<string>();
    let best: { permission: any; sourceFolderId: string; inherited: boolean; rank: number } | null = null;
    while (folderId && !visited.has(folderId)) {
      visited.add(folderId);
      for (const permission of context.folderPermissions) {
        if (String(permission.folderId) !== folderId) continue;
        const rank = FOLDER_ACCESS_RANK[String(permission.access)] ?? 0;
        // Legacy "none" rows never block; nearer grants win ties.
        if (rank > 0 && (!best || rank > best.rank)) best = { permission, sourceFolderId: folderId, inherited: folderId !== directFolderId, rank };
      }
      folderId = context.folderParents.get(folderId) || null;
    }
    return best;
  }

  function folderPermissionFor(context: LibraryAccessContext, item: any) {
    return folderPermissionTrace(context, item)?.permission || null;
  }

  function explainAccess(context: LibraryAccessContext, item: any, minimum: LibraryAccessLevel = "view"): LibraryAccessExplanation {
    if (!context.user || !item) return { allowed: false, required: minimum, effectiveAccess: "none", reasonCode: "AUTH_REQUIRED", contributors: [{ kind: "authentication", detail: "A signed-in Cluster identity is required." }] };
    if (context.decorated?.isAdmin) return { allowed: true, required: minimum, effectiveAccess: "manage", reasonCode: "ADMIN_OVERRIDE", contributors: [{ kind: "workspace-admin", id: context.user.id, access: "manage", detail: "Workspace administration grants Library management access." }] };
    if (["data-export", "data-export-root"].includes(String(item.source || ""))) {
      const allowed = item.ownerId === context.user.id;
      return { allowed, required: minimum, effectiveAccess: allowed ? "manage" : "none", reasonCode: allowed ? "OWNER" : "DENY", contributors: [{ kind: "private-generated-artifact", id: item.id, access: allowed ? "manage" : "none", detail: allowed ? "Private generated artifacts are available only to their owner." : "This generated artifact belongs to another user." }] };
    }
    // A personal color palette is its owner's alone.
    if (String(item.source || "") === "personal-palette") {
      const allowed = item.ownerId === context.user.id;
      return { allowed, required: minimum, effectiveAccess: allowed ? "manage" : "none", reasonCode: allowed ? "OWNER" : "DENY", contributors: [{ kind: "personal-palette", id: item.id, access: allowed ? "manage" : "none", detail: allowed ? "Personal palettes are available only to their owner." : "This personal palette belongs to another user." }] };
    }
    if (item.ownerId === context.user.id) return { allowed: true, required: minimum, effectiveAccess: "manage", reasonCode: "OWNER", contributors: [{ kind: "owner", id: context.user.id, access: "manage", detail: "Library ownership grants management access unless a stronger Records policy applies." }] };
    const levels: LibraryAccessLevel[] = ["manage", "edit", "contribute", "view"];
    const effective = levels.find((level) => hasTargetAccess(context.user, context.decorated?.workspaceRole, "library", item.id, item.project || null, context.rules, level)) || "none";
    // Folder grants add access on top of project, role and team policy; the stronger one applies.
    const trace = folderPermissionTrace(context, item);
    const grantRank = trace ? FOLDER_ACCESS_RANK[String(trace.permission.access)] ?? FOLDER_ACCESS_RANK.none : -1;
    if (trace && grantRank >= (FOLDER_ACCESS_RANK[effective] ?? 0)) {
      const required = FOLDER_ACCESS_RANK[minimum] ?? FOLDER_ACCESS_RANK.view;
      const grantAccess = ACCESS_BY_RANK[Math.max(0, Math.min(ACCESS_BY_RANK.length - 1, grantRank))];
      return {
        allowed: grantRank >= required,
        required: minimum,
        effectiveAccess: grantAccess,
        reasonCode: "FOLDER_GRANT",
        contributors: [{
          kind: "folder-grant", id: trace.sourceFolderId, access: String(trace.permission.access), inherited: trace.inherited,
          via: trace.permission.teamId ? "team" : trace.permission.departmentId ? "department" : "person",
          viaName: trace.permission.team?.name || trace.permission.department?.name || null,
          detail: `${trace.permission.teamId ? `Added through the ${trace.permission.team?.name || ""} team` : trace.permission.departmentId ? `Added through the ${trace.permission.department?.name || ""} department` : "Added"}${trace.inherited ? " on a parent folder" : " to this folder"}.`,
        }],
      };
    }
    const allowed = effective !== "none" && (FOLDER_ACCESS_RANK[effective] ?? 0) >= (FOLDER_ACCESS_RANK[minimum] ?? 1);
    return {
      allowed,
      required: minimum,
      effectiveAccess: effective,
      reasonCode: allowed ? "TARGET_POLICY" : "DENY",
      contributors: [{ kind: "authorization-policy", id: item.id, access: effective, detail: allowed ? "Project, role, team, or explicit access policy grants this level." : "No active ownership, folder, project, role, team, or explicit grant satisfies the requested level." }],
    };
  }

  function visibleFor(context: LibraryAccessContext, item: any, minimum: LibraryAccessLevel = "view") {
    return explainAccess(context, item, minimum).allowed;
  }

  async function canAccessItem(request: FastifyRequest, item: any, minimum: LibraryAccessLevel = "view") {
    return visibleFor(await accessContext(request), item, minimum);
  }

  async function filterItems(request: FastifyRequest, items: any[], minimum: LibraryAccessLevel = "view") {
    const context = await accessContext(request);
    return items.filter((item) => visibleFor(context, item, minimum));
  }

  async function loadItem(request: FastifyRequest, itemId: string) {
    let requestItems = itemCache.get(request);
    if (!requestItems) {
      requestItems = new Map();
      itemCache.set(request, requestItems);
    }
    const existing = requestItems.get(itemId);
    if (existing) return existing;
    const lookup: Promise<any | null> = Promise.resolve(prisma.libraryItem.findUnique({
      where: { id: itemId },
      include: { project: { include: { memberships: { where: { status: "active" } } } } },
    })).catch(() => null);
    requestItems.set(itemId, lookup);
    return lookup;
  }

  async function canAccessItemId(
    request: FastifyRequest,
    itemId: string,
    minimum: LibraryAccessLevel = "view",
    scope?: { projectId?: string | null; includeGlobal?: boolean },
  ) {
    const item = await loadItem(request, itemId);
    if (!item) return false;
    if (scope?.projectId && item.projectId !== scope.projectId && !(scope.includeGlobal && item.projectId == null)) return false;
    return canAccessItem(request, item, minimum);
  }

  return {
    accessContext,
    contextForUser,
    folderPermissionFor,
    folderPermissionTrace,
    explainAccess,
    visibleFor,
    canAccessItem,
    canAccessItemId,
    filterItems,
    folderAccessRank: FOLDER_ACCESS_RANK,
  };
}

export type LibraryAccessService = ReturnType<typeof createLibraryAccessService>;
