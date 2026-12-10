import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { liveEvents } from "../../core/live-events.js";
import { attachmentsSchema, attachmentView, receiveAttachmentChunk, sendAttachmentFile, storagePathFor } from "../../core/chunked-attachments.js";
import { isExternalAccount } from "../portal/portal-boundary.js";
import { canShareChatObject, chatObjectsSchema, describeChatObjects, objectKey, parseChatObjects, type ChatObjectView } from "./chat-objects.js";

/**
 * Chat: direct messages and named groups between studio members, with
 * replies, reactions, pictures and videos, Cluster objects, edits, read
 * receipts and typing.
 * Clients and contractors can be added to a conversation; those
 * conversations stay plain text. Everything reaches the people in a
 * conversation live, over their notification stream.
 */
type Deps = {
  app: any; prisma: any; authorization: any; notifications: any;
  getCurrentUser: (request: any) => Promise<any>;
  attachmentsRoot: string;
  /** Whether the sender can see a Library item they share. */
  canViewLibraryItem: (request: any, itemId: string) => Promise<boolean>;
  /** Whether this person can see a contact they share. */
  canSeeContact: (contactId: string, user: any) => Promise<boolean>;
};

const MAX_GROUP = 20;
const MAX_FILES = 10;
const PAGE = 60;
const CHATTING_EXTERNALS = ["client", "contractor"];
const personSelect = { id: true, displayName: true, preferredName: true, username: true, avatarUrl: true, accountType: true, preferences: true };
const personName = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Someone");
const person = (user: any) => ({ id: user.id, name: personName(user), avatarUrl: user.avatarUrl || null, ...(isExternalAccount(user) ? { external: true } : {}) });
const prefs = (user: any) => { try { return JSON.parse(String(user?.preferences || "{}")) || {}; } catch { return {}; } };
/** People choose whether others see that they've read or are typing: per chat, else their Chat setting. */
const sharesReceipts = (user: any, entry?: any) => entry?.readReceipts ?? (prefs(user).userChatReadReceipts !== false);
const sharesTyping = (user: any, entry?: any) => entry?.typing ?? (prefs(user).userChatTyping !== false);
const priorityPeople = (user: any): string[] => Array.isArray(prefs(user).userChatPriorityPeople) ? prefs(user).userChatPriorityPeople.map(String) : [];
const isMuted = (entry: any) => Boolean(entry?.mutedUntil && new Date(entry.mutedUntil).getTime() > Date.now());
// Digits, # and * are emoji components too; a reaction needs a picture, a flag or a keycap.
const EMOJI = /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️){1,16}$/u;
const idParam = z.object({ id: z.string().min(1).max(200) });

const messageInclude = {
  author: { select: personSelect },
  replyTo: { select: { id: true, body: true, deletedAt: true, author: { select: personSelect } } },
  reactions: { select: { emoji: true, userId: true, user: { select: personSelect } }, orderBy: { createdAt: "asc" as const } },
  attachments: true,
};

export function registerChatRoutes({ app, prisma, authorization, notifications, getCurrentUser, attachmentsRoot, canViewLibraryItem, canSeeContact }: Deps) {
  /** Studio members with the Inbox tool, and clients and contractors (in their own conversations). */
  async function chatter(request: any, reply: any, options: { studioOnly?: boolean } = {}) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (isExternalAccount(user)) {
      if (options.studioOnly || !CHATTING_EXTERNALS.includes(String(user.accountType))) { reply.code(403).send({ ok: false, code: "FORBIDDEN", error: "That's for studio members." }); return null; }
      return user;
    }
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return null;
    return user;
  }
  /** The conversation, if this person is in it, with everyone in it. */
  async function conversationFor(id: string, userId: string) {
    const row = await prisma.chatConversation.findFirst({ where: { id, participants: { some: { userId } } }, include: { participants: { include: { user: { select: personSelect } } } } });
    if (!row) return null;
    return { ...row, basic: row.participants.some((entry: any) => isExternalAccount(entry.user)), userIds: row.participants.map((entry: any) => String(entry.userId)) as string[] };
  }
  /** Unread per conversation, and how many of those break through a mute (important, or from a priority person). */
  async function unreadCounts(user: any) {
    const vips = priorityPeople(user);
    const rows: Array<{ conversationId: string; unread: bigint | number; loud: bigint | number; muted: boolean }> = await prisma.$queryRaw`
      SELECT p."conversationId", COUNT(m."id") AS unread,
        COUNT(m."id") FILTER (WHERE m."priority" = 'high' OR m."authorId" = ANY(${vips}::text[])) AS loud,
        BOOL_OR(p."mutedUntil" IS NOT NULL AND p."mutedUntil" > NOW()) AS muted
      FROM "ChatParticipant" p
      JOIN "ChatMessage" m ON m."conversationId" = p."conversationId" AND m."createdAt" > p."lastReadAt" AND m."authorId" <> p."userId" AND m."deletedAt" IS NULL
      WHERE p."userId" = ${user.id}
      GROUP BY p."conversationId"`;
    return new Map(rows.map((row) => [String(row.conversationId), { unread: Number(row.unread), counted: row.muted ? Number(row.loud) : Number(row.unread) }]));
  }
  /** What the objects in these messages are called now. */
  const objectViews = (messages: any[]) => describeChatObjects(prisma, messages.flatMap(parseChatObjects));
  function serialize(message: any, viewerId: string, objects: Map<string, ChatObjectView> = new Map()) {
    const deleted = Boolean(message.deletedAt);
    const reactions = new Map<string, { emoji: string; count: number; mine: boolean; names: string[] }>();
    for (const reaction of deleted ? [] : message.reactions || []) {
      const entry = reactions.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false, names: [] as string[] };
      entry.count += 1; entry.mine ||= reaction.userId === viewerId; entry.names.push(personName(reaction.user));
      reactions.set(reaction.emoji, entry);
    }
    return {
      id: message.id, conversationId: message.conversationId, createdAt: message.createdAt, editedAt: message.editedAt || null, priority: message.priority === "high" ? "high" : "normal",
      deleted, body: deleted ? "" : message.body,
      author: person(message.author),
      replyTo: message.replyTo ? { id: message.replyTo.id, author: personName(message.replyTo.author), body: message.replyTo.deletedAt ? "" : String(message.replyTo.body).slice(0, 160), deleted: Boolean(message.replyTo.deletedAt) } : null,
      reactions: [...reactions.values()],
      attachments: deleted ? [] : attachmentView(message.attachments || [], "/api/chat/attachments"),
      objects: deleted ? [] : parseChatObjects(message).map((ref) => objects.get(objectKey(ref))).filter(Boolean),
      pendingAttachments: deleted ? 0 : (message.attachments || []).filter((row: any) => !row.complete).length,
    };
  }
  /** Tell everyone in the conversation; each viewer's copy marks their own reactions. */
  async function broadcastMessage(conversation: { userIds: string[] }, messageId: string, kind: "message" | "updated") {
    const message = await prisma.chatMessage.findUnique({ where: { id: messageId }, include: messageInclude });
    if (!message) return null;
    const objects = await objectViews([message]);
    for (const userId of conversation.userIds) liveEvents.publish([userId], "chat", { kind, message: serialize(message, userId, objects) });
    return { message, objects };
  }
  /** @mentions and replies land in the Inbox of the people they're for. */
  async function notifyInbox(conversation: any, author: any, message: any, replyAuthorId: string | null) {
    const others = conversation.participants.filter((entry: any) => entry.userId !== author.id);
    const handles = new Set([...String(message.body).matchAll(/@([\w.-]{2,64})/g)].map((match) => match[1].toLowerCase()));
    const mentioned = others.filter((entry: any) => handles.has(String(entry.user.username || "").toLowerCase()) || (handles.has("everyone") && conversation.kind === "group"));
    const important = message.priority === "high";
    const targets = new Map<string, "mention" | "comment" | "important">(mentioned.map((entry: any) => [String(entry.userId), "mention"] as [string, "mention"]));
    const replyTarget = replyAuthorId ? others.find((entry: any) => entry.userId === replyAuthorId) : null;
    // A reply in a muted chat stays quiet unless the author is one of your priority people.
    if (replyTarget && !targets.has(replyTarget.userId) && (!isMuted(replyTarget) || priorityPeople(replyTarget.user).includes(author.id))) targets.set(String(replyTarget.userId), "comment");
    if (important) for (const entry of others) targets.set(String(entry.userId), "important");
    const where = conversation.kind === "group" ? ` in ${conversation.title || "a group"}` : "";
    const verb = { mention: "mentioned you", comment: "replied to you", important: "sent an important message" };
    for (const [userId, signal] of targets) {
      const row = await prisma.notificationInboxItem.create({ data: {
        userId, category: "mentions", priority: important ? "high" : "normal", signal: signal === "important" ? "mention" : signal, tool: "inbox", requiresAction: important,
        title: `${personName(author)} ${verb[signal]}${where}`,
        message: String(message.body).slice(0, 280), entityType: "chat_conversation", entityId: conversation.id, actorLabel: personName(author),
        metadata: JSON.stringify({ messageId: message.id, actorId: author.id, actorAvatarUrl: author.avatarUrl || null }),
      } }).catch(() => null);
      if (row) notifications?.publishRecord?.(row);
    }
  }

  // Everything unread in Chat, for the sidebar badge: messages, announcements.
  app.get("/api/chat/summary", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const [counts, announcements] = await Promise.all([
      unreadCounts(user),
      prisma.notificationInboxItem.count({ where: { userId: user.id, entityType: "announcement", readAt: null } }),
    ]);
    const messages = [...counts.values()].reduce((sum, value) => sum + value.counted, 0);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, messages, announcements, total: messages + announcements };
  });

  app.get("/api/chat/conversations", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const rows = await prisma.chatConversation.findMany({
      where: { participants: { some: { userId: user.id } } },
      orderBy: { lastMessageAt: "desc" }, take: 100,
      include: {
        participants: { include: { user: { select: personSelect } } },
        messages: { where: { deletedAt: null }, orderBy: { createdAt: "desc" }, take: 1, include: { author: { select: personSelect }, attachments: { select: { id: true } } } },
      },
    });
    const counts = await unreadCounts(user);
    const vips = new Set(priorityPeople(user));
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true,
      conversations: rows.map((row: any) => {
        const own = row.participants.find((entry: any) => entry.userId === user.id);
        const others = row.participants.filter((entry: any) => entry.userId !== user.id).map((entry: any) => person(entry.user));
        const last = row.messages[0];
        const text = last ? (String(last.body).slice(0, 120) || (last.attachments.length ? "Sent an attachment" : "")) : "";
        return {
          id: row.id, kind: row.kind, iconId: row.iconId || null, color: row.color || null, named: Boolean(row.title),
          title: row.title || others.map((entry: any) => entry.name).join(", ") || "Just you",
          people: others, basic: row.participants.some((entry: any) => isExternalAccount(entry.user)),
          lastMessageAt: row.lastMessageAt, unread: counts.get(row.id)?.unread || 0,
          priority: row.kind === "direct" && others.some((entry: any) => vips.has(entry.id)),
          settings: { readReceipts: own?.readReceipts ?? null, typing: own?.typing ?? null, mutedUntil: own?.mutedUntil || null },
          preview: last ? `${last.authorId === user.id ? "You: " : row.kind === "group" ? `${personName(last.author)}: ` : ""}${text}` : "",
        };
      }).sort((a: any, b: any) => Number(b.priority) - Number(a.priority)),
    };
  });

  // Studio members, plus the clients and contractors they can bring into a conversation.
  app.get("/api/chat/people", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    const rows = await prisma.user.findMany({ where: { archived: false, id: { not: user.id } }, select: personSelect, orderBy: { username: "asc" }, take: 2000 });
    return { ok: true, people: rows.filter((row: any) => !isExternalAccount(row) || CHATTING_EXTERNALS.includes(String(row.accountType))).map((row: any) => ({ ...person(row), username: row.username, type: isExternalAccount(row) ? String(row.accountType) : null })) };
  });

  // Library items to share: recent first, only ones this person can open.
  app.get("/api/chat/library", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    const { q } = z.object({ q: z.string().trim().max(120).default("") }).parse(request.query || {});
    const rows = await prisma.libraryItem.findMany({
      where: { status: "active", lifecycleState: "active", ...(q ? { title: { contains: q, mode: "insensitive" } } : {}) },
      orderBy: { updatedAt: "desc" }, take: 60, select: { id: true, title: true, type: true, projectId: true },
    });
    const items = [];
    for (const row of rows) {
      if (items.length >= 12) break;
      if (await canViewLibraryItem(request, row.id)) items.push({ id: row.id, title: row.title, type: row.type, projectId: row.projectId || null });
    }
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, items };
  });

  const groupLook = { title: z.string().trim().max(80).optional(), iconId: z.string().trim().max(120).nullable().optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() };

  // Start a conversation: one other person reuses your direct conversation with them.
  app.post("/api/chat/conversations", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    const body = z.object({ userIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_GROUP), ...groupLook }).strict().parse(request.body || {});
    const ids = [...new Set(body.userIds.filter((id) => id !== user.id))];
    if (!ids.length) return reply.code(400).send({ ok: false, error: "Pick someone to message." });
    const people = await prisma.user.findMany({ where: { id: { in: ids }, archived: false }, select: { id: true, accountType: true } });
    if (people.length !== ids.length || people.some((entry: any) => isExternalAccount(entry) && !CHATTING_EXTERNALS.includes(String(entry.accountType)))) return reply.code(400).send({ ok: false, error: "Some of those people can't be messaged." });
    if (ids.length === 1 && !body.title) {
      const directKey = [user.id, ids[0]].sort().join(":");
      const existing = await prisma.chatConversation.findUnique({ where: { directKey }, select: { id: true } });
      if (existing) return { ok: true, id: existing.id };
      const created = await prisma.chatConversation.create({ data: { kind: "direct", directKey, createdById: user.id, participants: { create: [{ userId: user.id }, { userId: ids[0] }] } }, select: { id: true } })
        .catch(async () => prisma.chatConversation.findUnique({ where: { directKey }, select: { id: true } }));
      return reply.code(201).send({ ok: true, id: created.id });
    }
    const created = await prisma.chatConversation.create({ data: { kind: "group", title: body.title || null, iconId: body.iconId || null, color: body.color || null, createdById: user.id, participants: { create: [user.id, ...ids].map((userId) => ({ userId })) } }, select: { id: true } });
    return reply.code(201).send({ ok: true, id: created.id });
  });

  // Your own settings for one conversation: receipts, typing (null follows your Chat setting) and mute.
  app.patch("/api/chat/conversations/:id/settings", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const body = z.object({ readReceipts: z.boolean().nullable().optional(), typing: z.boolean().nullable().optional(), mutedUntil: z.string().datetime().nullable().optional() }).strict().parse(request.body || {});
    const updated = await prisma.chatParticipant.updateMany({ where: { conversationId: id, userId: user.id }, data: {
      ...(body.readReceipts !== undefined ? { readReceipts: body.readReceipts } : {}),
      ...(body.typing !== undefined ? { typing: body.typing } : {}),
      ...(body.mutedUntil !== undefined ? { mutedUntil: body.mutedUntil ? new Date(body.mutedUntil) : null } : {}),
    } });
    if (!updated.count) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    liveEvents.publish([user.id], "chat", { kind: "conversation", conversationId: id });
    return { ok: true };
  });

  // Rename a group or change its icon; anyone in it can.
  app.patch("/api/chat/conversations/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const body = z.object(groupLook).strict().parse(request.body || {});
    const conversation = await conversationFor(id, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    if (conversation.kind !== "group") return reply.code(400).send({ ok: false, error: "Only groups have a name and icon." });
    await prisma.chatConversation.update({ where: { id }, data: { ...(body.title !== undefined ? { title: body.title || null } : {}), ...(body.iconId !== undefined ? { iconId: body.iconId } : {}), ...(body.color !== undefined ? { color: body.color } : {}) } });
    liveEvents.publish(conversation.userIds, "chat", { kind: "conversation", conversationId: id });
    return { ok: true };
  });

  app.get("/api/chat/conversations/:id/messages", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const query = z.object({ before: z.string().datetime().optional() }).parse(request.query || {});
    const conversation = await conversationFor(id, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    const rows = await prisma.chatMessage.findMany({
      where: { conversationId: id, ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}) },
      orderBy: { createdAt: "desc" }, take: PAGE, include: messageInclude,
    });
    // Read receipts, only from people who share theirs, and never in plain-text conversations.
    const seen = conversation.basic ? [] : conversation.participants
      .filter((entry: any) => entry.userId !== user.id && sharesReceipts(entry.user, entry))
      .map((entry: any) => ({ ...person(entry.user), lastReadAt: entry.lastReadAt }));
    reply.header("Cache-Control", "private, no-store");
    const objects = await objectViews(rows);
    return { ok: true, basic: conversation.basic, seen, messages: rows.reverse().map((row: any) => serialize(row, user.id, objects)), more: rows.length === PAGE };
  });

  app.post("/api/chat/conversations/:id/messages", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const body = z.object({ body: z.string().trim().max(8000).default(""), replyToId: z.string().max(200).optional(), attachments: attachmentsSchema(MAX_FILES), objects: chatObjectsSchema, priority: z.enum(["normal", "high"]).default("normal") }).strict().parse(request.body || {});
    const conversation = await conversationFor(id, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    const objects = [...new Map(body.objects.map((ref) => [objectKey(ref), ref])).values()];
    if (conversation.basic && (body.attachments.length || body.replyToId || objects.length)) return reply.code(400).send({ ok: false, error: "Conversations with clients and contractors are text only." });
    if (!body.body && !body.attachments.length && !objects.length) return reply.code(400).send({ ok: false, error: "Write something first." });
    // Only studio members flag a message important (it reaches people through a mute).
    if (body.priority === "high" && isExternalAccount(user)) return reply.code(403).send({ ok: false, error: "Only the studio can mark a message important." });
    for (const ref of objects) if (!(await canShareChatObject({ prisma, authorization, canViewLibraryItem, canSeeContact: (contactId) => canSeeContact(contactId, user) }, request, ref))) return reply.code(400).send({ ok: false, error: "You can only share things you can open." });
    const replyTo = body.replyToId ? await prisma.chatMessage.findFirst({ where: { id: body.replyToId, conversationId: id }, select: { id: true, authorId: true } }) : null;
    if (body.replyToId && !replyTo) return reply.code(400).send({ ok: false, error: "That message isn't in this conversation." });
    const now = new Date();
    const messageId = randomBytes(12).toString("hex");
    const files = body.attachments.map((file) => { const fileId = randomBytes(12).toString("hex"); return { id: fileId, fileName: file.name, mimeType: file.type, sizeBytes: file.size, storagePath: storagePathFor(messageId, fileId, file.name) }; });
    const [created] = await prisma.$transaction([
      prisma.chatMessage.create({ data: { id: messageId, conversationId: id, authorId: user.id, body: body.body, replyToId: replyTo?.id || null, objects: JSON.stringify(objects), priority: body.priority, createdAt: now, attachments: { create: files } } }),
      prisma.chatConversation.update({ where: { id }, data: { lastMessageAt: now } }),
      prisma.chatParticipant.update({ where: { conversationId_userId: { conversationId: id, userId: user.id } }, data: { lastReadAt: now } }),
    ]);
    const sent = await broadcastMessage(conversation, created.id, "message");
    void notifyInbox(conversation, user, created, replyTo?.authorId || null);
    return reply.code(201).send({ ok: true, message: serialize(sent!.message, user.id, sent!.objects), uploads: files.map((file) => ({ id: file.id, name: file.fileName })) });
  });

  app.patch("/api/chat/messages/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const body = z.object({ body: z.string().trim().min(1).max(8000) }).strict().parse(request.body || {});
    const message = await prisma.chatMessage.findFirst({ where: { id, authorId: user.id, deletedAt: null } });
    if (!message) return reply.code(404).send({ ok: false, error: "Message not found." });
    const conversation = await conversationFor(message.conversationId, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Message not found." });
    await prisma.chatMessage.update({ where: { id }, data: { body: body.body, editedAt: new Date() } });
    await broadcastMessage(conversation, id, "updated");
    return { ok: true };
  });

  app.delete("/api/chat/messages/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const message = await prisma.chatMessage.findFirst({ where: { id, authorId: user.id, deletedAt: null }, include: { attachments: true } });
    if (!message) return reply.code(404).send({ ok: false, error: "Message not found." });
    const conversation = await conversationFor(message.conversationId, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Message not found." });
    await prisma.$transaction([
      prisma.chatMessage.update({ where: { id }, data: { body: "", deletedAt: new Date() } }),
      prisma.chatAttachment.deleteMany({ where: { messageId: id } }),
      prisma.chatReaction.deleteMany({ where: { messageId: id } }),
    ]);
    await fs.rm(path.join(attachmentsRoot, id), { recursive: true, force: true }).catch(() => undefined);
    await broadcastMessage(conversation, id, "updated");
    return { ok: true };
  });

  // Toggle one emoji reaction on a message.
  app.post("/api/chat/messages/:id/reactions", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const { emoji } = z.object({ emoji: z.string().trim().min(1).max(32).regex(EMOJI, "Pick an emoji.") }).strict().parse(request.body || {});
    const message = await prisma.chatMessage.findFirst({ where: { id, deletedAt: null }, select: { id: true, conversationId: true } });
    const conversation = message ? await conversationFor(message.conversationId, user.id) : null;
    if (!message || !conversation) return reply.code(404).send({ ok: false, error: "Message not found." });
    if (conversation.basic) return reply.code(400).send({ ok: false, error: "Conversations with clients and contractors are text only." });
    const key = { messageId_userId_emoji: { messageId: id, userId: user.id, emoji } };
    const existing = await prisma.chatReaction.findUnique({ where: key });
    if (existing) await prisma.chatReaction.delete({ where: key });
    else await prisma.chatReaction.create({ data: { messageId: id, userId: user.id, emoji } }).catch(() => undefined);
    await broadcastMessage(conversation, id, "updated");
    return { ok: true, reacted: !existing };
  });

  app.put("/api/chat/attachments/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const attachment = await prisma.chatAttachment.findFirst({ where: { id, message: { authorId: user.id, deletedAt: null } }, include: { message: { select: { id: true, conversationId: true } } } });
    if (!attachment) return reply.code(404).send({ ok: false, error: "Not found." });
    const result = await receiveAttachmentChunk({ root: attachmentsRoot, attachment, offset, chunk: request.body, reply,
      save: (receivedBytes, complete) => prisma.chatAttachment.update({ where: { id }, data: { receivedBytes, complete } }),
      discard: () => prisma.chatAttachment.delete({ where: { id } }) });
    if (result?.complete) {
      const conversation = await conversationFor(attachment.message.conversationId, user.id);
      if (conversation) await broadcastMessage(conversation, attachment.message.id, "updated");
    }
    return result;
  });

  app.get("/api/chat/attachments/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const attachment = await prisma.chatAttachment.findFirst({ where: { id, complete: true, message: { deletedAt: null, conversation: { participants: { some: { userId: user.id } } } } } });
    if (!attachment) return reply.code(404).send({ ok: false, error: "Not found." });
    return sendAttachmentFile(attachmentsRoot, attachment, request, reply);
  });

  // "Typing…", sent only by people who share it.
  app.post("/api/chat/conversations/:id/typing", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const conversation = await conversationFor(id, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    const own = conversation.participants.find((entry: any) => entry.userId === user.id);
    if (!conversation.basic && sharesTyping(user, own)) liveEvents.publish(conversation.userIds.filter((userId: string) => userId !== user.id), "chat", { kind: "typing", conversationId: id, person: person(user) });
    return { ok: true };
  });

  app.post("/api/chat/conversations/:id/read", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params);
    const conversation = await conversationFor(id, user.id);
    if (!conversation) return reply.code(404).send({ ok: false, error: "Conversation not found." });
    const at = new Date();
    await prisma.chatParticipant.update({ where: { conversationId_userId: { conversationId: id, userId: user.id } }, data: { lastReadAt: at } });
    liveEvents.publish([user.id], "chat", { kind: "read", conversationId: id });
    const own = conversation.participants.find((entry: any) => entry.userId === user.id);
    if (!conversation.basic && sharesReceipts(user, own)) liveEvents.publish(conversation.userIds.filter((userId: string) => userId !== user.id), "chat", { kind: "seen", conversationId: id, person: person(user), at });
    return { ok: true };
  });
}
