import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { hashCredential, verifyCredential } from "../../core/credential-security.js";
import { libraryFolderRelativePath, type ClusterDataLayout } from "../../core/data-layout.js";
import { libraryDisplayTitle, libraryFileExtension } from "../../core/library.js";
import { describeMailConfiguration, sendStudioMail } from "../../core/mail-transport.js";
import { currentUploadMalwareScanner, inspectUploadSecurity } from "../../core/upload-security.js";
import { isExecutablePayload, resolvedUploadMime, safeFileName } from "../../core/uploads.js";
import { studioLogoUrl } from "../../core/studio-branding.js";
import type { NoteLiveService } from "../library/note-live-routes.js";
import type { GridLiveService } from "../library/grid-live-routes.js";
import { noteEditInput } from "../library/note-live-routes.js";
import { whiteboardPreview } from "../library/library-object-preview.js";
import { sendStoredResource } from "../media/resource-delivery.js";
import { deckMediaRefs, parseDeckDocument } from "@cluster/shared";
import { hashToken, itemInShare, newCode, newToken, openToken, readShare, roleAtLeast, sameHash, sealToken, SHARE_ROLES, shareBase, shareProblem, SHARING_SETTING, sharingPolicy, visibleChildren, type ShareRole, type ShareView } from "./share-access.js";

type Deps = {
  app: any; prisma: any; authorization: any;
  getCurrentUser: (request: any) => Promise<any>;
  enforceCollaborationResourceAccess: (request: any, reply: any, tool: "library", resourceId: string, minimum: string, user?: any) => Promise<boolean>;
  readSettings: () => Promise<any>;
  logActivity: (input: any) => Promise<unknown>;
  jobQueue: any; collaborationRuntime: any; noteLive: NoteLiveService; gridLive: GridLiveService; dataLayout: ClusterDataLayout;
  libraryFiles: { resolveStoredLibraryFile: (item: any) => Promise<{ fullPath: string } | null>; clearLibraryContextCache: () => void; noteMediaRoot: () => Promise<string> };
  rateLimitKey: (reply: any, key: string, limit: number, windowMs: number) => Promise<boolean>;
};

const COOKIE = "cluster_share";
const VISIT_DAYS = 30;
const CHUNK_BYTES = 8 * 1024 * 1024;
const DAILY_UPLOAD_BYTES = 20 * 1024 ** 3;
const NOTE_MEDIA = /^(image\/(png|jpeg|gif|webp|avif|bmp)|video\/(mp4|webm|quicktime|x-m4v|ogg))$/;
const role = z.enum(SHARE_ROLES);
const emailInput = z.string().trim().toLowerCase().email().max(200);
const itemParams = z.object({ token: z.string().max(100), itemId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const parse = (value: unknown) => { try { return JSON.parse(String(value || "{}")) || {}; } catch { return {}; } };

export function registerShareRoutes(deps: Deps) {
  const { app, prisma, authorization, getCurrentUser, readSettings, logActivity, jobQueue, collaborationRuntime, noteLive, gridLive, libraryFiles, dataLayout, rateLimitKey } = deps;
  const staging = path.join(dataLayout.uploadsRoot, "Share uploads");
  const studioName = (settings: any) => String(settings.studioName || settings.workspaceName || "The studio");
  const nameOf = (user: any) => user?.preferredName || user?.displayName || user?.username || "Someone";

  // ---- In Cluster: setting up a share --------------------------------------

  /** The item, for someone who can edit it, when the studio allows sharing outside. */
  async function sharer(request: any, reply: any) {
    const { itemId } = z.object({ itemId: z.string().min(1).max(160) }).parse(request.params);
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (!(await deps.enforceCollaborationResourceAccess(request, reply, "library", itemId, "edit", user))) return null;
    const policy = await sharingPolicy(prisma);
    if (policy === "off") { reply.code(403).send({ ok: false, code: "SHARING_OFF", error: "Sharing outside the studio is turned off." }); return null; }
    if (policy === "admins" && !(await authorization.requireAdmin(request, reply))) return null;
    const item = await prisma.libraryItem.findUnique({ where: { id: itemId } });
    const problem = await shareProblem(prisma, item);
    if (problem) { reply.code(409).send({ ok: false, code: "NOT_SHAREABLE", error: problem }); return null; }
    return { user, item };
  }
  async function sharingView(request: any, item: any) {
    const [share, settings] = await Promise.all([prisma.resourceShare.findUnique({ where: { libraryItemId: item.id }, include: { guests: { orderBy: { createdAt: "asc" } } } }), readSettings()]);
    const base = { ok: true, item: { id: item.id, title: item.title, type: item.type }, mailReady: describeMailConfiguration(settings).configured };
    if (!share) return { ...base, share: null };
    return { ...base, share: {
      url: `${shareBase(settings, String(request.headers.origin || ""))}/s/${openToken(share.id, share.tokenSecret)}`,
      linkRole: share.linkRole, allowDownload: share.allowDownload, allowUpload: share.allowUpload, hasPassword: Boolean(share.passwordHash), expiresAt: share.expiresAt,
      openCount: share.openCount, lastOpenedAt: share.lastOpenedAt,
      guests: share.guests.map((guest: any) => ({ id: guest.id, email: guest.email, role: guest.role, lastSeenAt: guest.lastSeenAt })),
    } };
  }
  async function ensureShare(item: any, userId: string) {
    const existing = await prisma.resourceShare.findUnique({ where: { libraryItemId: item.id } });
    if (existing) return existing;
    const id = randomBytes(12).toString("hex"), token = newToken();
    const share = await prisma.resourceShare.create({ data: { id, libraryItemId: item.id, tokenHash: hashToken(token), tokenSecret: sealToken(id, token), createdById: userId } });
    await logActivity({ userId, projectId: item.projectId, type: "shared", entityType: "library", entityId: item.id, title: "Shared outside the studio", message: item.title }).catch(() => undefined);
    return share;
  }
  /** Open pages notice at once when what they were given changes. */
  const recheck = (shareId: string) => { for (const check of streams.get(shareId) || []) void check(); };

  app.get("/api/library/:itemId/sharing", async (request: any, reply: any) => {
    const found = await sharer(request, reply);
    if (!found) return;
    reply.header("Cache-Control", "no-store");
    return sharingView(request, found.item);
  });
  app.put("/api/library/:itemId/sharing", async (request: any, reply: any) => {
    const body = z.object({ linkRole: role.nullable().optional(), allowDownload: z.boolean().optional(), allowUpload: z.boolean().optional(), password: z.string().min(4).max(200).nullable().optional(), expiresAt: z.string().datetime().nullable().optional() }).strict().parse(request.body || {});
    const found = await sharer(request, reply);
    if (!found) return;
    if (body.expiresAt && new Date(body.expiresAt) <= new Date()) return reply.code(400).send({ ok: false, error: "Pick an end date that's still ahead." });
    if (body.allowUpload && found.item.type !== "folder") return reply.code(400).send({ ok: false, error: "Uploads go into folders." });
    const share = await ensureShare(found.item, found.user.id);
    const { password, expiresAt, ...rest } = body;
    await prisma.resourceShare.update({ where: { id: share.id }, data: { ...rest, ...(expiresAt !== undefined ? { expiresAt: expiresAt ? new Date(expiresAt) : null } : {}), ...(password !== undefined ? { passwordHash: password ? await hashCredential(password) : null } : {}) } });
    // A new password asks everyone who came in on the old one again.
    if (password) await prisma.resourceShareVisitor.updateMany({ where: { shareId: share.id }, data: { unlocked: false } });
    recheck(share.id);
    return sharingView(request, found.item);
  });
  app.post("/api/library/:itemId/sharing/people", async (request: any, reply: any) => {
    const body = z.object({ emails: z.array(emailInput).min(1).max(20), role }).strict().parse(request.body || {});
    const found = await sharer(request, reply);
    if (!found) return;
    const settings = await readSettings();
    if (!describeMailConfiguration(settings).configured) return reply.code(409).send({ ok: false, code: "MAIL_NOT_READY", error: "Set up mail in Admin first. People get in with a code sent to their email." });
    const share = await ensureShare(found.item, found.user.id);
    const url = `${shareBase(settings, String(request.headers.origin || ""))}/s/${openToken(share.id, share.tokenSecret)}`;
    for (const email of new Set(body.emails)) {
      const before = await prisma.resourceShareGuest.findUnique({ where: { shareId_email: { shareId: share.id, email } } });
      await prisma.resourceShareGuest.upsert({ where: { shareId_email: { shareId: share.id, email } }, create: { shareId: share.id, email, role: body.role }, update: { role: body.role } });
      if (!before) await jobQueue.enqueue({ type: "mail.send", queue: "default", maxAttempts: 5, priority: 20, costUnits: 1, payload: { to: email, reason: "share-invite",
        subject: `${nameOf(found.user)} shared “${found.item.title}” with you`.slice(0, 200),
        text: [`${nameOf(found.user)} at ${studioName(settings)} shared “${found.item.title}” with you.`, "", `Open it: ${url}`, "", `Enter this email address there and you'll get a code. No account needed.`].join("\n") } });
    }
    recheck(share.id);
    return sharingView(request, found.item);
  });
  app.patch("/api/library/:itemId/sharing/people/:guestId", async (request: any, reply: any) => {
    const body = z.object({ role }).strict().parse(request.body || {});
    const found = await sharer(request, reply);
    if (!found) return;
    await prisma.resourceShareGuest.updateMany({ where: { id: String(request.params.guestId), share: { libraryItemId: found.item.id } }, data: { role: body.role } });
    return sharingView(request, found.item);
  });
  app.delete("/api/library/:itemId/sharing/people/:guestId", async (request: any, reply: any) => {
    const found = await sharer(request, reply);
    if (!found) return;
    await prisma.resourceShareGuest.deleteMany({ where: { id: String(request.params.guestId), share: { libraryItemId: found.item.id } } });
    const share = await prisma.resourceShare.findUnique({ where: { libraryItemId: found.item.id }, select: { id: true } });
    if (share) recheck(share.id);
    return sharingView(request, found.item);
  });
  // A new link; the old one stops working for everyone.
  app.post("/api/library/:itemId/sharing/reset", async (request: any, reply: any) => {
    const found = await sharer(request, reply);
    if (!found) return;
    const share = await ensureShare(found.item, found.user.id), token = newToken();
    await prisma.resourceShare.update({ where: { id: share.id }, data: { tokenHash: hashToken(token), tokenSecret: sealToken(share.id, token) } });
    await prisma.resourceShareVisitor.deleteMany({ where: { shareId: share.id } });
    recheck(share.id);
    return sharingView(request, found.item);
  });
  app.delete("/api/library/:itemId/sharing", async (request: any, reply: any) => {
    const found = await sharer(request, reply);
    if (!found) return;
    const share = await prisma.resourceShare.findUnique({ where: { libraryItemId: found.item.id }, select: { id: true } });
    if (share) {
      await prisma.resourceShare.delete({ where: { id: share.id } });
      recheck(share.id);
      await logActivity({ userId: found.user.id, projectId: found.item.projectId, type: "updated", entityType: "library", entityId: found.item.id, title: "Stopped sharing outside the studio", message: found.item.title }).catch(() => undefined);
    }
    return sharingView(request, found.item);
  });

  // Admins: the studio's rule, and everything that's shared.
  app.get("/api/admin/sharing", async (request: any, reply: any) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    const rows = await prisma.resourceShare.findMany({ include: { item: { select: { id: true, title: true, type: true } }, _count: { select: { guests: true } } }, orderBy: { updatedAt: "desc" }, take: 500 });
    const people = await prisma.user.findMany({ where: { id: { in: rows.map((row: any) => row.createdById).filter(Boolean) } }, select: { id: true, displayName: true, preferredName: true, username: true } });
    reply.header("Cache-Control", "no-store");
    return { ok: true, policy: await sharingPolicy(prisma), shares: rows.map((row: any) => ({ id: row.id, item: row.item, linkRole: row.linkRole, people: row._count.guests, hasPassword: Boolean(row.passwordHash), allowUpload: row.allowUpload, expiresAt: row.expiresAt, lastOpenedAt: row.lastOpenedAt, openCount: row.openCount, by: nameOf(people.find((person: any) => person.id === row.createdById)) })) };
  });
  app.put("/api/admin/sharing", async (request: any, reply: any) => {
    const admin = await authorization.requireAdmin(request, reply);
    if (!admin) return;
    const { policy } = z.object({ policy: z.enum(["everyone", "admins", "off"]) }).strict().parse(request.body || {});
    await prisma.appSetting.upsert({ where: { key: SHARING_SETTING }, create: { key: SHARING_SETTING, value: JSON.stringify(policy) }, update: { value: JSON.stringify(policy) } });
    for (const shareId of streams.keys()) recheck(shareId);
    await logActivity({ userId: admin.id, type: "updated", entityType: "settings", entityId: "sharing", title: "Outside sharing updated" }).catch(() => undefined);
    return { ok: true, policy };
  });

  // ---- Outside: opening a share --------------------------------------------

  const gone = (reply: any) => reply.code(404).send({ ok: false, code: "SHARE_GONE", error: "This link doesn't work anymore. Ask whoever sent it for a new one." });
  const cookieName = (shareId: string) => `${COOKIE}_${shareId}`;
  const visitorCookie = (request: any, shareId: string) => request.cookies?.[cookieName(shareId)] as string | undefined;

  /** The share behind a link. Answers for itself (and returns null) when it can't be opened. */
  async function opened(request: any, reply: any, token: string): Promise<ShareView | null> {
    reply.header("Cache-Control", "private, no-store").header("X-Robots-Tag", "noindex, nofollow, noarchive").header("Referrer-Policy", "no-referrer");
    const state = await readState(request, token);
    if (state.kind === "gone") { gone(reply); return null; }
    if (state.kind === "locked") { reply.code(401).send({ ok: false, code: "SHARE_LOCKED", error: "Unlock this link first.", needs: state.needs }); return null; }
    return state.view;
  }
  async function readState(request: any, token: string) {
    const id = await prisma.resourceShare.findUnique({ where: { tokenHash: hashToken(String(token)) }, select: { id: true } });
    return id ? readShare(prisma, token, visitorCookie(request, id.id)) : { kind: "gone" as const };
  }
  /** Remember this browser for this share, or update what it has proved. */
  async function remember(request: any, reply: any, shareId: string, patch: { name?: string; unlocked?: boolean; guestId?: string }) {
    const current = visitorCookie(request, shareId);
    const known = current ? await prisma.resourceShareVisitor.findUnique({ where: { tokenHash: hashToken(current) } }) : null;
    if (known && known.shareId === shareId && known.expiresAt > new Date()) return prisma.resourceShareVisitor.update({ where: { id: known.id }, data: { ...patch, lastSeenAt: new Date() } });
    await prisma.resourceShareVisitor.deleteMany({ where: { expiresAt: { lt: new Date() } } });
    const token = newToken(), expiresAt = new Date(Date.now() + VISIT_DAYS * 86_400_000);
    const visitor = await prisma.resourceShareVisitor.create({ data: { shareId, tokenHash: hashToken(token), expiresAt, ...patch } });
    reply.setCookie(cookieName(shareId), token, { path: "/api/public/shares", httpOnly: true, sameSite: "lax", secure: request.protocol === "https", expires: expiresAt });
    return visitor;
  }
  const itemBrief = (item: any) => ({ id: item.id, title: item.title, type: item.type, mimeType: item.mimeType || null, extension: item.extension || null, sizeBytes: item.sizeBytes == null ? null : Number(item.sizeBytes), hasFile: Boolean(item.fileName), externalUrl: item.type === "link" ? item.externalUrl : null, updatedAt: item.updatedAt });

  app.get("/api/public/shares/:token", async (request: any, reply: any) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(request.params);
    if (await rateLimitKey(reply, `share-open:${request.ip}`, 240, 60_000)) return;
    reply.header("Cache-Control", "private, no-store").header("X-Robots-Tag", "noindex, nofollow, noarchive");
    const state = await readState(request, token);
    if (state.kind === "gone") return gone(reply);
    const settings = await readSettings();
    const studio = { name: studioName(settings), logoUrl: studioLogoUrl(settings), color: /^#[0-9a-f]{6}$/i.test(String(settings.studioPrimaryColor || "")) ? String(settings.studioPrimaryColor) : null };
    // A locked link says nothing about what's behind it.
    if (state.kind === "locked") return { ok: true, state: "locked", studio, needs: state.needs };
    const { share, root, visitor, role: granted } = state.view;
    await prisma.resourceShare.update({ where: { id: share.id }, data: { openCount: { increment: 1 }, lastOpenedAt: new Date() } });
    if (visitor?.guestId) await prisma.resourceShareGuest.update({ where: { id: visitor.guestId }, data: { lastSeenAt: new Date() } }).catch(() => undefined);
    return { ok: true, state: "open", studio, item: itemBrief(root), role: granted, canDownload: share.allowDownload, canUpload: share.allowUpload && root.type === "folder",
      visitor: visitor ? { id: visitor.id, name: visitor.name, email: visitor.guest?.email || null } : null, needs: visitor?.guestId || !share.guests.length ? null : { email: true } };
  });

  app.post("/api/public/shares/:token/unlock", async (request: any, reply: any) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(request.params);
    const { password } = z.object({ password: z.string().max(200) }).strict().parse(request.body || {});
    if (await rateLimitKey(reply, `share-password:${request.ip}`, 10, 10 * 60_000)) return;
    const state = await readState(request, token);
    if (state.kind === "gone") return gone(reply);
    const share = state.kind === "open" ? state.view.share : state.share;
    if (!share.linkRole || !share.passwordHash) return gone(reply);
    if (await rateLimitKey(reply, `share-password:${share.id}`, 60, 10 * 60_000)) return;
    if (!(await verifyCredential(share.passwordHash, password)).valid) return reply.code(403).send({ ok: false, code: "WRONG_PASSWORD", error: "That password isn't right." });
    await remember(request, reply, share.id, { unlocked: true });
    return { ok: true };
  });

  // The answer is the same whether or not the address was invited.
  app.post("/api/public/shares/:token/email", async (request: any, reply: any) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(request.params);
    const { email } = z.object({ email: emailInput }).strict().parse(request.body || {});
    if (await rateLimitKey(reply, `share-code:${request.ip}`, 8, 10 * 60_000)) return;
    const state = await readState(request, token);
    if (state.kind === "gone") return gone(reply);
    const share = state.kind === "open" ? state.view.share : state.share;
    const guest = await prisma.resourceShareGuest.findUnique({ where: { shareId_email: { shareId: share.id, email } } });
    if (guest && !(await rateLimitKey({ header() {}, code: () => ({ send() {} }) }, `share-code:${guest.id}`, 5, 10 * 60_000))) {
      const code = newCode(), settings = await readSettings();
      await prisma.resourceShareGuest.update({ where: { id: guest.id }, data: { codeHash: hashToken(`${guest.id}:${code}`), codeExpiresAt: new Date(Date.now() + 10 * 60_000), codeAttempts: 0 } });
      // Not queued: the code goes straight out and is never stored anywhere.
      void sendStudioMail(settings, { to: email, subject: `${code} is your code`, text: `Your code for “${share.item.title}” from ${studioName(settings)} is ${code}.\n\nIt works for 10 minutes. If you didn't ask for it, ignore this email.` } as any).catch((error: unknown) => request.log?.warn?.({ err: error }, "share code email failed"));
    }
    return { ok: true };
  });
  app.post("/api/public/shares/:token/verify", async (request: any, reply: any) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(request.params);
    const { email, code } = z.object({ email: emailInput, code: z.string().trim().regex(/^\d{6}$/) }).strict().parse(request.body || {});
    if (await rateLimitKey(reply, `share-verify:${request.ip}`, 20, 10 * 60_000)) return;
    const state = await readState(request, token);
    if (state.kind === "gone") return gone(reply);
    const share = state.kind === "open" ? state.view.share : state.share;
    const wrong = () => reply.code(403).send({ ok: false, code: "WRONG_CODE", error: "That code isn't right, or it ran out. Ask for a new one." });
    const guest = await prisma.resourceShareGuest.findUnique({ where: { shareId_email: { shareId: share.id, email } } });
    if (!guest?.codeHash || !guest.codeExpiresAt || guest.codeExpiresAt <= new Date()) return wrong();
    // Count the try before checking it, so guesses in parallel can't get extra ones.
    const counted = await prisma.resourceShareGuest.updateMany({ where: { id: guest.id, codeHash: guest.codeHash, codeAttempts: { lt: 5 } }, data: { codeAttempts: { increment: 1 } } });
    if (!counted.count || !sameHash(guest.codeHash, hashToken(`${guest.id}:${code}`))) return wrong();
    const used = await prisma.resourceShareGuest.updateMany({ where: { id: guest.id, codeHash: guest.codeHash }, data: { codeHash: null, codeExpiresAt: null, lastSeenAt: new Date() } });
    if (!used.count) return wrong();
    await remember(request, reply, share.id, { guestId: guest.id, name: email.split("@")[0].slice(0, 60) });
    return { ok: true };
  });
  app.put("/api/public/shares/:token/visitor", async (request: any, reply: any) => {
    const { token } = z.object({ token: z.string().max(100) }).parse(request.params);
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).strict().parse(request.body || {});
    if (await rateLimitKey(reply, `share-name:${request.ip}`, 30, 10 * 60_000)) return;
    const view = await opened(request, reply, token);
    if (!view) return;
    const visitor = await remember(request, reply, view.share.id, { name });
    return { ok: true, visitor: { id: visitor.id, name: visitor.name } };
  });

  /** An item in an open share, for someone with at least this role. Writing needs a name. */
  async function reach(request: any, reply: any, wanted: ShareRole = "view", named = false) {
    const { token, itemId } = itemParams.parse(request.params);
    const view = await opened(request, reply, token);
    if (!view) return null;
    if (!roleAtLeast(view.role, wanted)) { reply.code(403).send({ ok: false, code: "SHARE_ROLE", error: wanted === "comment" ? "This link is for viewing only." : "This link doesn't allow editing." }); return null; }
    if (named && !view.visitor?.name) { reply.code(428).send({ ok: false, code: "NAME_NEEDED", error: "Add your name first." }); return null; }
    const item = await itemInShare(prisma, view, itemId);
    if (!item) { reply.code(404).send({ ok: false, code: "NOT_FOUND", error: "That isn't part of what was shared." }); return null; }
    return { ...view, item };
  }

  app.get("/api/public/shares/:token/items/:itemId", async (request: any, reply: any) => {
    const found = await reach(request, reply);
    if (!found) return;
    const { item, root } = found;
    if (item.type === "folder") {
      const hidden = new Set((await prisma.personnelRecordAttachment.findMany({ where: { libraryItem: { parentId: item.id } }, select: { libraryItemId: true } }).catch(() => [])).map((row: any) => row.libraryItemId));
      const rows = await prisma.libraryItem.findMany({ where: { parentId: item.id, ...visibleChildren }, orderBy: { title: "asc" }, take: 1000 });
      const trail: Array<{ id: string; title: string }> = [];
      for (let cursor: any = item; cursor && trail.length < 40; cursor = cursor.id === root.id ? null : await prisma.libraryItem.findUnique({ where: { id: cursor.parentId || "" } })) trail.unshift({ id: cursor.id, title: cursor.title });
      return { ok: true, item: itemBrief(item), trail, items: rows.filter((row: any) => !hidden.has(row.id)).sort((a: any, b: any) => Number(b.type === "folder") - Number(a.type === "folder")).map(itemBrief) };
    }
    // Slides only: speaker notes stay with the studio.
    if (item.type === "deck") {
      const deck = parseDeckDocument(item.body);
      return { ok: true, item: itemBrief(item), deck: { ...deck, slides: deck.slides.filter((slide) => !slide.hidden).map((slide) => ({ ...slide, notes: "" })) } };
    }
    if (item.type === "whiteboard") {
      const board = await prisma.whiteboard.findUnique({ where: { id: item.originRef || "" }, select: { elements: true, backgroundColor: true } });
      return { ok: true, item: itemBrief(item), whiteboard: board ? whiteboardPreview(board, true) : null };
    }
    if (item.type === "board") {
      const board = await prisma.board.findFirst({ where: { id: item.originRef || "", archived: false }, select: { lists: { where: { archived: false }, orderBy: { position: "asc" }, select: { id: true, title: true, color: true, isDone: true,
        cards: { where: { archived: false }, orderBy: { position: "asc" }, take: 500, select: { id: true, title: true, description: true, dueDate: true, priority: true, coverColor: true, completedAt: true, checklistItems: { select: { completed: true } } } } } } } });
      return { ok: true, item: itemBrief(item), board: board ? board.lists.map((list: any) => ({ id: list.id, title: list.title, color: list.color, cards: list.cards.map((card: any) => ({ id: card.id, title: card.title, description: card.description || "", dueDate: card.dueDate, priority: card.priority, color: card.coverColor, done: Boolean(card.completedAt || list.isDone), checklist: [card.checklistItems.filter((entry: any) => entry.completed).length, card.checklistItems.length] })) })) : null };
    }
    if (item.type === "grid") {
      const grid = await gridLive.read(item.id);
      return { ok: true, item: itemBrief(item), grid: grid?.doc || null };
    }
    return { ok: true, item: itemBrief(item) };
  });

  async function sendItemFile(request: any, reply: any, item: any, inline: boolean) {
    const stored = await libraryFiles.resolveStoredLibraryFile(item);
    if (!stored) return reply.code(404).send({ ok: false, error: "That file is missing." });
    return sendStoredResource(request, reply, { filePath: stored.fullPath, mimeType: item.mimeType || "application/octet-stream", originalName: item.originalName || item.title, requestedInline: inline, checksumSha256: item.checksumSha256 || null, cacheControl: "private, max-age=0, must-revalidate" });
  }
  app.get("/api/public/shares/:token/items/:itemId/file", async (request: any, reply: any) => {
    const found = await reach(request, reply);
    if (!found) return;
    const download = z.object({ download: z.string().optional() }).parse(request.query || {}).download === "1";
    if (found.item.type !== "file" || !found.item.fileName) return reply.code(404).send({ ok: false, error: "There's no file here." });
    if (download && !found.share.allowDownload) return reply.code(403).send({ ok: false, code: "NO_DOWNLOAD", error: "Downloads are turned off for this link." });
    return sendItemFile(request, reply, found.item, !download);
  });

  // ---- Notes, live ----------------------------------------------------------

  const noteOnly = (found: { item: any }, reply: any) => found.item.type === "note" || (reply.code(404).send({ ok: false, error: "That isn't a note." }), false);

  app.get("/api/public/shares/:token/items/:itemId/live", async (request: any, reply: any) => {
    const found = await reach(request, reply);
    if (!found || !noteOnly(found, reply)) return;
    return (await noteLive.open(found.item.id)) || gone(reply);
  });
  app.get("/api/public/shares/:token/items/:itemId/live/anchors", async (request: any, reply: any) => {
    const found = await reach(request, reply, "comment");
    if (!found || !noteOnly(found, reply)) return;
    return (await noteLive.anchors(found.item.id)) || gone(reply);
  });
  app.post("/api/public/shares/:token/items/:itemId/live", async (request: any, reply: any) => {
    const body = noteEditInput.parse(request.body || {});
    const found = await reach(request, reply, "comment", true);
    if (!found || !noteOnly(found, reply)) return;
    if (await rateLimitKey(reply, `share-edit:${found.visitor.id}`, 1200, 60_000)) return;
    // People who can comment can suggest; only editors change the note itself.
    const result = await noteLive.apply(found.item.id, body, { userId: null, label: `guest:${found.visitor.id}`, suggestOnly: !roleAtLeast(found.role, "edit") });
    return reply.code(result.status).send(result.body);
  });
  app.get("/api/public/shares/:token/items/:itemId/media/:mediaId", async (request: any, reply: any) => {
    const found = await reach(request, reply);
    if (!found) return;
    if (found.item.type !== "deck" && !noteOnly(found, reply)) return;
    const mediaId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/).parse(request.params.mediaId);
    // Only what's placed in this note or on a shown slide right now: the id alone opens nothing.
    if (found.item.type === "deck") {
      const shown = parseDeckDocument(found.item.body);
      if (!deckMediaRefs({ ...shown, slides: shown.slides.filter((slide) => !slide.hidden) }).includes(`library:${mediaId}`)) return reply.code(404).send({ ok: false, error: "Media not found." });
    } else {
      const note = await noteLive.open(found.item.id);
      if (!note?.text.includes(`(library:${mediaId})`)) return reply.code(404).send({ ok: false, error: "Media not found." });
    }
    const media = await prisma.libraryItem.findUnique({ where: { id: mediaId } });
    if (!media?.fileName || !NOTE_MEDIA.test(String(media.mimeType)) || (media.source !== "note-media" && await shareProblem(prisma, media))) return reply.code(404).send({ ok: false, error: "Media not found." });
    return sendItemFile(request, reply, media, true);
  });

  /** Open pages, by share, each able to check it may still be open. */
  const streams = new Map<string, Set<() => Promise<void>>>();
  app.get("/api/public/shares/:token/items/:itemId/stream", async (request: any, reply: any) => {
    const found = await reach(request, reply);
    if (!found) return;
    const target = commentTarget(found.item), comments = roleAtLeast(found.role, "comment");
    const mine = streams.get(found.share.id) || new Set();
    if (mine.size >= 200) return reply.code(429).send({ ok: false, error: "Too many people have this open. Try again shortly." });
    reply.raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
    reply.raw.setHeader("Connection", "keep-alive");
    reply.raw.setHeader("X-Accel-Buffering", "no");
    reply.hijack();
    reply.raw.flushHeaders?.();
    const send = (event: string, payload: unknown) => { if (!reply.raw.writableEnded && !reply.raw.destroyed) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(payload ?? {})}\n\n`); };
    const stops = [
      ...(found.item.type === "note" ? [collaborationRuntime.observeRoom("library", found.item.id, (event: string, payload: any) => {
        // Who in the studio typed isn't the outside's business.
        if (event === "note") send("note", payload?.userId ? { ...payload, userId: undefined } : payload);
      })] : []),
      ...(comments ? [collaborationRuntime.observeRoom(target.room, target.entityId, (event: string) => { if (event === "changed") send("comments", {}); })] : []),
    ];
    const check = async () => {
      const state = await readState(request, request.params.token).catch(() => null);
      if (!state) return;
      const still = state.kind === "open" && state.view.role === found.role && await itemInShare(prisma, state.view, found.item.id).catch(() => null);
      if (still) send("ping", {}); else { send("access", { changed: true }); reply.raw.end(); }
    };
    const timer = setInterval(() => void check(), 25_000);
    const close = () => { clearInterval(timer); stops.forEach((stop) => stop()); mine.delete(check); if (!mine.size && streams.get(found.share.id) === mine) streams.delete(found.share.id); };
    mine.add(check); streams.set(found.share.id, mine);
    reply.raw.once("close", close); reply.raw.once("finish", close); request.raw.once("error", close);
    send("ready", {});
  });
  app.addHook("preClose", async () => { for (const set of streams.values()) set.clear(); });

  // ---- Comments ---------------------------------------------------------------

  /** Boards and whiteboards keep their comments with the board, where the studio reads them. */
  function commentTarget(item: any): { entityType: string; entityId: string; room: "library" | "board" | "whiteboard" } {
    if (item.type === "board" || item.type === "whiteboard") return { entityType: item.type, entityId: String(item.originRef), room: item.type };
    return { entityType: "library", entityId: item.id, room: "library" };
  }
  const guestComment = (row: any, visitorId?: string) => ({
    id: row.id, parentCommentId: row.parentCommentId, threadRootId: row.threadRootId || row.id, body: row.deletedAt ? "" : row.body, deletedAt: row.deletedAt, resolved: row.resolved, revision: row.revision,
    anchor: row.deletedAt ? {} : parse(row.anchor), createdAt: row.createdAt, author: row.deletedAt ? "" : row.guestName || (row.user ? nameOf(row.user) : "Someone"), outside: Boolean(row.guestName), mine: Boolean(visitorId && row.guestVisitorId === visitorId),
    assignee: row.assignee ? nameOf(row.assignee) : null,
  });
  app.get("/api/public/shares/:token/items/:itemId/comments", async (request: any, reply: any) => {
    const found = await reach(request, reply, "comment");
    if (!found) return;
    const target = commentTarget(found.item);
    const rows = await prisma.entityComment.findMany({ where: { entityType: target.entityType, entityId: target.entityId }, include: { user: true, assignee: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 3000 });
    const list = rows.map((row: any) => guestComment(row, found.visitor?.id));
    return { ok: true, items: list.filter((row: any) => !row.parentCommentId).map((root: any) => ({ ...root, replies: list.filter((row: any) => row.parentCommentId && row.threadRootId === root.id) })) };
  });
  app.post("/api/public/shares/:token/items/:itemId/comments", async (request: any, reply: any) => {
    const body = z.object({ body: z.string().trim().min(1).max(8000), parentCommentId: z.string().max(200).nullable().optional(),
      anchor: z.object({ kind: z.enum(["note-text", "note-suggestion"]), ids: z.array(z.string().max(60)).max(5).optional(), label: z.string().max(240).optional(), quote: z.string().max(500).optional(), start: z.number().int().min(0).optional(), end: z.number().int().min(0).optional() }).strict().nullable().optional() }).strict().parse(request.body || {});
    const found = await reach(request, reply, "comment", true);
    if (!found) return;
    if (await rateLimitKey(reply, `share-comment:${found.visitor.id}`, 40, 10 * 60_000)) return;
    const target = commentTarget(found.item);
    const parent = body.parentCommentId ? await prisma.entityComment.findFirst({ where: { id: body.parentCommentId, entityType: target.entityType, entityId: target.entityId } }) : null;
    if (body.parentCommentId && !parent) return reply.code(400).send({ ok: false, error: "That comment isn't here anymore." });
    const id = `guest_${randomBytes(12).toString("hex")}`;
    const row = await prisma.entityComment.create({ data: { id, entityType: target.entityType, entityId: target.entityId, userId: null, guestName: found.visitor.name, guestVisitorId: found.visitor.id, body: body.body, anchor: JSON.stringify(parent ? {} : body.anchor || {}), parentCommentId: parent?.id || null, threadRootId: parent?.threadRootId || parent?.id || id } });
    collaborationRuntime.scheduleBroadcast(target.room, target.entityId, true);
    const thread = parent ? await prisma.entityComment.findMany({ where: { threadRootId: row.threadRootId, userId: { not: null }, deletedAt: null }, select: { userId: true, assigneeId: true } }) : [];
    const userIds = [...new Set([found.share.createdById, ...thread.flatMap((entry: any) => [entry.userId, entry.assigneeId])].filter(Boolean).map(String))];
    if (userIds.length) await logActivity({ projectId: found.item.projectId, type: parent ? "comment_reply" : "comment", entityType: target.entityType, entityId: target.entityId, title: `${found.visitor.name} ${body.anchor?.kind === "note-suggestion" ? "suggested an edit in" : parent ? "replied in" : "commented on"} ${found.item.title}`, message: "From outside the studio", metadata: { actorName: found.visitor.name, userIds, notifyInbox: true, commentId: row.id, threadRootId: row.threadRootId } }).catch(() => undefined);
    return reply.code(201).send(guestComment(row, found.visitor.id));
  });
  app.patch("/api/public/shares/:token/items/:itemId/comments/:commentId", async (request: any, reply: any) => {
    const body = z.object({ body: z.string().trim().min(1).max(8000).optional(), resolved: z.boolean().optional(), remove: z.literal(true).optional() }).strict().parse(request.body || {});
    const found = await reach(request, reply, "comment", true);
    if (!found) return;
    const target = commentTarget(found.item);
    const row = await prisma.entityComment.findFirst({ where: { id: String(request.params.commentId), entityType: target.entityType, entityId: target.entityId, deletedAt: null } });
    if (!row) return reply.code(404).send({ ok: false, error: "That comment isn't here anymore." });
    const mine = row.guestVisitorId === found.visitor.id;
    // Their own words are theirs to change; closing a thread also takes its starter or an editor.
    if (!mine && (body.body !== undefined || body.remove || !roleAtLeast(found.role, "edit"))) return reply.code(403).send({ ok: false, error: "Only whoever wrote that can change it." });
    await prisma.entityComment.update({ where: { id: row.id }, data: { revision: { increment: 1 }, ...(body.body !== undefined ? { body: body.body } : {}), ...(body.remove ? { deletedAt: new Date(), body: "", guestName: null, anchor: "{}" } : {}), ...(body.resolved !== undefined ? { resolved: body.resolved, resolvedAt: body.resolved ? new Date() : null, resolvedById: null } : {}) } });
    collaborationRuntime.scheduleBroadcast(target.room, target.entityId, true);
    return { ok: true };
  });

  // ---- Uploads ----------------------------------------------------------------

  const stagedPath = (id: string) => path.join(staging, id);
  app.post("/api/public/shares/:token/items/:itemId/uploads", async (request: any, reply: any) => {
    const body = z.object({ name: z.string().trim().min(1).max(300), size: z.number().int().positive() }).strict().parse(request.body || {});
    const found = await reach(request, reply, "view", true);
    if (!found) return;
    const note = found.item.type === "note" && roleAtLeast(found.role, "edit");
    if (!note && !(found.item.type === "folder" && found.share.allowUpload)) return reply.code(403).send({ ok: false, code: "NO_UPLOAD", error: "This link doesn't take uploads." });
    const settings = await readSettings();
    const max = Math.max(1, Math.min(4096, Number(settings.libraryMaxUploadMb || settings.uploadLimitMb || 512))) * 1024 * 1024;
    if (body.size > max) return reply.code(413).send({ ok: false, error: `Files can be up to ${Math.round(max / 1024 / 1024)} MB.` });
    const day = new Date(Date.now() - 86_400_000);
    for (const old of await prisma.resourceShareUpload.findMany({ where: { complete: false, createdAt: { lt: day } }, select: { id: true }, take: 100 })) { await fs.rm(stagedPath(old.id), { force: true }); await prisma.resourceShareUpload.deleteMany({ where: { id: old.id } }); }
    const recent = await prisma.resourceShareUpload.aggregate({ where: { shareId: found.share.id, createdAt: { gte: day } }, _sum: { sizeBytes: true }, _count: { _all: true } });
    if (Number(recent._sum.sizeBytes || 0) + body.size > DAILY_UPLOAD_BYTES || recent._count._all >= 2000) return reply.code(429).send({ ok: false, error: "This link has taken all it can today. Try again tomorrow." });
    const row = await prisma.resourceShareUpload.create({ data: { id: randomBytes(16).toString("hex"), shareId: found.share.id, visitorId: found.visitor.id, parentId: note ? await libraryFiles.noteMediaRoot() : found.item.id, noteId: note ? found.item.id : null, fileName: body.name, sizeBytes: BigInt(body.size) } });
    return { ok: true, id: row.id, chunkBytes: CHUNK_BYTES };
  });
  app.put("/api/public/shares/:token/items/:itemId/uploads/:uploadId", { bodyLimit: CHUNK_BYTES + 1024 }, async (request: any, reply: any) => {
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const found = await reach(request, reply, "view", true);
    if (!found) return;
    const row = await prisma.resourceShareUpload.findFirst({ where: { id: String(request.params.uploadId), shareId: found.share.id, visitorId: found.visitor.id, complete: false, OR: [{ parentId: found.item.id }, { noteId: found.item.id }] } });
    if (!row || (row.noteId ? !roleAtLeast(found.role, "edit") : !found.share.allowUpload)) return reply.code(404).send({ ok: false, error: "That upload isn't open." });
    const chunk = request.body;
    if (!Buffer.isBuffer(chunk) || !chunk.length || chunk.length > CHUNK_BYTES) return reply.code(400).send({ ok: false, error: "Send the file in pieces." });
    const received = Number(row.receivedBytes), size = Number(row.sizeBytes);
    if (offset !== received) return reply.code(409).send({ ok: false, received });
    if (offset + chunk.length > size) return reply.code(400).send({ ok: false, error: "That's more than the file's size." });
    // Claim the piece first, so the same one sent twice can't be written twice.
    const claimed = await prisma.resourceShareUpload.updateMany({ where: { id: row.id, receivedBytes: row.receivedBytes }, data: { receivedBytes: BigInt(offset + chunk.length) } });
    if (!claimed.count) return reply.code(409).send({ ok: false, received: offset + chunk.length });
    await fs.mkdir(staging, { recursive: true });
    await fs.appendFile(stagedPath(row.id), chunk);
    if (offset + chunk.length < size) return { ok: true, received: offset + chunk.length };
    return finishUpload(row, found, reply);
  });
  async function finishUpload(row: any, found: ShareView & { item: any }, reply: any) {
    const staged = stagedPath(row.id);
    const refuse = async (status: number, error: string) => { await fs.rm(staged, { force: true }); await prisma.resourceShareUpload.deleteMany({ where: { id: row.id } }); return reply.code(status).send({ ok: false, code: "UPLOAD_REFUSED", error }); };
    const handle = await fs.open(staged, "r");
    const head = Buffer.alloc(Math.min(64 * 1024, Number(row.sizeBytes)));
    try { await handle.read(head, 0, head.length, 0); } finally { await handle.close(); }
    const mimeType = resolvedUploadMime(head, row.fileName, "application/octet-stream");
    // Programs never come in from outside, whatever the studio allows its own people.
    if (isExecutablePayload(head, row.fileName)) return refuse(415, "Programs can't be uploaded here.");
    if (row.noteId && !NOTE_MEDIA.test(mimeType)) return refuse(415, "Notes take images, GIFs and videos.");
    const hash = createHash("sha256");
    await pipeline(createReadStream(staged), hash);
    const checksumSha256 = hash.digest("hex");
    const verdict = await inspectUploadSecurity({ fileName: row.fileName, mimeType, sizeBytes: Number(row.sizeBytes), checksumSha256, prefix: head, allowExecutable: false, allowActiveContent: true, scanner: currentUploadMalwareScanner(), filePath: staged });
    if (!verdict.allowed) return refuse(423, verdict.reason || "That file was turned away.");
    const folder = path.join(dataLayout.libraryFilesRoot, await libraryFolderRelativePath(prisma, row.parentId));
    await fs.mkdir(folder, { recursive: true });
    const target = path.join(folder, `${randomBytes(12).toString("hex")}-${safeFileName(row.fileName)}`);
    await fs.rename(staged, target).catch(async (error: any) => { if (error?.code !== "EXDEV") throw error; await fs.copyFile(staged, target); await fs.rm(staged, { force: true }); });
    const name = found.visitor.name, owner = found.share.createdById;
    const item = await prisma.libraryItem.create({ data: {
      parentId: row.parentId, projectId: row.noteId ? null : found.item.projectId, ownerId: owner, creatorId: owner, uploaderId: owner,
      title: libraryDisplayTitle(row.fileName), type: "file", status: "active", priority: "medium", tags: "[]", visibility: "internal", classification: "internal",
      fileName: path.relative(dataLayout.libraryFilesRoot, target), originalName: row.fileName, mimeType, sizeBytes: Number(row.sizeBytes), checksumSha256, integrityState: "verified", integrityCheckedAt: new Date(),
      extension: libraryFileExtension(row.fileName), metadata: JSON.stringify(row.noteId ? { noteId: row.noteId, uploadedBy: name } : { uploadedBy: name }), source: row.noteId ? "note-media" : "share", originKind: row.noteId ? "note" : "upload", originRef: row.noteId || row.id,
      changelog: JSON.stringify([{ at: new Date().toISOString(), by: null, from: null, to: "active", note: `Uploaded by ${name} through a share link.` }]),
    } });
    await prisma.resourceShareUpload.update({ where: { id: row.id }, data: { complete: true } });
    libraryFiles.clearLibraryContextCache();
    if (!row.noteId && owner) await logActivity({ projectId: found.item.projectId, type: "uploaded", entityType: "library", entityId: item.id, title: `${name} uploaded ${item.title}`, message: `To ${found.item.title}, from outside the studio`, metadata: { actorName: name, userIds: [owner], notifyInbox: true } }).catch(() => undefined);
    return { ok: true, complete: true, received: Number(row.sizeBytes), item: itemBrief(item), ref: `library:${item.id}`, kind: mimeType.startsWith("video/") ? "video" : "image" };
  }
}
