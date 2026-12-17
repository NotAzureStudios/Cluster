import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createLibraryVersionSnapshot } from "./library-governance.js";
import { z } from "zod";
import { applyTextOp, isTextOp, transformTextOps, type TextOp } from "@cluster/shared";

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

type LiveNote = {
  text: string;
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
      const note: LiveNote = { style: readStyle(parseMetadata(item.metadata)), text: item.body || "", title: item.title || "Untitled", seq: 0, revision: item.revision, history: [], persistTimer: null, persisting: false, saving: null, dirtyAgain: false, failedSaves: 0, lastEditorId: null, lastTouched: Date.now() };
      notes.set(id, note);
      return note;
    })().finally(() => loading.delete(id)));
    return loading.get(id)!;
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

  app.get("/api/library/:id/live", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "view", user))) return;
    const note = await open(id);
    if (!note) return reply.code(404).send({ ok: false, error: "Note not found." });
    reply.header("Cache-Control", "no-store");
    return { ok: true, text: note.text, title: note.title, style: note.style, seq: note.seq };
  });

  app.post("/api/library/:id/live", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = z.object({ clientId: z.string().min(1).max(120), baseSeq: z.number().int().min(0), op: z.unknown().optional(), title: z.string().max(240).optional(), style: z.object({ font: z.string().regex(NOTE_FONT), size: z.number().int().min(NOTE_SIZE_MIN).max(NOTE_SIZE_MAX) }).optional() }).parse(request.body || {});
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "edit", user))) return;
    const note = await open(id);
    if (!note) return reply.code(404).send({ ok: false, error: "Note not found." });
    // Saved some other way since we loaded it: start over from the database.
    if (!note.persistTimer && !note.persisting) {
      const row = await prisma.libraryItem.findUnique({ where: { id }, select: { revision: true } });
      if (row && row.revision !== note.revision) {
        notes.delete(id);
        collaborationRuntime.sendToRoom("library", id, "note", { resync: true });
        return reply.code(409).send({ ok: false, code: "NOTE_LIVE_RESYNC", error: "Reload the note." });
      }
    }
    if (body.baseSeq > note.seq || (note.history.length && body.baseSeq < note.history[0].seq - 1) || (!note.history.length && body.baseSeq !== note.seq)) {
      return reply.code(409).send({ ok: false, code: "NOTE_LIVE_RESYNC", error: "Reload the note.", seq: note.seq });
    }
    let op: TextOp | null = null;
    if (body.op !== undefined) {
      if (!isTextOp(body.op)) return reply.code(400).send({ ok: false, code: "NOTE_LIVE_OP_INVALID", error: "That edit is malformed." });
      op = body.op;
      try {
        for (const entry of note.history) if (entry.seq > body.baseSeq) op = transformTextOps(op, entry.op)[0];
        const next = applyTextOp(note.text, op);
        if (next.length > MAX_LENGTH) return reply.code(413).send({ ok: false, code: "NOTE_TOO_LONG", error: "This note is too long." });
        note.text = next;
      } catch {
        return reply.code(409).send({ ok: false, code: "NOTE_LIVE_RESYNC", error: "Reload the note.", seq: note.seq });
      }
    }
    if (body.title !== undefined) note.title = body.title;
    if (body.style) note.style = body.style;
    note.seq += 1;
    note.lastTouched = Date.now();
    note.lastEditorId = user.id;
    note.history.push({ seq: note.seq, op: op || [note.text.length].filter(Boolean) as TextOp, clientId: body.clientId });
    if (note.history.length > HISTORY) note.history.splice(0, note.history.length - HISTORY);
    collaborationRuntime.sendToRoom("library", id, "note", { seq: note.seq, op, title: body.title, style: body.style, clientId: body.clientId, userId: user.id });
    schedulePersist(id, note);
    return { ok: true, seq: note.seq };
  });
}
