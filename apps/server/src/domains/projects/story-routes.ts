import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { createHttpError } from "../../core/http-errors.js";
import type { ActivityRecordInput } from "../activity/activity-service.js";
import type { NoteLiveService } from "../library/note-live-routes.js";
import { createLibraryVersionSnapshot } from "../library/library-governance.js";
import { projectFolder } from "./project-folders.js";
import { parseIds } from "./project-shape.js";

/*
 * Story: chapters of scenes, and the characters, places and lore they use. Scenes and video
 * scripts are notes in the project's Library folder, so they have live editing, comments,
 * suggestions and history already; this keeps their order, their status and what they link to.
 * Who appears in a scene is read from its text, so nobody has to keep a list.
 */

type Deps = {
  app: FastifyInstance;
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any>;
  enforceTargetAccess: (...args: any[]) => Promise<any>;
  visibleProjects: (request: FastifyRequest, projects: any[]) => Promise<any[]>;
  logActivity: (input: ActivityRecordInput) => Promise<unknown>;
  noteLive: NoteLiveService;
};

const id = z.string().trim().min(1).max(160);
export const STORY_KINDS = ["character", "place", "faction", "item", "lore"] as const;
const MEMBERS = { memberships: { where: { status: "active" } } } as const;
const LIVE_NOTE = { deletedAt: null, status: { notIn: ["archived", "trashed"] } } as const;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plainWords = (text: string) => (text.replace(/\u200b/g, "").replace(/!\[[^\]]*\]\([^)]*\)(\{[^}]*\})?/g, " ").replace(/\[([^\]]*)\](\([^)]*\)|\{[^}]*\})/g, "$1").replace(/[*_~=`#>]/g, " ").match(/\S+/g) || []).length;

type Named = { id: string; name: string; aliases: string[] };
/** Which entries a text names, and how many lines each one speaks ("Mara: Hello"). */
export function storyMentions(text: string, entries: Named[]) {
  const names = entries.flatMap((entry) => [entry.name, ...entry.aliases].filter((name) => name.trim().length > 1).map((name) => ({ id: entry.id, name: name.trim() }))).sort((a, b) => b.name.length - a.name.length);
  const ids = new Set<string>(), lines: Record<string, number> = {};
  if (!names.length || !text) return { ids: [] as string[], lines };
  const of = new Map(names.map((entry) => [entry.name.toLowerCase(), entry.id]));
  const any = names.map((entry) => escape(entry.name)).join("|");
  for (const match of text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])(${any})(?![\\p{L}\\p{N}])`, "giu"))) ids.add(of.get(match[1].toLowerCase())!);
  for (const match of text.matchAll(new RegExp(`^[*_\\s]*(${any})[*_]*\\s*(?:\\([^)\\n]{1,60}\\))?\\s*:`, "gimu"))) { const who = of.get(match[1].toLowerCase())!; lines[who] = (lines[who] || 0) + 1; }
  return { ids: [...ids], lines };
}

export function registerStoryRoutes({ app, prisma, getCurrentUser, enforceTargetAccess, visibleProjects, logActivity, noteLive }: Deps) {
  async function projectFor(request: FastifyRequest, reply: FastifyReply, projectId: string, level: "view" | "contribute") {
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: MEMBERS });
    if (!project) { reply.code(404).send({ ok: false, code: "PROJECT_NOT_FOUND", error: "Project not found." }); return null; }
    return (await enforceTargetAccess(request, reply, "project", project.id, project, level)) ? project : null;
  }

  const entryView = (row: any, project: { id: string; name: string } | null) => ({
    id: row.id, projectId: row.projectId, from: project?.name || null, kind: row.kind, name: row.name, aliases: parseIds(row.aliases), summary: row.summary, details: (() => { try { return JSON.parse(row.details) || {}; } catch { return {}; } })(),
    pictureItemId: row.pictureItemId, color: row.color, position: row.position, revision: row.revision, links: row.links?.map((link: any) => ({ id: link.id, targetType: link.targetType, targetId: link.targetId })) || [],
  });

  /** The project's own entries, then those of other projects in its series this person can open. */
  async function entriesOf(request: FastifyRequest, project: any) {
    const siblings = project.seriesId ? await visibleProjects(request, await prisma.project.findMany({ where: { seriesId: project.seriesId, id: { not: project.id }, archived: false }, include: MEMBERS })) : [];
    const rows = await prisma.storyEntry.findMany({ where: { projectId: { in: [project.id, ...siblings.map((item: any) => item.id)] } }, include: { links: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
    return rows.map((row: any) => entryView(row, row.projectId === project.id ? null : siblings.find((item: any) => item.id === row.projectId))).sort((a: any, b: any) => Number(Boolean(a.from)) - Number(Boolean(b.from)));
  }

  /** What a card or file is called, for links. Missing ones are left out. */
  async function linkTitles(links: Array<{ targetType: string; targetId: string }>) {
    const of = (type: string) => [...new Set(links.filter((link) => link.targetType === type).map((link) => link.targetId))];
    const [cards, files] = await Promise.all([
      prisma.card.findMany({ where: { id: { in: of("card") }, archived: false }, select: { id: true, title: true, list: { select: { title: true, isDone: true, boardId: true } } } }),
      prisma.libraryItem.findMany({ where: { id: { in: of("library") }, ...LIVE_NOTE }, select: { id: true, title: true, type: true, mimeType: true } }),
    ]);
    return Object.fromEntries([
      ...cards.map((card: any) => [`card:${card.id}`, { title: card.title, detail: card.list.title, done: card.list.isDone, boardId: card.list.boardId }]),
      ...files.map((file: any) => [`library:${file.id}`, { title: file.title, image: String(file.mimeType || "").startsWith("image/"), type: file.type }]),
    ]);
  }

  const scriptInclude = { note: { select: { id: true, title: true, body: true, updatedAt: true } }, links: true } as const;
  function scriptView(row: any, entries: Named[]) {
    const body = row.note.body || "", found = row.kind === "scene" ? storyMentions(body, entries) : { ids: [], lines: {} };
    return {
      id: row.id, projectId: row.projectId, kind: row.kind, noteId: row.noteId, title: row.note.title, chapterId: row.chapterId, summary: row.summary, status: row.status, position: row.position,
      words: plainWords(row.kind === "video" ? spokenText(body) : body), updatedAt: row.note.updatedAt, entryIds: found.ids, lines: found.lines, links: row.links.map((link: any) => ({ id: link.id, targetType: link.targetType, targetId: link.targetId })),
    };
  }

  async function storyView(request: FastifyRequest, project: any) {
    const [entries, chapters, rows] = await Promise.all([
      entriesOf(request, project), prisma.storyChapter.findMany({ where: { projectId: project.id }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: { id: true, title: true } }),
      prisma.projectScript.findMany({ where: { projectId: project.id, kind: "scene", note: LIVE_NOTE }, include: scriptInclude, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }),
    ]);
    const scenes = rows.map((row: any) => scriptView(row, entries));
    return { ok: true as const, chapters, scenes, entries, titles: await linkTitles([...scenes, ...entries].flatMap((item: any) => item.links)) };
  }

  app.get("/api/projects/:projectId/story", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "view"); if (!project) return;
    reply.header("Cache-Control", "no-store");
    return storyView(request, project);
  });

  /** Names for highlighting and completing while writing. */
  app.get("/api/projects/:projectId/story/cast", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "view"); if (!project) return;
    reply.header("Cache-Control", "no-store");
    return { ok: true, entries: (await entriesOf(request, project)).map((entry: any) => ({ id: entry.id, kind: entry.kind, name: entry.name, aliases: entry.aliases, summary: entry.summary, pictureItemId: entry.pictureItemId, color: entry.color })) };
  });

  app.get("/api/projects/:projectId/scripts", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "view"); if (!project) return;
    const rows = await prisma.projectScript.findMany({ where: { projectId, kind: "video", note: LIVE_NOTE }, include: scriptInclude, orderBy: [{ position: "asc" }, { createdAt: "asc" }] });
    const scripts = rows.map((row: any) => scriptView(row, []));
    reply.header("Cache-Control", "no-store");
    return { ok: true, scripts, titles: await linkTitles(scripts.flatMap((item: any) => item.links)) };
  });

  // ----- Scenes and scripts -----
  app.post("/api/projects/:projectId/scripts", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "contribute"); if (!project) return;
    const user = await getCurrentUser(request);
    const body = z.object({ kind: z.enum(["scene", "video"]), title: z.string().trim().max(240).default(""), chapterId: id.nullable().optional() }).strict().parse(request.body);
    if (body.chapterId && !(await prisma.storyChapter.findFirst({ where: { id: body.chapterId, projectId }, select: { id: true } }))) throw createHttpError("STORY_CHAPTER_NOT_FOUND", "That chapter isn't there any more.", 404);
    const script = await createScript(prisma, project, { ...body, userId: user.id });
    await logActivity({ userId: user.id, projectId, type: "created", entityType: "library", entityId: script.noteId, title: body.kind === "scene" ? "Scene added" : "Script added", message: script.note.title, metadata: { notifyInbox: false } });
    return { ok: true, script: scriptView(script, []) };
  });

  async function scriptFor(request: FastifyRequest, reply: FastifyReply, scriptId: string) {
    const script = await prisma.projectScript.findUnique({ where: { id: scriptId }, include: scriptInclude });
    if (!script) { reply.code(404).send({ ok: false, code: "SCRIPT_NOT_FOUND", error: "That isn't there any more." }); return null; }
    return (await projectFor(request, reply, script.projectId, "contribute")) ? script : null;
  }

  /** Locking keeps a version of exactly what's there; unlocking starts the next draft. */
  async function setStatus(scriptId: string, status: "draft" | "review" | "locked", userId: string, note = "Locked") {
    const script = await prisma.projectScript.findUnique({ where: { id: scriptId } });
    if (!script || script.status === status) return;
    let lockedVersionId: string | null = null;
    if (status === "locked") {
      await noteLive.flush(script.noteId);
      const item = await prisma.libraryItem.findUnique({ where: { id: script.noteId } });
      if (item) lockedVersionId = (await createLibraryVersionSnapshot(prisma, item, { actorId: userId, note })).id;
    }
    await prisma.projectScript.update({ where: { id: scriptId }, data: { status, ...(status === "locked" ? { lockedVersionId } : {}) } });
    noteLive.reload(script.noteId);
  }

  app.patch("/api/project-scripts/:scriptId", async (request, reply) => {
    const { scriptId } = z.object({ scriptId: id }).parse(request.params);
    const script = await scriptFor(request, reply, scriptId); if (!script) return;
    const user = await getCurrentUser(request);
    const body = z.object({ summary: z.string().trim().max(600).nullable().optional(), status: z.enum(["draft", "locked"]).optional() }).strict().parse(request.body);
    if (body.status && script.status === "review") throw createHttpError("SCRIPT_IN_REVIEW", "It's waiting for a review. Take the review back first.", 409);
    if (body.summary !== undefined) await prisma.projectScript.update({ where: { id: scriptId }, data: { summary: body.summary || null } });
    if (body.status) await setStatus(scriptId, body.status, user.id);
    return { ok: true, script: scriptView(await prisma.projectScript.findUnique({ where: { id: scriptId }, include: scriptInclude }), []) };
  });

  // Where everything sits after a drag: chapters in order, and each scene's chapter and place.
  app.put("/api/projects/:projectId/story/order", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "contribute"); if (!project) return;
    const body = z.object({ chapters: z.array(id).max(400), scenes: z.array(z.object({ id, chapterId: id.nullable() }).strict()).max(5000) }).strict().parse(request.body);
    const chapters = new Set((await prisma.storyChapter.findMany({ where: { projectId }, select: { id: true } })).map((row: any) => row.id));
    await prisma.$transaction([
      ...body.chapters.map((chapterId, position) => prisma.storyChapter.updateMany({ where: { id: chapterId, projectId }, data: { position } })),
      ...body.scenes.map((scene, position) => prisma.projectScript.updateMany({ where: { id: scene.id, projectId, kind: "scene" }, data: { position, chapterId: scene.chapterId && chapters.has(scene.chapterId) ? scene.chapterId : null } })),
    ]);
    return storyView(request, project);
  });

  app.post("/api/projects/:projectId/story/chapters", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "contribute"); if (!project) return;
    const body = z.object({ title: z.string().trim().min(1).max(120) }).strict().parse(request.body);
    await prisma.storyChapter.create({ data: { projectId, title: body.title, position: await prisma.storyChapter.count({ where: { projectId } }) } });
    return storyView(request, project);
  });
  async function chapterFor(request: FastifyRequest, reply: FastifyReply) {
    const { chapterId } = z.object({ chapterId: id }).parse(request.params);
    const chapter = await prisma.storyChapter.findUnique({ where: { id: chapterId } });
    if (!chapter) { reply.code(404).send({ ok: false, code: "STORY_CHAPTER_NOT_FOUND", error: "That chapter isn't there any more." }); return null; }
    const project = await projectFor(request, reply, chapter.projectId, "contribute");
    return project ? { chapter, project } : null;
  }
  app.patch("/api/story-chapters/:chapterId", async (request, reply) => {
    const found = await chapterFor(request, reply); if (!found) return;
    const body = z.object({ title: z.string().trim().min(1).max(120) }).strict().parse(request.body);
    await prisma.storyChapter.update({ where: { id: found.chapter.id }, data: { title: body.title } });
    return storyView(request, found.project);
  });
  // Its scenes stay, outside any chapter.
  app.delete("/api/story-chapters/:chapterId", async (request, reply) => {
    const found = await chapterFor(request, reply); if (!found) return;
    await prisma.storyChapter.delete({ where: { id: found.chapter.id } });
    return storyView(request, found.project);
  });

  // ----- Characters and world -----
  const entryFields = {
    name: z.string().trim().min(1).max(120), aliases: z.array(z.string().trim().min(1).max(80)).max(12), summary: z.string().trim().max(600).nullable(),
    details: z.record(z.string().max(40), z.string().max(20_000)), pictureItemId: id.nullable(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable(), kind: z.enum(STORY_KINDS),
  };
  const entryData = (body: any) => ({ ...body, ...(body.aliases ? { aliases: JSON.stringify([...new Set(body.aliases)]) } : {}), ...(body.details ? { details: JSON.stringify(body.details) } : {}) });
  async function assertPicture(itemId: string | null | undefined) {
    if (itemId && !(await prisma.libraryItem.findFirst({ where: { id: itemId, mimeType: { startsWith: "image/" }, deletedAt: null }, select: { id: true } }))) throw createHttpError("STORY_PICTURE_INVALID", "Pick a picture.", 400);
  }
  app.post("/api/projects/:projectId/story/entries", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "contribute"); if (!project) return;
    const body = z.object({ ...entryFields, aliases: entryFields.aliases.optional(), summary: entryFields.summary.optional(), details: entryFields.details.optional(), pictureItemId: entryFields.pictureItemId.optional(), color: entryFields.color.optional() }).strict().parse(request.body);
    await assertPicture(body.pictureItemId);
    const entry = await prisma.storyEntry.create({ data: { projectId, position: await prisma.storyEntry.count({ where: { projectId, kind: body.kind } }), ...entryData(body) } });
    return { ...(await storyView(request, project)), entryId: entry.id };
  });
  async function entryFor(request: FastifyRequest, reply: FastifyReply) {
    const { entryId } = z.object({ entryId: id }).parse(request.params);
    const entry = await prisma.storyEntry.findUnique({ where: { id: entryId } });
    if (!entry) { reply.code(404).send({ ok: false, code: "STORY_ENTRY_NOT_FOUND", error: "That isn't there any more." }); return null; }
    const project = await projectFor(request, reply, entry.projectId, "contribute");
    return project ? { entry, project } : null;
  }
  app.patch("/api/story-entries/:entryId", async (request, reply) => {
    const found = await entryFor(request, reply); if (!found) return;
    const { expectedRevision, ...body } = z.object({ ...entryFields, expectedRevision: z.number().int() }).partial().strict().parse(request.body);
    await assertPicture(body.pictureItemId);
    const saved = await prisma.storyEntry.updateMany({ where: { id: found.entry.id, ...(expectedRevision ? { revision: expectedRevision } : {}) }, data: { ...entryData(body), revision: { increment: 1 } } });
    if (!saved.count) throw createHttpError("STORY_ENTRY_CHANGED", "Someone else just changed this. It was reloaded.", 409);
    return storyView(request, found.project);
  });
  app.delete("/api/story-entries/:entryId", async (request, reply) => {
    const found = await entryFor(request, reply); if (!found) return;
    await prisma.storyEntry.delete({ where: { id: found.entry.id } });
    return storyView(request, found.project);
  });

  // ----- Links -----
  async function linkOwner(request: FastifyRequest, reply: FastifyReply, link: { scriptId?: string | null; entryId?: string | null }) {
    const owner = link.scriptId ? await prisma.projectScript.findUnique({ where: { id: link.scriptId }, select: { projectId: true } }) : await prisma.storyEntry.findUnique({ where: { id: link.entryId! }, select: { projectId: true } });
    if (!owner) { reply.code(404).send({ ok: false, code: "STORY_LINK_OWNER", error: "That isn't there any more." }); return null; }
    return projectFor(request, reply, owner.projectId, "contribute");
  }
  app.post("/api/story-links", async (request, reply) => {
    const body = z.object({ scriptId: id.optional(), entryId: id.optional(), targetType: z.enum(["card", "library"]), targetId: id }).strict().refine((value) => Boolean(value.scriptId) !== Boolean(value.entryId)).parse(request.body);
    if (!(await linkOwner(request, reply, body))) return;
    const where = body.scriptId ? { scriptId_targetType_targetId: { scriptId: body.scriptId, targetType: body.targetType, targetId: body.targetId } } : { entryId_targetType_targetId: { entryId: body.entryId!, targetType: body.targetType, targetId: body.targetId } };
    const link = await prisma.storyLink.upsert({ where, create: body, update: {} });
    return { ok: true, link: { id: link.id, targetType: link.targetType, targetId: link.targetId }, titles: await linkTitles([link]) };
  });
  app.delete("/api/story-links/:linkId", async (request, reply) => {
    const { linkId } = z.object({ linkId: id }).parse(request.params);
    const link = await prisma.storyLink.findUnique({ where: { id: linkId } });
    if (!link) return { ok: true };
    if (!(await linkOwner(request, reply, link))) return;
    await prisma.storyLink.delete({ where: { id: linkId } });
    return { ok: true };
  });

  /** A shot, line or scene as a card on the project's first board, linked back. */
  app.post("/api/project-scripts/:scriptId/cards", async (request, reply) => {
    const { scriptId } = z.object({ scriptId: id }).parse(request.params);
    const script = await scriptFor(request, reply, scriptId); if (!script) return;
    const user = await getCurrentUser(request);
    const body = z.object({ cards: z.array(z.object({ title: z.string().trim().min(1).max(200), description: z.string().trim().max(4000).optional() }).strict()).min(1).max(100) }).strict().parse(request.body);
    const board = await prisma.board.findFirst({ where: { projectId: script.projectId, archived: false }, orderBy: { createdAt: "asc" }, include: { lists: { where: { archived: false, isDone: false }, orderBy: { position: "asc" }, take: 1 } } });
    const list = board?.lists?.[0];
    if (!board || !list) throw createHttpError("PROJECT_HAS_NO_OPEN_LIST", "The project has no board with an open list.", 409);
    const last = await prisma.card.findFirst({ where: { listId: list.id }, orderBy: { position: "desc" }, select: { position: true } });
    const cards = await prisma.$transaction(body.cards.map((card, index) => prisma.card.create({ data: { listId: list.id, title: card.title, description: card.description || `From ${script.note.title}`, position: (last?.position ?? -1) + 1 + index } })));
    await prisma.storyLink.createMany({ data: cards.map((card: any) => ({ scriptId, targetType: "card", targetId: card.id })), skipDuplicates: true });
    await logActivity({ userId: user.id, projectId: script.projectId, boardId: board.id, type: "created", entityType: "card", entityId: cards[0].id, title: cards.length === 1 ? cards[0].title : `${cards.length} cards from ${script.note.title}`, message: `From ${script.note.title}`, metadata: { notifyInbox: false } });
    return { ok: true, boardId: board.id, boardName: board.name, cardIds: cards.map((card: any) => card.id) };
  });

  return { setStatus };
}

/** The spoken half of a script: everything but headings, what's on screen (quotes) and media. */
export function spokenText(markdown: string) {
  return markdown.split("\n").filter((line) => !/^\s*(>|#|!\[|---|```)/.test(line)).join("\n");
}

const STARTS: Record<string, string> = { scene: "", video: "## Hook\n\n​\n\n> ​\n\n## Main\n\n​\n\n> ​\n\n## Ending\n\n​" };
export async function createScript(prisma: any, project: any, input: { kind: "scene" | "video"; title: string; chapterId?: string | null; userId?: string | null }) {
  const parentId = await projectFolder(prisma, project, input.kind === "scene" ? "Story" : "Scripts");
  const position = await prisma.projectScript.count({ where: { projectId: project.id, kind: input.kind } });
  const note = await prisma.libraryItem.create({ data: { projectId: project.id, parentId, ownerId: input.userId || null, creatorId: input.userId || null, lastEditorId: input.userId || null, title: input.title || (input.kind === "scene" ? `Scene ${position + 1}` : "Script"), body: STARTS[input.kind], type: "note", status: "active" } });
  return prisma.projectScript.create({ data: { projectId: project.id, kind: input.kind, noteId: note.id, chapterId: input.chapterId || null, position, createdById: input.userId || null }, include: { note: { select: { id: true, title: true, body: true, updatedAt: true } }, links: true } });
}
