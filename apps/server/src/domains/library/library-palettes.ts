import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

// A color palette is a Library item of type "palette". Its colors and the
// projects it is assigned to live as JSON in the item's body. One palette per
// server is the studio palette (source "studio-palette"), made on first use.
// Each person also gets one personal palette (source "personal-palette"),
// made on first use, that only they can see and change.

export const PALETTE_TYPE = "palette";
export const STUDIO_PALETTE_SOURCE = "studio-palette";
export const PERSONAL_PALETTE_SOURCE = "personal-palette";
export const PERSONAL_PALETTE_TITLE = "My palette";
export const PALETTE_COLOR_LIMIT = 48;
export const PALETTE_PROJECT_LIMIT = 100;
const HEX = /^#[0-9a-f]{6}$/i;
const DEFAULT_STUDIO_COLORS = ["#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#475569"];

export type PaletteColor = { hex: string; name: string };
export type PaletteBody = { colors: PaletteColor[]; projectIds: string[] };

const colorInputSchema = z.object({ hex: z.string().trim().max(16), name: z.string().max(80).optional().nullable() });
const paletteColorsSchema = z.array(colorInputSchema).max(PALETTE_COLOR_LIMIT);
const projectIdsSchema = z.array(z.string().trim().min(1).max(200)).max(PALETTE_PROJECT_LIMIT);

/** Six-digit lowercase hex, or null. Accepts "#abc" shorthand. */
export function normalizePaletteHex(value: unknown) {
  let text = String(value ?? "").trim().toLowerCase();
  if (!text.startsWith("#")) text = `#${text}`;
  if (/^#[0-9a-f]{3}$/.test(text)) text = `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`;
  return HEX.test(text) ? text : null;
}

/** Colors and projects from a palette body, dropping anything malformed. */
export function parsePaletteBody(body: unknown): PaletteBody {
  let raw: any = null;
  try { raw = typeof body === "string" && body.trim() ? JSON.parse(body) : null; } catch { raw = null; }
  const colors: PaletteColor[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw?.colors) ? raw.colors : []) {
    const hex = normalizePaletteHex(typeof entry === "string" ? entry : entry?.hex);
    if (!hex) continue;
    const name = typeof entry?.name === "string" ? entry.name.normalize("NFC").trim().slice(0, 80) : "";
    const key = `${hex}|${name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    colors.push({ hex, name });
    if (colors.length >= PALETTE_COLOR_LIMIT) break;
  }
  const projectIds = Array.from(new Set((Array.isArray(raw?.projectIds) ? raw.projectIds : [])
    .filter((id: unknown) => typeof id === "string" && id.trim()).map((id: string) => id.trim().slice(0, 200)))).slice(0, PALETTE_PROJECT_LIMIT) as string[];
  return { colors, projectIds };
}

export function serializePaletteBody(palette: PaletteBody) {
  return JSON.stringify(parsePaletteBody(JSON.stringify(palette)));
}

/** Swatches for a Library card, without sending the whole body. */
export function paletteSwatches(body: unknown, limit = 12) {
  return parsePaletteBody(body).colors.slice(0, limit).map((color) => color.hex);
}

type PaletteRouteDependencies = {
  app: FastifyInstance;
  prisma: any;
  accessContext: (request: FastifyRequest) => Promise<any>;
  visibleFor: (context: any, item: any, minimum?: "view" | "contribute" | "edit" | "manage") => boolean;
  findAccessibleItem: (request: FastifyRequest, reply: FastifyReply, itemId: string, minimum?: "view" | "contribute" | "edit" | "manage") => Promise<{ item: any; context: any } | null>;
  assertValidParent: (itemId: string | null, parentId?: string | null) => Promise<void>;
  itemInclude: any;
  serializeLibraryItem: (item: any, detail?: boolean) => any;
  clearLibraryContextCache: () => void;
  logActivity: (event: any) => Promise<unknown>;
  hasToolPermission: (user: any, role: string | null | undefined, tool: string, minimum?: string) => boolean;
};

export function registerLibraryPaletteRoutes(deps: PaletteRouteDependencies) {
  const { app, prisma, accessContext, visibleFor, findAccessibleItem, assertValidParent, itemInclude, serializeLibraryItem, clearLibraryContextCache, logActivity, hasToolPermission } = deps;
  const activeWhere = { type: PALETTE_TYPE, deletedAt: null, status: { notIn: ["archived", "trashed"] }, lifecycleState: { not: "trashed" } };

  function withPalette(item: any) {
    const palette = parsePaletteBody(item.body);
    return { ...serializeLibraryItem(item, false), palette: { ...palette, studio: item.source === STUDIO_PALETTE_SOURCE, personal: item.source === PERSONAL_PALETTE_SOURCE } };
  }

  /** Personal palettes are private to their owner, admins included, in every palette route. */
  function isOthersPersonal(context: any, item: any) {
    return item.source === PERSONAL_PALETTE_SOURCE && item.ownerId !== context?.user?.id;
  }

  function canEditPalette(context: any, item: any) {
    if (item.source === STUDIO_PALETTE_SOURCE) return canEditStudioPalette(context);
    if (item.source === PERSONAL_PALETTE_SOURCE) return item.ownerId === context?.user?.id;
    return visibleFor(context, item, "contribute");
  }

  function canEditStudioPalette(context: any) {
    return Boolean(context?.decorated?.isAdmin || hasToolPermission(context?.user, context?.decorated?.workspaceRole, "settings", "edit"));
  }

  let ensuring: Promise<any> | null = null;
  async function ensureStudioPalette() {
    const existing = await prisma.libraryItem.findFirst({ where: { ...activeWhere, source: STUDIO_PALETTE_SOURCE }, include: itemInclude, orderBy: { createdAt: "asc" } });
    if (existing) return existing;
    // One request makes it; others wait for that one.
    ensuring ??= (async () => {
      try {
        const again = await prisma.libraryItem.findFirst({ where: { ...activeWhere, source: STUDIO_PALETTE_SOURCE }, include: itemInclude });
        if (again) return again;
        const item = await prisma.libraryItem.create({
          data: {
            title: "Studio palette", type: PALETTE_TYPE, status: "active", priority: "medium", tags: "[]", visibility: "internal",
            classification: "internal", lifecycleState: "active", metadata: "{}", source: STUDIO_PALETTE_SOURCE, originKind: "manual", changelog: "[]",
            body: serializePaletteBody({ colors: DEFAULT_STUDIO_COLORS.map((hex) => ({ hex, name: "" })), projectIds: [] }),
          },
          include: itemInclude,
        });
        clearLibraryContextCache();
        return item;
      } finally { ensuring = null; }
    })();
    return ensuring;
  }

  const ensuringPersonal = new Map<string, Promise<any>>();
  async function ensurePersonalPalette(userId: string) {
    const where = { ...activeWhere, source: PERSONAL_PALETTE_SOURCE, ownerId: userId };
    const existing = await prisma.libraryItem.findFirst({ where, include: itemInclude, orderBy: { createdAt: "asc" } });
    if (existing) return existing;
    let pending = ensuringPersonal.get(userId);
    if (!pending) {
      pending = (async () => {
        try {
          const again = await prisma.libraryItem.findFirst({ where, include: itemInclude, orderBy: { createdAt: "asc" } });
          if (again) return again;
          const item = await prisma.libraryItem.create({
            data: {
              ownerId: userId, creatorId: userId, lastEditorId: userId, generatedForUserId: userId,
              title: PERSONAL_PALETTE_TITLE, type: PALETTE_TYPE, status: "active", priority: "medium", tags: "[]", visibility: "private",
              classification: "internal", lifecycleState: "active", metadata: "{}", source: PERSONAL_PALETTE_SOURCE, originKind: "manual", changelog: "[]",
              body: serializePaletteBody({ colors: [], projectIds: [] }),
            },
            include: itemInclude,
          });
          clearLibraryContextCache();
          return item;
        } finally { ensuringPersonal.delete(userId); }
      })();
      ensuringPersonal.set(userId, pending);
    }
    return pending;
  }

  async function knownProjectIds(ids: string[]) {
    if (!ids.length) return [];
    const rows = await prisma.project.findMany({ where: { id: { in: ids } }, select: { id: true } });
    const found = new Set(rows.map((row: any) => row.id));
    return ids.filter((id) => found.has(id));
  }

  // Every palette the person can see: the studio palette first, then their
  // own, then those assigned to the project asked about, then the rest by name.
  app.get("/api/library/palettes", async (request, reply) => {
    const query = z.object({ projectId: z.string().max(200).optional() }).parse(request.query || {});
    const context = await accessContext(request);
    if (!context.user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    await ensureStudioPalette();
    await ensurePersonalPalette(context.user.id);
    const rows = await prisma.libraryItem.findMany({ where: activeWhere, include: itemInclude, orderBy: [{ title: "asc" }, { id: "asc" }], take: 500 });
    const visible = rows.filter((item: any) => !isOthersPersonal(context, item) && (item.source === STUDIO_PALETTE_SOURCE || item.source === PERSONAL_PALETTE_SOURCE || visibleFor(context, item)));
    const palettes = visible.map(withPalette);
    const assigned = (entry: any) => Boolean(query.projectId && (entry.palette.projectIds.includes(query.projectId) || entry.projectId === query.projectId));
    palettes.sort((a: any, b: any) => Number(b.palette.studio) - Number(a.palette.studio) || Number(b.palette.personal) - Number(a.palette.personal) || Number(assigned(b)) - Number(assigned(a)) || String(a.title).localeCompare(String(b.title)));
    return { ok: true, palettes: palettes.map((entry: any) => ({ ...entry, assigned: assigned(entry), canEdit: canEditPalette(context, visible.find((row: any) => row.id === entry.id)) })) };
  });

  app.get("/api/library/palettes/:itemId", async (request, reply) => {
    const { itemId } = z.object({ itemId: z.string().min(1).max(200) }).parse(request.params);
    const item = await prisma.libraryItem.findUnique({ where: { id: itemId }, include: itemInclude });
    if (!item || item.type !== PALETTE_TYPE) return reply.code(404).send({ ok: false, error: "Palette not found." });
    const context = await accessContext(request);
    if (!context.user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (isOthersPersonal(context, item)) return reply.code(404).send({ ok: false, error: "Palette not found." });
    const shared = item.source === STUDIO_PALETTE_SOURCE || item.source === PERSONAL_PALETTE_SOURCE;
    if (!shared && !visibleFor(context, item)) return reply.code(403).send({ ok: false, error: "Library view access required." });
    return { ok: true, palette: { ...withPalette(item), canEdit: canEditPalette(context, item) } };
  });

  app.post("/api/library/palettes", async (request, reply) => {
    const body = z.object({
      title: z.string().trim().min(1).max(240).optional(),
      colors: paletteColorsSchema.optional(),
      projectIds: projectIdsSchema.optional(),
      parentId: z.string().max(200).nullable().optional(),
    }).strict().parse(request.body || {});
    const context = await accessContext(request);
    if (!context.user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    await assertValidParent(null, body.parentId);
    let projectId: string | null = null;
    if (body.parentId) {
      const destination = await findAccessibleItem(request, reply, body.parentId, "contribute");
      if (!destination) return;
      projectId = destination.item.projectId || null;
    }
    const projectIds = await knownProjectIds(Array.from(new Set([...(body.projectIds || []), ...(projectId ? [projectId] : [])])));
    const item = await prisma.libraryItem.create({
      data: {
        parentId: body.parentId || null, projectId, ownerId: context.user.id, creatorId: context.user.id, lastEditorId: context.user.id,
        title: body.title || "Untitled palette", type: PALETTE_TYPE, status: "active", priority: "medium", tags: "[]", visibility: "internal",
        classification: "internal", lifecycleState: "active", metadata: "{}", source: "manual", originKind: "manual", changelog: "[]",
        body: serializePaletteBody({ colors: (body.colors || []).map((color) => ({ hex: color.hex, name: color.name || "" })), projectIds }),
      },
      include: itemInclude,
    });
    await logActivity({ userId: context.user.id, projectId: item.projectId, type: "created", entityType: "library", entityId: item.id, title: "Color palette created", message: item.title, metadata: { type: PALETTE_TYPE } });
    clearLibraryContextCache();
    return { ok: true, palette: { ...withPalette(item), canEdit: true } };
  });

  app.patch("/api/library/palettes/:itemId", async (request, reply) => {
    const { itemId } = z.object({ itemId: z.string().min(1).max(200) }).parse(request.params);
    const body = z.object({
      title: z.string().trim().min(1).max(240).optional(),
      colors: paletteColorsSchema.optional(),
      projectIds: projectIdsSchema.optional(),
      expectedRevision: z.number().int().positive().optional(),
    }).strict().parse(request.body || {});
    const existing = await prisma.libraryItem.findUnique({ where: { id: itemId }, include: itemInclude });
    if (!existing || existing.type !== PALETTE_TYPE) return reply.code(404).send({ ok: false, error: "Palette not found." });
    const context = await accessContext(request);
    if (!context.user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    if (isOthersPersonal(context, existing)) return reply.code(404).send({ ok: false, error: "Palette not found." });
    const studio = existing.source === STUDIO_PALETTE_SOURCE;
    // Studio and personal palettes belong to no project list.
    const unassigned = studio || existing.source === PERSONAL_PALETTE_SOURCE;
    if (!canEditPalette(context, existing))
      return reply.code(403).send({ ok: false, error: studio ? "Only studio admins can change the studio palette." : "Library contribute access required." });
    if (body.expectedRevision !== undefined && body.expectedRevision !== existing.revision)
      return reply.code(409).send({ ok: false, code: "REVISION_CONFLICT", error: "The palette changed on the server.", current: withPalette(existing) });
    const current = parsePaletteBody(existing.body);
    const next: PaletteBody = {
      colors: body.colors ? body.colors.map((color) => ({ hex: color.hex, name: color.name || "" })) : current.colors,
      // The studio palette belongs to every project and a personal one to its
      // owner, so neither keeps a list.
      projectIds: unassigned ? [] : body.projectIds ? await knownProjectIds(body.projectIds) : current.projectIds,
    };
    const data: any = { body: serializePaletteBody(next), lastEditorId: context.user.id, revision: { increment: 1 } };
    if (body.title) data.title = body.title;
    const updated = await prisma.libraryItem.updateMany({ where: { id: itemId, revision: existing.revision }, data });
    if (!updated.count) {
      const latest = await prisma.libraryItem.findUnique({ where: { id: itemId }, include: itemInclude });
      return reply.code(409).send({ ok: false, code: "REVISION_CONFLICT", error: "The palette changed on the server.", current: latest ? withPalette(latest) : null });
    }
    const item = await prisma.libraryItem.findUniqueOrThrow({ where: { id: itemId }, include: itemInclude });
    const recentlyLogged = await prisma.activityEvent.findFirst({ where: { entityType: "library", entityId: item.id, userId: context.user.id, type: "updated", createdAt: { gt: new Date(Date.now() - 10 * 60_000) } }, select: { id: true } });
    if (!recentlyLogged) await logActivity({ userId: context.user.id, projectId: item.projectId, type: "updated", entityType: "library", entityId: item.id, title: "Color palette updated", message: item.title, metadata: { type: PALETTE_TYPE } });
    clearLibraryContextCache();
    return { ok: true, palette: { ...withPalette(item), canEdit: true } };
  });

  // Save one color to the person's own palette, from any color picker.
  app.post("/api/library/palettes/mine/colors", async (request, reply) => {
    const body = z.object({ hex: z.string().trim().max(16), name: z.string().max(80).optional().nullable() }).strict().parse(request.body || {});
    const context = await accessContext(request);
    if (!context.user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    const hex = normalizePaletteHex(body.hex);
    if (!hex) return reply.code(400).send({ ok: false, code: "INVALID_COLOR", error: "That isn't a color code." });
    // A few tries, in case the palette is being edited in another window.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const item = await ensurePersonalPalette(context.user.id);
      const current = parsePaletteBody(item.body);
      if (current.colors.some((color) => color.hex === hex)) return { ok: true, added: false, palette: { ...withPalette(item), canEdit: true } };
      if (current.colors.length >= PALETTE_COLOR_LIMIT) return reply.code(409).send({ ok: false, code: "PALETTE_FULL", error: `Your palette holds ${PALETTE_COLOR_LIMIT} colors. Remove one to save another.` });
      const next = serializePaletteBody({ colors: [...current.colors, { hex, name: body.name?.trim() || "" }], projectIds: [] });
      const updated = await prisma.libraryItem.updateMany({ where: { id: item.id, revision: item.revision }, data: { body: next, lastEditorId: context.user.id, revision: { increment: 1 } } });
      if (!updated.count) continue;
      const saved = await prisma.libraryItem.findUniqueOrThrow({ where: { id: item.id }, include: itemInclude });
      clearLibraryContextCache();
      return { ok: true, added: true, palette: { ...withPalette(saved), canEdit: true } };
    }
    return reply.code(409).send({ ok: false, code: "REVISION_CONFLICT", error: "Your palette is changing in another window. Try again." });
  });
}
