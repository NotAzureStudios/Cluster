import { decidePendingAvatarAudit } from "./avatar-approval.js";
import { createReadStream, existsSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { buildCursorPage, cursorWhere, decodeCursor } from "../../core/cursor-pagination.js";
import type { ActivityRecordInput } from "../activity/activity-service.js";

type UserAvatarRouteDependencies = {
  app: FastifyInstance;
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any | null>;
  getWorkspaceRole: (userId: string) => Promise<string | null | undefined>;
  writeUpload: (...args: any[]) => Promise<any>;
  logActivity: (input: ActivityRecordInput) => Promise<unknown>;
  resolveAvatarStoredFile: (...args: any[]) => any;
  serializeUserLite: (user: any) => any;
  normalizePersonalAccent: (value: unknown) => string | null;
};

const LOCKED = { ok: false, code: "PROFILE_PICTURES_LOCKED", error: "An admin manages your picture and banner." };
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/pjpeg", "image/webp", "image/gif"] as const;
const parsePreferences = (user: { preferences?: string | null }): Record<string, unknown> => { try { return JSON.parse(user.preferences || "{}"); } catch { return {}; } };
const picturesLocked = (user: { preferences?: string | null }) => parsePreferences(user).profilePicturesLocked === true;

export function registerUserAvatarRoutes(deps: UserAvatarRouteDependencies) {
  const { app, prisma, getCurrentUser, getWorkspaceRole, writeUpload, logActivity, resolveAvatarStoredFile, serializeUserLite, normalizePersonalAccent } = deps;
app.post("/api/me/avatar", async (request, reply) => {
  const user = await getCurrentUser(request);
  if (!user) return reply.code(401).send({ error: "Authentication required" });
  if (picturesLocked(user)) return reply.code(403).send(LOCKED);
  const body = z
    .object({
      originalName: z.string().min(1).max(160),
      mimeType: z.enum(["image/png", "image/jpeg", "image/jpg", "image/pjpeg", "image/webp", "image/gif"]),
      sizeBytes: z
        .number()
        .int()
        .positive()
        .max(5 * 1024 * 1024),
      dataUrl: z.string().min(1),
    })
    .parse(request.body);
  const stored = await writeUpload(user.id, "avatar", body.originalName, body.dataUrl, body.mimeType);
  const avatarUrl = `/api/users/${user.id}/avatar/${encodeURIComponent(stored.storedName)}`;
  const previousUrl = user.avatarUrl || null;
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { avatarUrl },
  });
  const audit = await prisma.avatarAudit.create({
    data: {
      userId: user.id,
      actorUserId: user.id,
      previousUrl,
      newUrl: avatarUrl,
      originalName: body.originalName,
      mimeType: stored.detectedMime,
      sizeBytes: stored.actualSize,
      status: "pending",
    },
  });
  await logActivity({
    userId: user.id,
    type: "uploaded",
    entityType: "user-avatar",
    entityId: audit.id,
    title: "Profile icon uploaded",
    message: updated.displayName || updated.username,
    metadata: { auditId: audit.id, status: "pending" },
  });
  return { user: serializeUserLite(updated), audit };
});
// Profile banner: a wide header image stored beside the avatar.
app.post("/api/me/banner", async (request, reply) => {
  const user = await getCurrentUser(request);
  if (!user) return reply.code(401).send({ error: "Authentication required" });
  if (picturesLocked(user)) return reply.code(403).send(LOCKED);
  const body = z.object({
    originalName: z.string().min(1).max(160),
    mimeType: z.enum(["image/png", "image/jpeg", "image/jpg", "image/pjpeg", "image/webp", "image/gif"]),
    sizeBytes: z.number().int().positive().max(8 * 1024 * 1024),
    dataUrl: z.string().min(1),
  }).parse(request.body);
  const stored = await writeUpload(user.id, "avatar", body.originalName, body.dataUrl, body.mimeType);
  const preferences = (() => { try { return JSON.parse(user.preferences || "{}"); } catch { return {}; } })();
  const updated = await prisma.user.update({ where: { id: user.id }, data: { preferences: JSON.stringify({ ...preferences, profileBanner: `/api/users/${user.id}/avatar/${encodeURIComponent(stored.storedName)}` }), profileRevision: { increment: 1 } } });
  return { user: serializeUserLite(updated) };
});
app.delete("/api/me/banner", async (request, reply) => {
  const user = await getCurrentUser(request);
  if (!user) return reply.code(401).send({ error: "Authentication required" });
  if (picturesLocked(user)) return reply.code(403).send(LOCKED);
  const { profileBanner: _banner, ...preferences } = (() => { try { return JSON.parse(user.preferences || "{}"); } catch { return {}; } })();
  const updated = await prisma.user.update({ where: { id: user.id }, data: { preferences: JSON.stringify(preferences), profileRevision: { increment: 1 } } });
  return { user: serializeUserLite(updated) };
});
app.get("/api/users/:userId/avatar/:fileName", async (request, reply) => {
  const params = z.object({ userId: z.string(), fileName: z.string() }).parse(request.params);
  const safeName = path.basename(params.fileName);
  const fullPath = await resolveAvatarStoredFile(params.userId, safeName);
  if (!existsSync(fullPath)) return reply.code(404).send({ error: "Avatar not found" });
  const ext = path.extname(safeName).toLowerCase();
  const mimeType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/jpeg";
  reply.header("Content-Type", mimeType);
  reply.header("Cache-Control", "private, no-cache");
  reply.header("X-Content-Type-Options", "nosniff");
  return reply.send(createReadStream(fullPath));
});
/** An admin, and the person they're changing. Only an owner changes an owner. */
async function adminAndTarget(request: FastifyRequest, reply: FastifyReply) {
  const actor = await getCurrentUser(request);
  if (!actor) { reply.code(401).send({ error: "Authentication required" }); return null; }
  const role = String(await getWorkspaceRole(actor.id) || "");
  if (!["owner", "admin"].includes(role)) { reply.code(403).send({ error: "Admin access required" }); return null; }
  const { userId } = z.object({ userId: z.string().min(1) }).parse(request.params);
  const target = await prisma.user.findUnique({ where: { id: userId } });
  const targetRole = target ? await getWorkspaceRole(userId) : null;
  if (!target || !targetRole) { reply.code(404).send({ error: "User not found" }); return null; }
  if (targetRole === "owner" && role !== "owner") { reply.code(403).send({ error: "Only an owner can change an owner's profile." }); return null; }
  return { actor, target };
}
/** Preferences are one value, so a change is written only over what was read. */
async function changePreferences(userId: string, change: Record<string, unknown>, data: Record<string, unknown> = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const fresh = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const saved = await prisma.user.updateMany({ where: { id: userId, preferences: fresh.preferences }, data: { ...data, preferences: JSON.stringify({ ...parsePreferences(fresh), ...change }) } });
    if (saved.count) return prisma.user.findUniqueOrThrow({ where: { id: userId } });
  }
  throw new Error("This profile changed at the same time. Try again.");
}
const noteChange = (actor: any, target: any, title: string) => logActivity({ userId: actor.id, type: "updated", entityType: "user", entityId: target.id, title, message: target.displayName || target.username, metadata: { targetUserId: target.id } });
app.post("/api/admin/users/:userId/banner", async (request, reply) => {
  const people = await adminAndTarget(request, reply);
  if (!people) return;
  const body = z.object({ originalName: z.string().min(1).max(160), mimeType: z.enum(IMAGE_TYPES), sizeBytes: z.number().int().positive().max(8 * 1024 * 1024), dataUrl: z.string().min(1) }).parse(request.body);
  const stored = await writeUpload(people.target.id, "avatar", body.originalName, body.dataUrl, body.mimeType);
  const updated = await changePreferences(people.target.id, { profileBanner: `/api/users/${people.target.id}/avatar/${encodeURIComponent(stored.storedName)}` });
  await noteChange(people.actor, updated, "Profile banner changed");
  return { user: serializeUserLite(updated) };
});
app.delete("/api/admin/users/:userId/banner", async (request, reply) => {
  const people = await adminAndTarget(request, reply);
  if (!people) return;
  const updated = await changePreferences(people.target.id, { profileBanner: undefined });
  await noteChange(people.actor, updated, "Profile banner removed");
  return { user: serializeUserLite(updated) };
});
app.delete("/api/admin/users/:userId/avatar", async (request, reply) => {
  const people = await adminAndTarget(request, reply);
  if (!people) return;
  const updated = await prisma.user.update({ where: { id: people.target.id }, data: { avatarUrl: null } });
  await noteChange(people.actor, updated, "Profile picture removed");
  return { user: serializeUserLite(updated) };
});
// What the person's profile shows, and whether they can change their own pictures.
app.patch("/api/admin/users/:userId/profile-card", async (request, reply) => {
  const people = await adminAndTarget(request, reply);
  if (!people) return;
  const body = z.object({ bio: z.string().trim().max(600), accent: z.string().max(20), picturesLocked: z.boolean() }).partial().strict().parse(request.body || {});
  const updated = await changePreferences(people.target.id, {
    ...(body.bio !== undefined ? { profileBio: body.bio } : {}), ...(body.picturesLocked !== undefined ? { profilePicturesLocked: body.picturesLocked } : {}),
  }, body.accent !== undefined ? { personalAccentColor: normalizePersonalAccent(body.accent) } : {});
  await noteChange(people.actor, updated, "Profile updated");
  return { user: serializeUserLite(updated) };
});
app.post("/api/admin/users/:userId/avatar", async (request, reply) => {
  const people = await adminAndTarget(request, reply);
  if (!people) return;
  const { actor, target } = people;
  const body = z
    .object({
      originalName: z.string().min(1).max(160),
      mimeType: z.enum(["image/png", "image/jpeg", "image/jpg", "image/pjpeg", "image/webp", "image/gif"]),
      sizeBytes: z
        .number()
        .int()
        .positive()
        .max(5 * 1024 * 1024),
      dataUrl: z.string().min(1),
    })
    .parse(request.body);
  const stored = await writeUpload(target.id, "avatar", body.originalName, body.dataUrl, body.mimeType);
  const avatarUrl = `/api/users/${target.id}/avatar/${encodeURIComponent(stored.storedName)}`;
  const updated = await prisma.user.update({
    where: { id: target.id },
    data: { avatarUrl },
  });
  const audit = await prisma.avatarAudit.create({
    data: {
      userId: target.id,
      actorUserId: actor.id,
      previousUrl: target.avatarUrl || null,
      newUrl: avatarUrl,
      originalName: body.originalName,
      mimeType: stored.detectedMime,
      sizeBytes: stored.actualSize,
      status: "approved",
      reviewedById: actor.id,
      reviewedAt: new Date(),
      reviewNote: "Uploaded by administrator",
    },
  });
  await logActivity({
    userId: actor.id,
    type: "updated",
    entityType: "user-avatar",
    entityId: audit.id,
    title: "Profile icon updated",
    message: updated.displayName || updated.username,
    metadata: {
      auditId: audit.id,
      status: "approved",
      targetUserId: target.id,
    },
  });
  return { user: serializeUserLite(updated), audit };
});
app.get("/api/admin/avatar-audits", async (request, reply) => {
  const actor = await getCurrentUser(request);
  if (!actor) return reply.code(401).send({ error: "Authentication required" });
  const role = await getWorkspaceRole(actor.id);
  if (!["owner", "admin"].includes(String(role || ""))) return reply.code(403).send({ error: "Admin access required" });
  const query = z.object({
    status: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(250).optional().default(100),
    cursor: z.string().max(500).optional(),
  }).parse(request.query || {});
  const rows = await prisma.avatarAudit.findMany({
    where: {
      status: query.status && query.status !== "all" ? query.status : undefined,
      ...(cursorWhere(decodeCursor(query.cursor), "createdAt", "desc") || {}),
    },
    include: { user: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: query.limit + 1,
  });
  const page = buildCursorPage(rows, query.limit, "createdAt");
  const items = page.items.map((row: any) => ({ ...row, user: serializeUserLite(row.user) }));
  if (!query.cursor) { if (page.nextCursor) reply.header("X-Next-Cursor", page.nextCursor); return items; }
  return { items, nextCursor: page.nextCursor, hasMore: page.hasMore };
});
app.patch("/api/admin/avatar-audits/:auditId", async (request, reply) => {
  const actor = await getCurrentUser(request);
  if (!actor) return reply.code(401).send({ error: "Authentication required" });
  const role = await getWorkspaceRole(actor.id);
  if (!["owner", "admin"].includes(String(role || ""))) return reply.code(403).send({ error: "Admin access required" });
  const params = z.object({ auditId: z.string() }).parse(request.params);
  const body = z
    .object({
      status: z.enum(["approved", "rejected"]),
      reviewNote: z.string().max(500).optional().nullable(),
    })
    .parse(request.body);
  const audit = await prisma.avatarAudit.findUniqueOrThrow({
    where: { id: params.auditId },
    include: { user: true },
  });
  const updated = await decidePendingAvatarAudit(prisma, audit, actor.id, body.status, body.reviewNote || null);
  if (!updated) return reply.code(409).send({ ok: false, code: "APPROVAL_ALREADY_REVIEWED", error: "This avatar request has already been reviewed." });
  await logActivity({
    userId: actor.id,
    type: "updated",
    entityType: "user-avatar",
    entityId: audit.id,
    title: `Profile icon ${body.status}`,
    message: audit.user.displayName || audit.user.username,
    metadata: { auditId: audit.id, status: body.status },
  });
  return { ...updated, user: serializeUserLite(updated.user) };
});
}
