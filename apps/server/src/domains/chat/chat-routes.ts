import { z } from "zod";
import { CLUSTER_TICKET_ACTIVE } from "@cluster/shared";
import { attachmentsSchema } from "../../core/chunked-attachments.js";
import { liveEvents } from "../../core/live-events.js";
import { openText, sealText } from "../../core/sealed-text.js";
import { isExternalAccount } from "../portal/portal-boundary.js";
import type { TicketService } from "../portal/ticket-service.js";
import { chatTicketWhere, messageInclude, person, personName, personSelect, readSpaceKey, type ChatCore } from "./chat-core.js";
import { canShareChatObject, chatObjectsSchema, objectKey } from "./chat-objects.js";
import { checkInSchema, nextCheckIn, prefs, priorityPeople, readCheckIn, spaceProjectId, type ChatSender } from "./chat-send.js";

/**
 * Chat: direct messages, groups, a chat for every project, team and
 * department, and outside chats (the conversation in a ticket). Clients and
 * contractors can be added to a direct chat or group; those stay plain text.
 */
type Deps = {
  app: any; prisma: any; authorization: any; chat: ChatCore; tickets: TicketService; sender: ChatSender;
  getCurrentUser: (request: any) => Promise<any>;
  /** Whether the sender can see a Library item they share. */
  canViewLibraryItem: (request: any, itemId: string) => Promise<boolean>;
  /** Whether this person can see a contact they share. */
  canSeeContact: (contactId: string, user: any) => Promise<boolean>;
};
const MAX_GROUP = 50, MAX_FILES = 10, PAGE = 60;
export const CHATTING_EXTERNALS = ["client", "contractor"];
/** People choose whether others see that they've read or are typing: per chat, else their Chat setting. */
const sharesReceipts = (user: any, entry?: any) => entry?.readReceipts ?? (prefs(user).userChatReadReceipts !== false);
const sharesTyping = (user: any, entry?: any) => entry?.typing ?? (prefs(user).userChatTyping !== false);
// Digits, # and * are emoji components too; a reaction needs a picture, a flag or a keycap.
const EMOJI = /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Component}|‍|️){1,16}$/u;
export const idParam = z.object({ id: z.string().min(1).max(200) });
export const CHAT_UPDATES = ["build", "review", "bug", "card", "milestone"] as const;

export type ChatAccess = ReturnType<typeof createChatAccess>;
export function createChatAccess({ prisma, authorization, getCurrentUser, chat }: Pick<Deps, "prisma" | "authorization" | "getCurrentUser" | "chat">) {
  /** Studio members with the Inbox tool, and clients and contractors (in their own conversations). */
  async function chatter(request: any, reply: any, options: { studioOnly?: boolean } = {}) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (isExternalAccount(user)) {
      if (options.studioOnly || !CHATTING_EXTERNALS.includes(String(user.accountType))) { reply.code(403).send({ ok: false, code: "FORBIDDEN", error: "That's for studio members." }); return null; }
      return user;
    }
    return (await authorization.requireTool(request, reply, "inbox", "view")) ? user : null;
  }
  async function room(request: any, reply: any, options: { studioOnly?: boolean } = {}) {
    const user = await chatter(request, reply, options), conversation = user && await chat.conversationFor(idParam.parse(request.params).id, user);
    if (user && !conversation) reply.code(404).send({ ok: false, error: "Conversation not found." });
    return conversation ? { user, conversation } : null;
  }
  /** A message in a chat this person is in. Someone just looking in can read, not touch. */
  async function messageIn(request: any, reply: any, options: { studioOnly?: boolean; where?: any } = {}) {
    const user = await chatter(request, reply, options);
    if (!user) return null;
    const message = await prisma.chatMessage.findFirst({ where: { id: idParam.parse(request.params).id, deletedAt: null, ...(typeof options.where === "function" ? options.where(user) : options.where) }, include: { attachments: true } });
    const conversation = message && await chat.conversationFor(message.conversationId, user);
    if (!conversation || conversation.visiting) { reply.code(404).send({ ok: false, error: "Message not found." }); return null; }
    return { user, message, conversation };
  }
  /** Who sets a chat up: anyone in a group, both people in a direct chat, and whoever runs the project, team or studio for a space. */
  async function canManage(request: any, conversation: any, user: any) {
    if (isExternalAccount(user) || conversation.visiting || conversation.kind === "outside") return false;
    if (conversation.kind !== "space") return true;
    if ((await authorization.identityForRequest(request))?.decorated?.isAdmin) return true;
    const projectId = spaceProjectId(conversation);
    const project = projectId ? await prisma.project.findUnique({ where: { id: projectId } }) : null;
    return Boolean(project && await authorization.requestCanTarget(request, "project", project.id, project, "manage"));
  }
  return { chatter, room, messageIn, canManage };
}

export function registerChatRoutes({ app, prisma, authorization, chat, tickets, sender, access, canViewLibraryItem, canSeeContact }: Deps & { access: ChatAccess }) {
  const { chatter, room, messageIn, canManage } = access;
  const refuse = (reply: any, error: string, code = 400) => reply.code(code).send({ ok: false, error });

  /** Unread per conversation, and how many of those break through a mute (important, or from a priority person). */
  async function unreadCounts(user: any) {
    const vips = priorityPeople(user);
    const rows: Array<{ conversationId: string; unread: bigint | number; loud: bigint | number; muted: boolean }> = await prisma.$queryRaw`
      SELECT p."conversationId", COUNT(m."id") AS unread,
        COUNT(m."id") FILTER (WHERE m."priority" = 'high' OR m."authorId" = ANY(${vips}::text[])) AS loud,
        BOOL_OR(p."mutedUntil" IS NOT NULL AND p."mutedUntil" > NOW()) AS muted
      FROM "ChatParticipant" p
      JOIN "ChatMessage" m ON m."conversationId" = p."conversationId" AND m."createdAt" > p."lastReadAt" AND m."authorId" IS DISTINCT FROM p."userId" AND m."deletedAt" IS NULL AND m."threadId" IS NULL AND m."kind" <> 'event'
      WHERE p."userId" = ${user.id} AND p."visitingUntil" IS NULL
      GROUP BY p."conversationId"`;
    return new Map(rows.map((row) => [String(row.conversationId), { unread: Number(row.unread), counted: row.muted ? Number(row.loud) : Number(row.unread) }]));
  }

  // Everything unread in Chat, for the badge: messages, announcements.
  app.get("/api/chat/summary", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const [counts, announcements] = await Promise.all([unreadCounts(user), prisma.notificationInboxItem.count({ where: { userId: user.id, entityType: "announcement", readAt: null } })]);
    const messages = [...counts.values()].reduce((sum, value) => sum + value.counted, 0);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, messages, announcements, total: messages + announcements };
  });

  app.get("/api/chat/conversations", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const external = isExternalAccount(user), scope = external ? null : await tickets.scopeFor(user);
    // Outside chats show to everyone who can see the ticket while it's open, and stay for a month after they last moved.
    const outside = scope ? await prisma.portalRequest.findMany({ where: { AND: [tickets.visibleWhere(scope), chatTicketWhere, { conversationId: { not: null } }, { OR: [{ status: { in: CLUSTER_TICKET_ACTIVE } }, { lastActivityAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }] }] }, orderBy: { lastActivityAt: "desc" }, take: 100, select: { conversationId: true } }) : [];
    const [rows, counts] = await Promise.all([
      prisma.chatConversation.findMany({
        where: { OR: [{ participants: { some: { userId: user.id, visitingUntil: null } }, kind: { in: external ? ["direct", "group"] : ["direct", "group", "space"] } }, { participants: { some: { userId: user.id, visitingUntil: { gt: new Date() } } } }, { id: { in: outside.map((entry: any) => entry.conversationId) } }] }, orderBy: { lastMessageAt: "desc" }, take: 300,
        include: { request: true, participants: { include: { user: { select: personSelect } } }, messages: { where: { deletedAt: null, threadId: null, kind: { not: "event" } }, orderBy: { createdAt: "desc" }, take: 1, include: { author: { select: personSelect }, attachments: { select: { id: true } } } } },
      }), unreadCounts(user),
    ]);
    const vips = new Set(priorityPeople(user)), names = new Map<string, string>(rows.flatMap((row: any) => row.participants.map((entry: any) => [String(entry.userId), personName(entry.user)])));
    const spaces = new Map<string, any>((await Promise.all(rows.filter((row: any) => row.kind === "space").map(async (row: any) => [row.id, await chat.spaceInfo(row.spaceKey)]))) as any);
    const assignees = await prisma.user.findMany({ where: { id: { in: rows.map((row: any) => row.request?.assigneeUserId).filter((id: any) => id && !names.has(id)) } }, select: personSelect });
    for (const row of assignees) names.set(row.id, personName(row));
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true,
      conversations: rows.map((row: any) => {
        const own = row.participants.find((entry: any) => entry.userId === user.id), present = row.participants.filter((entry: any) => !entry.visitingUntil), others = present.filter((entry: any) => entry.userId !== user.id).map((entry: any) => person(entry.user));
        const last = row.messages[0], space = spaces.get(row.id), text = last ? openText(last.body).slice(0, 120) || (last.attachments.length ? "Sent an attachment" : "") : "", author = last && chat.authorOf(last, row.request);
        const outsideTitle = row.request ? [row.request.contactName, row.request.contactCompany].filter(Boolean).join(", ") || row.request.title : "";
        return {
          id: row.id, kind: row.kind, iconId: row.iconId || space?.iconId || null, color: row.color || space?.color || null, named: Boolean(row.title) || row.kind === "space" || row.kind === "outside",
          title: row.kind === "space" ? space?.title || "Chat" : row.kind === "outside" ? outsideTitle : row.title || others.map((entry: any) => entry.name).join(", ") || "Just you",
          space: row.spaceKey ? readSpaceKey(row.spaceKey) : null, ticket: chat.ticketView(row.request, names), member: Boolean(own && !own.visitingUntil), visiting: Boolean(own?.visitingUntil), count: present.length,
          people: row.kind === "space" ? others.slice(0, 8) : others, basic: row.kind !== "outside" && present.some((entry: any) => isExternalAccount(entry.user)), expireDays: row.expireDays, discord: row.discordChannelName ? { name: row.discordChannelName, error: row.discordError } : null,
          lastMessageAt: row.lastMessageAt, unread: counts.get(row.id)?.unread || 0, priority: row.kind === "direct" && others.some((entry: any) => vips.has(entry.id)),
          settings: { readReceipts: own?.readReceipts ?? null, typing: own?.typing ?? null, mutedUntil: own?.mutedUntil || null },
          preview: last ? `${last.kind === "note" ? "Note: " : ""}${last.authorId === user.id ? "You: " : row.kind !== "direct" && author ? `${author.name}: ` : ""}${text}` : "",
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
  const reachable = async (ids: string[]) => { const people = await prisma.user.findMany({ where: { id: { in: ids }, archived: false }, select: { id: true, accountType: true } }); return people.length === ids.length && people.every((entry: any) => !isExternalAccount(entry) || CHATTING_EXTERNALS.includes(String(entry.accountType))) ? people : null; };

  const look = { title: z.string().trim().max(80).optional(), iconId: z.string().trim().max(120).nullable().optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() };

  // Start a conversation: one other person reuses your direct conversation with them.
  app.post("/api/chat/conversations", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    const body = z.object({ userIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_GROUP), ...look }).strict().parse(request.body || {}), ids = [...new Set(body.userIds.filter((id) => id !== user.id))];
    if (!ids.length) return refuse(reply, "Pick someone to message.");
    if (!(await reachable(ids))) return refuse(reply, "Some of those people can't be messaged.");
    if (ids.length === 1 && !body.title) {
      const directKey = [user.id, ids[0]].sort().join(":"), existing = await prisma.chatConversation.findUnique({ where: { directKey }, select: { id: true } });
      if (existing) return { ok: true, id: existing.id };
      const created = await prisma.chatConversation.create({ data: { kind: "direct", directKey, createdById: user.id, participants: { create: [{ userId: user.id }, { userId: ids[0] }] } }, select: { id: true } }).catch(() => prisma.chatConversation.findUnique({ where: { directKey }, select: { id: true } }));
      return reply.code(201).send({ ok: true, id: created.id });
    }
    const created = await prisma.chatConversation.create({ data: { kind: "group", title: body.title || null, iconId: body.iconId || null, color: body.color || null, createdById: user.id, participants: { create: [user.id, ...ids].map((userId) => ({ userId })) } }, select: { id: true } });
    liveEvents.publish(ids, "chat", { kind: "conversation", conversationId: created.id });
    return reply.code(201).send({ ok: true, id: created.id });
  });

  // The chat of a project, team or department, made the first time someone opens it.
  app.post("/api/chat/spaces", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    const { key } = z.object({ key: z.string().max(220).regex(/^(project|team|department):/) }).strict().parse(request.body || {});
    if (!(await chat.spaceMembers(key)).includes(String(user.id))) return refuse(reply, "Only its members are in this chat.", 403);
    return { ok: true, id: await chat.ensureSpace(key) };
  });

  // Your own settings for one conversation: receipts, typing (null follows your Chat setting) and mute.
  app.patch("/api/chat/conversations/:id/settings", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { id } = idParam.parse(request.params), body = z.object({ readReceipts: z.boolean().nullable().optional(), typing: z.boolean().nullable().optional(), mutedUntil: z.string().datetime().nullable().optional() }).strict().parse(request.body || {});
    const updated = await prisma.chatParticipant.updateMany({ where: { conversationId: id, userId: user.id }, data: { ...body, ...(body.mutedUntil !== undefined ? { mutedUntil: body.mutedUntil ? new Date(body.mutedUntil) : null } : {}) } });
    if (!updated.count) return refuse(reply, "Conversation not found.", 404);
    liveEvents.publish([user.id], "chat", { kind: "conversation", conversationId: id });
    return { ok: true };
  });

  // Name, icon and the pinned note; then what the chat does by itself.
  app.patch("/api/chat/conversations/:id", async (request: any, reply: any) => {
    const found = await room(request, reply, { studioOnly: true });
    if (!found) return;
    const { user, conversation } = found, { note, ...setup } = z.object({ ...look, note: z.string().trim().max(4000).nullable().optional(), expireDays: z.number().int().min(1).max(365).nullable().optional(), updates: z.array(z.enum(CHAT_UPDATES)).max(CHAT_UPDATES.length).optional(), checkIn: checkInSchema.nullable().optional() }).strict().parse(request.body || {});
    if (conversation.visiting) return refuse(reply, "You're only looking in.", 403);
    if (Object.keys(setup).length && !(await canManage(request, conversation, user))) return refuse(reply, "Only whoever runs this can change that.", 403);
    if ((setup.title !== undefined || setup.iconId !== undefined || setup.color !== undefined) && conversation.kind !== "group") return refuse(reply, "Only groups have a name and icon of their own.");
    if (setup.updates?.length && !spaceProjectId(conversation)) return refuse(reply, "Only a project's chat gets its updates.");
    await prisma.chatConversation.update({ where: { id: conversation.id }, data: {
      ...(setup.title !== undefined ? { title: setup.title || null } : {}), ...(setup.iconId !== undefined ? { iconId: setup.iconId } : {}), ...(setup.color !== undefined ? { color: setup.color } : {}), ...(setup.expireDays !== undefined ? { expireDays: setup.expireDays } : {}), ...(setup.updates ? { updates: JSON.stringify(setup.updates) } : {}),
      ...(setup.checkIn !== undefined ? { checkIn: setup.checkIn ? JSON.stringify(setup.checkIn) : null, checkInAt: setup.checkIn ? nextCheckIn(setup.checkIn) : null } : {}), ...(note !== undefined ? { note: note ? sealText(note) : null, noteAt: new Date(), noteById: user.id } : {}),
    } });
    // Turning on disappearing messages is never quiet.
    if (setup.expireDays !== undefined && setup.expireDays !== conversation.expireDays) await chat.post({ conversationId: conversation.id, kind: "event", body: setup.expireDays ? `${personName(user)} set messages to disappear after ${setup.expireDays === 1 ? "a day" : `${setup.expireDays} days`}.` : `${personName(user)} turned off disappearing messages.`, data: { type: "expire" } });
    liveEvents.publish(conversation.userIds, "chat", { kind: "conversation", conversationId: conversation.id });
    chat.nudge(conversation);
    return { ok: true };
  });

  app.post("/api/chat/conversations/:id/people", async (request: any, reply: any) => {
    const found = await room(request, reply, { studioOnly: true });
    if (!found) return;
    const { user, conversation } = found, { userIds } = z.object({ userIds: z.array(z.string().min(1).max(200)).min(1).max(MAX_GROUP) }).strict().parse(request.body || {});
    if (conversation.visiting || !["group", "outside"].includes(conversation.kind)) return refuse(reply, conversation.kind === "direct" ? "Start a group to talk with more people." : "This chat follows who's in it. Add them there.");
    const people = await reachable(userIds);
    if (!people || (conversation.kind === "outside" && people.some(isExternalAccount))) return refuse(reply, "Some of those people can't be added.");
    if (conversation.participants.length + userIds.length > MAX_GROUP) return refuse(reply, `A group has up to ${MAX_GROUP} people.`);
    for (const userId of userIds) await prisma.chatParticipant.upsert({ where: { conversationId_userId: { conversationId: conversation.id, userId } }, create: { conversationId: conversation.id, userId, added: true }, update: { visitingUntil: null, added: true } });
    const names = (await prisma.user.findMany({ where: { id: { in: userIds } }, select: personSelect })).map(personName);
    await chat.post({ conversationId: conversation.id, kind: "event", body: `${personName(user)} added ${names.join(", ")}.`, data: { type: "people" } });
    liveEvents.publish([...conversation.userIds, ...userIds], "chat", { kind: "conversation", conversationId: conversation.id });
    return { ok: true };
  });
  app.delete("/api/chat/conversations/:id/people/:userId", async (request: any, reply: any) => {
    const found = await room(request, reply, { studioOnly: true });
    if (!found) return;
    const { user, conversation } = found, { userId } = z.object({ userId: z.string().max(200) }).parse(request.params), target = conversation.participants.find((entry: any) => entry.userId === userId);
    if (!target || conversation.visiting || !["group", "outside"].includes(conversation.kind)) return refuse(reply, "They can't be removed here.");
    if (conversation.kind === "group" && userId !== user.id && conversation.createdById !== user.id && !(await authorization.identityForRequest(request))?.decorated?.isAdmin) return refuse(reply, "Only whoever made the group can remove someone.", 403);
    await prisma.chatParticipant.delete({ where: { id: target.id } });
    await chat.post({ conversationId: conversation.id, kind: "event", body: userId === user.id ? `${personName(user)} left.` : `${personName(user)} removed ${personName(target.user)}.`, data: { type: "people" } });
    liveEvents.publish(conversation.userIds, "chat", { kind: "conversation", conversationId: conversation.id });
    return { ok: true };
  });

  // Pages back from the newest, around one message (a search result or pin), or one thread.
  app.get("/api/chat/conversations/:id/messages", async (request: any, reply: any) => {
    const found = await room(request, reply);
    if (!found) return;
    const { user, conversation } = found, id = conversation.id, query = z.object({ before: z.string().datetime().optional(), after: z.string().datetime().optional(), around: z.string().max(200).optional(), thread: z.string().max(200).optional() }).parse(request.query || {});
    const list = (where: any, direction: "asc" | "desc", take = PAGE) => prisma.chatMessage.findMany({ where: { conversationId: id, ...where, ...(isExternalAccount(user) ? { kind: { not: "note" } } : {}) }, orderBy: { createdAt: direction }, take, include: messageInclude });
    let rows: any[], more = false, newer = false;
    if (query.thread) rows = await list({ OR: [{ id: query.thread }, { threadId: query.thread }] }, "asc", 500);
    else if (query.around) {
      const target = await prisma.chatMessage.findFirst({ where: { id: query.around, conversationId: id }, select: { createdAt: true, threadId: true, thread: { select: { createdAt: true } } } }), at = target?.thread?.createdAt || target?.createdAt;
      if (!at) return refuse(reply, "That message is gone.", 404);
      const [older, after] = [await list({ threadId: null, createdAt: { lte: at } }, "desc", 30), await list({ threadId: null, createdAt: { gt: at } }, "asc", 30)];
      rows = [...older.reverse(), ...after]; more = older.length === 30; newer = after.length === 30;
    } else if (query.after) { rows = await list({ threadId: null, createdAt: { gt: new Date(query.after) } }, "asc"); newer = rows.length === PAGE; }
    else { rows = (await list({ threadId: null, ...(query.before ? { createdAt: { lt: new Date(query.before) } } : {}) }, "desc")).reverse(); more = rows.length === PAGE; }
    // Read receipts, only from people who share theirs, and never in plain-text conversations.
    const seen = conversation.basic ? [] : conversation.participants.filter((entry: any) => entry.userId !== user.id && sharesReceipts(entry.user, entry)).map((entry: any) => ({ ...person(entry.user), lastReadAt: entry.lastReadAt }));
    reply.header("Cache-Control", "private, no-store");
    const objects = await chat.objectViews(rows);
    return { ok: true, kind: conversation.kind, member: Boolean(conversation.own && !conversation.visiting), ticket: await chat.ticketOf(conversation.request), note: conversation.note && !conversation.basic ? openText(conversation.note) : null, expireDays: conversation.expireDays, basic: conversation.basic, visiting: conversation.visiting, lastReadAt: conversation.own?.lastReadAt || null, seen, messages: rows.map((row) => chat.serialize(row, user.id, objects, conversation.request)), more, newer };
  });

  // Everything around the messages: people, the note, pins, decisions, files and how the chat is set up.
  app.get("/api/chat/conversations/:id/details", async (request: any, reply: any) => {
    const found = await room(request, reply);
    if (!found) return;
    const { user, conversation } = found, external = isExternalAccount(user), shown = { conversationId: conversation.id, deletedAt: null, ...(external ? { kind: { not: "note" } } : {}) };
    const [kept, files, members, noteBy, scheduled, space] = await Promise.all([
      prisma.chatMessage.findMany({ where: { ...shown, OR: [{ pinnedAt: { not: null } }, { decidedAt: { not: null } }] }, orderBy: { createdAt: "desc" }, take: 200, include: messageInclude }),
      prisma.chatAttachment.findMany({ where: { state: "ready", message: shown }, orderBy: { createdAt: "desc" }, take: 200, include: { message: { select: { id: true, createdAt: true, data: true, kind: true, author: { select: personSelect } } } } }),
      prisma.user.findMany({ where: { id: { in: conversation.userIds } }, select: personSelect }), conversation.noteById ? prisma.user.findUnique({ where: { id: conversation.noteById }, select: personSelect }) : null,
      prisma.chatScheduledMessage.findMany({ where: { conversationId: conversation.id, authorId: user.id }, orderBy: { sendAt: "asc" }, take: 50 }), conversation.kind === "space" ? chat.spaceInfo(conversation.spaceKey) : null,
    ]);
    const objects = await chat.objectViews(kept), list = kept.map((row: any) => chat.serialize(row, user.id, objects, conversation.request));
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true, id: conversation.id, kind: conversation.kind, title: conversation.title || space?.title || null, space: conversation.spaceKey ? readSpaceKey(conversation.spaceKey) : null, ticket: await chat.ticketOf(conversation.request), canManage: await canManage(request, conversation, user), canRemove: conversation.createdById === user.id,
      people: members.map(person).sort((a: any, b: any) => a.name.localeCompare(b.name)), note: conversation.note ? { text: openText(conversation.note), by: noteBy ? personName(noteBy) : null, at: conversation.noteAt } : null,
      pins: list.filter((row: any) => row.pinned), decisions: list.filter((row: any) => row.decided),
      files: files.map((file: any) => ({ id: file.id, name: file.fileName, type: file.mimeType, size: file.sizeBytes, url: `/api/chat/attachments/${file.id}`, messageId: file.message.id, at: file.message.createdAt, by: chat.authorOf(file.message, conversation.request).name })),
      scheduled: scheduled.map((row: any) => ({ id: row.id, body: openText(row.body), sendAt: row.sendAt, error: row.error })),
      ...(external ? {} : { expireDays: conversation.expireDays, updates: JSON.parse(conversation.updates || "[]"), checkIn: readCheckIn(conversation.checkIn), checkInAt: conversation.checkInAt, discord: conversation.discordChannelId ? { id: conversation.discordChannelId, name: conversation.discordChannelName, error: conversation.discordError } : null }),
    };
  });

  // Who an @ can reach here.
  app.get("/api/chat/conversations/:id/handles", async (request: any, reply: any) => {
    const found = await room(request, reply, { studioOnly: true });
    if (!found) return;
    const rows = await prisma.user.findMany({ where: { id: { in: found.conversation.userIds.filter((id: string) => id !== found.user.id) } }, select: personSelect, orderBy: { username: "asc" } });
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, people: rows.map((row: any) => ({ ...person(row), username: row.username })) };
  });

  app.post("/api/chat/conversations/:id/messages", async (request: any, reply: any) => {
    const found = await room(request, reply);
    if (!found) return;
    const { user, conversation } = found, external = isExternalAccount(user);
    const body = z.object({
      body: z.string().trim().max(8000).default(""), replyToId: z.string().max(200).optional(), threadId: z.string().max(200).optional(), attachments: attachmentsSchema(MAX_FILES), objects: chatObjectsSchema, priority: z.enum(["normal", "high"]).default("normal"), note: z.boolean().default(false),
      poll: z.object({ options: z.array(z.string().trim().min(1).max(120)).min(2).max(10), multiple: z.boolean().default(false) }).strict().optional(), sendAt: z.string().datetime().optional(),
    }).strict().parse(request.body || {});
    if (conversation.visiting) return refuse(reply, "You're only looking in.", 403);
    const objects = [...new Map(body.objects.map((ref) => [objectKey(ref), ref])).values()], outside = conversation.kind === "outside";
    if (conversation.basic && (body.attachments.length || body.replyToId || body.threadId || body.poll || objects.length)) return refuse(reply, "Conversations with clients and contractors are text only.");
    if (!body.body && !body.attachments.length && !objects.length) return refuse(reply, body.poll ? "Ask something first." : "The message is empty.");
    // Only studio members flag a message important (it reaches people through a mute).
    if (body.priority === "high" && external) return refuse(reply, "Only the studio can mark a message important.", 403);
    if (body.note && !outside) return refuse(reply, "Notes are for chats with people outside.");
    // What's shared inside stays inside: only files travel out, and only notes can carry anything else.
    if (outside && !body.note && (objects.length || body.poll || body.threadId)) return refuse(reply, "People outside can't open that. Send it as a note, or attach the file.");
    for (const ref of objects) if (!(await canShareChatObject({ prisma, authorization, canViewLibraryItem, canSeeContact: (contactId) => canSeeContact(contactId, user), canSeeTicket }, request, ref))) return refuse(reply, "You can only share things you can open.");
    async function canSeeTicket(id: string) { const scope = await tickets.scopeFor(user); return Boolean(scope && await prisma.portalRequest.findFirst({ where: { AND: [{ id }, tickets.visibleWhere(scope)] }, select: { id: true } })); }
    if (body.sendAt) {
      const sendAt = new Date(body.sendAt);
      if (body.attachments.length || objects.length || body.poll || body.note || body.threadId) return refuse(reply, "Only a text message can be sent later.");
      if (sendAt.getTime() < Date.now() + 30_000 || sendAt.getTime() > Date.now() + 366 * 86_400_000) return refuse(reply, "Pick a time ahead, within a year.");
      if (await prisma.chatScheduledMessage.count({ where: { authorId: user.id } }) >= 100) return refuse(reply, "You have 100 messages waiting already.");
      const saved = await prisma.chatScheduledMessage.create({ data: { conversationId: conversation.id, authorId: user.id, body: sealText(body.body), sendAt } });
      return reply.code(201).send({ ok: true, scheduled: { id: saved.id, body: body.body, sendAt: saved.sendAt }, uploads: [] });
    }
    const replyTo = body.replyToId ? await prisma.chatMessage.findFirst({ where: { id: body.replyToId, conversationId: conversation.id }, select: { id: true, authorId: true } }) : null;
    if (body.replyToId && !replyTo) return refuse(reply, "That message isn't in this conversation.");
    if (body.threadId && !(await prisma.chatMessage.findFirst({ where: { id: body.threadId, conversationId: conversation.id, threadId: null }, select: { id: true } }))) return refuse(reply, "That message isn't in this conversation.");
    const sent = await sender.send(conversation, user, { body: body.body, kind: body.poll ? "poll" : body.note ? "note" : "message", data: body.poll, files: body.attachments, objects, priority: body.priority, replyTo, threadId: body.threadId });
    return reply.code(201).send({ ok: true, message: chat.serialize(sent.sent.message, user.id, sent.sent.objects, conversation.request), uploads: sent.uploads });
  });

  app.patch("/api/chat/messages/:id", async (request: any, reply: any) => {
    const found = await messageIn(request, reply, { where: (user: any) => ({ authorId: user.id }) });
    if (!found) return;
    const { body } = z.object({ body: z.string().trim().min(1).max(8000) }).strict().parse(request.body || {});
    await prisma.chatMessage.update({ where: { id: found.message.id }, data: { body: sealText(body), editedAt: new Date() } });
    await chat.broadcast(found.message.id, "updated");
    return { ok: true };
  });

  app.delete("/api/chat/messages/:id", async (request: any, reply: any) => {
    const found = await messageIn(request, reply, { where: (user: any) => ({ authorId: user.id }) });
    if (!found) return;
    const { id } = found.message;
    await prisma.$transaction([
      prisma.chatMessage.update({ where: { id }, data: { body: "", data: "{}", objects: "[]", pinnedAt: null, decidedAt: null, deletedAt: new Date() } }), prisma.chatAttachment.deleteMany({ where: { messageId: id } }), prisma.chatReaction.deleteMany({ where: { messageId: id } }), prisma.chatReminder.deleteMany({ where: { messageId: id } }),
    ]);
    await chat.files.removeMessage(id, found.message.attachments);
    await chat.broadcast(id, "updated");
    return { ok: true };
  });

  // Toggle one emoji reaction on a message.
  app.post("/api/chat/messages/:id/reactions", async (request: any, reply: any) => {
    const found = await messageIn(request, reply);
    if (!found) return;
    const { emoji } = z.object({ emoji: z.string().trim().min(1).max(32).regex(EMOJI, "Pick an emoji.") }).strict().parse(request.body || {});
    if (found.conversation.basic) return refuse(reply, "Conversations with clients and contractors are text only.");
    const key = { messageId_userId_emoji: { messageId: found.message.id, userId: found.user.id, emoji } }, existing = await prisma.chatReaction.findUnique({ where: key });
    if (existing) await prisma.chatReaction.delete({ where: key }); else await prisma.chatReaction.create({ data: key.messageId_userId_emoji }).catch(() => undefined);
    await chat.broadcast(found.message.id, "updated");
    return { ok: true, reacted: !existing };
  });

  app.put("/api/chat/attachments/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const { offset } = z.object({ offset: z.coerce.number().int().min(0) }).parse(request.query || {});
    const attachment = await prisma.chatAttachment.findFirst({ where: { id: idParam.parse(request.params).id, message: { authorId: user.id, deletedAt: null } } });
    return attachment ? chat.files.receive(attachment, offset, request.body, reply) : refuse(reply, "Not found.", 404);
  });
  app.get("/api/chat/attachments/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const attachment = await prisma.chatAttachment.findFirst({ where: { id: idParam.parse(request.params).id, state: "ready", message: { deletedAt: null } }, include: { message: { select: { conversationId: true, kind: true } } } });
    if (!attachment || (attachment.message.kind === "note" && isExternalAccount(user)) || !(await chat.conversationFor(attachment.message.conversationId, user))) return refuse(reply, "Not found.", 404);
    return chat.files.send(attachment, request, reply);
  });

  // "Typing…", sent only by people who share it.
  app.post("/api/chat/conversations/:id/typing", async (request: any, reply: any) => {
    const found = await room(request, reply);
    if (!found) return;
    const { user, conversation } = found;
    if (!conversation.basic && !conversation.visiting && sharesTyping(user, conversation.own)) liveEvents.publish(conversation.userIds.filter((userId: string) => userId !== user.id), "chat", { kind: "typing", conversationId: conversation.id, person: person(user) });
    return { ok: true };
  });
  app.post("/api/chat/conversations/:id/read", async (request: any, reply: any) => {
    const found = await room(request, reply);
    if (!found) return;
    const { user, conversation } = found, at = new Date();
    if (!conversation.own || conversation.visiting) return { ok: true };
    await prisma.chatParticipant.update({ where: { id: conversation.own.id }, data: { lastReadAt: at } });
    liveEvents.publish([user.id], "chat", { kind: "read", conversationId: conversation.id });
    if (!conversation.basic && sharesReceipts(user, conversation.own)) liveEvents.publish(conversation.userIds.filter((userId: string) => userId !== user.id), "chat", { kind: "seen", conversationId: conversation.id, person: person(user), at });
    return { ok: true };
  });
}
