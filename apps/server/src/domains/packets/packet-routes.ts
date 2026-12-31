import { Readable } from "node:stream";
import { z } from "zod";
import { PACKET_KINDS, packetSettingsSchema, studioAudienceSchema, studioFormSubmissionSchema, studioPolicyAcceptanceSchema } from "@cluster/shared";
import { isExternalAccount, readPortalSettings } from "../portal/portal-boundary.js";
import { sendStoredResource } from "../media/resource-delivery.js";
import { serializeStudioForm, serializeStudioFormVersion } from "../studio-systems/studio-form-runtime.js";
import { reconcileStudioKnowledgeAssignments } from "../studio-systems/studio-knowledge-runtime.js";
import { zipNames, zipStream, type ZipEntry } from "../../core/zip-stream.js";
import { packetReaches, packetReaderIds, readOutside } from "./packet-audience.js";
import { freezePart, isProblem, packetFilePath, packetItemProblem, partContent, partMediaIds, type FrozenPart, type PacketFile, type PartProblem } from "./packet-content.js";
import { emptyProgress, packetProgress, tickable, tickPart, type Progress } from "./packet-progress.js";
import { PACKET_STARTERS } from "./packet-starters.js";

type Deps = {
  app: any; prisma: any; authorization: any; readSettings: () => Promise<any>; logActivity: (input: any) => Promise<unknown>;
  libraryAccess: { accessContext: (request: any) => Promise<any>; visibleFor: (context: any, item: any, minimum?: any) => boolean };
  libraryFiles: { ensurePacketsRoot: () => Promise<any>; clearLibraryContextCache: () => void };
  hasToolPermission: (user: any, role: any, tool: any, minimum?: any) => boolean;
  dataLayout: any; noteLive: any; gridLive: any;
  forms: { submitForm: (reply: any, user: any, form: any, body: any) => Promise<unknown>; acceptPolicy: (reply: any, user: any, version: any, body: any) => Promise<unknown> };
  openShare: (request: any, reply: any, token: string) => Promise<{ share: any; root: any } | null>;
};
/** Who is reading, and which copy they get. */
type Reading = { packet: any; definition: any; release: any | null; draft: boolean; userId: string | null; canDownload: boolean; canEdit: boolean };

const MEDIA = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|quicktime|x-m4v|ogg))$/;
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const url = z.string().trim().max(2000).transform((value) => /^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`).pipe(z.string().url().regex(/^https?:\/\//i, "Use a web address."));
const gone = { notIn: ["trashed", "archived", "destroyed"] };
const include = { project: { include: { memberships: { where: { status: "active" } } } }, packetDefinition: { include: { liveRelease: { include: { parts: { orderBy: { position: "asc" } } } } } } };
const personSelect = { id: true, username: true, displayName: true, preferredName: true, avatarUrl: true, accountType: true };
const nameOf = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Someone");
const parse = (value: unknown, fallback: any) => { try { return JSON.parse(String(value)) ?? fallback; } catch { return fallback; } };

export function registerPacketRoutes(deps: Deps) {
  const { app, prisma, readSettings, logActivity, libraryAccess, libraryFiles, hasToolPermission } = deps;
  const notFound = (reply: any, error = "That packet isn't here, or it isn't for you.") => { reply.code(404).send({ ok: false, code: "PACKET_NOT_FOUND", error }); return null; };
  const find = (packetId: string) => prisma.libraryItem.findFirst({ where: { id: packetId, type: "folder", source: "packet", status: gone, packetDefinition: { isNot: null } }, include });

  async function studio(request: any, reply: any, level: "view" | "edit" = "view") {
    if ((await readSettings()).packetsEnabled === false) { reply.code(503).send({ ok: false, code: "TOOL_DISABLED", error: "Packets is turned off." }); return null; }
    const context = await libraryAccess.accessContext(request);
    if (!context.user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (!mayUse(context, level)) { reply.code(403).send({ ok: false, code: "PACKETS_ACCESS_REQUIRED", error: level === "edit" ? "You can't change packets." : "You can't open packets." }); return null; }
    return context;
  }
  const mayUse = (context: any, level: string) => Boolean(context.decorated?.isAdmin || hasToolPermission(context.user, context.decorated?.workspaceRole, "packets", level));
  const mayEdit = (context: any, packet: any) => mayUse(context, "edit") && libraryAccess.visibleFor(context, packet, "edit");

  /** A packet the person can change. */
  async function editing(request: any, reply: any) {
    const context = await studio(request, reply, "edit");
    if (!context) return null;
    const packet = await find(z.object({ packetId: id }).parse(request.params).packetId);
    if (!packet || !mayEdit(context, packet)) return notFound(reply);
    return { context, packet, definition: packet.packetDefinition, user: context.user };
  }
  const draftParts = (definitionId: string) => prisma.packetPart.findMany({ where: { packetDefinitionId: definitionId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], include: { item: true } });
  const touched = (definitionId: string) => prisma.packetDefinition.update({ where: { id: definitionId }, data: { editedAt: new Date() } });
  const reconcile = (packetId: string) => reconcileStudioKnowledgeAssignments({ prisma, logActivity, resourceKind: "packet", resourceId: packetId });
  /** Someone who just joined, changed role or joined a project sees what that started right away. */
  const catchUp = (userId: string) => reconcileStudioKnowledgeAssignments({ prisma, logActivity, resourceKind: "packet", userIds: [userId] });

  const partView = (part: FrozenPart, progress: Progress | null) => ({
    id: part.partId, kind: part.kind, type: part.type, title: part.title, note: part.note, url: part.url, itemId: part.libraryItemId, policyId: part.policyId,
    mimeType: part.mimeType, extension: part.extension, sizeBytes: part.sizeBytes, hasFile: Boolean(part.fileName), done: Boolean(progress && (progress.completedAt || progress.done.has(part.partId))),
  });
  const cover = (definition: any) => ({ color: definition.coverColor, itemId: definition.coverItemId });
  const settingsView = (definition: any) => ({
    audience: studioAudienceSchema.safeParse(parse(definition.audienceJson, {})).data || { mode: "all", targets: [] }, outside: readOutside(definition.outsideJson),
    required: definition.required, startsFor: definition.startsFor, dueDays: definition.dueDays, recertifyDays: definition.recertifyDays, recordCompletion: definition.recordCompletion,
  });
  const dueDates = async (packetIds: string[], userId: string) => new Map<string, any>((packetIds.length ? await prisma.studioKnowledgeAssignment.findMany({ where: { userId, resourceKind: "packet", resourceId: { in: packetIds } } }) : []).map((row: any) => [row.resourceId, row]));

  /** One card on the Packets page. */
  async function card(packet: any, userId: string, assignment: any, canEdit: boolean) {
    const definition = packet.packetDefinition, release = definition.liveRelease, parts = release?.parts || [];
    const mine = release ? (await packetProgress(prisma, definition.id, parts, [userId])).get(userId) || emptyProgress(parts) : null;
    return {
      id: packet.id, definitionId: definition.id, title: packet.title, description: packet.body || "", kind: definition.kind, cover: cover(definition), projectId: packet.projectId,
      live: Boolean(release), version: release?.number || null, publishedAt: release?.publishedAt || null, updatedAt: definition.editedAt, partCount: release ? tickable(parts).length : null,
      done: mine?.completedAt ? mine.total : mine?.done.size || 0, finishedAt: mine?.completedAt || null, openedAt: mine?.openedAt || null,
      required: assignment?.state === "active" || assignment?.state === "completed", needsMe: assignment?.state === "active", dueAt: assignment?.state === "active" ? assignment.dueAt : null, canEdit,
    };
  }

  app.get("/api/packets", async (request: any, reply: any) => {
    const context = await studio(request, reply);
    if (!context) return;
    await catchUp(context.user.id);
    const packets = await prisma.libraryItem.findMany({ where: { type: "folder", source: "packet", status: gone, packetDefinition: { isNot: null } }, include: { ...include, externalShare: { select: { linkRole: true, openCount: true } } }, orderBy: { title: "asc" }, take: 1000 });
    const seen: any[] = [];
    for (const packet of packets) {
      const canEdit = mayEdit(context, packet);
      if (canEdit || (packet.packetDefinition.liveReleaseId && libraryAccess.visibleFor(context, packet) && await packetReaches(prisma, packet.packetDefinition, context.user))) seen.push({ packet, canEdit });
    }
    const [due, drafts] = await Promise.all([dueDates(seen.map((row) => row.packet.id), context.user.id), prisma.packetPart.groupBy({ by: ["packetDefinitionId"], where: { packetDefinitionId: { in: seen.filter((row) => row.canEdit).map((row) => row.packet.packetDefinition.id) }, kind: { not: "section" } }, _count: { _all: true } })]);
    const counts = new Map(drafts.map((row: any) => [row.packetDefinitionId, row._count._all]));
    const states = seen.length ? await prisma.studioKnowledgeAssignment.groupBy({ by: ["resourceId", "state"], where: { resourceKind: "packet", resourceId: { in: seen.filter((row) => row.canEdit).map((row) => row.packet.id) }, state: { in: ["active", "completed"] } }, _count: { _all: true } }) : [];
    const cards = await Promise.all(seen.map(async ({ packet, canEdit }) => {
      const definition = packet.packetDefinition, base = await card(packet, context.user.id, due.get(packet.id), canEdit);
      if (!canEdit) return base;
      const of = (state: string) => states.find((row: any) => row.resourceId === packet.id && row.state === state)?._count._all || 0;
      return { ...base, partCount: base.partCount ?? counts.get(definition.id) ?? 0, edited: Boolean(definition.liveRelease && definition.editedAt > definition.liveRelease.publishedAt), people: { done: of("completed"), total: of("completed") + of("active") },
        outside: readOutside(definition.outsideJson).mode !== "none", link: Boolean(packet.externalShare) };
    }));
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, packets: cards, canCreate: mayUse(context, "edit") };
  });

  app.get("/api/packets/starters", async (request: any, reply: any) => {
    if (!(await studio(request, reply, "edit"))) return;
    return { ok: true, starters: PACKET_STARTERS.map((starter) => ({ key: starter.key, title: starter.title, kind: starter.kind, color: starter.color, parts: starter.parts.map((part) => "section" in part ? { section: part.section } : { note: part.note }) })) };
  });

  app.post("/api/packets", async (request: any, reply: any) => {
    const context = await studio(request, reply, "edit");
    if (!context) return;
    const body = z.object({ title: z.string().trim().min(1).max(200), kind: z.enum(PACKET_KINDS).optional(), starter: z.string().max(40).nullable().optional() }).strict().parse(request.body || {});
    const starter = body.starter ? PACKET_STARTERS.find((entry) => entry.key === body.starter) : null;
    if (body.starter && !starter) return reply.code(400).send({ ok: false, code: "STARTER_UNKNOWN", error: "Pick one of the starters." });
    const root = await libraryFiles.ensurePacketsRoot(), user = context.user, own = { ownerId: user.id, creatorId: user.id, lastEditorId: user.id };
    // Two packets can share a name; their folders can't.
    const taken = new Set((await prisma.libraryItem.findMany({ where: { parentId: root.id, type: "folder", status: gone }, select: { title: true } })).map((row: any) => row.title.toLowerCase()));
    let title = body.title;
    for (let count = 2; taken.has(title.toLowerCase()); count += 1) title = `${body.title} ${count}`;
    const packetId = await prisma.$transaction(async (tx: any) => {
      const folder = await tx.libraryItem.create({ data: { ...own, parentId: root.id, title, type: "folder", tags: JSON.stringify(["packet"]), metadata: JSON.stringify({ packet: true, folderColor: "#7aa8ff", folderIcon: "icon:tabler:notes" }), source: "packet" } });
      const definition = await tx.packetDefinition.create({ data: { libraryFolderId: folder.id, kind: body.kind || starter?.kind || "guide", coverColor: starter?.color || null } });
      for (const [position, part] of (starter?.parts || []).entries()) {
        if ("section" in part) await tx.packetPart.create({ data: { packetDefinitionId: definition.id, position, kind: "section", title: part.section } });
        else {
          const note = await tx.libraryItem.create({ data: { ...own, parentId: folder.id, title: part.note, body: part.text.replace(/^# .*\n+/, ""), type: "note" } });
          await tx.packetPart.create({ data: { packetDefinitionId: definition.id, position, kind: "item", libraryItemId: note.id } });
        }
      }
      return folder.id;
    });
    libraryFiles.clearLibraryContextCache();
    await logActivity({ userId: user.id, type: "created", entityType: "packet", entityId: packetId, title: "Packet created", message: title });
    return reply.code(201).send({ ok: true, id: packetId });
  });

  app.patch("/api/packets/:packetId", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const { packet, definition, context } = found, body = packetSettingsSchema.parse(request.body || {});
    if (body.coverItemId) {
      const image = await prisma.libraryItem.findUnique({ where: { id: body.coverItemId }, include: { project: { include: { memberships: { where: { status: "active" } } } } } });
      if (!image || !String(image.mimeType).startsWith("image/") || !libraryAccess.visibleFor(context, image) || await packetItemProblem(prisma, image)) return reply.code(400).send({ ok: false, code: "COVER_INVALID", error: "Pick a picture from the Library." });
    }
    const next = { ...definition, ...(body.audience ? { audienceJson: JSON.stringify(body.audience) } : {}), ...(body.outside ? { outsideJson: JSON.stringify(body.outside) } : {}) };
    // "New people" starts from whoever it reaches now, leaving anyone already partway to finish.
    let exempt: string[] | null = null;
    if (body.startsFor === "new" && definition.startsFor !== "new") {
      const busy = new Set((await prisma.studioKnowledgeAssignment.findMany({ where: { resourceKind: "packet", resourceId: packet.id, state: "active" }, select: { userId: true } })).map((row: any) => row.userId));
      exempt = (await packetReaderIds(prisma, next)).filter((userId) => !busy.has(userId));
    }
    await prisma.$transaction([
      prisma.packetDefinition.update({ where: { id: definition.id }, data: {
        audienceJson: next.audienceJson, outsideJson: next.outsideJson, kind: body.kind, coverColor: body.coverColor, coverItemId: body.coverItemId, required: body.required, startsFor: body.startsFor,
        dueDays: body.dueDays, recertifyDays: body.recertifyDays, recordCompletion: body.recordCompletion, ...(exempt ? { exemptIds: JSON.stringify(exempt) } : {}),
      } }),
      ...(body.title !== undefined || body.description !== undefined ? [prisma.libraryItem.update({ where: { id: packet.id }, data: { title: body.title, body: body.description, lastEditorId: found.user.id, revision: { increment: 1 } } })] : []),
    ]);
    if (body.title !== undefined) libraryFiles.clearLibraryContextCache();
    await reconcile(packet.id);
    await logActivity({ userId: found.user.id, type: "updated", entityType: "packet", entityId: packet.id, title: "Packet updated", message: body.title || packet.title });
    return { ok: true };
  });

  // ---- Building it ------------------------------------------------------------

  async function draftView(found: { packet: any; definition: any; context: any }) {
    const { packet, definition } = found, rows = await draftParts(definition.id), parts: any[] = [];
    for (const row of rows) {
      const part = await freezePart(deps, row);
      parts.push(isProblem(part) ? { id: row.id, kind: row.kind, type: row.item?.type || row.kind, title: part.title, note: row.note, itemId: row.libraryItemId, policyId: row.policyId, url: row.url, problem: part.reason } : partView(part, null));
    }
    // Things dropped into the packet's folder in the Library that aren't on the page yet.
    const used = rows.map((row: any) => row.libraryItemId).filter(Boolean);
    const loose = await prisma.libraryItem.findMany({ where: { parentId: packet.id, status: gone, id: { notIn: used } }, select: { id: true, title: true, type: true }, orderBy: { title: "asc" }, take: 50 });
    return { parts, loose };
  }
  const editorView = async (found: any) => {
    const { packet, definition } = found, draft = await draftView(found);
    return { ok: true, packet: { id: packet.id, title: packet.title, description: packet.body || "", kind: definition.kind, cover: cover(definition), projectId: packet.projectId }, settings: settingsView(definition), live: Boolean(definition.liveRelease), version: definition.liveRelease?.number || null, publishedAt: definition.liveRelease?.publishedAt || null, ...draft };
  };
  app.get("/api/packets/:packetId/edit", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    reply.header("Cache-Control", "private, no-store");
    return editorView(found);
  });

  app.post("/api/packets/:packetId/parts", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const body = z.object({ after: id.nullable().optional(), parts: z.array(z.union([
      z.object({ section: z.string().trim().max(120) }).strict(), z.object({ itemId: id }).strict(), z.object({ policyId: id }).strict(), z.object({ url, title: z.string().trim().max(200).optional() }).strict(),
      // Boards and whiteboards are picked as themselves; their Library entry is what a packet holds.
      z.object({ boardId: id }).strict(), z.object({ whiteboardId: id }).strict(),
    ])).min(1).max(100) }).strict().parse(request.body || {});
    const { definition, context } = found, current = await draftParts(definition.id), rows: any[] = [], skipped: string[] = [];
    for (const part of body.parts) {
      if ("section" in part) { rows.push({ kind: "section", title: part.section }); continue; }
      if ("url" in part) { rows.push({ kind: "link", url: part.url, title: part.title || "" }); continue; }
      if ("policyId" in part) {
        if (await prisma.studioPolicy.findFirst({ where: { id: part.policyId, status: "active" }, select: { id: true } })) rows.push({ kind: "policy", policyId: part.policyId }); else skipped.push("That policy isn't published.");
        continue;
      }
      const where = "itemId" in part ? { id: part.itemId } : { type: "boardId" in part ? "board" : "whiteboard", originRef: "boardId" in part ? part.boardId : part.whiteboardId };
      const item = await prisma.libraryItem.findFirst({ where, include: { project: { include: { memberships: { where: { status: "active" } } } } } });
      const problem = !item || !libraryAccess.visibleFor(context, item) ? "You can't open that item." : await packetItemProblem(prisma, item);
      if (problem) { skipped.push(`${item?.title || "An item"}: ${problem}`); continue; }
      if (current.some((row: any) => row.libraryItemId === item.id) || rows.some((row) => row.libraryItemId === item.id)) { skipped.push(`${item.title} is already in here.`); continue; }
      rows.push({ kind: "item", libraryItemId: item.id });
    }
    if (current.length + rows.length > 300) return reply.code(409).send({ ok: false, code: "PACKET_FULL", error: "A packet holds up to 300 parts." });
    if (!rows.length) return reply.code(409).send({ ok: false, code: "NOTHING_ADDED", error: skipped[0] || "Nothing to add." });
    const at = body.after === null ? 0 : body.after ? current.findIndex((row: any) => row.id === body.after) + 1 || current.length : current.length;
    const added = await prisma.$transaction(async (tx: any) => {
      for (const [index, row] of current.slice(at).entries()) await tx.packetPart.update({ where: { id: row.id }, data: { position: at + rows.length + index } });
      const made: string[] = [];
      for (const [index, row] of rows.entries()) made.push((await tx.packetPart.create({ data: { ...row, packetDefinitionId: definition.id, position: at + index } })).id);
      return made;
    });
    await touched(definition.id);
    return { ...await editorView(found), added, skipped };
  });
  app.patch("/api/packets/:packetId/parts/:partId", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const body = z.object({ title: z.string().trim().max(200).optional(), note: z.string().max(2000).optional(), url: url.optional() }).strict().parse(request.body || {});
    const changed = await prisma.packetPart.updateMany({ where: { id: id.parse(request.params.partId), packetDefinitionId: found.definition.id }, data: { title: body.title, note: body.note, ...(body.url ? { url: body.url } : {}) } });
    if (!changed.count) return notFound(reply, "That part isn't in this packet anymore.");
    await touched(found.definition.id);
    return editorView(found);
  });
  app.delete("/api/packets/:packetId/parts/:partId", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    await prisma.packetPart.deleteMany({ where: { id: id.parse(request.params.partId), packetDefinitionId: found.definition.id } });
    await touched(found.definition.id);
    return editorView(found);
  });
  app.put("/api/packets/:packetId/parts/order", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const { ids } = z.object({ ids: z.array(id).max(300) }).strict().parse(request.body || {}), rows = await draftParts(found.definition.id);
    const rank = new Map(ids.map((partId, index) => [partId, index]));
    // Anything someone else just added keeps its place at the end.
    const sorted = [...rows].sort((a: any, b: any) => (rank.get(a.id) ?? 1e6 + a.position) - (rank.get(b.id) ?? 1e6 + b.position));
    await prisma.$transaction(sorted.map((row: any, position: number) => prisma.packetPart.update({ where: { id: row.id }, data: { position } })));
    await touched(found.definition.id);
    return editorView(found);
  });

  // ---- Publishing ---------------------------------------------------------------

  type Change = { kind: "added" | "changed" | "removed"; type: string; title: string };
  async function compare(definition: any) {
    const parts: FrozenPart[] = [], problems: PartProblem[] = [];
    for (const row of await draftParts(definition.id)) { const part = await freezePart(deps, row); if (isProblem(part)) problems.push(part); else parts.push({ ...part, position: parts.length }); }
    const old = new Map<string, FrozenPart>((definition.liveRelease?.parts || []).map((part: any) => [part.partId, part])), now = new Set(parts.map((part) => part.partId));
    const changes: Change[] = [];
    let more = 0;
    for (const part of parts) {
      const before = old.get(part.partId);
      if (!before) { if (part.kind !== "section") { changes.push({ kind: "added", type: part.type, title: part.title }); more += 1; } else changes.push({ kind: "added", type: "section", title: part.title }); }
      else if (before.hash !== part.hash) { changes.push({ kind: "changed", type: part.type, title: part.title }); more += 1; }
      else if (before.title !== part.title || before.note !== part.note) changes.push({ kind: "changed", type: part.type, title: part.title });
    }
    for (const part of old.values()) if (!now.has(part.partId)) changes.push({ kind: "removed", type: part.type, title: part.title });
    const order = (list: FrozenPart[]) => list.filter((part) => old.has(part.partId) && now.has(part.partId)).map((part) => part.partId).join();
    return { parts, problems, changes, more, reordered: order(parts) !== order([...old.values()]) };
  }
  app.get("/api/packets/:packetId/publish", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const { problems, changes, more, reordered, parts } = await compare(found.definition);
    const readers = await packetReaderIds(prisma, found.definition), finished = found.definition.liveReleaseId ? await prisma.packetCompletion.groupBy({ by: ["userId"], where: { packetDefinitionId: found.definition.id, current: true } }) : [];
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, version: (found.definition.liveRelease?.number || 0) + 1, problems, changes, reordered, parts: tickable(parts).length, readers: readers.length, finished: more ? finished.length : 0 };
  });
  app.post("/api/packets/:packetId/publish", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const { packet, definition, user } = found, body = z.object({ note: z.string().trim().max(500).default(""), again: z.boolean().default(false) }).strict().parse(request.body || {});
    const { parts, problems, changes, more } = await compare(definition);
    if (problems.length) return reply.code(409).send({ ok: false, code: "PACKET_PARTS_NEED_WORK", error: `${problems[0]!.title}: ${problems[0]!.reason}`, problems });
    if (!tickable(parts).length) return reply.code(409).send({ ok: false, code: "PACKET_EMPTY", error: "Add something to read first." });
    const again = body.again && more > 0 && Boolean(definition.liveReleaseId), last = await prisma.packetRelease.findFirst({ where: { packetDefinitionId: definition.id }, orderBy: { number: "desc" }, select: { number: true } });
    const before = new Map<string, FrozenPart>((definition.liveRelease?.parts || []).map((part: any) => [part.partId, part]));
    const release = await prisma.$transaction(async (tx: any) => {
      const made = await tx.packetRelease.create({ data: { packetDefinitionId: definition.id, number: (last?.number || 0) + 1, note: body.note, changesJson: JSON.stringify(changes.slice(0, 200)), publishedById: user.id, parts: { create: parts } } });
      // Readers only ever get the newest copy, so the older ones can go.
      const older = (await tx.packetRelease.findMany({ where: { packetDefinitionId: definition.id, id: { not: made.id } }, select: { id: true } })).map((row: any) => row.id);
      await tx.packetReleasePart.deleteMany({ where: { releaseId: { in: older } } });
      await tx.libraryBacklink.deleteMany({ where: { sourceResourceKind: "packet_release", sourceResourceId: { in: older } } });
      // Keeps what's published from being deleted for good while people are reading it.
      const items = [...new Set(parts.flatMap((part) => [part.libraryItemId, ...partMediaIds(part), ...(part.type === "folder" ? (parse(part.content, []) as PacketFile[]).map((file) => file.id) : [])]).filter((value): value is string => Boolean(value)))];
      const real = await tx.libraryItem.findMany({ where: { id: { in: items } }, select: { id: true } });
      await tx.libraryBacklink.createMany({ data: real.map((item: any) => ({ itemId: item.id, sourceResourceKind: "packet_release", sourceResourceId: made.id, relationKind: "published_source", label: packet.title })), skipDuplicates: true });
      await tx.packetDefinition.update({ where: { id: definition.id }, data: { liveReleaseId: made.id, editedAt: made.publishedAt, ...(again ? { cycle: { increment: 1 } } : {}) } });
      await tx.packetTick.deleteMany({ where: { packetDefinitionId: definition.id, partId: { notIn: parts.map((part) => part.partId) } } });
      if (again) await tx.packetCompletion.updateMany({ where: { packetDefinitionId: definition.id, current: true }, data: { current: false } });
      else for (const part of parts) {
        const old = before.get(part.partId);
        if (old && old.hash !== part.hash) await tx.packetTick.updateMany({ where: { packetDefinitionId: definition.id, partId: part.partId, hash: old.hash }, data: { hash: part.hash } });
      }
      return made;
    }, { timeout: 30_000 });
    await reconcile(packet.id);
    await logActivity({ userId: user.id, type: "published", entityType: "packet", entityId: packet.id, title: "Packet published", message: packet.title, metadata: { version: release.number } });
    return reply.code(201).send({ ok: true, version: release.number });
  });
  app.delete("/api/packets/:packetId/publish", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    await prisma.packetDefinition.update({ where: { id: found.definition.id }, data: { liveReleaseId: null } });
    await reconcile(found.packet.id);
    await logActivity({ userId: found.user.id, type: "updated", entityType: "packet", entityId: found.packet.id, title: "Packet taken down", message: found.packet.title });
    return { ok: true };
  });

  // ---- Who's done -----------------------------------------------------------------

  async function people(packet: any) {
    const definition = packet.packetDefinition, parts = definition.liveRelease?.parts || [];
    const [progress, assignments, share] = await Promise.all([packetProgress(prisma, definition.id, parts), prisma.studioKnowledgeAssignment.findMany({ where: { resourceKind: "packet", resourceId: packet.id, state: { in: ["active", "completed"] } } }), prisma.resourceShare.findUnique({ where: { libraryItemId: packet.id }, select: { openCount: true, lastOpenedAt: true } })]);
    const asked = new Map<string, any>(assignments.map((row: any) => [row.userId, row])), ids = [...new Set([...asked.keys(), ...[...progress].filter(([, row]) => row.openedAt || row.done.size || row.completedAt).map(([userId]) => userId)])];
    const users = await prisma.user.findMany({ where: { id: { in: ids }, archived: false }, select: personSelect }), now = new Date();
    return { share, people: users.map((user: any) => {
      const row = progress.get(user.id) || emptyProgress(parts), task = asked.get(user.id), finished = row.completedAt || (task?.state === "completed" ? task.satisfiedAt : null);
      return { id: user.id, name: nameOf(user), avatarUrl: user.avatarUrl || null, outside: isExternalAccount(user), asked: Boolean(task), dueAt: finished ? null : task?.dueAt || null, done: [...row.done], finishedAt: finished, openedAt: row.openedAt, remindedAt: row.remindedAt,
        state: finished ? "done" : task?.dueAt && task.dueAt < now ? "late" : row.done.size ? "partway" : "waiting" };
    }).sort((a: any, b: any) => a.name.localeCompare(b.name)) };
  }
  app.get("/api/packets/:packetId/people", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, parts: tickable(found.definition.liveRelease?.parts || []).map((part: any) => ({ id: part.partId, title: part.title, type: part.type })), ...await people(found.packet) };
  });
  app.post("/api/packets/:packetId/remind", async (request: any, reply: any) => {
    const found = await editing(request, reply);
    if (!found) return;
    const { userIds } = z.object({ userIds: z.array(id).max(2000).optional() }).strict().parse(request.body || {}), now = new Date();
    const due = (await people(found.packet)).people.filter((person: any) => person.asked && person.state !== "done" && (!userIds || userIds.includes(person.id)));
    // Once an hour each is plenty.
    const send = due.filter((person: any) => !person.remindedAt || now.getTime() - new Date(person.remindedAt).getTime() > 3_600_000);
    if (send.length) {
      await prisma.$transaction(send.map((person: any) => prisma.packetReader.upsert({ where: { packetDefinitionId_userId: { packetDefinitionId: found.definition.id, userId: person.id } }, create: { packetDefinitionId: found.definition.id, userId: person.id, remindedAt: now }, update: { remindedAt: now } })));
      await logActivity({ userId: found.user.id, type: "reminded", entityType: "packet", entityId: found.packet.id, title: "Reminder to finish a packet", message: found.packet.title,
        metadata: { userIds: send.map((person: any) => person.id), notifyInbox: true, requiresAction: true, notificationSignal: "reminder", notificationPriority: send.some((person: any) => person.state === "late") ? "high" : "normal", notificationGroupKey: `packet-reminder:${found.packet.id}` } });
    }
    return { ok: true, sent: send.length, waiting: due.length - send.length };
  });

  // ---- Reading, the same way for the studio, clients and share links ----------------

  async function studioReading(request: any, reply: any): Promise<Reading | null> {
    const context = await studio(request, reply);
    if (!context) return null;
    const packet = await find(z.object({ packetId: id }).parse(request.params).packetId), canEdit = Boolean(packet && mayEdit(context, packet));
    if (!packet || !canEdit && !(packet.packetDefinition.liveReleaseId && libraryAccess.visibleFor(context, packet) && await packetReaches(prisma, packet.packetDefinition, context.user))) return notFound(reply);
    const draft = request.query?.draft === "1";
    if (draft && !canEdit) return notFound(reply);
    if (!draft && !packet.packetDefinition.liveReleaseId) return notFound(reply, "This packet isn't published yet.");
    return { packet, definition: packet.packetDefinition, release: draft ? null : packet.packetDefinition.liveRelease, draft, userId: context.user.id, canDownload: true, canEdit };
  }
  async function portalReader(request: any, reply: any) {
    const settings = await readSettings(), portal = readPortalSettings(settings), user = (await libraryAccess.accessContext(request)).user;
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    const kind = user.accountType === "client" ? "client" : "contractor";
    if (settings.packetsEnabled === false || !isExternalAccount(user) || !portal[kind].enabled) return notFound(reply);
    return user;
  }
  async function portalReading(request: any, reply: any): Promise<Reading | null> {
    const user = await portalReader(request, reply);
    if (!user) return null;
    const packet = await find(z.object({ packetId: id }).parse(request.params).packetId);
    if (!packet?.packetDefinition.liveReleaseId || !(await packetReaches(prisma, packet.packetDefinition, user))) return notFound(reply);
    return { packet, definition: packet.packetDefinition, release: packet.packetDefinition.liveRelease, draft: false, userId: user.id, canDownload: true, canEdit: false };
  }
  async function shareReading(request: any, reply: any): Promise<Reading | null> {
    const view = await deps.openShare(request, reply, String(request.params.token));
    if (!view) return null;
    const packet = (await readSettings()).packetsEnabled !== false && view.root.source === "packet" ? await find(view.root.id) : null;
    if (!packet?.packetDefinition.liveReleaseId) return notFound(reply, "There's nothing to read here yet.");
    return { packet, definition: packet.packetDefinition, release: packet.packetDefinition.liveRelease, draft: false, userId: null, canDownload: view.share.allowDownload, canEdit: false };
  }

  app.get("/api/portal/packets", async (request: any, reply: any) => {
    const user = await portalReader(request, reply);
    if (!user) return;
    await catchUp(user.id);
    const packets = await prisma.libraryItem.findMany({ where: { type: "folder", source: "packet", status: gone, packetDefinition: { liveReleaseId: { not: null }, NOT: { outsideJson: { contains: '"mode":"none"' } } } }, include, orderBy: { title: "asc" }, take: 500 }), mine: any[] = [];
    for (const packet of packets) if (await packetReaches(prisma, packet.packetDefinition, user)) mine.push(packet);
    const due = await dueDates(mine.map((packet) => packet.id), user.id);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, packets: await Promise.all(mine.map((packet) => card(packet, user.id, due.get(packet.id), false))) };
  });

  for (const [base, admit] of [["/api/packets/:packetId/read", studioReading], ["/api/portal/packets/:packetId", portalReading], ["/api/public/shares/:token/packet", shareReading]] as const) {
    /** Forms are for people with an account; a link shows the rest. */
    const partsFor = (reading: Reading) => ((reading.release?.parts || []) as FrozenPart[]).filter((part) => reading.userId || part.type !== "form");
    async function partFor(request: any, reply: any) {
      const reading = await admit(request, reply);
      if (!reading) return null;
      const partId = id.parse(request.params.partId);
      if (!reading.draft) { const part = partsFor(reading).find((entry) => entry.partId === partId); return part ? { reading, part } : notFound(reply, "That part isn't in this packet anymore."); }
      const row = await prisma.packetPart.findFirst({ where: { id: partId, packetDefinitionId: reading.definition.id }, include: { item: true } }), part = row ? await freezePart(deps, row) : null;
      return part && !isProblem(part) ? { reading, part } : notFound(reply, part ? part.reason : "That part isn't in this packet anymore.");
    }
    const sendFile = async (request: any, reply: any, file: any, itemId: string | null, download: boolean) => {
      const filePath = await packetFilePath(prisma, deps.dataLayout, file, itemId);
      if (!filePath) return reply.code(404).send({ ok: false, code: "FILE_MISSING", error: "That file is missing." });
      return sendStoredResource(request, reply, { filePath, mimeType: file.mimeType || "application/octet-stream", originalName: file.originalName || file.title || "file", requestedInline: !download, checksumSha256: file.checksum || null, cacheControl: "private, max-age=0, must-revalidate" });
    };
    const storedItem = async (itemId: string) => { const item = await prisma.libraryItem.findUnique({ where: { id: itemId } }); return item?.fileName ? { ...item, checksum: item.checksumSha256 } : null; };

    app.get(base, async (request: any, reply: any) => {
      const reading = await admit(request, reply);
      if (!reading) return;
      const { packet, definition, release, userId } = reading;
      const parts = partsFor(reading), mine = userId && release ? (await packetProgress(prisma, definition.id, parts, [userId])).get(userId) || emptyProgress(parts) : null;
      const task = userId ? (await dueDates([packet.id], userId)).get(packet.id) : null, seen = mine?.openedAt || null;
      if (userId && release) await prisma.packetReader.upsert({ where: { packetDefinitionId_userId: { packetDefinitionId: definition.id, userId } }, create: { packetDefinitionId: definition.id, userId, openedAt: new Date() }, update: { openedAt: new Date() } });
      const by = release?.publishedById ? await prisma.user.findUnique({ where: { id: release.publishedById }, select: personSelect }) : null;
      reply.header("Cache-Control", "private, no-store");
      return { ok: true, packet: { id: packet.id, title: packet.title, description: packet.body || "", kind: definition.kind, cover: { color: definition.coverColor, image: Boolean(definition.coverItemId) }, projectId: userId && !base.includes("portal") ? packet.projectId : null },
        version: release?.number || null, publishedAt: release?.publishedAt || null, publishedBy: by && userId ? { id: by.id, name: nameOf(by) } : null, canEdit: reading.canEdit, canDownload: reading.canDownload && parts.some((part) => part.fileName || part.type === "folder"),
        // What moved since they last had it open.
        news: release && seen && seen < release.publishedAt ? await newsSince(definition.id, seen) : null,
        parts: parts.map((part) => partView(part, mine)), ticks: Boolean(mine), partId: mine?.partId || null, finishedAt: mine?.completedAt || null, required: Boolean(task && task.state !== "cancelled"), dueAt: task?.state === "active" ? task.dueAt : null };
    });

    app.get(`${base}/cover`, async (request: any, reply: any) => {
      const reading = await admit(request, reply);
      if (!reading) return;
      const item = reading.definition.coverItemId ? await storedItem(reading.definition.coverItemId) : null;
      return item && !(await packetItemProblem(prisma, item)) ? sendFile(request, reply, item, item.id, false) : notFound(reply, "No cover.");
    });

    app.get(`${base}/parts/:partId`, async (request: any, reply: any) => {
      const found = await partFor(request, reply);
      if (!found) return;
      const { part, reading } = found;
      reply.header("Cache-Control", "private, no-store");
      if (part.type === "policy") return { ok: true, policy: await policyFor(part, reading.userId) };
      if (part.type === "form") return { ok: true, form: await formFor(part, reading.userId) };
      return { ok: true, ...await partContent(deps, part) };
    });
    app.get(`${base}/parts/:partId/file`, async (request: any, reply: any) => {
      const found = await partFor(request, reply);
      if (!found) return;
      const { part, reading } = found, query = z.object({ download: z.string().optional(), file: id.optional(), draft: z.string().optional() }).parse(request.query || {}), download = query.download === "1";
      if (download && !reading.canDownload) return reply.code(403).send({ ok: false, code: "NO_DOWNLOAD", error: "Downloads are turned off for this link." });
      const file = part.type === "folder" ? (parse(part.content, []) as PacketFile[]).find((entry) => entry.id === query.file) : part.fileName ? part : null;
      return file ? sendFile(request, reply, file, part.type === "folder" ? query.file || null : part.libraryItemId, download) : notFound(reply, "There's no file here.");
    });
    app.get(`${base}/parts/:partId/media/:mediaId`, async (request: any, reply: any) => {
      const found = await partFor(request, reply);
      if (!found) return;
      const mediaId = id.parse(request.params.mediaId), item = partMediaIds(found.part).includes(mediaId) ? await storedItem(mediaId) : null;
      if (!item || !MEDIA.test(String(item.mimeType)) || item.source !== "note-media" && await packetItemProblem(prisma, item)) return notFound(reply, "That picture isn't here anymore.");
      return sendFile(request, reply, item, item.id, false);
    });

    app.get(`${base}/download`, async (request: any, reply: any) => {
      const reading = await admit(request, reply);
      if (!reading) return;
      if (!reading.canDownload) return reply.code(403).send({ ok: false, code: "NO_DOWNLOAD", error: "Downloads are turned off for this link." });
      const parts = reading.draft ? [] : partsFor(reading), name = zipNames();
      const only = request.query?.part ? id.parse(request.query.part) : null;
      async function* entries(): AsyncGenerator<ZipEntry> {
        let folder = "";
        for (const part of parts) {
          if (part.kind === "section") { folder = part.title ? `${part.title.replace(/[\\/]/g, "-")}/` : ""; continue; }
          if (only && part.partId !== only) continue;
          const base = only ? "" : folder;
          if (part.type === "note") yield { name: name(`${base}${part.title.replace(/[\\/]/g, "-")}.md`), text: part.content || "" };
          for (const file of part.type === "folder" ? parse(part.content, []) as PacketFile[] : part.fileName ? [{ ...part, id: part.libraryItemId, path: "" }] : []) {
            const filePath = await packetFilePath(prisma, deps.dataLayout, file, file.id);
            const own = String(file.originalName || file.title).replace(/[\\/]/g, "-");
            if (filePath) yield { name: name(`${base}${part.type === "folder" ? `${part.title.replace(/[\\/]/g, "-")}/` : ""}${file.path}${own}`), filePath };
          }
        }
      }
      const title = `${reading.packet.title}`.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim() || "Packet";
      reply.header("Content-Type", "application/zip").header("Cache-Control", "private, no-store").header("Content-Disposition", `attachment; filename="packet.zip"; filename*=UTF-8''${encodeURIComponent(`${title}.zip`)}`);
      return reply.send(Readable.from(zipStream(entries())));
    });

    if (admit === shareReading) continue;
    app.post(`${base}/parts/:partId/tick`, async (request: any, reply: any) => {
      const { done } = z.object({ done: z.boolean() }).strict().parse(request.body || {}), found = await partFor(request, reply);
      if (!found) return;
      const { part, reading } = found, userId = reading.userId!;
      if (reading.draft || part.kind === "section") return reply.code(409).send({ ok: false, code: "NOT_TICKABLE", error: "There's nothing to tick here." });
      if (done && part.type === "policy" && !(await policyFor(part, userId))?.accepted) return reply.code(409).send({ ok: false, code: "POLICY_NOT_ACCEPTED", error: "Accept the policy first." });
      if (done && part.type === "form") { const form = await formFor(part, userId); if (form?.document && !form.submittedAt) return reply.code(409).send({ ok: false, code: "FORM_NOT_SENT", error: "Send the form first." }); }
      const after = await tickPart({ prisma, logActivity }, { definition: reading.definition, title: reading.packet.title, packetId: reading.packet.id, release: reading.release, parts: partsFor(reading), part, userId, done });
      return { ok: true, done: after.completedAt ? tickable(partsFor(reading)).map((entry) => entry.partId) : [...after.done], finishedAt: after.completedAt };
    });
    // A form or a policy in a packet is there for whoever the packet is for.
    app.post(`${base}/parts/:partId/form`, async (request: any, reply: any) => {
      const body = studioFormSubmissionSchema.parse(request.body || {}), found = await partFor(request, reply);
      if (!found) return;
      const document = found.part.type === "form" ? (await formFor(found.part, null)).document : found.part.type === "policy" ? (await policyFor(found.part, null))?.formDocument : null, form = document && await prisma.studioForm.findUnique({ where: { id: document.form.id } });
      return form ? deps.forms.submitForm(reply, await prisma.user.findUnique({ where: { id: found.reading.userId! } }), form, body) : notFound(reply, "That form isn't open.");
    });
    app.post(`${base}/parts/:partId/accept`, async (request: any, reply: any) => {
      const body = studioPolicyAcceptanceSchema.parse(request.body || {}), found = await partFor(request, reply);
      if (!found) return;
      const policy = found.part.type === "policy" ? await policyFor(found.part, null) : null, version = policy && await prisma.studioPolicyVersion.findUnique({ where: { id: policy.versionId }, include: { policy: true } });
      return version ? deps.forms.acceptPolicy(reply, await prisma.user.findUnique({ where: { id: found.reading.userId! } }), version, body) : notFound(reply, "That policy isn't published.");
    });
    app.put(`${base}/place`, async (request: any, reply: any) => {
      const { partId } = z.object({ partId: id.nullable() }).strict().parse(request.body || {}), reading = await admit(request, reply);
      if (!reading) return;
      if (!reading.draft) await prisma.packetReader.upsert({ where: { packetDefinitionId_userId: { packetDefinitionId: reading.definition.id, userId: reading.userId! } }, create: { packetDefinitionId: reading.definition.id, userId: reading.userId!, partId, openedAt: new Date() }, update: { partId } });
      return { ok: true };
    });
  }

  /** Every version since then in one list; something changed twice shows once. */
  async function newsSince(definitionId: string, since: Date) {
    const missed = await prisma.packetRelease.findMany({ where: { packetDefinitionId: definitionId, publishedAt: { gt: since } }, orderBy: { number: "asc" }, select: { note: true, changesJson: true } });
    const changes = new Map<string, Change>();
    for (const release of missed) for (const change of parse(release.changesJson, []) as Change[]) { const key = `${change.type}:${change.title}`, before = changes.get(key); if (before?.kind === "added" && change.kind === "removed") changes.delete(key); else changes.set(key, before?.kind === "added" ? before : change); }
    return { note: missed.map((release: any) => release.note).filter(Boolean).join("\n"), changes: [...changes.values()] };
  }

  async function policyFor(part: FrozenPart, userId: string | null) {
    const policy = await prisma.studioPolicy.findUnique({ where: { id: part.policyId || "" }, include: { versions: { where: { status: "published" }, orderBy: { version: "desc" }, take: 1 } } }), version = policy?.versions[0];
    if (!version || policy.status !== "active") return null;
    const acceptance = userId ? await prisma.studioPolicyAcceptance.findUnique({ where: { policyVersionId_userId: { policyVersionId: version.id, userId } } }) : null, valid = acceptance?.policyContentHash === version.contentHash;
    return { id: policy.id, title: policy.title, versionId: version.id, versionLabel: version.versionLabel, text: version.bodyMarkdown, mode: version.acceptanceMode, accepted: version.acceptanceMode === "none" || valid, acceptedAt: valid ? acceptance.acceptedAt : null,
      formDocument: version.acceptanceMode === "form" && version.formVersionId ? await formDocument({ id: version.formVersionId }) : null };
  }
  async function formDocument(where: Record<string, unknown>) {
    const version = await prisma.studioFormVersion.findFirst({ where: { ...where, status: "published", form: { status: "active" } }, orderBy: { version: "desc" }, include: { form: true } });
    return version ? { form: serializeStudioForm({ ...version.form, versions: undefined }, { publicView: true }), version: serializeStudioFormVersion({ ...version, form: undefined }, { publicView: true }) } : null;
  }
  async function formFor(part: FrozenPart, userId: string | null) {
    const item = await prisma.libraryItem.findUnique({ where: { id: part.libraryItemId || "" }, select: { originRef: true } }), document = item?.originRef ? await formDocument({ formId: item.originRef }) : null;
    const sent = document && userId ? await prisma.studioFormSubmission.findFirst({ where: { formId: document.form.id, userId, status: { in: ["submitted", "under_review", "approved"] } }, orderBy: { submittedAt: "desc" }, select: { submittedAt: true } }) : null;
    return { document, submittedAt: sent?.submittedAt || null };
  }
}
