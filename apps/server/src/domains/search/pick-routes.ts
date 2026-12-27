import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isExternalAccount } from "../portal/portal-boundary.js";

/*
 * What the item picker lists for projects, boards, whiteboards and cards:
 * newest first, or matching a search by name or project. Only what the person
 * can open. Library files come from the Library's own listing.
 */
const LIMIT = 100;
const querySchema = z.object({ kind: z.enum(["project", "board", "whiteboard", "card"]), q: z.string().trim().max(120).default("") });

export function registerPickRoutes({ app, prisma, authorization, getCurrentUser }: { app: FastifyInstance; prisma: any; authorization: any; getCurrentUser: (request: any) => Promise<any> }) {
  app.get("/api/pick", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." });
    if (isExternalAccount(user)) return reply.code(403).send({ ok: false, code: "FORBIDDEN", error: "That's for studio members." });
    const { kind, q } = querySchema.parse(request.query || {});
    const has = q ? { contains: q, mode: "insensitive" as const } : null;
    const project = { include: { memberships: { where: { status: "active" } } } };
    const page = { orderBy: { updatedAt: "desc" as const }, take: LIMIT * 3 };

    // Each row with the project it belongs to, which decides who sees it.
    const rows: Array<{ id: string; title: string; detail: string; project: any; boardId?: string }> = kind === "project"
      ? (await prisma.project.findMany({ where: { archived: false, ...(has ? { OR: [{ name: has }, { codename: has }, { clientName: has }] } : {}) }, ...project, ...page }))
        .map((row: any) => ({ id: row.id, title: row.name, detail: "", project: row }))
      : kind === "board"
        ? (await prisma.board.findMany({ where: { archived: false, project: { archived: false }, ...(has ? { OR: [{ name: has }, { project: { name: has } }] } : {}) }, include: { project }, ...page }))
          .map((row: any) => ({ id: row.id, title: row.name, detail: "", project: row.project }))
        : kind === "whiteboard"
          ? (await prisma.whiteboard.findMany({ where: { AND: [{ OR: [{ projectId: null }, { project: { archived: false } }] }, ...(has ? [{ OR: [{ name: has }, { project: { name: has } }] }] : [])] }, select: { id: true, name: true, project }, ...page }))
            .map((row: any) => ({ id: row.id, title: row.name, detail: "", project: row.project }))
          : (await prisma.card.findMany({
            where: { archived: false, list: { archived: false, board: { archived: false, project: { archived: false } } }, ...(has ? { OR: [{ title: has }, { list: { board: { name: has } } }] } : {}) },
            select: { id: true, title: true, list: { select: { title: true, board: { select: { id: true, name: true, project } } } } }, ...page,
          })).map((row: any) => ({ id: row.id, title: row.title, detail: `${row.list.board.name} · ${row.list.title}`, project: row.list.board.project, boardId: row.list.board.id }));

    const items = [];
    for (const row of rows) {
      if (items.length >= LIMIT) break;
      if (!(await authorization.requestCanTarget(request, kind, row.id, row.project || null, "view"))) continue;
      items.push({
        kind, id: row.id, title: row.title, detail: row.detail, ...(row.boardId ? { boardId: row.boardId } : {}),
        project: row.project ? { id: row.project.id, name: row.project.name, iconId: row.project.iconId || null, projectType: row.project.projectType || null, color: row.project.color || null } : null,
      });
    }
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, items };
  });
}
