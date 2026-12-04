import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

// Inventory asset extras: photos, spend by project and month, seats to
// reclaim, and low stock. Admin-only except a holder viewing their item's photo.
const PHOTO_TYPES: Record<string, string> = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };
const inactiveStates = ["DISABLED", "SUSPENDED", "LOCKED", "PRIVACY_ERASED"];
const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });

export function monthlyCents(asset: { costCents?: number | null; costPeriod?: string | null }) {
  const cents = Number(asset.costCents || 0);
  return asset.costPeriod === "month" ? cents : asset.costPeriod === "year" ? Math.round(cents / 12) : 0;
}

/** Spend per month: recurring costs every month the asset was active, one-time costs in the purchase month. */
export function inventorySpendByMonth(assets: Array<{ costCents?: number | null; costPeriod?: string | null; purchasedOn?: Date | null; createdAt: Date; status: string; updatedAt: Date; projectId?: string | null }>, now = new Date(), months = 12) {
  const keys: string[] = [];
  for (let back = months - 1; back >= 0; back -= 1) { const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1)); keys.push(date.toISOString().slice(0, 7)); }
  const rows = keys.map((month) => ({ month, totalCents: 0, byProject: {} as Record<string, number> }));
  for (const asset of assets) {
    const start = (asset.purchasedOn || asset.createdAt).toISOString().slice(0, 7);
    const end = asset.status === "retired" ? asset.updatedAt.toISOString().slice(0, 7) : "9999-12";
    const project = asset.projectId || "studio";
    for (const row of rows) {
      const cents = asset.costPeriod === "once" || !asset.costPeriod ? (row.month === start ? Number(asset.costCents || 0) : 0) : (row.month >= start && row.month <= end ? monthlyCents(asset) : 0);
      if (!cents) continue;
      row.totalCents += cents;
      row.byProject[project] = (row.byProject[project] || 0) + cents;
    }
  }
  return rows;
}

export function registerInventoryAssetExtras(deps: { app: any; prisma: any; admin: (request: any, reply: any) => Promise<any>; getCurrentUser: (request: any) => Promise<any>; runtimeRoot: string }) {
  const { app, prisma, admin, getCurrentUser } = deps;
  const photoDirectory = path.join(deps.runtimeRoot, "inventory-photos");

  app.put("/api/admin/inventory/assets/:id/photo", { bodyLimit: 4_500_000 }, async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    const { id } = idParam.parse(request.params);
    const body = z.object({ dataUrl: z.string().max(4_400_000).nullable(), expectedRevision: z.number().int().positive() }).parse(request.body || {});
    const asset = await prisma.studioInventoryAsset.findUnique({ where: { id }, select: { revision: true, photoExt: true } });
    if (!asset) return reply.code(404).send({ ok: false, code: "ASSET_NOT_FOUND" });
    if (asset.revision !== body.expectedRevision) return reply.code(409).send({ ok: false, code: "INVENTORY_REVISION_CONFLICT" });
    let photoExt: string | null = null;
    await fs.mkdir(photoDirectory, { recursive: true });
    for (const extension of Object.values(PHOTO_TYPES)) await fs.rm(path.join(photoDirectory, `${id}.${extension}`), { force: true });
    if (body.dataUrl) {
      const match = /^data:(image\/(?:webp|png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(body.dataUrl);
      if (!match) return reply.code(400).send({ ok: false, code: "INVALID_PHOTO", error: "Use a PNG, JPEG or WebP image." });
      const bytes = Buffer.from(match[2], "base64");
      const sniffed = bytes[0] === 0x89 && bytes.toString("ascii", 1, 4) === "PNG" ? "image/png" : bytes[0] === 0xff && bytes[1] === 0xd8 ? "image/jpeg" : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP" ? "image/webp" : "";
      if (sniffed !== match[1] || bytes.length < 64) return reply.code(400).send({ ok: false, code: "INVALID_PHOTO", error: "The photo's bytes don't match its type." });
      photoExt = PHOTO_TYPES[sniffed];
      await fs.writeFile(path.join(photoDirectory, `${id}.${photoExt}`), bytes);
    }
    const changed = await prisma.studioInventoryAsset.updateMany({ where: { id, revision: body.expectedRevision }, data: { photoExt, revision: { increment: 1 } } });
    if (!changed.count) return reply.code(409).send({ ok: false, code: "INVENTORY_REVISION_CONFLICT" });
    return { ok: true, photoExt, revision: body.expectedRevision + 1 };
  });

  app.get("/api/inventory/assets/:id/photo", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false });
    const { id } = idParam.parse(request.params);
    const asset = await prisma.studioInventoryAsset.findUnique({ where: { id }, select: { photoExt: true } });
    if (!asset?.photoExt) return reply.code(404).send({ ok: false });
    const holds = await prisma.studioInventoryAllocation.count({ where: { assetId: id, userId: user.id, status: "active" } });
    if (!holds && !(await admin(request, reply))) return;
    const bytes = await fs.readFile(path.join(photoDirectory, `${id}.${asset.photoExt}`)).catch(() => null);
    if (!bytes) return reply.code(404).send({ ok: false });
    const mime = Object.entries(PHOTO_TYPES).find(([, extension]) => extension === asset.photoExt)?.[0] || "application/octet-stream";
    reply.header("Content-Type", mime).header("Cache-Control", "private, max-age=300").header("X-Content-Type-Options", "nosniff");
    return reply.send(bytes);
  });

  app.get("/api/admin/inventory/spend", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    reply.header("Cache-Control", "no-store");
    const assets = await prisma.studioInventoryAsset.findMany({ where: { costCents: { not: null } }, select: { id: true, title: true, costCents: true, costPeriod: true, purchasedOn: true, createdAt: true, status: true, updatedAt: true, projectId: true }, take: 5000 });
    const months = inventorySpendByMonth(assets);
    const projectIds = [...new Set(assets.map((asset: any) => asset.projectId).filter(Boolean))];
    const projects = projectIds.length ? await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } }) : [];
    const active = assets.filter((asset: any) => asset.status === "active");
    const recurring = active.reduce((sum: number, asset: any) => sum + monthlyCents(asset), 0);
    const byProject = new Map<string, number>();
    for (const asset of active) byProject.set(asset.projectId || "studio", (byProject.get(asset.projectId || "studio") || 0) + monthlyCents(asset));
    return { ok: true, months, monthlyRecurringCents: recurring, projects: [...byProject.entries()].map(([id, cents]) => ({ id, name: id === "studio" ? "Studio-wide" : projects.find((project: any) => project.id === id)?.name || "Project", monthlyCents: cents })).sort((a, b) => b.monthlyCents - a.monthlyCents) };
  });

  // Seats and gear to take back: the holder has left, or a checkout is overdue.
  app.get("/api/admin/inventory/reclaim", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    reply.header("Cache-Control", "no-store");
    const now = new Date();
    const rows = await prisma.studioInventoryAllocation.findMany({
      where: { status: "active", OR: [
        { userId: { in: (await prisma.user.findMany({ where: { OR: [{ archived: true }, { accountState: { in: inactiveStates } }, { accessExpiresAt: { lte: now } }] }, select: { id: true }, take: 2000 })).map((user: any) => user.id) } },
        { dueAt: { lte: now }, asset: { kind: { in: ["physical", "equipment"] } } },
      ] },
      select: { id: true, assetId: true, userId: true, quantity: true, dueAt: true, asset: { select: { title: true, kind: true } } },
      orderBy: { assignedAt: "asc" }, take: 200,
    });
    const people = rows.length ? await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.userId))] } }, select: { id: true, displayName: true, preferredName: true, username: true, archived: true, accountState: true, accessExpiresAt: true } }) : [];
    const byId = new Map(people.map((person: any) => [person.id, person]));
    return { ok: true, items: rows.map((row: any) => {
      const person: any = byId.get(row.userId);
      const left = !person || person.archived || inactiveStates.includes(person.accountState) || (person.accessExpiresAt && new Date(person.accessExpiresAt) <= now);
      return { allocationId: row.id, assetId: row.assetId, assetTitle: row.asset?.title || "Asset", kind: row.asset?.kind, quantity: row.quantity, userId: row.userId, userName: person ? person.preferredName || person.displayName || person.username : "Former member", reason: left ? "left" : "overdue", dueAt: row.dueAt };
    }) };
  });

  app.get("/api/admin/inventory/low-stock", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    reply.header("Cache-Control", "no-store");
    const rows = await prisma.$queryRaw`SELECT "id", "title", "stockOnHand", "lowStockAt" FROM "StudioInventoryAsset" WHERE "status" = 'active' AND "stockOnHand" IS NOT NULL AND "lowStockAt" IS NOT NULL AND "stockOnHand" <= "lowStockAt" ORDER BY "stockOnHand" ASC LIMIT 100`;
    return { ok: true, items: rows };
  });
}
