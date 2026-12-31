import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createLibraryVersionSnapshot } from "./library-governance.js";
import { z } from "zod";
import { applyTextOp, isTextOp, mapTextOffset, onlySuggestionsChanged, transformTextOps, type TextOp } from "@cluster/shared";

type Deps = {
  app: FastifyInstance;
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any>;
  enforceCollaborationResourceAccess: (request: FastifyRequest, reply: FastifyReply, tool: "library", resourceId: string, minimum: string, user?: any) => Promise<boolean>;
  collaborationRuntime: { sendToRoom: (tool: "library", resourceId: string, event: string, payload: unknown) => number };
};

// A note's font is a built-in family or a font file from the Library ("lib-<item id>"); size is in px.
const NOTE_FONT = /^(sans|serif|mono|rounded|lib-[a-z0-9]{8,40})$/;
type NoteStyle = { font: string; size: number };
const NOTE_SIZE_MIN = 8, NOTE_SIZE_MAX = 72;
const parseMetadata = (value: unknown) => { try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" ? parsed : {}; } catch { return {}; } };
const readStyle = (metadata: any): NoteStyle => {
  const size = Number(metadata?.noteStyle?.size);
  return { font: NOTE_FONT.test(String(metadata?.noteStyle?.font || "")) ? metadata.noteStyle.font : "sans", size: Number.isInteger(size) && size >= NOTE_SIZE_MIN && size <= NOTE_SIZE_MAX ? size : 15 };
};

/** Where a comment's passage is, in the note's Markdown. Kept in step with every edit. */
type Anchor = { start: number; end: number; quote: string };
export const noteEditInput = z.object({ clientId: z.string().min(1).max(120), baseSeq: z.number().int().min(0), op: z.unknown().optional(), title: z.string().max(240).optional(), style: z.object({ font: z.string().regex(NOTE_FONT), size: z.number().int().min(NOTE_SIZE_MIN).max(NOTE_SIZE_MAX) }).optional() });

type LiveNote = {
  text: string;
  anchors: Map<string, Anchor>;
  anchorsMoved: Set<string>;
  style: NoteStyle;
  title: string;
  seq: number;
  revision: number;
  history: Array<{ seq: number; op: TextOp; clientId: string }>;
  persistTimer: NodeJS.Timeout | null;
  persisting: boolean;
  saving: Promise<void> | null;
  dirtyAgain: boolean;
  failedSaves: number;
  lastEditorId: string | null;
  lastTouched: number;
};

const HISTORY = 1000;
const PERSIST_MS = 1500;
const VERSION_EVERY_MS = 10 * 60_000;
const IDLE_MS = 10 * 60 * 1000;
const MAX_LENGTH = 2_000_000;
// After this many failed saves in a row the note is dropped from memory;
// clients get a resync and reload what the database holds.
const MAX_FAILED_SAVES = 20;

/**
 * Live co-editing for Notes. The server holds each open note's text and a
 * sequence of edits. A client sends its edit with the sequence number it was
 * made against; the server rewrites it over anything newer, applies it, and
 * sends it to everyone in the note's collaboration room. Saves to the
 * database are batched.
 */
export function registerNoteLiveRoutes({ app, prisma, getCurrentUser, enforceCollaborationResourceAccess, collaborationRuntime }: Deps) {
  const notes = new Map<string, LiveNote>();
  const loading = new Map<string, Promise<LiveNote | null>>();

  async function open(id: string) {
    const existing = notes.get(id);
    if (existing) { existing.lastTouched = Date.now(); return existing; }
    if (!loading.has(id)) loading.set(id, (async () => {
      const item = await prisma.libraryItem.findUnique({ where: { id }, select: { type: true, title: true, body: true, revision: true, metadata: true } });
      if (!item || item.type !== "note") return null;
      const note: LiveNote = { anchors: new Map(), anchorsMoved: new Set(), style: readStyle(parseMetadata(item.metadata)), text: item.body || "", title: item.title || "Untitled", seq: 0, revision: item.revision, history: [], persistTimer: null, persisting: false, saving: null, dirtyAgain: false, failedSaves: 0, lastEditorId: null, lastTouched: Date.now() };
      notes.set(id, note);
      return note;
    })().finally(() => loading.delete(id)));
    return loading.get(id)!;
  }

  /** The passage, or the closest copy of it when the text moved in a way positions can't follow. */
  function placeAnchor(text: string, anchor: Anchor): Anchor {
    const { quote } = anchor;
    if (!quote || (anchor.end > anchor.start && text.slice(anchor.start, anchor.end) === quote)) return anchor;
    let best = -1;
    for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) if (best < 0 || Math.abs(at - anchor.start) < Math.abs(best - anchor.start)) best = at;
    return best >= 0 ? { quote, start: best, end: best + quote.length } : anchor;
  }

  /** Every open passage comment's place in the note as it stands. */
  async function anchorsOf(id: string) {
    const note = await open(id);
    if (!note) return null;
    const rows = await prisma.entityComment.findMany({ where: { entityType: "library", entityId: id, parentCommentId: null, deletedAt: null }, select: { id: true, anchor: true }, take: 2000 });
    const known = new Set<string>();
    for (const row of rows) {
      const stored = parseMetadata(row.anchor);
      if (stored.kind !== "note-text" || !stored.quote) continue;
      known.add(row.id);
      if (note.anchors.has(row.id)) continue;
      const start = Math.max(0, Math.min(note.text.length, Number(stored.start) || 0));
      note.anchors.set(row.id, placeAnchor(note.text, { quote: String(stored.quote), start, end: Math.max(start, Math.min(note.text.length, Number(stored.end) || start)) }));
    }
    for (const key of [...note.anchors.keys()]) if (!known.has(key)) note.anchors.delete(key);
    return { seq: note.seq, anchors: Object.fromEntries([...note.anchors].map(([key, anchor]) => [key, [anchor.start, anchor.end] as const])) };
  }

  function moveAnchors(note: LiveNote, op: TextOp) {
    for (const [key, anchor] of note.anchors) {
      const start = mapTextOffset(op, anchor.start, true), end = Math.max(start, mapTextOffset(op, anchor.end));
      if (start === anchor.start && end === anchor.end && note.text.slice(start, end) === anchor.quote) continue;
      // A passage that was rewritten keeps its place and takes its new words; one that vanished may be back elsewhere.
      const next = end > start ? { start, end, quote: note.text.slice(start, end).slice(0, 500) } : placeAnchor(note.text, { ...anchor, start, end });
      if (end > start && end - start > 500) next.quote = anchor.quote;
      note.anchors.set(key, next);
      note.anchorsMoved.add(key);
    }
  }

  async function saveAnchors(note: LiveNote) {
    const moved = [...note.anchorsMoved];
    note.anchorsMoved.clear();
    for (const key of moved) {
      const anchor = note.anchors.get(key);
      const row = anchor ? await prisma.entityComment.findUnique({ where: { id: key }, select: { anchor: true } }) : null;
      if (row) await prisma.$executeRaw`UPDATE "EntityComment" SET "anchor" = ${JSON.stringify({ ...parseMetadata(row.anchor), ...anchor })} WHERE "id" = ${key}`;
    }
  }

  /**
   * Version history for notes: when editing resumes more than ten minutes
   * after the last snapshot, the note as it stood is kept as a version.
   */
  async function snapshotBeforeSave(id: string, current: any, note: LiveNote) {
    if (!current || (current.body || "") === note.text || !(current.body || "").trim()) return;
    const last = await prisma.libraryVersion.findFirst({ where: { itemId: id }, orderBy: { versionNumber: "desc" }, select: { createdAt: true, body: true, title: true } });
    if (last && (Date.now() - new Date(last.createdAt).getTime() < VERSION_EVERY_MS || (last.body === current.body && last.title === current.title))) return;
    await createLibraryVersionSnapshot(prisma, current, { actorId: current.lastEditorId || null, note: "Autosave" }).catch(() => null);
  }

  // A note deleted or failing to save is dropped, and editors are told to reload.
  function abandon(id: string, note: LiveNote) {
    if (note.persistTimer) clearTimeout(note.persistTimer);
    note.persistTimer = null;
    note.dirtyAgain = false;
    if (notes.get(id) === note) notes.delete(id);
    collaborationRuntime.sendToRoom("library", id, "note", { resync: true });
  }

  function persist(id: string, note: LiveNote) {
    note.saving = save(id, note).finally(() => { note.saving = null; });
    return note.saving;
  }

  async function save(id: string, note: LiveNote) {
    note.persisting = true;
    note.dirtyAgain = false;
    try {
      const current = await prisma.libraryItem.findUnique({ where: { id } });
      if (!current || current.type !== "note") { abandon(id, note); return; }
      await snapshotBeforeSave(id, current, note);
      const metadata = { ...parseMetadata(current.metadata), noteStyle: note.style };
      const saved = await prisma.libraryItem.update({ where: { id }, data: { metadata: JSON.stringify(metadata), body: note.text, title: note.title.trim() || "Untitled", lastEditorId: note.lastEditorId, revision: { increment: 1 } }, select: { revision: true } });
      note.revision = saved.revision;
      await saveAnchors(note).catch(() => undefined);
      note.failedSaves = 0;
    } catch {
      note.failedSaves += 1;
      if (note.failedSaves >= MAX_FAILED_SAVES) { abandon(id, note); return; }
      note.dirtyAgain = true;
    } finally {
      note.persisting = false;
    }
  }

  let closing = false;
  function schedulePersist(id: string, note: LiveNote) {
    if (closing || note.persistTimer || note.persisting) { note.dirtyAgain = true; return; }
    note.persistTimer = setTimeout(async () => {
      note.persistTimer = null;
      await persist(id, note);
      // Edits that arrived during the save get their own save.
      if (note.dirtyAgain && notes.get(id) === note) schedulePersist(id, note);
    }, PERSIST_MS);
  }

  // Forget notes nobody has touched in a while (after their last save).
  const idleSweep = setInterval(() => {
    const cutoff = Date.now() - IDLE_MS;
    for (const [id, note] of notes) if (note.lastTouched < cutoff && !note.persistTimer && !note.persisting) notes.delete(id);
  }, 60_000);
  idleSweep.unref();

  // Save edits still waiting on their timer before the server stops. preClose
  // runs after routes stop taking requests and before onClose disconnects Prisma.
  app.addHook("preClose", async () => {
    closing = true;
    clearInterval(idleSweep);
    const open = [...notes.entries()];
    for (const [, note] of open) if (note.persistTimer) { clearTimeout(note.persistTimer); note.persistTimer = null; note.dirtyAgain = true; }
    await Promise.allSettled(open.map(([, note]) => note.saving));
    await Promise.allSettled(open.filter(([, note]) => note.dirtyAgain).map(([id, note]) => persist(id, note)));
  });

  const snapshot = (note: LiveNote) => ({ ok: true as const, text: note.text, title: note.title, style: note.style, seq: note.seq });

  /** A note that is a scene or a script: how it's laid out, and whether it's locked. */
  const scriptOf = (id: string): Promise<{ id: string; projectId: string; kind: string; status: string } | null> => prisma.projectScript.findUnique({ where: { noteId: id }, select: { id: true, projectId: true, kind: true, status: true } });

  /** Put one edit in order, apply it and tell everyone. `suggestOnly` takes suggestions and nothing else. */
  async function apply(id: string, input: { clientId: string; baseSeq: number; op?: unknown; title?: string; style?: NoteStyle }, actor: { userId: string | null; label: string; suggestOnly?: boolean }): Promise<{ status: number; body: Record<string, unknown> }> {
    const fail = (status: number, code: string, error: string, extra = {}) => ({ status, body: { ok: false, code, error, ...extra } });
    const note = await open(id);
    if (!note) return fail(404, "NOTE_NOT_FOUND", "Note not found.");
    if ((await scriptOf(id))?.status === "locked") return fail(423, "NOTE_LOCKED", "This is locked. Unlock it to keep writing.");
    // Saved some other way since we loaded it: start over from the database.
    if (!note.persistTimer && !note.persisting) {
      const row = await prisma.libraryItem.findUnique({ where: { id }, select: { revision: true } });
      if (row && row.revision !== note.revision) {
        notes.delete(id);
        collaborationRuntime.sendToRoom("library", id, "note", { resync: true });
        return fail(409, "NOTE_LIVE_RESYNC", "Reload the note.");
      }
    }
    if (input.baseSeq > note.seq || (note.history.length && input.baseSeq < note.history[0].seq - 1) || (!note.history.length && input.baseSeq !== note.seq)) return fail(409, "NOTE_LIVE_RESYNC", "Reload the note.", { seq: note.seq });
    if (actor.suggestOnly && (input.title !== undefined || input.style)) return fail(403, "SUGGEST_ONLY", "You can suggest changes to this note, not make them.");
    let op: TextOp | null = null;
    if (input.op !== undefined) {
      if (!isTextOp(input.op)) return fail(400, "NOTE_LIVE_OP_INVALID", "That edit is malformed.");
      op = input.op;
      let next: string;
      try {
        for (const entry of note.history) if (entry.seq > input.baseSeq) op = transformTextOps(op, entry.op)[0];
        next = applyTextOp(note.text, op);
      } catch {
        return fail(409, "NOTE_LIVE_RESYNC", "Reload the note.", { seq: note.seq });
      }
      if (next.length > MAX_LENGTH) return fail(413, "NOTE_TOO_LONG", "This note is too long.");
      if (actor.suggestOnly && !onlySuggestionsChanged(note.text, next)) return fail(403, "SUGGEST_ONLY", "You can suggest changes to this note, not make them.");
      note.text = next;
      moveAnchors(note, op);
    }
    if (input.title !== undefined) note.title = input.title;
    if (input.style) note.style = input.style;
    note.seq += 1;
    note.lastTouched = Date.now();
    if (actor.userId) note.lastEditorId = actor.userId;
    note.history.push({ seq: note.seq, op: op || [note.text.length].filter(Boolean) as TextOp, clientId: input.clientId });
    if (note.history.length > HISTORY) note.history.splice(0, note.history.length - HISTORY);
    collaborationRuntime.sendToRoom("library", id, "note", { seq: note.seq, op, title: input.title, style: input.style, clientId: input.clientId, userId: actor.userId || actor.label });
    schedulePersist(id, note);
    return { status: 200, body: { ok: true, seq: note.seq } };
  }

  app.get("/api/library/:id/live", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "view", user))) return;
    const note = await open(id);
    if (!note) return reply.code(404).send({ ok: false, error: "Note not found." });
    reply.header("Cache-Control", "no-store");
    return { ...snapshot(note), script: await scriptOf(id) };
  });

  app.get("/api/library/:id/live/anchors", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "view", user))) return;
    reply.header("Cache-Control", "no-store");
    return (await anchorsOf(id)) || reply.code(404).send({ ok: false, error: "Note not found." });
  });

  app.post("/api/library/:id/live", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = noteEditInput.parse(request.body || {});
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "edit", user))) return;
    const result = await apply(id, body, { userId: user.id, label: user.id });
    return reply.code(result.status).send(result.body);
  });

  /** Save what's been typed so far, now. */
  async function flush(id: string) {
    const note = notes.get(id);
    if (!note) return;
    if (note.saving) await note.saving;
    if (note.persistTimer) { clearTimeout(note.persistTimer); note.persistTimer = null; note.dirtyAgain = true; }
    if (note.dirtyAgain) await persist(id, note);
  }

  return {
    open: async (id: string) => { const note = await open(id); return note ? { ...snapshot(note), script: await scriptOf(id) } : null; },
    apply, anchors: anchorsOf, flush,
    /** Everyone with the note open loads it again. */
    reload: (id: string) => { collaborationRuntime.sendToRoom("library", id, "note", { resync: true }); },
  };
}
export type NoteLiveService = ReturnType<typeof registerNoteLiveRoutes>;
