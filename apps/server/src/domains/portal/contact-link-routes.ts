import { randomBytes } from "node:crypto";
import { z } from "zod";
import { clusterTicketCode, clusterTicketStatus, clusterTicketStatusLabel } from "@cluster/shared";
import type { ContactAccess } from "../contacts/contacts-routes.js";
import { personName, personSelect } from "../chat/chat-core.js";
import { linkTokenHash } from "./player-routes.js";
import type { TicketService } from "./ticket-service.js";

/** Contacts and the people writing in: whose ticket it is, and a private link that opens a chat with one contact. */
type Deps = { app: any; prisma: any; authorization: any; tickets: TicketService; contacts: ContactAccess; getCurrentUser: (request: any) => Promise<any>; logActivity: (input: any) => Promise<unknown> };
const idParam = z.object({ id: z.string().min(1).max(200) });

export function registerContactLinkRoutes({ app, prisma, authorization, tickets, contacts, getCurrentUser, logActivity }: Deps) {
  const refuse = (reply: any, error: string, code = 400) => reply.code(code).send({ ok: false, error });
  async function contact(request: any, reply: any) {
    if (!(await authorization.requireTool(request, reply, "contacts", "view"))) return null;
    const user = await getCurrentUser(request), row = user && await contacts.contactFor(idParam.parse(request.params).id, user);
    if (!row) { refuse(reply, "Contact not found.", 404); return null; }
    return { user, row };
  }

  app.get("/api/contacts/:id/outside", async (request: any, reply: any) => {
    const found = await contact(request, reply);
    if (!found) return;
    const scope = await tickets.scopeFor(found.user), portal = await tickets.portal();
    const [rows, links] = await Promise.all([
      scope ? prisma.portalRequest.findMany({ where: { AND: [{ contactId: found.row.id }, tickets.visibleWhere(scope)] }, orderBy: { lastActivityAt: "desc" }, take: 50 }) : [],
      prisma.contactChatLink.findMany({ where: { contactId: found.row.id, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] }, orderBy: { createdAt: "desc" }, take: 20 }),
    ]);
    const people = new Map<string, any>((await prisma.user.findMany({ where: { id: { in: links.map((link: any) => link.createdById).filter(Boolean) } }, select: personSelect })).map((row: any) => [String(row.id), row]));
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true, canLink: Boolean(scope) && portal.player.enabled, links: links.map((link: any) => ({ id: link.id, createdAt: link.createdAt, expiresAt: link.expiresAt, used: Boolean(link.requestId), by: people.has(link.createdById) ? personName(people.get(link.createdById)) : null })),
      tickets: rows.map((row: any) => ({ id: row.id, code: clusterTicketCode(row.number), kind: row.kind, title: row.title, statusLabel: clusterTicketStatusLabel(row.kind, row.status, row.fixedIn), tone: clusterTicketStatus(row.kind, row.status).tone, lastActivityAt: row.lastActivityAt, conversationId: row.conversationId })),
    };
  });

  app.post("/api/contacts/:id/links", async (request: any, reply: any) => {
    const found = await contact(request, reply);
    if (!found) return;
    if (!(await tickets.scopeFor(found.user))) return refuse(reply, "Tickets aren't open to you.", 403);
    const { days } = z.object({ days: z.number().int().min(1).max(365).nullable().default(30) }).strict().parse(request.body || {}), { url } = await tickets.addressOf("player");
    if (!(await tickets.portal()).player.enabled) return refuse(reply, "Turn on the player portal first. The link opens there.", 409);
    if (!url) return refuse(reply, "Set the studio's web address in Settings first.", 409);
    const token = randomBytes(24).toString("base64url");
    const link = await prisma.contactChatLink.create({ data: { contactId: found.row.id, tokenHash: linkTokenHash(token), createdById: found.user.id, expiresAt: days ? new Date(Date.now() + days * 86_400_000) : null } });
    await logActivity({ userId: found.user.id, type: "created", entityType: "contact", entityId: found.row.id, title: "Private chat link made", message: found.row.name });
    return reply.code(201).send({ ok: true, id: link.id, url: `${url}/chat#${token}`, expiresAt: link.expiresAt });
  });
  // Taking a link back also closes the chat to whoever opened it with it.
  app.delete("/api/contacts/:id/links/:linkId", async (request: any, reply: any) => {
    const found = await contact(request, reply);
    if (!found) return;
    const link = await prisma.contactChatLink.findFirst({ where: { id: z.object({ linkId: z.string().max(200) }).parse(request.params).linkId, contactId: found.row.id } });
    if (!link) return refuse(reply, "That link is gone already.", 404);
    await prisma.contactChatLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
    if (link.requestId) await tickets.renewKey(link.requestId).catch(() => undefined);
    return { ok: true };
  });

  // Put who wrote in the contacts book, or say which contact it is.
  app.post("/api/studio/tickets/:id/contact", async (request: any, reply: any) => {
    const user = await getCurrentUser(request), scope = user && await tickets.scopeFor(user);
    if (!scope) return refuse(reply, "Tickets aren't open to you.", 403);
    const row = await prisma.portalRequest.findFirst({ where: { AND: [{ id: idParam.parse(request.params).id }, tickets.visibleWhere(scope)] } });
    if (!row) return refuse(reply, "Not found.", 404);
    const { contactId } = z.object({ contactId: z.string().max(200).nullable().optional() }).strict().parse(request.body || {});
    let id: string | null = contactId ?? null;
    if (contactId && !(await contacts.contactFor(contactId, user))) return refuse(reply, "Contact not found.", 404);
    if (contactId === undefined) {
      if (!(await authorization.requireTool(request, reply, "contacts", "view"))) return;
      if (!row.contactName && !row.contactEmail) return refuse(reply, "There's no name or email on this ticket.");
      id = (await prisma.contact.create({ data: { ownerId: user.id, shared: await contacts.sharingOn(), name: row.contactName || row.contactEmail, company: row.contactCompany || "", emails: JSON.stringify(row.contactEmail ? [{ label: "Work", value: row.contactEmail }] : []) } })).id;
    }
    await prisma.portalRequest.update({ where: { id: row.id }, data: { contactId: id } });
    // Their other tickets are theirs too.
    if (id && row.contactEmail) await prisma.portalRequest.updateMany({ where: { contactId: null, contactEmail: { equals: row.contactEmail, mode: "insensitive" }, requesterUserId: null }, data: { contactId: id } });
    tickets.changed(row.id);
    return { ok: true, contactId: id };
  });
}
