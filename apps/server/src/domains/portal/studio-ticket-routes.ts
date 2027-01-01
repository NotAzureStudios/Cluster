import { z } from "zod";
import {
  CLUSTER_CONTACT_REASONS, CLUSTER_TICKET_ACTIVE, CLUSTER_TICKET_DONE, CLUSTER_TICKET_KIND_INFO, CLUSTER_TICKET_KINDS, CLUSTER_TICKET_LIMITS, clusterTicketCode, clusterTicketKind, clusterTicketStatus, clusterTicketStatuses, clusterTicketStatusLabel, fillTicketReply, parseClusterTicketCode,
} from "@cluster/shared";
import { attachmentsSchema } from "../../core/chunked-attachments.js";
import { openText } from "../../core/sealed-text.js";
import { person, personName, personSelect, type ChatCore } from "../chat/chat-core.js";
import { bucketOf, buildTrend, dayIn, median, trendQuery, trendWindow } from "../../core/trend-series.js";
import { isExternalAccount } from "./portal-boundary.js";
import { applicationStage, contactReasonLabel, readDetail, type TicketService } from "./ticket-service.js";

/** Tickets inside the studio: the list, one ticket, and everything done to it. */
type Deps = { app: any; prisma: any; authorization: any; chat: ChatCore; tickets: TicketService; logActivity: (input: any) => Promise<unknown> };
const id = z.string().min(1).max(200), idParam = z.object({ id });
const PRIORITIES = ["low", "normal", "high", "urgent"] as const;

export function registerStudioTicketRoutes({ app, prisma, authorization, chat, tickets, logActivity }: Deps) {
  const notFound = (reply: any) => reply.code(404).send({ ok: false, code: "NOT_FOUND", error: "Not found." });
  const refuse = (reply: any, error: string, code = 400) => reply.code(code).send({ ok: false, error });

  /** Anyone with Tickets; managers see every ticket, others what's theirs or not routed yet. */
  async function viewer(request: any, reply: any) {
    const identity = await authorization.identityForRequest(request);
    if (!identity?.user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    const scope = await tickets.scopeFor(identity.decorated || identity.user);
    if (!scope) { reply.code(403).send({ ok: false, code: "FORBIDDEN", error: "Tickets aren't open to you." }); return null; }
    return { ...scope, user: identity.user };
  }
  async function open(request: any, reply: any) {
    const scope = await viewer(request, reply);
    if (!scope) return null;
    const row = await prisma.portalRequest.findFirst({ where: { AND: [{ id: idParam.parse(request.params).id }, tickets.visibleWhere(scope)] } });
    if (!row) { notFound(reply); return null; }
    return { scope, row };
  }
  const by = async (model: any, ids: any[], select: any) => { const wanted = [...new Set(ids.filter(Boolean))]; return new Map<string, any>((wanted.length ? await model.findMany({ where: { id: { in: wanted } }, select }) : []).map((entry: any) => [String(entry.id), entry])); };

  /** A row in any list of tickets. */
  async function listed(rows: any[]) {
    const [users, teams, departments, projects, last] = await Promise.all([
      by(prisma.user, rows.map((row) => row.assigneeUserId), personSelect), by(prisma.studioTeam, rows.map((row) => row.teamId), { id: true, name: true }), by(prisma.department, rows.map((row) => row.departmentId), { id: true, name: true }), by(prisma.project, rows.map((row) => row.projectId), { id: true, name: true }),
      prisma.chatMessage.findMany({ where: { conversationId: { in: rows.map((row) => row.conversationId).filter(Boolean) }, deletedAt: null, kind: { in: ["message", "note"] } }, distinct: ["conversationId"], orderBy: [{ conversationId: "asc" }, { createdAt: "desc" }], select: { conversationId: true, body: true, attachments: { select: { id: true } } } }),
    ]);
    const latest = new Map<string, any>(last.map((entry: any) => [String(entry.conversationId), entry])), named = (map: Map<string, any>, key: string | null) => key && map.get(key) ? { id: key, name: map.get(key).name } : null;
    return rows.map((row) => ({
      id: row.id, number: row.number, code: clusterTicketCode(row.number), audience: row.audience, kind: row.kind, category: row.kind === "contact" ? contactReasonLabel(row.category) : row.category, priority: row.priority, title: row.title, status: row.status,
      statusLabel: clusterTicketStatusLabel(row.kind, row.status, row.fixedIn), tone: clusterTicketStatus(row.kind, row.status).tone, done: !CLUSTER_TICKET_ACTIVE.includes(row.status), visibility: row.visibility, votes: row.votes,
      contactName: row.contactName, contactCompany: row.contactCompany, lastActivityAt: row.lastActivityAt, createdAt: row.createdAt, awaitingStudio: row.lastFrom !== "studio" && CLUSTER_TICKET_ACTIVE.includes(row.status),
      preview: openText(latest.get(String(row.conversationId))?.body || "").slice(0, 140), attachments: latest.get(String(row.conversationId))?.attachments.length || 0, cardId: row.cardId, conversationId: row.conversationId,
      assignee: row.assigneeUserId && users.get(row.assigneeUserId) ? person(users.get(row.assigneeUserId)) : null, team: named(teams, row.teamId), department: named(departments, row.departmentId), project: named(projects, row.projectId),
    }));
  }

  // The badge: tickets nobody has picked up, plus mine waiting on a reply, plus what waits to be shown.
  app.get("/api/studio/tickets/summary", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const active = { status: { in: CLUSTER_TICKET_ACTIVE } };
    const [unclaimed, waiting, held] = await Promise.all([
      prisma.portalRequest.count({ where: { AND: [tickets.visibleWhere(scope), active, { assigneeUserId: null }] } }),
      prisma.portalRequest.count({ where: { AND: [active, { pending: false, assigneeUserId: scope.userId, lastFrom: { not: "studio" } }] } }),
      prisma.portalRequest.count({ where: { AND: [tickets.visibleWhere(scope), active, { visibility: "held" }] } }),
    ]);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, unclaimed, waiting, held, total: unclaimed + waiting };
  });

  // Tickets coming in over time, and how long people waited for a first answer.
  app.get("/api/studio/tickets/trend", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const { days, tz } = trendQuery.parse(request.query || {}), window = trendWindow(days, tz), visible = tickets.visibleWhere(scope);
    const [rows, openNow] = await Promise.all([
      prisma.portalRequest.findMany({ where: { AND: [visible, { createdAt: { gte: window.since } }] }, select: { kind: true, createdAt: true, firstResponseAt: true }, orderBy: { createdAt: "desc" }, take: 20_000 }),
      prisma.portalRequest.count({ where: { AND: [visible, { status: { in: CLUSTER_TICKET_ACTIVE } }] } }),
    ]);
    const groups = new Map(CLUSTER_TICKET_KINDS.map((kind, index) => [kind as string, { label: CLUSTER_TICKET_KIND_INFO[kind].plural, slot: index + 1 }]));
    const answered = rows.filter((row: any) => row.firstResponseAt).map((row: any) => ({ day: dayIn(new Date(row.createdAt), tz), minutes: Math.max(0, Math.round((new Date(row.firstResponseAt).getTime() - new Date(row.createdAt).getTime()) / 60_000)) }));
    const current = answered.filter((row: any) => row.day >= window.first && row.day <= window.last);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, ...buildTrend(rows.map((row: any) => ({ at: new Date(row.createdAt), key: row.kind, value: 1 })), groups, window, tz), openNow,
      reply: { median: median(current.map((row: any) => row.minutes)), previous: median(answered.filter((row: any) => row.day >= window.before && row.day < window.first).map((row: any) => row.minutes)), answered: current.length,
        values: window.buckets.map((bucket) => median(current.filter((row: any) => bucketOf(row.day, window.unit) === bucket).map((row: any) => row.minutes))) } };
  });

  app.get("/api/studio/tickets", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const query = z.object({
      view: z.enum(["open", "mine", "teams", "held", "all"]).default("open"), status: z.enum(["active", "done", "all"]).default("active"), kind: z.enum(["all", ...CLUSTER_TICKET_KINDS]).default("all"),
      projectId: z.string().max(200).optional(), contactId: z.string().max(200).optional(), q: z.string().trim().max(120).default(""), sort: z.enum(["recent", "votes", "new"]).default("recent"),
    }).parse(request.query || {});
    const where: any[] = [tickets.visibleWhere(scope)], code = parseClusterTicketCode(query.q);
    if (query.view === "open") where.push({ assigneeUserId: null });
    if (query.view === "mine") where.push({ assigneeUserId: scope.userId });
    if (query.view === "held") where.push({ visibility: "held" });
    if (query.view === "teams") where.push({ OR: [{ teamId: { in: scope.teamIds } }, { departmentId: { in: scope.departmentIds } }] });
    if (query.status !== "all") where.push({ status: { in: query.status === "active" ? CLUSTER_TICKET_ACTIVE : CLUSTER_TICKET_DONE } });
    if (query.kind !== "all") where.push({ kind: query.kind });
    if (query.projectId) where.push({ projectId: query.projectId });
    if (query.contactId) where.push({ contactId: query.contactId });
    if (query.q) where.push(code ? { number: code.number } : { OR: ["title", "publicBody", "contactName", "contactCompany", "contactEmail"].map((field) => ({ [field]: { contains: query.q, mode: "insensitive" } })) });
    const rows = await prisma.portalRequest.findMany({ where: { AND: where }, orderBy: query.sort === "votes" ? [{ votes: "desc" }, { number: "desc" }] : query.sort === "new" ? { number: "desc" } : { lastActivityAt: "desc" }, take: 300 });
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, manager: scope.manager, tickets: await listed(rows) };
  });

  /** Write one down for a player, or list a bug of your own. */
  app.post("/api/studio/tickets", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const body = z.object({
      kind: z.enum(["bug", "idea", "support", "contact", "request"]), title: z.string().trim().min(1).max(CLUSTER_TICKET_LIMITS.title), body: z.string().trim().max(8000).default(""), projectId: z.string().max(200).nullable().default(null), version: z.string().trim().max(40).default(""), platform: z.string().trim().max(40).default(""),
      public: z.boolean().default(false), contactId: z.string().max(200).nullable().default(null), contactName: z.string().trim().max(120).default(""), contactEmail: z.string().trim().email().max(200).or(z.literal("")).default(""), files: attachmentsSchema(CLUSTER_TICKET_LIMITS.files),
    }).strict().parse(request.body || {});
    if (body.projectId && !(await authorization.requireProject(request, reply, body.projectId, "view"))) return;
    const created = await tickets.open({ ...body, audience: "studio", authorId: scope.userId, keepPrivate: !body.public, notified: [scope.userId] });
    return reply.code(201).send({ ok: true, id: created.row.id, number: created.row.number, code: clusterTicketCode(created.row.number), uploads: created.uploads });
  });

  // Straight to one by its number, for "#142" anywhere.
  app.get("/api/studio/tickets/number/:number", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const { number } = z.object({ number: z.coerce.number().int().min(1).max(999_999_999) }).parse(request.params);
    const row = await prisma.portalRequest.findFirst({ where: { AND: [{ number }, tickets.visibleWhere(scope)] } });
    return row ? { ok: true, ticket: (await listed([row]))[0] } : notFound(reply);
  });

  app.get("/api/studio/tickets/:id", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { row, scope } = found;
    const [summary, followers, duplicateOf, duplicates, events, requester, submission, card, messages] = await Promise.all([
      listed([row]), prisma.portalRequestFollow.count({ where: { requestId: row.id, confirmedAt: { not: null } } }), row.duplicateOfId ? prisma.portalRequest.findUnique({ where: { id: row.duplicateOfId }, select: { id: true, number: true, title: true } }) : null, prisma.portalRequest.findMany({ where: { duplicateOfId: row.id }, select: { id: true, number: true, title: true }, orderBy: { number: "asc" }, take: 50 }),
      prisma.portalRequestEvent.findMany({ where: { requestId: row.id }, orderBy: { createdAt: "asc" }, take: 200 }), row.requesterUserId ? prisma.user.findUnique({ where: { id: row.requesterUserId }, select: personSelect }) : null,
      row.submissionId ? prisma.studioFormSubmission.findUnique({ where: { id: row.submissionId }, select: { status: true, formId: true } }) : null,
      row.cardId ? prisma.card.findUnique({ where: { id: row.cardId }, select: { id: true, title: true, archived: true, list: { select: { title: true, isDone: true, board: { select: { id: true, name: true, projectId: true } } } } } }) : null,
      prisma.chatMessage.findMany({ where: { conversationId: row.conversationId, deletedAt: null, kind: { in: ["message", "note"] } }, orderBy: { createdAt: "desc" }, take: 500, include: { author: { select: personSelect }, attachments: { orderBy: { createdAt: "asc" } } } }),
    ]);
    const actors = await by(prisma.user, events.map((event: any) => event.actorUserId), personSelect), link = (entry: any) => entry && { id: entry.id, code: clusterTicketCode(entry.number), title: entry.title };
    const attachments = (message: any) => chat.serialize({ ...message, reactions: [], pollVotes: [] }, scope.userId, new Map(), row);
    reply.header("Cache-Control", "private, no-store");
    return {
      ...summary[0], contactName: row.contactName || (requester ? personName(requester) : null), contactEmail: row.contactEmail, contactId: row.contactId, projectId: row.projectId, version: row.version, platform: row.platform, fixedIn: row.fixedIn, heldReason: row.heldReason, publicTitle: row.publicTitle, publicBody: row.publicBody,
      assigneeUserId: row.assigneeUserId, teamId: row.teamId, departmentId: row.departmentId, claimedAt: row.claimedAt, firstResponseAt: row.firstResponseAt, submissionId: row.submissionId, formId: submission?.formId || null, stage: submission ? applicationStage(submission.status) : null, hasSender: Boolean(row.senderHash), followers,
      statuses: clusterTicketStatuses(row.kind), duplicateOf: link(duplicateOf), duplicates: duplicates.map(link), card: card && !card.archived ? { id: card.id, title: card.title, list: card.list?.title || "", done: Boolean(card.list?.isDone), boardId: card.list?.board?.id, boardName: card.list?.board?.name, projectId: card.list?.board?.projectId } : null,
      history: events.map((event: any) => ({ id: event.id, type: event.type, at: event.createdAt, public: event.public, by: event.actorUserId && actors.get(event.actorUserId) ? personName(actors.get(event.actorUserId)) : null, ...readDetail(event.detail) })),
      messages: messages.reverse().map((message: any) => { const view = attachments(message), studio = message.author ? !isExternalAccount(message.author) : view.author.id === "studio"; return { id: message.id, authorKind: studio ? "studio" : "requester", author: studio ? view.author.name : null, note: message.kind === "note", body: view.body, createdAt: message.createdAt, attachments: view.attachments, files: view.files }; }),
    };
  });

  // Answers written once and used again. Everyone with Tickets can use and add them.
  const replyBody = z.object({ title: z.string().trim().min(1, "Give it a name.").max(80), body: z.string().trim().min(1, "Write the answer.").max(8000) }).strict();
  app.get("/api/studio/ticket-replies", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const { conversationId } = z.object({ conversationId: z.string().max(200).optional() }).parse(request.query || {});
    const ticket = conversationId ? await prisma.portalRequest.findFirst({ where: { AND: [{ conversationId }, tickets.visibleWhere(scope)] } }) : null;
    const [rows, project, requester] = await Promise.all([
      prisma.ticketReply.findMany({ orderBy: [{ uses: "desc" }, { title: "asc" }], take: 500 }), ticket?.projectId ? prisma.project.findUnique({ where: { id: ticket.projectId }, select: { name: true, externalName: true } }) : null,
      ticket?.requesterUserId ? prisma.user.findUnique({ where: { id: ticket.requesterUserId }, select: personSelect }) : null,
    ]);
    const facts = ticket ? { name: String(ticket.contactName || (requester ? personName(requester) : "")).split(/\s+/)[0] || "", ticket: clusterTicketCode(ticket.number), project: project?.externalName || project?.name || "", version: ticket.fixedIn || ticket.version || "", me: personName(scope.user) } : null;
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, replies: rows.map((row: any) => ({ id: row.id, title: row.title, body: row.body, text: facts ? fillTicketReply(row.body, facts) : row.body, canEdit: scope.manager || row.createdById === scope.userId })) };
  });
  app.post("/api/studio/ticket-replies", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const row = await prisma.ticketReply.create({ data: { ...replyBody.parse(request.body || {}), createdById: scope.userId } });
    return reply.code(201).send({ ok: true, id: row.id });
  });
  /** Whoever wrote one, or a manager, changes or removes it. */
  async function ownReply(request: any, reply: any) {
    const scope = await viewer(request, reply);
    if (!scope) return null;
    const row = await prisma.ticketReply.findUnique({ where: { id: idParam.parse(request.params).id } });
    if (!row) { notFound(reply); return null; }
    if (!scope.manager && row.createdById !== scope.userId) { refuse(reply, "Only whoever wrote it, or a manager, can change it.", 403); return null; }
    return row;
  }
  app.patch("/api/studio/ticket-replies/:id", async (request: any, reply: any) => {
    const row = await ownReply(request, reply);
    if (!row) return;
    await prisma.ticketReply.update({ where: { id: row.id }, data: replyBody.parse(request.body || {}) });
    return { ok: true };
  });
  app.delete("/api/studio/ticket-replies/:id", async (request: any, reply: any) => {
    const row = await ownReply(request, reply);
    if (!row) return;
    await prisma.ticketReply.deleteMany({ where: { id: row.id } });
    return { ok: true };
  });
  // The ones used most come first.
  app.post("/api/studio/ticket-replies/:id/used", async (request: any, reply: any) => {
    if (!(await viewer(request, reply))) return;
    await prisma.ticketReply.updateMany({ where: { id: idParam.parse(request.params).id }, data: { uses: { increment: 1 } } });
    return { ok: true };
  });

  // An answer, or a note only the studio reads.
  app.post("/api/studio/tickets/:id/messages", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { row, scope } = found, body = z.object({ body: z.string().trim().max(8000).default(""), note: z.boolean().default(false), status: z.string().max(40).optional(), files: attachmentsSchema(10) }).strict().parse(request.body || {});
    if (!body.body && !body.files.length) return refuse(reply, "Write something first.");
    if (body.status && !clusterTicketStatuses(row.kind).some((status) => status.id === body.status)) return refuse(reply, "That status isn't one this ticket can have.");
    const sent = await chat.post({ conversationId: row.conversationId, authorId: scope.userId, body: body.body, kind: body.note ? "note" : "message", files: body.files });
    if (!body.note) await tickets.studioWrote(row, scope.user, body.body, body.status); else tickets.changed(row.id);
    return { ok: true, id: sent.id, uploads: sent.uploads };
  });

  app.patch("/api/studio/tickets/:id", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { scope } = found;
    let { row } = found;
    const body = z.object({
      status: z.string().max(40).optional(), fixedIn: z.string().trim().max(40).nullable().optional(), priority: z.enum(PRIORITIES).optional(), title: z.string().trim().min(1).max(CLUSTER_TICKET_LIMITS.title).optional(), kind: z.enum(CLUSTER_TICKET_KINDS).optional(),
      visibility: z.enum(["public", "private"]).optional(), publicTitle: z.string().trim().min(1).max(CLUSTER_TICKET_LIMITS.title).optional(), publicBody: z.string().trim().max(8000).optional(), projectId: z.string().max(200).nullable().optional(), version: z.string().trim().max(40).nullable().optional(), platform: z.string().trim().max(40).nullable().optional(),
      contactId: z.string().max(200).nullable().optional(), assigneeUserId: z.string().max(200).nullable().optional(), teamId: z.string().max(200).nullable().optional(), departmentId: z.string().max(200).nullable().optional(),
    }).strict().parse(request.body || {});
    // Anyone can claim or let go; handing it to someone else takes a manager or whoever has it.
    const reassigning = body.assigneeUserId && body.assigneeUserId !== scope.userId, rerouting = body.teamId !== undefined || body.departmentId !== undefined;
    if ((reassigning || rerouting) && !scope.manager && row.assigneeUserId && row.assigneeUserId !== scope.userId) return refuse(reply, "Only whoever has this ticket, or a manager, can hand it on.", 403);
    if (body.assigneeUserId) { const target = await prisma.user.findFirst({ where: { id: body.assigneeUserId, archived: false }, select: { id: true, accountType: true } }); if (!target || isExternalAccount(target)) return refuse(reply, "That person isn't available."); }
    if (body.teamId && !(await prisma.studioTeam.findFirst({ where: { id: body.teamId, archived: false }, select: { id: true } }))) return refuse(reply, "That team doesn't exist.");
    if (body.departmentId && !(await prisma.department.findFirst({ where: { id: body.departmentId, archived: false }, select: { id: true } }))) return refuse(reply, "That department doesn't exist.");
    if (body.kind && body.kind !== row.kind) {
      if (row.submissionId || body.kind === "application") return refuse(reply, "Applications stay applications.");
      row = await tickets.changeKind(row, body.kind, scope.userId);
    }
    if (body.status && !clusterTicketStatuses(row.kind).some((status) => status.id === body.status)) return refuse(reply, "That status isn't one this ticket can have.");
    if (body.projectId && !(await prisma.project.findUnique({ where: { id: body.projectId }, select: { id: true } }))) return refuse(reply, "That project doesn't exist.");
    const plain = { priority: body.priority, title: body.title, projectId: body.projectId, version: body.version, platform: body.platform, contactId: body.contactId, ...(body.visibility === undefined ? { publicTitle: body.publicTitle, publicBody: body.publicBody } : {}) };
    if (Object.values(plain).some((value) => value !== undefined)) { row = await prisma.portalRequest.update({ where: { id: row.id }, data: plain }); tickets.changed(row.id); }
    if (body.visibility && (body.visibility !== row.visibility || body.publicTitle !== undefined)) {
      if (body.visibility === "public" && !CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)].listed) return refuse(reply, "Only bugs and ideas can be public. Change its type first.");
      // Nothing written privately shows by itself: the studio writes what the page says.
      if (body.visibility === "public" && !(body.publicTitle || row.publicTitle)) return refuse(reply, "Write the title and text the public page shows.");
      row = await tickets.setVisibility(row, { visibility: body.visibility, publicTitle: body.publicTitle, publicBody: body.publicBody }, scope.userId);
    }
    if (body.assigneeUserId !== undefined || rerouting) row = await tickets.transfer(row, { ...(body.assigneeUserId !== undefined ? { assigneeUserId: body.assigneeUserId } : {}), ...(body.teamId !== undefined ? { teamId: body.teamId } : {}), ...(body.departmentId !== undefined ? { departmentId: body.departmentId } : {}) }, scope.user);
    if (body.status || body.fixedIn !== undefined) row = await tickets.setStatus(row, { status: body.status || row.status, fixedIn: body.fixedIn }, scope.userId);
    return { ok: true, status: row.status, assigneeUserId: row.assigneeUserId };
  });

  app.post("/api/studio/tickets/:id/merge", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { number } = z.object({ number: z.number().int().min(1) }).strict().parse(request.body || {});
    const target = await prisma.portalRequest.findFirst({ where: { AND: [{ number }, tickets.visibleWhere(found.scope)] } });
    if (!target) return refuse(reply, `There's no ${clusterTicketCode(number)} you can see.`);
    if (target.id === found.row.id || target.duplicateOfId === found.row.id) return refuse(reply, "A ticket can't be a duplicate of itself.");
    if (![found.row, target].every((row) => CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)].listed)) return refuse(reply, "Only bugs and ideas can be merged.");
    await tickets.mergeInto(found.row, target, found.scope.userId);
    return { ok: true };
  });

  // A link that opens this ticket for its owner. `renew` stops the old one.
  app.post("/api/studio/tickets/:id/link", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { renew } = z.object({ renew: z.boolean().default(false) }).strict().parse(request.body || {});
    if (found.row.audience === "client") return { ok: true, link: await tickets.linkFor(found.row), key: "" };
    if (renew || !tickets.readKey(found.row)) return { ok: true, ...(await tickets.renewKey(found.row.id)) };
    return { ok: true, key: tickets.readKey(found.row), link: await tickets.linkFor(found.row) };
  });

  // Stop someone writing in again, by email or by connection.
  app.post("/api/studio/tickets/:id/block", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { kind } = z.object({ kind: z.enum(["email", "sender"]) }).strict().parse(request.body || {}), value = kind === "email" ? String(found.row.contactEmail || "").toLowerCase() : found.row.senderHash;
    if (!value) return refuse(reply, kind === "email" ? "This ticket has no email." : "Where this came from wasn't kept.");
    const label = kind === "email" ? value : `Connection behind ${clusterTicketCode(found.row.number)}`;
    await prisma.portalBlock.upsert({ where: { kind_value: { kind, value } }, create: { kind, value, label, createdById: found.scope.userId }, update: {} });
    return { ok: true, label };
  });
  app.get("/api/admin/portal/blocks", async (request: any, reply: any) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    return { ok: true, blocks: await prisma.portalBlock.findMany({ orderBy: { createdAt: "desc" }, take: 500, select: { id: true, kind: true, label: true, createdAt: true } }) };
  });
  app.post("/api/admin/portal/blocks", async (request: any, reply: any) => {
    const admin = await authorization.requireAdmin(request, reply);
    if (!admin) return;
    const { email } = z.object({ email: z.string().trim().toLowerCase().max(200).regex(/^[^\s@]*@[^\s@]+\.[a-z]{2,}$/, "Write an email, or @domain.com for everyone there.") }).strict().parse(request.body || {});
    await prisma.portalBlock.upsert({ where: { kind_value: { kind: "email", value: email } }, create: { kind: "email", value: email, label: email, createdById: admin.id }, update: {} });
    return { ok: true };
  });
  app.delete("/api/admin/portal/blocks/:id", async (request: any, reply: any) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    await prisma.portalBlock.deleteMany({ where: { id: idParam.parse(request.params).id } });
    return { ok: true };
  });

  // Spam goes for good, with everything said in it. Its number isn't used again.
  app.delete("/api/studio/tickets/:id", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    if (!found.scope.manager) return refuse(reply, "Only a manager can delete a ticket.", 403);
    if (found.row.submissionId) return refuse(reply, "Delete the application itself in Forms.");
    while (await chat.erase({ conversationId: found.row.conversationId })) { /* 500 at a time */ }
    await prisma.portalRequest.delete({ where: { id: found.row.id } });
    await prisma.chatConversation.deleteMany({ where: { id: found.row.conversationId } });
    await logActivity({ userId: found.scope.userId, type: "deleted", entityType: "portal_request", entityId: found.row.id, title: `${clusterTicketCode(found.row.number)} deleted` });
    tickets.changed(found.row.id);
    return { ok: true };
  });

  // ---- Cards -------------------------------------------------------------------
  /** On a board: as a new card, or on one that's already there. From then on the card moves the ticket. */
  app.post("/api/studio/tickets/:id/card", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    const { row, scope } = found, body = z.object({ projectId: id.optional(), boardId: id.optional(), listId: id.optional(), cardId: id.optional() }).strict().parse(request.body || {});
    if (body.cardId) {
      if (!(await authorization.requireCard(request, reply, body.cardId, "contribute"))) return;
      await prisma.portalRequest.update({ where: { id: row.id }, data: { cardId: body.cardId, cardStage: null } });
      await tickets.followCards([body.cardId]);
      tickets.changed(row.id);
      return { ok: true, cardId: body.cardId };
    }
    if (row.cardId && await prisma.card.findFirst({ where: { id: row.cardId, archived: false }, select: { id: true } })) return refuse(reply, "This ticket already has a card.", 409);
    const board = await prisma.board.findFirst({ where: { archived: false, ...(body.listId ? { lists: { some: { id: body.listId } } } : body.boardId ? { id: body.boardId } : { projectId: body.projectId || row.projectId || "" }) }, orderBy: { createdAt: "asc" }, include: { lists: { where: { archived: false }, orderBy: { position: "asc" } } } });
    const list = body.listId ? board?.lists.find((entry: any) => entry.id === body.listId) : board?.lists.find((entry: any) => !entry.isDone);
    if (!board || !list) return refuse(reply, "There's no board with an open list there.", 409);
    if (!(await authorization.requireProject(request, reply, board.projectId, "contribute"))) return;
    const [last, first] = await Promise.all([prisma.card.findFirst({ where: { listId: list.id }, orderBy: { position: "desc" }, select: { position: true } }), prisma.chatMessage.findFirst({ where: { conversationId: row.conversationId, kind: "message", deletedAt: null }, orderBy: { createdAt: "asc" }, select: { body: true } })]);
    const card = await prisma.card.create({ data: {
      listId: list.id, title: row.title.slice(0, 200), workItemKind: "ticket", priority: row.kind === "bug" || ["high", "urgent"].includes(row.priority) ? "high" : "medium", position: (last?.position ?? -1) + 1,
      description: [row.publicBody || openText(first?.body || ""), [row.version, row.platform].filter(Boolean).join(" · ")].filter(Boolean).join("\n\n"),
    } });
    await prisma.portalRequest.update({ where: { id: row.id }, data: { cardId: card.id, cardStage: "todo", projectId: row.projectId || board.projectId } });
    if (row.kind === "bug" && row.status === "new") await tickets.setStatus(row, { status: "confirmed" }, scope.userId);
    if (row.kind === "idea" && row.status === "new") await tickets.setStatus(row, { status: "planned" }, scope.userId);
    if (row.status === "open") await tickets.setStatus(row, { status: "in_progress" }, scope.userId);
    await logActivity({ userId: scope.userId, projectId: board.projectId, boardId: board.id, cardId: card.id, type: "created", entityType: "card", entityId: card.id, title: card.title, message: `Card from ${clusterTicketCode(row.number)}` });
    tickets.changed(row.id);
    return { ok: true, cardId: card.id, boardId: board.id, projectId: board.projectId };
  });
  app.delete("/api/studio/tickets/:id/card", async (request: any, reply: any) => {
    const found = await open(request, reply);
    if (!found) return;
    await prisma.portalRequest.update({ where: { id: found.row.id }, data: { cardId: null, cardStage: null } });
    tickets.changed(found.row.id);
    return { ok: true };
  });
  // Tickets on a card, for the card itself. Anyone on the project sees which; opening one still takes Tickets.
  app.get("/api/cards/:id/tickets", async (request: any, reply: any) => {
    const cardId = idParam.parse(request.params).id;
    if (!(await authorization.requireCard(request, reply, cardId, "view"))) return;
    const rows = await prisma.portalRequest.findMany({ where: { cardId, pending: false }, orderBy: { number: "asc" }, take: 50 });
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, tickets: rows.map((row: any) => ({ id: row.id, number: row.number, code: clusterTicketCode(row.number), kind: row.kind, title: row.title, status: row.status, statusLabel: clusterTicketStatusLabel(row.kind, row.status, row.fixedIn), tone: clusterTicketStatus(row.kind, row.status).tone, votes: row.votes })) };
  });

  // Where a ticket can go: the people who have Tickets, the teams and the departments.
  app.get("/api/studio/tickets-routes", async (request: any, reply: any) => {
    const scope = await viewer(request, reply);
    if (!scope) return;
    const [users, teams, departments] = await Promise.all([
      prisma.user.findMany({ where: { archived: false, accountType: "employee" }, select: personSelect, orderBy: { username: "asc" }, take: 500 }),
      prisma.studioTeam.findMany({ where: { archived: false }, select: { id: true, name: true, color: true }, orderBy: { name: "asc" }, take: 300 }), prisma.department.findMany({ where: { archived: false }, select: { id: true, name: true, color: true }, orderBy: { name: "asc" }, take: 300 }),
    ]);
    return { ok: true, people: users.map(person), teams, departments, reasons: CLUSTER_CONTACT_REASONS, me: scope.userId, manager: scope.manager };
  });
}
