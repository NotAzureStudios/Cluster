import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ATTENTION_DAY_MS, attentionBySection, attentionItems, EXPIRY_WINDOW_DAYS, RENEWAL_WINDOW_DAYS } from "./inventory-attention.js";

// Inventory asset extras: photos, spend by project and month, seats to
// reclaim, and low stock. Admin-only except a holder viewing their item's photo.
const PHOTO_TYPES: Record<string, string> = { "image/webp": "webp", "image/png": "png", "image/jpeg": "jpg" };
const inactiveStates = ["DISABLED", "SUSPENDED", "LOCKED", "PRIVACY_ERASED"];
const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const DAY_MS = 86_400_000;
export const IDLE_SEAT_SETTING = "_internal.inventory.idleSeatDays";
export const IDLE_SEAT_GRACE_DAYS = 7;
export const SEAT_KINDS = ["digital", "license"];

/** Days without use before a seat holder is asked; 0 turns the check off. Default 30. */
export async function idleSeatDays(prisma: any) {
  const row = await prisma.appSetting.findUnique({ where: { key: IDLE_SEAT_SETTING } });
  const days = row ? Number(row.value) : 30;
  return Number.isInteger(days) && days >= 0 && days <= 365 ? days : 30;
}

const isOneTime = (asset: { costPeriod?: string | null }) => !asset.costPeriod || asset.costPeriod === "once";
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
      const cents = isOneTime(asset) ? (row.month === start ? Number(asset.costCents || 0) : 0) : (row.month >= start && row.month <= end ? monthlyCents(asset) : 0);
      if (!cents) continue;
      row.totalCents += cents;
      row.byProject[project] = (row.byProject[project] || 0) + cents;
    }
  }
  return rows;
}

// Seats nobody has confirmed using within the studio's idle window: ask the
// holder once. If they don't answer within the grace period the seat shows
// under Take back as unused. Confirming resets the clock.
export async function runIdleSeatTick(prisma: any, now = new Date(), onCommitted?: (ids: string[]) => void, limit = 250) {
  const days = await idleSeatDays(prisma);
  if (!days) return 0;
  const cutoff = new Date(now.getTime() - days * DAY_MS);
  const rows = await prisma.studioInventoryAllocation.findMany({
    where: { status: "active", idleNoticeAt: null, asset: { status: "active", kind: { in: SEAT_KINDS } },
      OR: [{ lastUsedAt: { lte: cutoff } }, { lastUsedAt: null, assignedAt: { lte: cutoff } }] },
    select: { id: true, userId: true, asset: { select: { title: true } } }, orderBy: { id: "asc" }, take: limit,
  });
  let asked = 0;
  for (const row of rows) {
    const done = await prisma.$transaction(async (tx: any) => {
      const claimed = await tx.studioInventoryAllocation.updateMany({ where: { id: row.id, status: "active", idleNoticeAt: null }, data: { idleNoticeAt: now } });
      if (!claimed.count) return false;
      await tx.notificationInboxItem.create({ data: {
        userId: row.userId, category: "system", priority: "normal", title: `Still using ${row.asset?.title || "this seat"}?`,
        message: `Not used in ${days} days. Confirm within ${IDLE_SEAT_GRACE_DAYS} days to keep it.`,
        entityType: "inventory_seat", entityId: row.id, tool: "inventory", signal: "inventory_seat_idle", requiresAction: true, groupKey: `seat-idle:${row.id}`,
      } });
      return true;
    });
    if (done) { asked++; onCommitted?.([row.userId]); }
  }
  return asked;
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
    const [priced, domains, unpricedKinds, unpricedDomains] = await Promise.all([
      prisma.studioInventoryAsset.findMany({ where: { costCents: { not: null } }, select: { costCents: true, costPeriod: true, purchasedOn: true, createdAt: true, status: true, updatedAt: true, projectId: true }, take: 5000 }),
      prisma.studioManagedDomain.findMany({ where: { yearlyCostCents: { not: null } }, select: { yearlyCostCents: true, createdAt: true, updatedAt: true }, take: 1000 }),
      prisma.studioInventoryAsset.groupBy({ by: ["kind"], where: { status: "active", costCents: null }, _count: { _all: true } }),
      prisma.studioManagedDomain.count({ where: { yearlyCostCents: null } }),
    ]);
    // A domain is one more yearly bill.
    const assets = [...priced, ...domains.map((domain: any) => ({ costCents: domain.yearlyCostCents, costPeriod: "year", createdAt: domain.createdAt, updatedAt: domain.updatedAt, status: "active", projectId: null }))];
    const months = inventorySpendByMonth(assets);
    const projectIds = [...new Set(assets.map((asset: any) => asset.projectId).filter(Boolean))];
    const projects = projectIds.length ? await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } }) : [];
    const active = assets.filter((asset: any) => asset.status === "active");
    const recurring = active.reduce((sum: number, asset: any) => sum + monthlyCents(asset), 0);
    const byProject = new Map<string, number>();
    for (const asset of active) byProject.set(asset.projectId || "studio", (byProject.get(asset.projectId || "studio") || 0) + monthlyCents(asset));
    const unpriced = (kinds: string[]) => unpricedKinds.reduce((sum: number, row: any) => sum + (kinds.includes(row.kind) ? row._count._all : 0), 0);
    return { ok: true, months, monthlyRecurringCents: recurring,
      ownedCents: active.reduce((sum: number, asset: any) => sum + (isOneTime(asset) ? Number(asset.costCents) : 0), 0),
      unpriced: { equipment: unpriced(["physical", "equipment"]), licenses: unpriced(SEAT_KINDS), domains: unpricedDomains },
      projects: [...byProject.entries()].map(([id, cents]) => ({ id, name: id === "studio" ? "Studio-wide" : projects.find((project: any) => project.id === id)?.name || "Project", monthlyCents: cents })).sort((a, b) => b.monthlyCents - a.monthlyCents) };
  });

  // Seats and gear to take back: the holder has left, or a checkout is overdue.
  app.get("/api/admin/inventory/reclaim", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    reply.header("Cache-Control", "no-store");
    return { ok: true, items: await reclaimRows(prisma) };
  });

  // What needs someone to act, and how much is in each section: one answer for
  // the overview, the sidebar and every section.
  app.get("/api/admin/inventory/attention", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    reply.header("Cache-Control", "no-store");
    const now = new Date();
    const renewalHorizon = new Date(now.getTime() + RENEWAL_WINDOW_DAYS * ATTENTION_DAY_MS);
    const expiryHorizon = new Date(now.getTime() + EXPIRY_WINDOW_DAYS * ATTENTION_DAY_MS);
    const [renewals, domains, reclaim, seatRows, keyRows, secrets, lowStock, access, rotations, kinds, pools, secretCount, domainCount] = await Promise.all([
      prisma.studioInventoryAsset.findMany({ where: { status: "active", renewsOn: { not: null, lte: renewalHorizon } }, select: { id: true, title: true, kind: true, renewsOn: true }, take: 200 }),
      prisma.studioManagedDomain.findMany({ where: { expiresOn: { not: null, lte: renewalHorizon } }, select: { id: true, domain: true, expiresOn: true }, take: 200 }),
      reclaimRows(prisma, now),
      prisma.studioInventoryAllocation.findMany({ where: { status: "active", expiresAt: { not: null, lte: expiryHorizon }, asset: { kind: { in: ["digital", "license"] } } }, select: { assetId: true, userId: true, expiresAt: true, asset: { select: { title: true } } }, take: 200 }),
      prisma.studioInventoryKey.findMany({ where: { status: "assigned", expiresAt: { not: null, lte: expiryHorizon } }, select: { poolId: true, expiresAt: true, pool: { select: { title: true } } }, take: 500 }),
      prisma.studioVaultSecret.findMany({ where: { inventoryKey: { is: null }, revokedAt: null, expiresAt: { not: null, lte: expiryHorizon } }, select: { id: true, name: true, expiresAt: true }, take: 200 }),
      prisma.$queryRaw`SELECT "id", "title", "stockOnHand" FROM "StudioInventoryAsset" WHERE "status" = 'active' AND "stockOnHand" IS NOT NULL AND "lowStockAt" IS NOT NULL AND "stockOnHand" <= "lowStockAt" LIMIT 100`,
      prisma.studioInventoryAccessRequest.count({ where: { status: "pending" } }),
      prisma.studioVaultRotationReview.count({ where: { status: "pending", expiresAt: { gt: now } } }),
      prisma.studioInventoryAsset.groupBy({ by: ["kind"], where: { status: "active" }, _count: { _all: true } }),
      prisma.studioInventoryKeyPool.count({ where: { status: "active" } }),
      prisma.studioVaultSecret.count({ where: { inventoryKey: { is: null }, revokedAt: null } }),
      prisma.studioManagedDomain.count(),
    ]);
    const names = new Map((seatRows.length ? await prisma.user.findMany({ where: { id: { in: [...new Set(seatRows.map((row: any) => row.userId))] as string[] } }, select: { id: true, displayName: true, preferredName: true, username: true } }) : [])
      .map((user: any) => [user.id, user.preferredName || user.displayName || user.username]));
    const items = attentionItems({
      renewals, domains, reclaim,
      seats: seatRows.filter((row: any) => !reclaim.some((entry: any) => entry.assetId === row.assetId && entry.userId === row.userId)).map((row: any) => ({ assetId: row.assetId, assetTitle: row.asset?.title || "License", userName: names.get(row.userId) || "Someone", expiresAt: row.expiresAt })),
      keys: keyRows.map((row: any) => ({ poolId: row.poolId, poolTitle: row.pool?.title || "Key pool", expiresAt: row.expiresAt })),
      secrets, lowStock: (lowStock as any[]).map((row) => ({ id: row.id, title: row.title, stockOnHand: Number(row.stockOnHand) })),
      approvals: { access, rotations },
    }, now);
    const byKind = Object.fromEntries(kinds.map((row: any) => [row.kind, row._count._all]));
    return {
      ok: true, asOf: now.toISOString(), items,
      attention: { ...attentionBySection(items), approvals: access + rotations },
      totals: { equipment: (byKind.physical || 0) + (byKind.equipment || 0), licenses: (byKind.license || 0) + (byKind.digital || 0), keys: pools, secrets: secretCount, domains: domainCount, approvals: access + rotations },
    };
  });

  app.get("/api/admin/inventory/settings", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    return { ok: true, idleSeatDays: await idleSeatDays(prisma) };
  });
  app.put("/api/admin/inventory/settings", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    const body = z.object({ idleSeatDays: z.number().int().min(0).max(365) }).parse(request.body || {});
    await prisma.appSetting.upsert({ where: { key: IDLE_SEAT_SETTING }, create: { key: IDLE_SEAT_SETTING, value: String(body.idleSeatDays) }, update: { value: String(body.idleSeatDays) } });
    return { ok: true, idleSeatDays: body.idleSeatDays };
  });

  // The holder confirms they still use a seat. Clears any pending "still using?" ask.
  app.post("/api/me/inventory/allocations/:id/in-use", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user?.id) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED" });
    const { id } = idParam.parse(request.params);
    const changed = await prisma.studioInventoryAllocation.updateMany({ where: { id, userId: user.id, status: "active" }, data: { lastUsedAt: new Date(), idleNoticeAt: null } });
    if (!changed.count) return reply.code(404).send({ ok: false, code: "ALLOCATION_NOT_FOUND" });
    await prisma.notificationInboxItem.updateMany({ where: { userId: user.id, signal: "inventory_seat_idle", entityId: id, acknowledgedAt: null }, data: { acknowledgedAt: new Date(), readAt: new Date() } });
    return { ok: true };
  });

  app.get("/api/admin/inventory/low-stock", async (request: any, reply: any) => {
    if (!(await admin(request, reply))) return;
    reply.header("Cache-Control", "no-store");
    const rows = await prisma.$queryRaw`SELECT "id", "title", "stockOnHand", "lowStockAt" FROM "StudioInventoryAsset" WHERE "status" = 'active' AND "stockOnHand" IS NOT NULL AND "lowStockAt" IS NOT NULL AND "stockOnHand" <= "lowStockAt" ORDER BY "stockOnHand" ASC LIMIT 100`;
    return { ok: true, items: rows };
  });
}

/** Seats and gear to take back: the holder has left, a checkout is overdue, or a seat sits unused. */
export async function reclaimRows(prisma: any, now = new Date()) {
  const rows = await prisma.studioInventoryAllocation.findMany({
    where: { status: "active", OR: [
      { userId: { in: (await prisma.user.findMany({ where: { OR: [{ archived: true }, { accountState: { in: inactiveStates } }, { accessExpiresAt: { lte: now } }] }, select: { id: true }, take: 2000 })).map((user: any) => user.id) } },
      { dueAt: { lte: now }, asset: { kind: { in: ["physical", "equipment"] } } },
      // Unused: the holder was asked and didn't confirm within the grace period.
      { idleNoticeAt: { lte: new Date(now.getTime() - IDLE_SEAT_GRACE_DAYS * DAY_MS) }, asset: { kind: { in: SEAT_KINDS } } },
    ] },
    select: { id: true, assetId: true, userId: true, quantity: true, dueAt: true, assignedAt: true, lastUsedAt: true, idleNoticeAt: true, asset: { select: { title: true, kind: true } } },
    orderBy: { assignedAt: "asc" }, take: 200,
  });
  const people = rows.length ? await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.userId))] } }, select: { id: true, displayName: true, preferredName: true, username: true, archived: true, accountState: true, accessExpiresAt: true } }) : [];
  const byId = new Map(people.map((person: any) => [person.id, person]));
  return rows.map((row: any) => {
    const person: any = byId.get(row.userId);
    const left = !person || person.archived || inactiveStates.includes(person.accountState) || (person.accessExpiresAt && new Date(person.accessExpiresAt) <= now);
    const overdue = row.dueAt && new Date(row.dueAt) <= now;
    return { allocationId: row.id, assetId: row.assetId, assetTitle: row.asset?.title || "Asset", kind: row.asset?.kind, quantity: row.quantity, userId: row.userId, userName: person ? person.preferredName || person.displayName || person.username : "Former member", reason: (left ? "left" : overdue ? "overdue" : "unused") as "left" | "overdue" | "unused", dueAt: row.dueAt, lastUsedAt: row.lastUsedAt };
  });
}
