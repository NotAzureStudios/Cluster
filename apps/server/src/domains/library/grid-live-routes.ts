import { randomBytes } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  GRID_MAX_OPS_PER_EDIT, GRID_TYPE, applyGridOps, cleanGridOp, gridPlainText, parseGridDocument, serializeGridDocument, transformGridOps,
  type GridDocument, type GridOp,
} from "@cluster/shared";
import { createLibraryVersionSnapshot } from "./library-governance.js";
import { gridToXlsx } from "./grid-xlsx.js";

type Deps = {
  app: FastifyInstance;
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any>;
  enforceCollaborationResourceAccess: (request: FastifyRequest, reply: FastifyReply, tool: "library", resourceId: string, minimum: string, user?: any) => Promise<boolean>;
  collaborationRuntime: { sendToRoom: (tool: "library", resourceId: string, event: string, payload: unknown) => number };
};

type Entry = { seq: number; ops: GridOp[]; clientId: string; editId: string };
type LiveGrid = {
  doc: GridDocument;
  title: string;
  seq: number;
  /** Changes when the server reloads the grid, so a client can tell its seq is from another run. */
  epoch: string;
  revision: number;
  history: Entry[];
  edits: Map<string, Entry>;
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
const IDLE_MS = 10 * 60_000;
const MAX_BODY = 8_000_000;
const MAX_FAILED_SAVES = 20;
const PREVIEW_LENGTH = 20_000;

export const gridEditInput = z.object({
  clientId: z.string().min(1).max(120),
  editId: z.string().min(1).max(120),
  epoch: z.string().max(40).optional(),
  baseSeq: z.number().int().min(0),
  ops: z.array(z.unknown()).max(GRID_MAX_OPS_PER_EDIT).optional(),
  title: z.string().max(240).optional(),
});

/**
 * Live co-editing for Grids, the Create suite's spreadsheets. The server holds
 * each open grid and a numbered list of the edits made to it. An edit names
 * the number it was made against; the server moves it over anything newer,
 * applies it and tells everyone in the grid's collaboration room. Saves to the
 * database are batched, with a version kept when editing resumes after a pause.
 */
export function registerGridLiveRoutes({ app, prisma, getCurrentUser, enforceCollaborationResourceAccess, collaborationRuntime }: Deps) {
  const grids = new Map<string, LiveGrid>();
  const loading = new Map<string, Promise<LiveGrid | null>>();

  async function open(id: string) {
    const existing = grids.get(id);
    if (existing) { existing.lastTouched = Date.now(); return existing; }
    if (!loading.has(id)) loading.set(id, (async () => {
      const item = await prisma.libraryItem.findUnique({ where: { id }, select: { type: true, title: true, body: true, revision: true, status: true } });
      if (!item || item.type !== GRID_TYPE || item.status === "trashed") return null;
      const grid: LiveGrid = {
        doc: parseGridDocument(item.body), title: item.title || "Untitled grid", seq: 0, epoch: randomBytes(6).toString("base64url"), revision: item.revision,
        history: [], edits: new Map(), persistTimer: null, persisting: false, saving: null, dirtyAgain: false, failedSaves: 0, lastEditorId: null, lastTouched: Date.now(),
      };
      grids.set(id, grid);
      return grid;
    })().finally(() => loading.delete(id)));
    return loading.get(id)!;
  }

  function drop(id: string) {
    grids.delete(id);
    collaborationRuntime.sendToRoom("library", id, "grid", { resync: true });
  }

  async function snapshotBeforeSave(id: string, current: any, body: string) {
    if (!current || (current.body || "") === body || !(current.body || "").trim()) return;
    const last = await prisma.libraryVersion.findFirst({ where: { itemId: id }, orderBy: { versionNumber: "desc" }, select: { createdAt: true, body: true, title: true } });
    if (last && (Date.now() - new Date(last.createdAt).getTime() < VERSION_EVERY_MS || (last.body === current.body && last.title === current.title))) return;
    await createLibraryVersionSnapshot(prisma, current, { actorId: current.lastEditorId || null, note: "Autosave" }).catch(() => null);
  }

  async function save(id: string, grid: LiveGrid) {
    grid.persisting = true;
    grid.dirtyAgain = false;
    try {
      const current = await prisma.libraryItem.findUnique({ where: { id } });
      if (!current || current.type !== GRID_TYPE) { drop(id); return; }
      const body = serializeGridDocument(grid.doc);
      await snapshotBeforeSave(id, current, body);
      const saved = await prisma.libraryItem.update({
        where: { id },
        data: { body, previewText: gridPlainText(grid.doc, PREVIEW_LENGTH), title: grid.title.trim() || "Untitled grid", lastEditorId: grid.lastEditorId, revision: { increment: 1 } },
        select: { revision: true },
      });
      grid.revision = saved.revision;
      grid.failedSaves = 0;
    } catch {
      grid.failedSaves += 1;
      if (grid.failedSaves >= MAX_FAILED_SAVES) { drop(id); return; }
      grid.dirtyAgain = true;
    } finally {
      grid.persisting = false;
    }
  }

  function persist(id: string, grid: LiveGrid) {
    grid.saving = save(id, grid).finally(() => { grid.saving = null; });
    return grid.saving;
  }

  let closing = false;
  function schedulePersist(id: string, grid: LiveGrid) {
    if (closing || grid.persistTimer || grid.persisting) { grid.dirtyAgain = true; return; }
    grid.persistTimer = setTimeout(async () => {
      grid.persistTimer = null;
      await persist(id, grid);
      if (grid.dirtyAgain && grids.get(id) === grid) schedulePersist(id, grid);
    }, PERSIST_MS);
  }

  const idleSweep = setInterval(() => {
    const cutoff = Date.now() - IDLE_MS;
    for (const [id, grid] of grids) if (grid.lastTouched < cutoff && !grid.persistTimer && !grid.persisting) grids.delete(id);
  }, 60_000);
  idleSweep.unref();

  app.addHook("preClose", async () => {
    closing = true;
    clearInterval(idleSweep);
    const all = [...grids.entries()];
    for (const [, grid] of all) if (grid.persistTimer) { clearTimeout(grid.persistTimer); grid.persistTimer = null; grid.dirtyAgain = true; }
    await Promise.allSettled(all.map(([, grid]) => grid.saving));
    await Promise.allSettled(all.filter(([, grid]) => grid.dirtyAgain).map(([id, grid]) => persist(id, grid)));
  });

  const snapshot = (grid: LiveGrid) => ({ ok: true as const, doc: grid.doc, title: grid.title, seq: grid.seq, epoch: grid.epoch });

  async function apply(id: string, input: z.infer<typeof gridEditInput>, actor: { userId: string | null }): Promise<{ status: number; body: Record<string, unknown> }> {
    const fail = (status: number, code: string, error: string, extra = {}) => ({ status, body: { ok: false, code, error, ...extra } });
    const grid = await open(id);
    if (!grid) return fail(404, "GRID_NOT_FOUND", "Grid not found.");
    // The same edit sent twice (a retry after a dropped connection) is applied once.
    const repeat = grid.edits.get(input.editId);
    if (repeat) return { status: 200, body: { ok: true, seq: repeat.seq, ops: repeat.ops, epoch: grid.epoch, repeated: true } };
    // Saved some other way since we loaded it, like a restored version: start over from the database.
    if (!grid.persistTimer && !grid.persisting) {
      const row = await prisma.libraryItem.findUnique({ where: { id }, select: { revision: true } });
      if (row && row.revision !== grid.revision) { drop(id); return fail(409, "GRID_LIVE_RESYNC", "Reload the grid."); }
    }
    const tooOld = grid.history.length ? input.baseSeq < grid.history[0].seq - 1 : input.baseSeq !== grid.seq;
    if ((input.epoch && input.epoch !== grid.epoch) || input.baseSeq > grid.seq || tooOld) return fail(409, "GRID_LIVE_RESYNC", "Reload the grid.", { seq: grid.seq, epoch: grid.epoch });
    const cleaned: GridOp[] = [];
    for (const raw of input.ops || []) {
      const op = cleanGridOp(raw);
      if (!op) return fail(400, "GRID_OP_INVALID", "That change is malformed.");
      cleaned.push(op);
    }
    const newer = grid.history.filter((entry) => entry.seq > input.baseSeq).flatMap((entry) => entry.ops);
    const moved = transformGridOps(cleaned, newer);
    const result = applyGridOps(grid.doc, moved);
    if (serializeGridDocument(result.doc).length > MAX_BODY) return fail(413, "GRID_TOO_LARGE", "This grid is too large to save that change.");
    grid.doc = result.doc;
    if (input.title !== undefined) grid.title = input.title.trim().slice(0, 240) || "Untitled grid";
    grid.seq += 1;
    grid.lastTouched = Date.now();
    if (actor.userId) grid.lastEditorId = actor.userId;
    const entry: Entry = { seq: grid.seq, ops: result.applied, clientId: input.clientId, editId: input.editId };
    grid.history.push(entry);
    grid.edits.set(input.editId, entry);
    if (grid.history.length > HISTORY) {
      const removed = grid.history.splice(0, grid.history.length - HISTORY);
      for (const old of removed) grid.edits.delete(old.editId);
    }
    collaborationRuntime.sendToRoom("library", id, "grid", { seq: grid.seq, epoch: grid.epoch, ops: result.applied, title: input.title === undefined ? undefined : grid.title, clientId: input.clientId, userId: actor.userId });
    schedulePersist(id, grid);
    return { status: 200, body: { ok: true, seq: grid.seq, epoch: grid.epoch, ops: result.applied, title: grid.title } };
  }

  app.get("/api/library/:id/grid", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "view", user))) return;
    const grid = await open(id);
    if (!grid) return reply.code(404).send({ ok: false, error: "Grid not found." });
    reply.header("Cache-Control", "no-store");
    return snapshot(grid);
  });

  // The edits a client missed, when it was briefly away.
  app.get("/api/library/:id/grid/ops", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const query = z.object({ since: z.coerce.number().int().min(0), epoch: z.string().max(40).optional() }).parse(request.query || {});
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "view", user))) return;
    const grid = await open(id);
    if (!grid) return reply.code(404).send({ ok: false, error: "Grid not found." });
    reply.header("Cache-Control", "no-store");
    const oldest = grid.history.length ? grid.history[0].seq - 1 : grid.seq;
    if ((query.epoch && query.epoch !== grid.epoch) || query.since > grid.seq || query.since < oldest) return reply.code(409).send({ ok: false, code: "GRID_LIVE_RESYNC", error: "Reload the grid.", seq: grid.seq, epoch: grid.epoch });
    return { ok: true, seq: grid.seq, epoch: grid.epoch, title: grid.title, entries: grid.history.filter((entry) => entry.seq > query.since).map(({ seq, ops, clientId }) => ({ seq, ops, clientId })) };
  });

  // The grid as an Excel workbook, values and formulas both.
  app.get("/api/library/:id/grid/export.xlsx", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "view", user))) return;
    const grid = await open(id);
    if (!grid) return reply.code(404).send({ ok: false, error: "Grid not found." });
    const file = gridToXlsx(grid.doc);
    const name = `${(grid.title || "Grid").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").trim().slice(0, 120) || "Grid"}.xlsx`;
    const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "'");
    reply.header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    reply.header("Content-Disposition", `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
    reply.header("Cache-Control", "no-store");
    return reply.send(file);
  });

  app.post("/api/library/:id/grid", async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const body = gridEditInput.parse(request.body || {});
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (!(await enforceCollaborationResourceAccess(request, reply, "library", id, "edit", user))) return;
    const result = await apply(id, body, { userId: user.id });
    return reply.code(result.status).send(result.body);
  });

  return {
    /** A grid as it stands now, open or not, for read-only views like share links. */
    read: async (id: string) => { const grid = await open(id); return grid ? { doc: grid.doc, title: grid.title } : null; },
  };
}
export type GridLiveService = ReturnType<typeof registerGridLiveRoutes>;
