import { bucketOf, buildTrend, dayIn, median, trendQuery, trendWindow } from "../../core/trend-series.js";
import { describeMailConfiguration } from "../../core/mail-transport.js";
import { liveEvents } from "../../core/live-events.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ATTACHMENT_CHUNK_BYTES, attachmentsSchema as chunkedAttachmentsSchema, attachmentView, receiveAttachmentChunk, sendAttachmentFile, storagePathFor, type AnnouncedAttachment } from "../../core/chunked-attachments.js";
import { z } from "zod";
import { readPortalSettings } from "./portal-boundary.js";
import { canSeeTicket } from "./ticket-visibility.js";
import { CLUSTER_TICKET_INBOX_LABELS, ticketInboxFor, ticketInboxSubscribed } from "@cluster/shared";

/** Portal requests are tickets: bug reports, help requests and feedback from
 *  players (no account: a public code plus a secret key), applicants following
 *  their application, and requests from clients. Each one is a conversation
 *  the studio picks up from Tickets: routed to a team, department or person,
 *  claimed, answered. */
type Deps = {
  app: any; prisma: any; authorization: any;
  getCurrentUser: (request: any) => Promise<any>;
  readSettings: (force?: boolean) => Promise<any>;
  logActivity: (input: any) => Promise<unknown>;
  jobQueue: { enqueue: (input: any) => Promise<unknown> };
  attachmentsRoot: string;
  decorateUserForClient?: (user: any) => Promise<any>;
};

export const PORTAL_REQUEST_KINDS = ["bug", "help", "feedback", "request", "application"] as const;
export const PORTAL_REQUEST_STATUSES = ["open", "in_progress", "waiting", "resolved", "closed"] as const;
export const TICKET_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const HELP_CATEGORIES = ["account", "gameplay", "purchase", "technical", "other"] as const;
export const FEEDBACK_CATEGORIES = ["idea", "praise", "problem", "other"] as const;
const ACTIVE = ["open", "in_progress", "waiting"];
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Pictures and videos people can attach, by what the file actually starts with.
const MAX_ATTACHMENTS = 6;
const attachmentsSchema = chunkedAttachmentsSchema(MAX_ATTACHMENTS);
/** Anonymous players: one long video's worth in all, so the portal can't fill the disk. */
const publicAttachmentsSchema = chunkedAttachmentsSchema(MAX_ATTACHMENTS, 300 * 1024 * 1024);
export { ATTACHMENT_CHUNK_BYTES };

/** What someone fills in, by kind. The fields become the ticket's text. */
const requestFields = z.object({
  kind: z.enum(["bug", "help", "feedback", "request"]),
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(1).max(8000),
  projectId: z.string().trim().max(200).optional().or(z.literal("")),
  steps: z.string().trim().max(4000).optional(),
  expected: z.string().trim().max(2000).optional(),
  platform: z.string().trim().max(120).optional(),
  category: z.string().trim().max(40).optional(),
  attachments: attachmentsSchema,
});
type RequestFields = z.infer<typeof requestFields>;

function composeBody(fields: RequestFields) {
  const parts = [fields.body];
  if (fields.kind === "bug") {
    if (fields.steps) parts.push(`**Steps to reproduce**\n${fields.steps}`);
    if (fields.expected) parts.push(`**Expected**\n${fields.expected}`);
    if (fields.platform) parts.push(`**Platform** ${fields.platform}`);
  }
  return parts.join("\n\n").slice(0, 16000);
}
function categoryFor(fields: RequestFields) {
  const list: readonly string[] = fields.kind === "help" ? HELP_CATEGORIES : fields.kind === "feedback" ? FEEDBACK_CATEGORIES : [];
  return fields.category && list.includes(fields.category) ? fields.category : null;
}

const hashKey = (key: string) => createHash("sha256").update(`portal-request:${key}`).digest("hex");
const newCode = () => { const bytes = randomBytes(8); let code = ""; for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length]; return `${code.slice(0, 4)}-${code.slice(4)}`; };
const keyMatches = (stored: string, key: string) => { const a = Buffer.from(stored, "hex"); const b = Buffer.from(hashKey(key), "hex"); return a.length === b.length && timingSafeEqual(a, b); };

/** Applicant-facing stage for an application submission's status. */
export function applicationStage(status: string) {
  const value = String(status || "submitted").toLowerCase();
  if (["accepted", "approved", "offer"].includes(value)) return "Accepted";
  if (["converted", "joined", "onboarded"].includes(value)) return "Joined";
  if (["rejected", "declined", "withdrawn"].includes(value)) return "Closed";
  if (["reviewing", "in_review", "interview", "shortlisted"].includes(value)) return "In review";
  return "Received";
}

/** Create a request with its code and key. The key is only ever returned here. */
export async function createPortalRequest(prisma: any, data: Record<string, unknown> & { audience: string; kind: string; title: string; body: string }) {
  const key = randomBytes(18).toString("base64url");
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const row = await prisma.portalRequest.create({ data: { ...data, code: newCode(), keyHash: hashKey(key) } });
      return { request: row, key };
    } catch (error: any) { if (error?.code !== "P2002" || attempt === 4) throw error; }
  }
  throw new Error("Could not create a request code.");
}

/** In a fixed order, so each kind keeps its color. */
const TICKET_KIND_LABELS: Record<string, string> = { bug: "Bugs", help: "Help", feedback: "Feedback", request: "Requests", application: "Applications" };

/** Who sees a ticket: managers, its assignee, its team or department, and — while it isn't routed — everyone on Tickets. */
export function ticketVisibilityWhere(scope: { manager: boolean; userId: string; teamIds: string[]; departmentIds: string[] }) {
  if (scope.manager) return {};
  return { OR: [
    { assigneeUserId: scope.userId },
    ...(scope.teamIds.length ? [{ teamId: { in: scope.teamIds } }] : []),
    ...(scope.departmentIds.length ? [{ departmentId: { in: scope.departmentIds } }] : []),
    { assigneeUserId: null, teamId: null, departmentId: null },
  ] };
}

export function registerPortalRequestRoutes(deps: Deps) {
  const { app, prisma, authorization, getCurrentUser, readSettings, logActivity, jobQueue, attachmentsRoot, decorateUserForClient } = deps;

  /** Tell the requester by email when the studio replies (when mail is set up). */
  async function emailReply(row: any, text: string) {
    const settings = await readSettings();
    if (!describeMailConfiguration(settings).configured) return;
    const requester = row.requesterUserId ? await prisma.user.findUnique({ where: { id: row.requesterUserId }, select: { email: true } }) : null;
    const to = String(requester?.email || row.contactEmail || "").trim();
    if (!to) return;
    const portal = readPortalSettings(settings);
    const site = portal[row.audience === "client" ? "client" : "player"];
    const main = String(settings.publicWebUrl || "").replace(/\/+$/, "");
    const url = site.host ? `https://${site.host}` : main ? `${main}/portal` : "";
    const studio = String(settings.studioName || settings.workspaceName || "The studio");
    const lines = [`${studio} replied to your request ${row.code}: ${row.title}`, "", text, ""];
    if (row.audience === "client" && url) lines.push(`Reply or follow it at ${url}`);
    else lines.push(`Open your request with the private link you saved when you sent it${url ? ` (${url})` : ""}.`);
    await jobQueue.enqueue({ type: "mail.send", queue: "default", maxAttempts: 5, priority: 20, costUnits: 1, payload: { to, subject: `Reply to ${row.code}: ${row.title}`.slice(0, 200), text: lines.join("\n"), reason: "portal-reply" } }).catch(() => undefined);
  }
  const recent = new Map<string, number[]>();
  const limited = (ip: string, max: number) => {
    const now = Date.now(); const list = (recent.get(ip) || []).filter((at) => now - at < 15 * 60_000);
    list.push(now); recent.set(ip, list);
    if (recent.size > 5000) for (const [key, value] of recent) if (!value.some((at) => now - at < 15 * 60_000)) recent.delete(key);
    return list.length > max;
  };
  const playerPortalOn = async () => readPortalSettings(await readSettings()).player.enabled;
  const notFound = (reply: any) => reply.code(404).send({ ok: false, code: "NOT_FOUND", error: "Not found." });

  // ---- Routing and notifying -----------------------------------------------

  async function managers() {
    const rows = await prisma.workspaceMember.findMany({ where: { role: { in: ["owner", "admin"] }, user: { archived: false } }, select: { userId: true } });
    return [...new Set<string>(rows.map((row: any) => String(row.userId)))];
  }
  /** Whoever a ticket is routed to: its person, team or department, else the managers. */
  async function ticketAudience(row: any): Promise<string[]> {
    if (row.assigneeUserId) return [String(row.assigneeUserId)];
    const ids = new Set<string>();
    if (row.teamId) for (const member of await prisma.studioTeamMember.findMany({ where: { teamId: row.teamId, archived: false }, select: { userId: true } })) ids.add(String(member.userId));
    if (row.departmentId) {
      for (const member of await prisma.employment.findMany({ where: { departmentId: row.departmentId, active: true }, select: { userId: true } })) ids.add(String(member.userId));
      for (const member of await prisma.userDepartment.findMany({ where: { departmentId: row.departmentId }, select: { userId: true } })) ids.add(String(member.userId));
    }
    return ids.size ? [...ids] : managers();
  }
  async function notifyStudio(row: any, title: string, message: string, isNew = false, messageId: string | null = null) {
    const userIds = await ticketAudience(row);
    if (userIds.length) await logActivity({ type: "created", entityType: "portal_request", entityId: row.id, title, message, metadata: { userIds, notifyInbox: true, notificationSignal: "assignment", requiresAction: true, ...(messageId ? { messageId } : {}) } }).catch(() => undefined);
    if (isNew) await notifySubscribers(row, userIds).catch(() => undefined);
    ticketsChanged(row.id);
  }

  /** What a person could see on Tickets, worked out without a request. */
  async function scopeForUser(user: any) {
    if (!user || user.archived || ["SUSPENDED", "DISABLED", "PRIVACY_ERASED"].includes(String(user.accountState || "").toUpperCase())) return null;
    const decorated = decorateUserForClient ? await decorateUserForClient(user) : null;
    const role = decorated?.workspaceRole || null;
    const manager = Boolean(decorated?.isAdmin) || authorization.hasToolPermission(user, role, "settings", "edit");
    if (!manager && !authorization.hasToolPermission(user, role, "tickets", "view")) return null;
    const userId = String(user.id);
    if (manager) return { manager, userId, teamIds: [], departmentIds: [] };
    const [teams, employment, extra] = await Promise.all([
      prisma.studioTeamMember.findMany({ where: { userId, archived: false, team: { archived: false } }, select: { teamId: true } }),
      prisma.employment.findMany({ where: { userId, active: true }, select: { departmentId: true } }),
      prisma.userDepartment.findMany({ where: { userId }, select: { departmentId: true } }),
    ]);
    return {
      manager, userId,
      teamIds: teams.map((entry: any) => String(entry.teamId)),
      departmentIds: [...new Set([...employment, ...extra].map((entry: any) => entry.departmentId).filter(Boolean).map(String))],
    };
  }

  /** People who subscribed to the inbox a new ticket came in through hear
   *  about it, if they can see it. Whoever it's routed to has already heard. */
  async function notifySubscribers(row: any, alreadyNotified: string[]) {
    const inbox = ticketInboxFor(row);
    const candidates = await prisma.user.findMany({ where: { archived: false, preferences: { contains: "ticketInboxSubscriptions" } }, take: 2_000 });
    const skip = new Set(alreadyNotified.map(String));
    const userIds: string[] = [];
    for (const user of candidates) {
      if (skip.has(String(user.id))) continue;
      let preferences: any = {};
      try { preferences = JSON.parse(String(user.preferences || "{}")); } catch { continue; }
      if (!ticketInboxSubscribed(preferences?.ticketInboxSubscriptions, inbox)) continue;
      const scope = await scopeForUser(user).catch(() => null);
      if (scope && canSeeTicket(scope, row)) userIds.push(String(user.id));
    }
    if (!userIds.length) return;
    await logActivity({ type: "created", entityType: "portal_request", entityId: row.id, title: inbox === "applications" ? "New application" : `New ticket in ${CLUSTER_TICKET_INBOX_LABELS[inbox]}`, message: `${row.code} · ${row.title}`, metadata: {
      userIds, notifyInbox: true, notificationTool: "tickets", notificationCategory: "work", notificationSignal: "activity",
      notificationGroupKey: `ticket-inbox:${row.id}`, ticketInbox: inbox, ticketInboxSubscription: true,
    } });
  }
  // Tickets pages and badges refresh; the event carries only the ticket's id.
  const ticketsChanged = (id: string) => liveEvents.broadcast("tickets", { id });

  /** A bug report about a project goes to that project's team. */
  async function routeFor(fields: RequestFields) {
    if (fields.kind === "bug" && fields.projectId) {
      const team = await prisma.studioTeam.findUnique({ where: { projectId: fields.projectId }, select: { id: true, archived: true } });
      if (team && !team.archived) return { teamId: team.id };
    }
    return {};
  }

  /** Public projects for the player portal, shown by their public name. Active
   *  ones take bug reports; archived ones are listed in the portal's archive. */
  async function playerProjects(archived = false) {
    const rows = await prisma.project.findMany({ where: { isPublic: true, archived }, select: { id: true, name: true, externalName: true, color: true, updatedAt: true }, orderBy: archived ? { updatedAt: "desc" } : { name: "asc" }, take: 100 });
    return rows.map((row: any) => ({ id: row.id, name: row.externalName || row.name, color: row.color, ...(archived ? { archivedAt: row.updatedAt } : {}) }));
  }

  // ---- Attachments ----------------------------------------------------------

  async function prepareAttachments(requestId: string, files: AnnouncedAttachment[]) {
    const created = [];
    for (const file of files) {
      const id = randomBytes(12).toString("hex");
      const row = await prisma.portalRequestAttachment.create({ data: { id, requestId, fileName: file.name, mimeType: file.type, sizeBytes: file.size, storagePath: storagePathFor(requestId, id, file.name) } });
      created.push({ id: row.id, name: row.fileName });
    }
    return created;
  }
  async function receiveChunk(requestId: string, attachmentId: string, offset: number, chunk: unknown, reply: any) {
    const attachment = await prisma.portalRequestAttachment.findFirst({ where: { id: attachmentId, requestId } });
    if (!attachment) return notFound(reply);
    return receiveAttachmentChunk({ root: attachmentsRoot, attachment, offset, chunk, reply,
      save: (receivedBytes, complete) => prisma.portalRequestAttachment.update({ where: { id: attachment.id }, data: { receivedBytes, complete } }),
      discard: () => prisma.portalRequestAttachment.delete({ where: { id: attachment.id } }) });
  }
  async function sendAttachment(requestId: string, attachmentId: string, request: any, reply: any) {
    const attachment = await prisma.portalRequestAttachment.findFirst({ where: { id: attachmentId, requestId, complete: true } });
    if (!attachment) return notFound(reply);
    return sendAttachmentFile(attachmentsRoot, attachment, request, reply);
  }
  const attachmentList = (rows: any[], base: string) => attachmentView(rows, base);

  const publicView = (row: any, messages: any[]) => ({
    code: row.code, kind: row.kind, title: row.title, body: row.body, status: row.status, createdAt: row.createdAt, lastActivityAt: row.lastActivityAt,
    messages: messages.map((message) => ({ id: message.id, from: message.authorKind === "studio" ? "studio" : "you", body: message.body, createdAt: message.createdAt })),
  });

  // ---- Player portal (public) ---------------------------------------------

  app.get("/api/portal/public/home", async (_request: any, reply: any) => {
    if (!(await playerPortalOn())) return notFound(reply);
    const settings = await readSettings();
    const [announcements, projects, archive] = await Promise.all([
      prisma.studioAnnouncement.findMany({ where: { status: "published", channels: { contains: "player" } }, orderBy: { publishedAt: "desc" }, take: 10, select: { id: true, title: true, body: true, priority: true, publishedAt: true } }),
      playerProjects(),
      playerProjects(true),
    ]);
    reply.header("Cache-Control", "no-store");
    return { studioName: String(settings.studioName || settings.workspaceName || "Studio"), announcements, projects, archive };
  });

  app.post("/api/portal/public/requests", async (request: any, reply: any) => {
    if (!(await playerPortalOn())) return notFound(reply);
    const body = requestFields.extend({
      kind: z.enum(["bug", "help", "feedback"]),
      attachments: publicAttachmentsSchema,
      contactName: z.string().trim().max(120).optional(), contactEmail: z.string().trim().email().max(200).optional().or(z.literal("")), website: z.string().optional(),
    }).parse(request.body || {});
    if (body.website) return reply.code(201).send({ ok: true, code: "SENT", key: "", uploads: [] });
    if (limited(String(request.ip || "local"), 5)) return reply.code(429).send({ ok: false, error: "Too many requests. Try again in a few minutes." });
    if (body.projectId && !(await playerProjects()).some((project: any) => project.id === body.projectId)) return reply.code(400).send({ ok: false, error: "Pick one of the listed projects." });
    const { request: row, key } = await createPortalRequest(prisma, {
      audience: "player", kind: body.kind, title: body.title, body: composeBody(body), category: categoryFor(body), projectId: body.projectId || null,
      contactName: body.contactName || null, contactEmail: body.contactEmail || null, ...(await routeFor(body)),
    });
    const uploads = await prepareAttachments(row.id, body.attachments);
    await notifyStudio(row, body.kind === "bug" ? "Bug report from a player" : body.kind === "help" ? "Help ticket from a player" : "Player feedback", body.title, true);
    return reply.code(201).send({ ok: true, code: row.code, key, uploads });
  });

  async function publicRequest(code: string, key: string) {
    const row = await prisma.portalRequest.findUnique({ where: { code: code.toUpperCase() } });
    return row && key && row.audience !== "client" && keyMatches(row.keyHash, key) ? row : null;
  }

  app.put("/api/portal/public/requests/:code/attachments/:attachmentId", async (request: any, reply: any) => {
    const params = z.object({ code: z.string().trim().max(20), attachmentId: z.string().max(64) }).parse(request.params);
    const query = z.object({ key: z.string().max(100), offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const row = await publicRequest(params.code, query.key);
    if (!row) return notFound(reply);
    return receiveChunk(row.id, params.attachmentId, query.offset, request.body, reply);
  });
  app.get("/api/portal/public/requests/:code/attachments/:attachmentId", async (request: any, reply: any) => {
    const params = z.object({ code: z.string().trim().max(20), attachmentId: z.string().max(64) }).parse(request.params);
    const { key } = z.object({ key: z.string().max(100).default("") }).parse(request.query || {});
    const row = await publicRequest(params.code, key);
    if (!row) return notFound(reply);
    return sendAttachment(row.id, params.attachmentId, request, reply);
  });

  app.get("/api/portal/public/requests/:code", async (request: any, reply: any) => {
    const { code } = z.object({ code: z.string().trim().toUpperCase().max(20) }).parse(request.params);
    const { key } = z.object({ key: z.string().max(100).default("") }).parse(request.query || {});
    const row = await publicRequest(code, key);
    if (!row) return notFound(reply);
    const [messages, attachments] = await Promise.all([
      prisma.portalRequestMessage.findMany({ where: { requestId: row.id }, orderBy: { createdAt: "asc" }, take: 500 }),
      prisma.portalRequestAttachment.findMany({ where: { requestId: row.id }, orderBy: { createdAt: "asc" } }),
    ]);
    let stage: string | null = null;
    if (row.kind === "application" && row.submissionId) {
      const submission = await prisma.studioFormSubmission.findUnique({ where: { id: row.submissionId }, select: { status: true } });
      stage = applicationStage(submission?.status || "submitted");
    }
    reply.header("Cache-Control", "no-store");
    return { ...publicView(row, messages), stage, attachments: attachmentList(attachments, `/api/portal/public/requests/${row.code}/attachments`) };
  });

  app.post("/api/portal/public/requests/:code/messages", async (request: any, reply: any) => {
    const { code } = z.object({ code: z.string().trim().toUpperCase().max(20) }).parse(request.params);
    const body = z.object({ key: z.string().max(100), body: z.string().trim().min(1).max(8000) }).parse(request.body || {});
    if (limited(`msg:${String(request.ip || "local")}`, 30)) return reply.code(429).send({ ok: false, error: "Slow down a little and try again." });
    const row = await publicRequest(code, body.key);
    if (!row) return notFound(reply);
    if (row.status === "closed") return reply.code(409).send({ ok: false, error: "This conversation is closed. Start a new request if you still need help." });
    const [posted] = await prisma.$transaction([
      prisma.portalRequestMessage.create({ data: { requestId: row.id, authorKind: "requester", body: body.body } }),
      prisma.portalRequest.update({ where: { id: row.id }, data: { lastActivityAt: new Date(), status: row.status === "resolved" || row.status === "waiting" ? "open" : row.status } }),
    ]);
    await notifyStudio(row, "New reply on a ticket", `${row.code} · ${row.title}`, false, posted.id);
    return { ok: true };
  });

  // ---- Client portal (signed-in client accounts) ----------------------------

  async function clientUser(request: any, reply: any) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (String(user.accountType) !== "client" || !readPortalSettings(await readSettings()).client.enabled) { notFound(reply); return null; }
    return user;
  }
  async function clientProjectIds(userId: string) {
    const memberships = await prisma.projectMembership.findMany({ where: { userId, status: "active", OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }, select: { projectId: true } });
    return memberships.map((row: any) => String(row.projectId));
  }
  // Projects a client is on: how far along, what's next, and what's been delivered.
  app.get("/api/portal/client/projects", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const ids = await clientProjectIds(user.id);
    const projects = ids.length ? await prisma.project.findMany({ where: { id: { in: ids }, archived: false }, select: { id: true, name: true, color: true, status: true, targetDate: true }, orderBy: { name: "asc" } }) : [];
    const now = new Date();
    const result = await Promise.all(projects.map(async (project: any) => {
      const [total, done, milestones, releases] = await Promise.all([
        prisma.card.count({ where: { archived: false, list: { board: { projectId: project.id, archived: false } } } }),
        prisma.card.count({ where: { archived: false, OR: [{ completedAt: { not: null } }, { list: { isDone: true } }], list: { board: { projectId: project.id, archived: false } } } }),
        prisma.timelineItem.findMany({ where: { projectId: project.id, type: "milestone" }, select: { id: true, title: true, startsAt: true }, orderBy: { startsAt: "asc" }, take: 40 }),
        prisma.deliveryRelease.findMany({ where: { projectId: project.id, status: "published", archived: false }, select: { id: true, title: true, body: true, features: true, fixes: true, publishedAt: true, build: { select: { version: true, platform: true } } }, orderBy: { publishedAt: "desc" }, take: 10 }),
      ]);
      const parse = (value: string) => { try { const list = JSON.parse(value); return Array.isArray(list) ? list.map(String).slice(0, 12) : []; } catch { return []; } };
      return {
        id: project.id, name: project.name, color: project.color, status: project.status, targetDate: project.targetDate,
        progress: { done, total },
        milestones: milestones.map((row: any) => ({ id: row.id, title: row.title, date: row.startsAt, past: new Date(row.startsAt) < now })),
        deliveries: releases.map((row: any) => ({ id: row.id, title: row.title, version: row.build?.version || "", platform: row.build?.platform || "", publishedAt: row.publishedAt, notes: row.body, features: parse(row.features), fixes: parse(row.fixes) })),
      };
    }));
    reply.header("Cache-Control", "no-store");
    return { ok: true, projects: result };
  });

  async function ticketState(cardId: string | null) {
    if (!cardId) return null;
    const card = await prisma.card.findUnique({ where: { id: cardId }, select: { title: true, archived: true, completedAt: true, list: { select: { title: true, isDone: true } } } });
    if (!card) return null;
    return { title: card.title, stage: card.list?.title || "", done: Boolean(card.list?.isDone), archived: Boolean(card.archived) };
  }

  app.get("/api/portal/client/requests", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const rows = await prisma.portalRequest.findMany({ where: { requesterUserId: user.id }, orderBy: { lastActivityAt: "desc" }, take: 200, include: { messages: { orderBy: { createdAt: "desc" }, take: 1, select: { authorKind: true } } } });
    const tickets = await Promise.all(rows.map((row: any) => ticketState(row.cardId)));
    reply.header("Cache-Control", "private, no-store");
    return { requests: rows.map((row: any, index: number) => ({ code: row.code, kind: row.kind, title: row.title, status: row.status, lastActivityAt: row.lastActivityAt, studioReplied: row.messages[0]?.authorKind === "studio", ticket: tickets[index] })) };
  });

  app.post("/api/portal/client/requests", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const body = requestFields.parse(request.body || {});
    if (body.projectId && !(await clientProjectIds(user.id)).includes(body.projectId)) return reply.code(400).send({ ok: false, error: "Pick one of your projects." });
    const { request: row } = await createPortalRequest(prisma, {
      audience: "client", kind: body.kind, title: body.title, body: composeBody(body), category: categoryFor(body), projectId: body.projectId || null,
      contactName: user.preferredName || user.displayName || user.username, contactEmail: user.email || null, requesterUserId: user.id, ...(await routeFor(body)),
    });
    const uploads = await prepareAttachments(row.id, body.attachments);
    await notifyStudio(row, `Client ${body.kind === "bug" ? "bug report" : body.kind === "help" ? "help ticket" : body.kind}`, `${user.displayName || user.username}: ${body.title}`, true);
    return reply.code(201).send({ ok: true, code: row.code, uploads });
  });

  async function clientRequest(user: any, code: string) {
    const row = await prisma.portalRequest.findUnique({ where: { code: code.toUpperCase() } });
    return row && row.requesterUserId === user.id ? row : null;
  }
  app.put("/api/portal/client/requests/:code/attachments/:attachmentId", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const params = z.object({ code: z.string().trim().max(20), attachmentId: z.string().max(64) }).parse(request.params);
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const row = await clientRequest(user, params.code);
    if (!row) return notFound(reply);
    return receiveChunk(row.id, params.attachmentId, offset, request.body, reply);
  });
  app.get("/api/portal/client/requests/:code/attachments/:attachmentId", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const params = z.object({ code: z.string().trim().max(20), attachmentId: z.string().max(64) }).parse(request.params);
    const row = await clientRequest(user, params.code);
    if (!row) return notFound(reply);
    return sendAttachment(row.id, params.attachmentId, request, reply);
  });

  app.get("/api/portal/client/requests/:code", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const { code } = z.object({ code: z.string().trim().toUpperCase().max(20) }).parse(request.params);
    const row = await clientRequest(user, code);
    if (!row) return notFound(reply);
    const [messages, attachments] = await Promise.all([
      prisma.portalRequestMessage.findMany({ where: { requestId: row.id }, orderBy: { createdAt: "asc" }, take: 500 }),
      prisma.portalRequestAttachment.findMany({ where: { requestId: row.id }, orderBy: { createdAt: "asc" } }),
    ]);
    reply.header("Cache-Control", "private, no-store");
    return { ...publicView(row, messages), stage: null, ticket: await ticketState(row.cardId), attachments: attachmentList(attachments, `/api/portal/client/requests/${row.code}/attachments`) };
  });

  app.post("/api/portal/client/requests/:code/messages", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const { code } = z.object({ code: z.string().trim().toUpperCase().max(20) }).parse(request.params);
    const body = z.object({ body: z.string().trim().min(1).max(8000) }).parse(request.body || {});
    const row = await clientRequest(user, code);
    if (!row) return notFound(reply);
    if (row.status === "closed") return reply.code(409).send({ ok: false, error: "This conversation is closed. Start a new request." });
    const [posted] = await prisma.$transaction([
      prisma.portalRequestMessage.create({ data: { requestId: row.id, authorKind: "requester", authorUserId: user.id, body: body.body } }),
      prisma.portalRequest.update({ where: { id: row.id }, data: { lastActivityAt: new Date(), status: row.status === "resolved" || row.status === "waiting" ? "open" : row.status } }),
    ]);
    await notifyStudio(row, "New reply from a client", `${row.code} · ${row.title}`, false, posted.id);
    return { ok: true };
  });

  // ---- Studio side: Tickets --------------------------------------------------

  /** Anyone with Tickets; managers see every ticket, others what's routed to them or unrouted. */
  async function ticketScope(request: any, reply: any) {
    const identity = await authorization.identityForRequest(request);
    if (!identity?.user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    const manager = Boolean(identity.decorated?.isAdmin) || authorization.hasToolPermission(identity.user, identity.role, "settings", "edit");
    if (!manager && !authorization.hasToolPermission(identity.user, identity.role, "tickets", "view")) { reply.code(403).send({ ok: false, code: "FORBIDDEN", error: "Tickets aren't open to you." }); return null; }
    const userId = String(identity.user.id);
    const [teams, employment, extra] = await Promise.all([
      prisma.studioTeamMember.findMany({ where: { userId, archived: false, team: { archived: false } }, select: { teamId: true } }),
      prisma.employment.findMany({ where: { userId, active: true }, select: { departmentId: true } }),
      prisma.userDepartment.findMany({ where: { userId }, select: { departmentId: true } }),
    ]);
    return {
      user: identity.user, manager, userId,
      teamIds: teams.map((row: any) => String(row.teamId)),
      departmentIds: [...new Set([...employment, ...extra].map((row: any) => row.departmentId).filter(Boolean).map(String))],
    };
  }
  async function visibleTicket(scope: any, id: string) {
    return prisma.portalRequest.findFirst({ where: { id, ...ticketVisibilityWhere(scope) } });
  }

  // The sidebar badge: tickets nobody has picked up, plus mine waiting on a reply.
  app.get("/api/studio/tickets/summary", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const visible = ticketVisibilityWhere(scope);
    const [unclaimed, mine] = await Promise.all([
      prisma.portalRequest.count({ where: { AND: [visible, { status: { in: ACTIVE }, assigneeUserId: null }] } }),
      prisma.portalRequest.findMany({ where: { assigneeUserId: scope.userId, status: { in: ACTIVE } }, select: { id: true, messages: { orderBy: { createdAt: "desc" }, take: 1, select: { authorKind: true } } }, take: 500 }),
    ]);
    const waiting = mine.filter((row: any) => (row.messages[0]?.authorKind || "requester") !== "studio").length;
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, unclaimed, waiting, total: unclaimed + waiting };
  });

  // Tickets coming in over time, and how long people waited for a first answer.
  app.get("/api/studio/tickets/trend", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const { days, tz } = trendQuery.parse(request.query || {});
    const window = trendWindow(days, tz);
    const visible = ticketVisibilityWhere(scope);
    const [rows, openNow] = await Promise.all([
      prisma.portalRequest.findMany({ where: { AND: [visible, { createdAt: { gte: window.since } }] }, select: { kind: true, createdAt: true, firstResponseAt: true }, orderBy: { createdAt: "desc" }, take: 20_000 }),
      prisma.portalRequest.count({ where: { AND: [visible, { status: { in: ACTIVE } }] } }),
    ]);
    const groups = new Map(Object.entries(TICKET_KIND_LABELS).map(([key, label], index) => [key, { label, slot: index + 1 }]));
    const answered = rows.filter((row: any) => row.firstResponseAt).map((row: any) => ({ day: dayIn(new Date(row.createdAt), tz), minutes: Math.max(0, Math.round((new Date(row.firstResponseAt).getTime() - new Date(row.createdAt).getTime()) / 60_000)) }));
    const current = answered.filter((row: any) => row.day >= window.first && row.day <= window.last);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, ...buildTrend(rows.map((row: any) => ({ at: new Date(row.createdAt), key: row.kind, value: 1 })), groups, window, tz), openNow,
      reply: { median: median(current.map((row: any) => row.minutes)), previous: median(answered.filter((row: any) => row.day >= window.before && row.day < window.first).map((row: any) => row.minutes)), answered: current.length,
        values: window.buckets.map((bucket) => median(current.filter((row: any) => bucketOf(row.day, window.unit) === bucket).map((row: any) => row.minutes))) } };
  });

  app.get("/api/studio/tickets", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const query = z.object({
      view: z.enum(["open", "mine", "teams", "all"]).default("open"),
      status: z.enum(["active", "done", "all"]).default("active"),
      kind: z.enum(["all", ...PORTAL_REQUEST_KINDS]).default("all"),
    }).parse(request.query || {});
    const where: any[] = [ticketVisibilityWhere(scope)];
    if (query.view === "open") where.push({ assigneeUserId: null });
    if (query.view === "mine") where.push({ assigneeUserId: scope.userId });
    if (query.view === "teams") where.push({ OR: [{ teamId: { in: scope.teamIds } }, { departmentId: { in: scope.departmentIds } }] });
    if (query.status === "active") where.push({ status: { in: ACTIVE } });
    if (query.status === "done") where.push({ status: { in: ["resolved", "closed"] } });
    if (query.kind !== "all") where.push({ kind: query.kind });
    const rows = await prisma.portalRequest.findMany({
      where: { AND: where }, orderBy: { lastActivityAt: "desc" }, take: 300,
      include: { messages: { orderBy: { createdAt: "desc" }, take: 1, select: { authorKind: true, body: true } }, _count: { select: { attachments: true } } },
    });
    const [users, teams, departments, projects] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.assigneeUserId).filter(Boolean))] as string[] } }, select: { id: true, displayName: true, preferredName: true, username: true } }),
      prisma.studioTeam.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.teamId).filter(Boolean))] as string[] } }, select: { id: true, name: true } }),
      prisma.department.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.departmentId).filter(Boolean))] as string[] } }, select: { id: true, name: true } }),
      prisma.project.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.projectId).filter(Boolean))] as string[] } }, select: { id: true, name: true } }),
    ]);
    const name = (list: any[], id: string | null) => { const found = id ? list.find((entry) => entry.id === id) : null; return found ? found.preferredName || found.displayName || found.name || found.username : null; };
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true, manager: scope.manager,
      tickets: rows.map((row: any) => ({
        id: row.id, code: row.code, audience: row.audience, kind: row.kind, category: row.category, priority: row.priority, title: row.title, status: row.status,
        contactName: row.contactName, lastActivityAt: row.lastActivityAt, createdAt: row.createdAt,
        awaitingStudio: (row.messages[0]?.authorKind || "requester") !== "studio", preview: String(row.messages[0]?.body || row.body).slice(0, 140),
        attachments: row._count.attachments,
        assignee: row.assigneeUserId ? { id: row.assigneeUserId, name: name(users, row.assigneeUserId) } : null,
        team: row.teamId ? { id: row.teamId, name: name(teams, row.teamId) } : null,
        department: row.departmentId ? { id: row.departmentId, name: name(departments, row.departmentId) } : null,
        project: row.projectId ? { id: row.projectId, name: name(projects, row.projectId) } : null,
      })),
    };
  });

  app.get("/api/studio/tickets/:id", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const visible = await visibleTicket(scope, id);
    if (!visible) return notFound(reply);
    const row = await prisma.portalRequest.findUnique({ where: { id }, include: { messages: { orderBy: { createdAt: "asc" }, take: 500 }, attachments: { orderBy: { createdAt: "asc" } } } });
    const authorIds = [...new Set(row.messages.map((message: any) => message.authorUserId).filter(Boolean))] as string[];
    const authors = authorIds.length ? await prisma.user.findMany({ where: { id: { in: authorIds } }, select: { id: true, displayName: true, username: true } }) : [];
    const authorName = new Map(authors.map((user: any) => [user.id, user.displayName || user.username]));
    const requester = row.requesterUserId ? await prisma.user.findUnique({ where: { id: row.requesterUserId }, select: { displayName: true, username: true } }) : null;
    const submission = row.submissionId ? await prisma.studioFormSubmission.findUnique({ where: { id: row.submissionId }, select: { status: true } }) : null;
    reply.header("Cache-Control", "private, no-store");
    return {
      id: row.id, code: row.code, audience: row.audience, kind: row.kind, category: row.category, priority: row.priority, title: row.title, body: row.body, status: row.status,
      contactName: row.contactName || requester?.displayName || requester?.username || null, contactEmail: row.contactEmail, projectId: row.projectId, cardId: row.cardId,
      assigneeUserId: row.assigneeUserId, teamId: row.teamId, departmentId: row.departmentId, claimedAt: row.claimedAt, firstResponseAt: row.firstResponseAt,
      submissionId: row.submissionId, stage: submission ? applicationStage(submission.status) : null, createdAt: row.createdAt,
      attachments: attachmentList(row.attachments, `/api/studio/tickets/${row.id}/attachments`),
      messages: row.messages.map((message: any) => ({ id: message.id, authorKind: message.authorKind, author: message.authorUserId ? authorName.get(message.authorUserId) || "Studio" : null, body: message.body, createdAt: message.createdAt })),
    };
  });

  app.get("/api/studio/tickets/:id/attachments/:attachmentId", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const params = z.object({ id: z.string().min(1).max(200), attachmentId: z.string().max(64) }).parse(request.params);
    if (!(await visibleTicket(scope, params.id))) return notFound(reply);
    return sendAttachment(params.id, params.attachmentId, request, reply);
  });

  app.post("/api/studio/tickets/:id/messages", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const body = z.object({ body: z.string().trim().min(1).max(8000), status: z.enum(PORTAL_REQUEST_STATUSES).optional() }).parse(request.body || {});
    const row = await visibleTicket(scope, id);
    if (!row) return notFound(reply);
    const now = new Date();
    // Answering a ticket nobody has claimed claims it.
    await prisma.$transaction([
      prisma.portalRequestMessage.create({ data: { requestId: row.id, authorKind: "studio", authorUserId: scope.userId, body: body.body } }),
      prisma.portalRequest.update({ where: { id: row.id }, data: {
        lastActivityAt: now, status: body.status || (row.status === "open" ? "waiting" : row.status),
        ...(row.firstResponseAt ? {} : { firstResponseAt: now }),
        ...(row.assigneeUserId ? {} : { assigneeUserId: scope.userId, claimedAt: now }),
      } }),
    ]);
    if (row.requesterUserId) await logActivity({ userId: scope.userId, type: "commented", entityType: "portal_request", entityId: row.id, title: "The studio replied to your request", message: row.title, metadata: { userIds: [row.requesterUserId], notifyInbox: true } }).catch(() => undefined);
    await emailReply(row, body.body);
    ticketsChanged(row.id);
    return { ok: true };
  });

  // Status, priority, and who has it: a person (claim), a team or a department.
  app.patch("/api/studio/tickets/:id", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const body = z.object({
      status: z.enum(PORTAL_REQUEST_STATUSES).optional(),
      priority: z.enum(TICKET_PRIORITIES).optional(),
      assigneeUserId: z.string().max(200).nullable().optional(),
      teamId: z.string().max(200).nullable().optional(),
      departmentId: z.string().max(200).nullable().optional(),
    }).strict().parse(request.body || {});
    const row = await visibleTicket(scope, id);
    if (!row) return notFound(reply);
    // Anyone can claim or let go; handing it to someone else or re-routing takes a manager or the current holder.
    const reassigning = body.assigneeUserId !== undefined && body.assigneeUserId !== null && body.assigneeUserId !== scope.userId;
    const rerouting = body.teamId !== undefined || body.departmentId !== undefined;
    if ((reassigning || rerouting) && !scope.manager && row.assigneeUserId && row.assigneeUserId !== scope.userId) return reply.code(403).send({ ok: false, error: "Only whoever has this ticket, or a manager, can hand it on." });
    if (body.assigneeUserId) {
      const person = await prisma.user.findFirst({ where: { id: body.assigneeUserId, archived: false }, select: { id: true } });
      if (!person) return reply.code(400).send({ ok: false, error: "That person isn't available." });
    }
    if (body.teamId && !(await prisma.studioTeam.findFirst({ where: { id: body.teamId, archived: false }, select: { id: true } }))) return reply.code(400).send({ ok: false, error: "That team doesn't exist." });
    if (body.departmentId && !(await prisma.department.findFirst({ where: { id: body.departmentId, archived: false }, select: { id: true } }))) return reply.code(400).send({ ok: false, error: "That department doesn't exist." });
    const updated = await prisma.portalRequest.update({ where: { id }, data: {
      ...(body.status ? { status: body.status } : {}),
      ...(body.priority ? { priority: body.priority } : {}),
      ...(body.assigneeUserId !== undefined ? { assigneeUserId: body.assigneeUserId, claimedAt: body.assigneeUserId ? new Date() : null } : {}),
      ...(body.teamId !== undefined ? { teamId: body.teamId } : {}),
      ...(body.departmentId !== undefined ? { departmentId: body.departmentId } : {}),
      lastActivityAt: new Date(),
    } });
    if (body.assigneeUserId && body.assigneeUserId !== scope.userId) await logActivity({ userId: scope.userId, type: "assigned", entityType: "portal_request", entityId: id, title: "A ticket was handed to you", message: `${row.code} · ${row.title}`, metadata: { userIds: [body.assigneeUserId], notifyInbox: true, notificationSignal: "assigned", requiresAction: true } }).catch(() => undefined);
    ticketsChanged(id);
    return { ok: true, status: updated.status, assigneeUserId: updated.assigneeUserId };
  });

  // Turn a request into a card on a project's board, linked both ways.
  app.post("/api/studio/tickets/:id/card", async (request: any, reply: any) => {
    const scope = await ticketScope(request, reply);
    if (!scope) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const { projectId } = z.object({ projectId: z.string().min(1) }).parse(request.body || {});
    const row = await visibleTicket(scope, id);
    if (!row) return notFound(reply);
    if (row.cardId) return reply.code(409).send({ ok: false, error: "This ticket already has a card." });
    const board = await prisma.board.findFirst({ where: { projectId, archived: false }, orderBy: { createdAt: "asc" }, include: { lists: { where: { archived: false, isDone: false }, orderBy: { position: "asc" }, take: 1 } } });
    const list = board?.lists?.[0];
    if (!board || !list) return reply.code(409).send({ ok: false, error: "That project has no board with an open list." });
    const last = await prisma.card.findFirst({ where: { listId: list.id }, orderBy: { position: "desc" }, select: { position: true } });
    const card = await prisma.card.create({ data: {
      listId: list.id, title: row.title.slice(0, 200), workItemKind: "ticket", priority: row.kind === "bug" ? "high" : "medium", position: (last?.position ?? -1) + 1,
      description: `${row.body}\n\n— ${row.audience === "player" ? "Player" : "Client"} ${row.kind} ${row.code}${row.contactName ? ` from ${row.contactName}` : ""}`,
    } });
    await prisma.portalRequest.update({ where: { id: row.id }, data: { cardId: card.id, projectId, status: row.status === "open" ? "in_progress" : row.status } });
    await logActivity({ userId: scope.userId, projectId, boardId: board.id, type: "created", entityType: "card", entityId: card.id, title: card.title, message: `Card from ticket ${row.code}` });
    ticketsChanged(id);
    return { ok: true, cardId: card.id, boardId: board.id };
  });

  return {
    /** A ticket made somewhere else (an application) tells its inbox's subscribers. */
    async ticketCreated(row: any, alreadyNotified: string[] = []) {
      await notifySubscribers(row, alreadyNotified).catch(() => undefined);
      ticketsChanged(row.id);
    },
  };
}
