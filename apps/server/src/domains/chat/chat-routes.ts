import { z } from "zod";
import { liveEvents } from "../../core/live-events.js";
import { isExternalAccount } from "../portal/portal-boundary.js";

/**
 * Chat messages: direct conversations between two studio members, and small
 * groups. Text only for now. New messages reach everyone in the conversation
 * live, over their notification stream.
 */
type Deps = {
  app: any; prisma: any; authorization: any;
  getCurrentUser: (request: any) => Promise<any>;
};

const MAX_GROUP = 20;
const personSelect = { id: true, displayName: true, preferredName: true, username: true, avatarUrl: true };
const personName = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Someone");

export function registerChatRoutes({ app, prisma, authorization, getCurrentUser }: Deps) {
  async function member(request: any, reply: any) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (isExternalAccount(user)) { reply.code(403).send({ ok: false, code: "FORBIDDEN", error: "Chat is for studio members." }); return null; }
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return null;
    return user;
  }
  async function participant(conversationId: string, userId: string) {
    return prisma.chatParticipant.findUnique({ where: { conversationId_userId: { conversationId, userId } } });
  }
  async function unreadCounts(userId: string) {
    const rows: Array<{ conversationId: string; unread: bigint | number }> = await prisma.$queryRaw`
      SELECT p."conversationId", COUNT(m."id") AS unread
      FROM "ChatParticipant" p
      JOIN "ChatMessage" m ON m."conversationId" = p."conversationId" AND m."createdAt" > p."lastReadAt" AND m."authorId" <> p."userId"
      WHERE p."userId" = ${userId}
      GROUP BY p."conversationId"`;
    return new Map(rows.map((row) => [String(row.conversationId), Number(row.unread)]));
  }
  const serializeMessage = (message: any) => ({ id: message.id, conversationId: message.conversationId, body: message.body, createdAt: message.createdAt, author: { id: message.author.id, name: personName(message.author), avatarUrl: message.author.avatarUrl || null } });

  // Everything unread in Chat, for the sidebar badge: messages, announcements.
  app.get("/api/chat/summary", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const [counts, announcements] = await Promise.all([
      unreadCounts(user.id),
      prisma.notificationInboxItem.count({ where: { userId: user.id, entityType: "announcement", readAt: null } }),
    ]);
    const messages = [...counts.values()].reduce((sum, value) => sum + value, 0);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, messages, announcements, total: messages + announcements };
  });

  app.get("/api/chat/conversations", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const rows = await prisma.chatConversation.findMany({
      where: { participants: { some: { userId: user.id } } },
      orderBy: { lastMessageAt: "desc" }, take: 100,
      include: {
        participants: { include: { user: { select: personSelect } } },
        messages: { orderBy: { createdAt: "desc" }, take: 1, include: { author: { select: personSelect } } },
      },
    });
    const counts = await unreadCounts(user.id);
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true,
      conversations: rows.map((row: any) => {
        const others = row.participants.filter((entry: any) => entry.userId !== user.id).map((entry: any) => ({ id: entry.user.id, name: personName(entry.user), avatarUrl: entry.user.avatarUrl || null }));
        const last = row.messages[0];
        return {
          id: row.id, kind: row.kind,
          title: row.title || others.map((person: any) => person.name).join(", ") || "Just you",
          people: others, lastMessageAt: row.lastMessageAt, unread: counts.get(row.id) || 0,
          preview: last ? `${last.authorId === user.id ? "You: " : row.kind === "group" ? `${personName(last.author)}: ` : ""}${String(last.body).slice(0, 120)}` : "",
        };
      }),
    };
  });

  // Start a conversation: one other person reuses your direct conversation with them.
  // Studio members anyone in Chat can message; the full user directory stays with people managers.
  app.get("/api/chat/people", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const rows = await prisma.user.findMany({ where: { archived: false, id: { not: user.id } }, select: { ...personSelect, accountType: true }, orderBy: { username: "asc" }, take: 2000 });
    return { ok: true, people: rows.filter((row: any) => !isExternalAccount(row)).map((row: any) => ({ id: row.id, name: personName(row), username: row.username, avatarUrl: row.avatarUrl || null })) };
  });

  app.post("/api/chat/conversations", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const body = z.object({ userIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_GROUP), title: z.string().trim().max(80).optional() }).strict().parse(request.body || {});
    const ids = [...new Set(body.userIds.filter((id) => id !== user.id))];
    if (!ids.length) return reply.code(400).send({ ok: false, error: "Pick someone to message." });
    const people = await prisma.user.findMany({ where: { id: { in: ids }, archived: false }, select: { id: true, accountType: true } });
    if (people.length !== ids.length || people.some((person: any) => isExternalAccount(person))) return reply.code(400).send({ ok: false, error: "You can only message studio members." });
    if (ids.length === 1) {
      const directKey = [user.id, ids[0]].sort().join(":");
      const existing = await prisma.chatConversation.findUnique({ where: { directKey }, select: { id: true } });
      if (existing) return { ok: true, id: existing.id };
      const created = await prisma.chatConversation.create({ data: { kind: "direct", directKey, createdById: user.id, participants: { create: [{ userId: user.id }, { userId: ids[0] }] } }, select: { id: true } })
        .catch(async () => prisma.chatConversation.findUnique({ where: { directKey }, select: { id: true } }));
      return reply.code(201).send({ ok: true, id: created.id });
    }
    const created = await prisma.chatConversation.create({ data: { kind: "group", title: body.title || null, createdById: user.id, participants: { create: [user.id, ...ids].map((userId) => ({ userId })) } }, select: { id: true } });
    return reply.code(201).send({ ok: true, id: created.id });
  });

  app.get("/api/chat/conversations/:id/messages", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const query = z.object({ before: z.string().datetime().optional() }).parse(request.query || {});
    if (!(await participant(id, user.id))) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    const rows = await prisma.chatMessage.findMany({
      where: { conversationId: id, ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}) },
      orderBy: { createdAt: "desc" }, take: 60, include: { author: { select: personSelect } },
    });
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, messages: rows.reverse().map(serializeMessage), more: rows.length === 60 };
  });

  app.post("/api/chat/conversations/:id/messages", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const body = z.object({ body: z.string().trim().min(1).max(8000) }).strict().parse(request.body || {});
    if (!(await participant(id, user.id))) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    const now = new Date();
    const [message] = await prisma.$transaction([
      prisma.chatMessage.create({ data: { conversationId: id, authorId: user.id, body: body.body, createdAt: now }, include: { author: { select: personSelect } } }),
      prisma.chatConversation.update({ where: { id }, data: { lastMessageAt: now } }),
      prisma.chatParticipant.update({ where: { conversationId_userId: { conversationId: id, userId: user.id } }, data: { lastReadAt: now } }),
    ]);
    const people = await prisma.chatParticipant.findMany({ where: { conversationId: id }, select: { userId: true } });
    const serialized = serializeMessage(message);
    liveEvents.publish(people.map((row: any) => String(row.userId)), "chat", { kind: "message", message: serialized });
    return reply.code(201).send({ ok: true, message: serialized });
  });

  app.post("/api/chat/conversations/:id/read", async (request: any, reply: any) => {
    const user = await member(request, reply);
    if (!user) return;
    const { id } = z.object({ id: z.string().min(1).max(200) }).parse(request.params);
    const updated = await prisma.chatParticipant.updateMany({ where: { conversationId: id, userId: user.id }, data: { lastReadAt: new Date() } });
    if (!updated.count) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    liveEvents.publish([user.id], "chat", { kind: "read", conversationId: id });
    return { ok: true };
  });
}
