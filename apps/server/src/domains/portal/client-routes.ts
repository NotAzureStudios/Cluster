import { z } from "zod";
import { CLUSTER_TICKET_LIMITS, clusterTicketCode, clusterTicketStatus } from "@cluster/shared";
import { attachmentsSchema } from "../../core/chunked-attachments.js";
import type { ChatCore } from "../chat/chat-core.js";
import { outsideFile, outsideMessages, outsideStatusLabel } from "./outside-view.js";
import { readPortalSettings } from "./portal-boundary.js";
import { plainText, type TicketService } from "./ticket-service.js";

/** The client portal: signed-in clients follow their projects and write to the studio. */
type Deps = { app: any; prisma: any; chat: ChatCore; tickets: TicketService; getCurrentUser: (request: any) => Promise<any>; readSettings: (force?: boolean) => Promise<any> };

export function registerClientPortalRoutes({ app, prisma, chat, tickets, getCurrentUser, readSettings }: Deps) {
  const notFound = (reply: any) => reply.code(404).send({ ok: false, code: "NOT_FOUND", error: "Not found." });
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

  /** Where the work on it stands, from its card. */
  async function cardState(cardId: string | null) {
    const card = cardId ? await prisma.card.findUnique({ where: { id: cardId }, select: { title: true, archived: true, list: { select: { title: true, isDone: true } } } }) : null;
    return card ? { title: card.title, stage: card.list?.title || "", done: Boolean(card.list?.isDone), archived: Boolean(card.archived) } : null;
  }
  const summary = (row: any) => ({ number: row.number, code: clusterTicketCode(row.number), kind: row.kind, title: row.title, status: row.status, statusLabel: outsideStatusLabel(row), tone: clusterTicketStatus(row.kind, row.status).tone, projectId: row.projectId, createdAt: row.createdAt, lastActivityAt: row.lastActivityAt, studioReplied: row.lastFrom === "studio" });

  app.get("/api/portal/client/requests", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const rows = await prisma.portalRequest.findMany({ where: { requesterUserId: user.id }, orderBy: { lastActivityAt: "desc" }, take: 200 });
    const cards = await Promise.all(rows.map((row: any) => cardState(row.cardId)));
    reply.header("Cache-Control", "private, no-store");
    return { requests: rows.map((row: any, index: number) => ({ ...summary(row), ticket: cards[index] })) };
  });
  app.post("/api/portal/client/requests", async (request: any, reply: any) => {
    const user = await clientUser(request, reply);
    if (!user) return;
    const body = z.object({
      kind: z.enum(["request", "bug", "support"]), title: z.string().trim().min(3, "Add a title.").max(CLUSTER_TICKET_LIMITS.title), body: z.string().max(20_000).transform(plainText).pipe(z.string().min(1, "Add some details.").max(CLUSTER_TICKET_LIMITS.request)),
      projectId: z.string().max(200).default(""), files: attachmentsSchema(CLUSTER_TICKET_LIMITS.files, { outside: true }),
    }).parse(request.body || {});
    if (body.projectId && !(await clientProjectIds(user.id)).includes(body.projectId)) return reply.code(400).send({ ok: false, error: "Pick one of your projects." });
    const created = await tickets.open({ audience: "client", kind: body.kind, title: body.title, body: body.body, files: body.files, authorId: user.id, projectId: body.projectId, contactName: user.preferredName || user.displayName || user.username, contactEmail: user.email, requesterUserId: user.id });
    return reply.code(201).send({ ok: true, number: created.row.number, code: clusterTicketCode(created.row.number), uploads: created.uploads });
  });

  async function own(request: any, reply: any) {
    const user = await clientUser(request, reply);
    if (!user) return null;
    const { number } = z.object({ number: z.coerce.number().int().min(1).max(999_999_999) }).parse(request.params), row = await prisma.portalRequest.findUnique({ where: { number } });
    if (!row || row.requesterUserId !== user.id) { notFound(reply); return null; }
    return { user, row };
  }
  app.get("/api/portal/client/requests/:number", async (request: any, reply: any) => {
    const found = await own(request, reply);
    if (!found) return;
    reply.header("Cache-Control", "private, no-store");
    return { ...summary(found.row), ticket: await cardState(found.row.cardId), messages: await outsideMessages(prisma, chat, found.row, (id) => `/api/portal/client/requests/${found.row.number}/files/${id}`, true) };
  });
  app.post("/api/portal/client/requests/:number/messages", async (request: any, reply: any) => {
    const found = await own(request, reply);
    if (!found) return;
    const body = z.object({ body: z.string().max(20_000).transform(plainText).pipe(z.string().max(8000)).default(""), files: attachmentsSchema(CLUSTER_TICKET_LIMITS.files, { outside: true }) }).parse(request.body || {});
    if (!body.body && !body.files.length) return reply.code(400).send({ ok: false, error: "Write something first." });
    if (found.row.status === "closed") return reply.code(409).send({ ok: false, error: "This one is closed. Start a new request." });
    const sent = await tickets.requesterWrote(found.row, body.body, { files: body.files, authorId: found.user.id });
    return { ok: true, uploads: sent.uploads };
  });
  const fileParam = z.object({ fileId: z.string().max(64) });
  app.put("/api/portal/client/requests/:number/files/:fileId", async (request: any, reply: any) => {
    const found = await own(request, reply);
    if (!found) return;
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const file = await prisma.chatAttachment.findFirst({ where: { id: fileParam.parse(request.params).fileId, message: { conversationId: found.row.conversationId, authorId: found.user.id } } });
    return file ? chat.files.receive(file, offset, request.body, reply) : notFound(reply);
  });
  app.get("/api/portal/client/requests/:number/files/:fileId", async (request: any, reply: any) => {
    const found = await own(request, reply);
    if (!found) return;
    const file = await outsideFile(prisma, found.row, fileParam.parse(request.params).fileId, true);
    return file ? chat.files.send(file, request, reply) : notFound(reply);
  });
}
