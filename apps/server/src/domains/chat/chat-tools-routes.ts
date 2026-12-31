import { z } from "zod";
import { openText, sealText } from "../../core/sealed-text.js";
import { liveEvents } from "../../core/live-events.js";
import { isExternalAccount } from "../portal/portal-boundary.js";
import type { TicketService } from "../portal/ticket-service.js";
import { messageInclude, person, personName, personSelect, readData, type ChatCore } from "./chat-core.js";
import { idParam, type ChatAccess } from "./chat-routes.js";

/** What people do with messages: find, pin, vote, plan, be reminded, catch up; plus Discord and an owner looking in. */
type Deps = {
  app: any; prisma: any; authorization: any; chat: ChatCore; tickets: TicketService; access: ChatAccess;
  readSettings: (force?: boolean) => Promise<any>; discordRequest: (settings: any, path: string, options?: any) => Promise<any>;
  logSecurityEvent: (input: any) => Promise<unknown>; isOwner: (request: any) => Promise<boolean>;
};
const VISIT_MINUTES = 60, SEARCH_DEPTH = 30_000;

export function registerChatToolRoutes({ app, prisma, authorization, chat, tickets, access, readSettings, discordRequest, logSecurityEvent, isOwner }: Deps) {
  const { chatter, room, messageIn, canManage } = access;
  const refuse = (reply: any, error: string, code = 400) => reply.code(code).send({ ok: false, error });

  // Messages are encrypted in the database, so a search reads the newest ones back and looks through them here.
  app.get("/api/chat/search", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const query = z.object({ q: z.string().trim().max(200).default(""), conversationId: z.string().max(200).optional(), from: z.string().max(200).optional(), has: z.enum(["file", "link", "poll", "decision"]).optional() }).parse(request.query || {});
    const words = query.q.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length && !query.has && !query.from) return { ok: true, results: [] };
    let where: any;
    if (query.conversationId) {
      const conversation = await chat.conversationFor(query.conversationId, user);
      if (!conversation) return refuse(reply, "Conversation not found.", 404);
      where = { conversationId: query.conversationId };
    } else {
      const scope = isExternalAccount(user) ? null : await tickets.scopeFor(user);
      where = { conversation: { OR: [{ participants: { some: { userId: user.id, visitingUntil: null } } }, ...(scope ? [{ request: { is: tickets.visibleWhere(scope) } }] : [])] } };
    }
    const results: any[] = [];
    let cursor: Date | null = null;
    for (let read = 0; read < SEARCH_DEPTH && results.length < 60;) {
      const rows: any[] = await prisma.chatMessage.findMany({
        where: { ...where, deletedAt: null, kind: isExternalAccount(user) ? { notIn: ["note", "event"] } : { not: "event" }, ...(query.from ? { authorId: query.from } : {}), ...(query.has === "file" ? { attachments: { some: { state: "ready" } } } : query.has === "poll" ? { kind: "poll" } : query.has === "decision" ? { decidedAt: { not: null } } : {}), ...(cursor ? { createdAt: { lt: cursor } } : {}) },
        orderBy: { createdAt: "desc" }, take: 1000, include: { author: { select: personSelect }, attachments: { select: { fileName: true } }, conversation: { include: { request: true, participants: { where: { userId: { not: user.id } }, take: 3, include: { user: { select: personSelect } } } } } },
      });
      for (const row of rows) {
        const body = openText(row.body), text = `${body} ${row.attachments.map((file: any) => file.fileName).join(" ")}`.toLowerCase();
        if (words.every((word) => text.includes(word)) && (query.has !== "link" || /https?:\/\//i.test(body))) results.push({ row, body });
        if (results.length >= 60) break;
      }
      read += rows.length;
      if (rows.length < 1000) break;
      cursor = rows[rows.length - 1].createdAt;
    }
    // Someone who just left a project may still have a place in its chat for a few minutes.
    const open = new Map<string, boolean>();
    for (const { row } of results) if (row.conversation.kind === "space" && !open.has(row.conversationId)) open.set(row.conversationId, Boolean(await chat.conversationFor(row.conversationId, user)));
    const shown = results.filter(({ row }) => open.get(row.conversationId) !== false), titles = new Map<string, string>();
    for (const { row } of shown) if (!titles.has(row.conversationId)) titles.set(row.conversationId, row.conversation.title || (row.conversation.kind === "space" ? (await chat.spaceInfo(row.conversation.spaceKey))?.title : row.conversation.request ? row.conversation.request.contactName || row.conversation.request.title : row.conversation.participants.map((entry: any) => personName(entry.user)).join(", ")) || "Chat");
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, results: shown.map(({ row, body }) => {
      const at = Math.max(0, body.toLowerCase().indexOf(words[0] || "") - 60);
      return { id: row.id, conversationId: row.conversationId, conversation: titles.get(row.conversationId), threadId: row.threadId, author: chat.authorOf(row, row.conversation.request), createdAt: row.createdAt, text: `${at ? "…" : ""}${body.slice(at, at + 240)}` || row.attachments.map((file: any) => file.fileName).join(", "), files: row.attachments.length };
    }) };
  });

  const studioMessage = (request: any, reply: any, where?: any) => messageIn(request, reply, { studioOnly: true, where });
  app.post("/api/chat/messages/:id/pin", async (request: any, reply: any) => {
    const found = await studioMessage(request, reply);
    if (!found) return;
    const pinned = !found.message.pinnedAt;
    await prisma.chatMessage.update({ where: { id: found.message.id }, data: { pinnedAt: pinned ? new Date() : null, pinnedById: pinned ? found.user.id : null } });
    await chat.broadcast(found.message.id, "updated");
    return { ok: true, pinned };
  });
  // Decisions: the messages people should find again when they ask what was agreed.
  app.post("/api/chat/messages/:id/decision", async (request: any, reply: any) => {
    const found = await studioMessage(request, reply);
    if (!found) return;
    const decided = !found.message.decidedAt;
    await prisma.chatMessage.update({ where: { id: found.message.id }, data: { decidedAt: decided ? new Date() : null, decidedById: decided ? found.user.id : null } });
    await chat.broadcast(found.message.id, "updated");
    return { ok: true, decided };
  });
  app.post("/api/chat/messages/:id/vote", async (request: any, reply: any) => {
    const found = await studioMessage(request, reply, { kind: "poll" });
    if (!found) return;
    const { option } = z.object({ option: z.number().int().min(0).max(9) }).strict().parse(request.body || {}), data = readData(found.message.data);
    if (data.closedAt || !data.options?.[option]) return refuse(reply, "This poll is closed.", 409);
    const mine = { messageId: found.message.id, userId: found.user.id }, existing = await prisma.chatPollVote.findUnique({ where: { messageId_userId_option: { ...mine, option } } });
    await prisma.chatPollVote.deleteMany({ where: existing ? { id: existing.id } : data.multiple ? { id: "" } : mine });
    if (!existing) await prisma.chatPollVote.create({ data: { ...mine, option } }).catch(() => undefined);
    await chat.broadcast(found.message.id, "updated");
    return { ok: true };
  });
  app.post("/api/chat/messages/:id/close-poll", async (request: any, reply: any) => {
    const found = await studioMessage(request, reply, (user: any) => ({ kind: "poll", authorId: user.id }));
    if (!found) return;
    await prisma.chatMessage.update({ where: { id: found.message.id }, data: { data: JSON.stringify({ ...readData(found.message.data), closedAt: new Date() }) } });
    await chat.broadcast(found.message.id, "updated");
    return { ok: true };
  });

  // ---- Later -------------------------------------------------------------------------
  app.get("/api/chat/reminders", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const rows = await prisma.chatReminder.findMany({ where: { userId: user.id }, orderBy: { remindAt: "asc" }, take: 100, include: { message: { select: { id: true, conversationId: true, body: true, data: true, kind: true, author: { select: personSelect } } } } });
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, reminders: rows.map((row: any) => ({ id: row.id, at: row.remindAt, messageId: row.message.id, conversationId: row.message.conversationId, author: chat.authorOf(row.message).name, text: openText(row.message.body).slice(0, 200) })) };
  });
  app.put("/api/chat/messages/:id/reminder", async (request: any, reply: any) => {
    const found = await messageIn(request, reply);
    if (!found) return;
    const at = new Date(z.object({ at: z.string().datetime() }).strict().parse(request.body || {}).at);
    if (at.getTime() < Date.now() || at.getTime() > Date.now() + 366 * 86_400_000) return refuse(reply, "Pick a time ahead, within a year.");
    const key = { userId: found.user.id, messageId: found.message.id };
    await prisma.chatReminder.upsert({ where: { userId_messageId: key }, create: { ...key, remindAt: at }, update: { remindAt: at } });
    return { ok: true, at };
  });
  app.delete("/api/chat/reminders/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    await prisma.chatReminder.deleteMany({ where: { id: idParam.parse(request.params).id, userId: user.id } });
    return { ok: true };
  });
  app.delete("/api/chat/scheduled/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    await prisma.chatScheduledMessage.deleteMany({ where: { id: idParam.parse(request.params).id, authorId: user.id } });
    return { ok: true };
  });
  app.patch("/api/chat/scheduled/:id", async (request: any, reply: any) => {
    const user = await chatter(request, reply);
    if (!user) return;
    const body = z.object({ body: z.string().trim().min(1).max(8000).optional(), sendAt: z.string().datetime().optional() }).strict().parse(request.body || {});
    const { count } = await prisma.chatScheduledMessage.updateMany({ where: { id: idParam.parse(request.params).id, authorId: user.id }, data: { error: null, ...(body.body ? { body: sealText(body.body) } : {}), ...(body.sendAt ? { sendAt: new Date(body.sendAt) } : {}) } });
    return count ? { ok: true } : refuse(reply, "It was sent already.", 404);
  });

  // ---- Catch up ------------------------------------------------------------------------
  // Only when someone presses it: what they missed, sorted from the messages themselves.
  app.get("/api/chat/conversations/:id/catch-up", async (request: any, reply: any) => {
    const found = await room(request, reply, { studioOnly: true });
    if (!found) return;
    const { user, conversation } = found, { since } = z.object({ since: z.string().datetime().optional() }).parse(request.query || {}), from = since ? new Date(since) : conversation.own?.lastReadAt || new Date(Date.now() - 86_400_000);
    const rows = (await prisma.chatMessage.findMany({ where: { conversationId: conversation.id, deletedAt: null, createdAt: { gt: from }, OR: [{ authorId: null }, { authorId: { not: user.id } }] }, orderBy: { createdAt: "desc" }, take: 500, include: messageInclude })).reverse();
    const handle = String(user.username || "").toLowerCase(), answered = new Set((await prisma.chatMessage.findMany({ where: { conversationId: conversation.id, OR: [{ replyToId: { in: rows.map((row: any) => row.id) } }, { threadId: { in: rows.map((row: any) => row.id) } }] }, select: { replyToId: true, threadId: true } })).flatMap((row: any) => [row.replyToId, row.threadId]));
    const lines = rows.map((row: any) => ({ row, text: openText(row.body), item: { id: row.id, threadId: row.threadId, author: chat.authorOf(row, conversation.request), at: row.createdAt, text: openText(row.body).slice(0, 220) } }));
    const pick = (test: (line: (typeof lines)[number]) => unknown) => lines.filter(test).map((line: any) => line.item).slice(-12), talk = (line: any) => ["message", "note"].includes(line.row.kind);
    const people = new Map<string, any>();
    for (const line of lines.filter(talk)) { const entry = people.get(line.item.author.id) || { ...line.item.author, count: 0 }; entry.count += 1; people.set(line.item.author.id, entry); }
    const forYou = (line: any) => (handle && new RegExp(`@${handle.replace(/[^\w.-]/g, "").replace(/[.]/g, "\\.")}\\b`, "i").test(line.text)) || line.row.replyTo?.author?.id === user.id || line.row.priority === "high";
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true, since: from, total: lines.filter(talk).length, people: [...people.values()].sort((a, b) => b.count - a.count),
      forYou: pick((line) => talk(line) && forYou(line)), decisions: pick((line) => line.row.decidedAt), questions: pick((line) => talk(line) && /\?(\s|$)/.test(line.text) && !answered.has(line.row.id) && !forYou(line)), polls: pick((line) => line.row.kind === "poll" && !readData(line.row.data).closedAt),
      files: rows.flatMap((row: any) => row.attachments.filter((file: any) => file.state === "ready").map((file: any) => ({ id: file.id, name: file.fileName, messageId: row.id }))).slice(-20), updates: pick((line) => line.row.kind === "event" && readData(line.row.data).path), links: [...new Set(lines.flatMap((line: any) => line.text.match(/https?:\/\/[^\s<>()]+/g) || []))].slice(-10),
    };
  });

  // Boards someone can add a card to, for making one from a message or a ticket.
  app.get("/api/chat/boards", async (request: any, reply: any) => {
    if (!(await chatter(request, reply, { studioOnly: true }))) return;
    const projects = await prisma.project.findMany({ where: { archived: false, boards: { some: { archived: false } } }, orderBy: { name: "asc" }, include: { boards: { where: { archived: false }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, lists: { where: { archived: false }, orderBy: { position: "asc" }, select: { id: true, title: true, isDone: true } } } } } });
    const allowed = await Promise.all(projects.map((project: any) => authorization.requestCanTarget(request, "project", project.id, project, "contribute")));
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, projects: projects.filter((_row: any, index: number) => allowed[index]).map((project: any) => ({ id: project.id, name: project.name, color: project.color, boards: project.boards })) };
  });

  // Where a card in a message can move to.
  app.get("/api/chat/cards/:id/lists", async (request: any, reply: any) => {
    const { id } = idParam.parse(request.params);
    if (!(await authorization.requireCard(request, reply, id, "contribute"))) return;
    const card = await prisma.card.findUnique({ where: { id }, select: { listId: true, revision: true, list: { select: { board: { select: { lists: { where: { archived: false }, orderBy: { position: "asc" }, select: { id: true, title: true, isDone: true } } } } } } } });
    return { ok: true, listId: card.listId, revision: card.revision, lists: card.list.board.lists };
  });

  // ---- Discord ---------------------------------------------------------------------------
  app.get("/api/chat/discord/channels", async (request: any, reply: any) => {
    if (!(await chatter(request, reply, { studioOnly: true }))) return;
    const settings = await readSettings();
    if (!settings.discordBotToken || !settings.discordGuildId) return { ok: true, connected: false, channels: [] };
    const channels = await discordRequest(settings, `/guilds/${encodeURIComponent(settings.discordGuildId)}/channels`).catch(() => null);
    if (!channels) return refuse(reply, "Discord didn't answer. Check the bot in Settings.", 502);
    const groups = new Map(channels.filter((row: any) => row.type === 4).map((row: any) => [row.id, row.name]));
    return { ok: true, connected: true, channels: channels.filter((row: any) => row.type === 0 || row.type === 5).sort((a: any, b: any) => a.position - b.position).map((row: any) => ({ id: row.id, name: row.name, group: groups.get(row.parent_id) || null })) };
  });
  app.put("/api/chat/conversations/:id/discord", async (request: any, reply: any) => {
    const found = await room(request, reply, { studioOnly: true });
    if (!found) return;
    const { user, conversation } = found, { channelId } = z.object({ channelId: z.string().regex(/^\d{5,25}$/).nullable() }).strict().parse(request.body || {});
    if (!["group", "space"].includes(conversation.kind) || conversation.basic) return refuse(reply, "Only the studio's own groups can be linked to Discord.");
    // Linking lets everyone in that channel read and write here, so it takes someone who runs the studio.
    if (!(await authorization.identityForRequest(request))?.decorated?.isAdmin || !(await canManage(request, conversation, user))) return refuse(reply, "Only an admin can link a chat to Discord.", 403);
    let name: string | null = null, cursor: string | null = null;
    if (channelId) {
      if (await prisma.chatConversation.findFirst({ where: { discordChannelId: channelId, id: { not: conversation.id } }, select: { id: true } })) return refuse(reply, "Another chat is linked to that channel.", 409);
      const settings = await readSettings();
      try {
        const channel = await discordRequest(settings, `/channels/${channelId}`);
        if (String(channel.guild_id) !== String(settings.discordGuildId)) return refuse(reply, "That channel isn't on your server.");
        name = String(channel.name); cursor = String(channel.last_message_id || "0");
      } catch (error: any) { return refuse(reply, `The bot can't open that channel: ${String(error?.message || "no answer")}`, 502); }
    }
    await prisma.chatConversation.update({ where: { id: conversation.id }, data: { discordChannelId: channelId, discordChannelName: name, discordCursor: cursor, discordError: null } });
    await chat.post({ conversationId: conversation.id, kind: "event", body: channelId ? `${personName(user)} linked #${name} on Discord. What's said here shows there too.` : `${personName(user)} unlinked Discord.`, data: { type: "discord" } });
    liveEvents.publish(conversation.userIds, "chat", { kind: "conversation", conversationId: conversation.id });
    return { ok: true, name };
  });

  // ---- An owner looking in ---------------------------------------------------------------------
  /** Owners can open a chat they're not in. It's written down, and everyone in the chat sees it. */
  app.get("/api/chat/oversight", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    if (!(await isOwner(request))) return refuse(reply, "Only the owner can do that.", 403);
    const rows = await prisma.chatConversation.findMany({ where: { kind: { in: ["direct", "group", "space"] }, participants: { none: { userId: user.id, visitingUntil: null } } }, orderBy: { lastMessageAt: "desc" }, take: 300, include: { participants: { where: { visitingUntil: null }, take: 8, include: { user: { select: personSelect } } }, _count: { select: { messages: true } } } });
    return { ok: true, chats: await Promise.all(rows.map(async (row: any) => ({ id: row.id, kind: row.kind, title: row.title || (row.kind === "space" ? (await chat.spaceInfo(row.spaceKey))?.title : null) || row.participants.map((entry: any) => personName(entry.user)).join(", "), people: row.participants.map((entry: any) => person(entry.user)), lastMessageAt: row.lastMessageAt, messages: row._count.messages }))) };
  });
  app.post("/api/chat/conversations/:id/visit", async (request: any, reply: any) => {
    const user = await chatter(request, reply, { studioOnly: true });
    if (!user) return;
    if (!(await isOwner(request))) return refuse(reply, "Only the owner can do that.", 403);
    const { id } = idParam.parse(request.params), { reason } = z.object({ reason: z.string().trim().min(4, "Say why.").max(300) }).strict().parse(request.body || {});
    const conversation = await prisma.chatConversation.findFirst({ where: { id, kind: { in: ["direct", "group", "space"] } }, select: { id: true } });
    if (!conversation) return refuse(reply, "Conversation not found.", 404);
    const key = { conversationId: id, userId: user.id }, own = await prisma.chatParticipant.findUnique({ where: { conversationId_userId: key } });
    if (own && !own.visitingUntil) return { ok: true, id };
    const visitingUntil = new Date(Date.now() + VISIT_MINUTES * 60_000);
    await logSecurityEvent({ event: "chat.owner_opened", actorUserId: user.id, result: "SUCCESS", reasonCode: "OWNER_OVERSIGHT", request, metadata: { conversationId: id, reason } });
    await prisma.chatParticipant.upsert({ where: { conversationId_userId: key }, create: { ...key, visitingUntil }, update: { visitingUntil } });
    await chat.post({ conversationId: id, kind: "event", body: `${personName(user)}, the owner, opened this chat for an hour: ${reason}`, data: { type: "visit" } });
    return { ok: true, id, until: visitingUntil };
  });
}
