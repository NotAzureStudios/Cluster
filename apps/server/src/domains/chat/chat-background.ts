import { CLUSTER_TICKET_KIND_INFO, clusterTicketKind } from "@cluster/shared";
import { liveEvents } from "../../core/live-events.js";
import { isSealedText, openText, sealText } from "../../core/sealed-text.js";
import type { TicketService } from "../portal/ticket-service.js";
import { personName, readData, type ChatCore } from "./chat-core.js";
import { nextCheckIn, readCheckIn, type ChatSender } from "./chat-send.js";

/** What chat does by itself: sends, reminds, asks, forgets, follows projects and talks to Discord. */
type Deps = { prisma: any; chat: ChatCore; tickets: TicketService; sender: ChatSender; readSettings: (force?: boolean) => Promise<any>; discordRequest: (settings: any, path: string, options?: any) => Promise<any>; warn: (error: unknown, message: string) => void };
const DISCORD_BATCH = 50;

export function createChatBackground({ prisma, chat, tickets, sender, readSettings, discordRequest, warn }: Deps) {
  async function sendDue(now: Date) {
    for (const row of await prisma.chatScheduledMessage.findMany({ where: { sendAt: { lte: now }, error: null }, orderBy: { sendAt: "asc" }, take: 50, include: { author: true } })) {
      const conversation = row.author.archived ? null : await chat.conversationFor(row.conversationId, row.author);
      if (!conversation || conversation.visiting) { await prisma.chatScheduledMessage.update({ where: { id: row.id }, data: { error: "You're not in this chat anymore." } }); continue; }
      // Taken off the list first: a crash in between loses one message rather than sending it over and over.
      if (!(await prisma.chatScheduledMessage.deleteMany({ where: { id: row.id } })).count) continue;
      await sender.send(conversation, row.author, { body: openText(row.body) });
      liveEvents.publish([row.authorId], "chat", { kind: "conversation", conversationId: row.conversationId });
    }
  }
  async function remindDue(now: Date) {
    for (const row of await prisma.chatReminder.findMany({ where: { remindAt: { lte: now } }, take: 100, include: { user: true, message: { include: { author: true } } } })) {
      if (!(await prisma.chatReminder.deleteMany({ where: { id: row.id } })).count || row.message.deletedAt) continue;
      await sender.tell(row.user, { title: `Reminder: ${row.message.authorId === row.userId ? "your message" : `${chat.authorOf(row.message).name}'s message`}`, body: openText(row.message.body) || "A message you saved", signal: "deadline", conversationId: row.message.conversationId, messageId: row.message.id });
    }
  }
  async function askDue(now: Date) {
    for (const row of await prisma.chatConversation.findMany({ where: { checkInAt: { lte: now } }, take: 50, select: { id: true, checkIn: true, checkInAt: true } })) {
      const checkIn = readCheckIn(row.checkIn);
      await prisma.chatConversation.update({ where: { id: row.id }, data: { checkInAt: checkIn ? nextCheckIn(checkIn, now) : null } });
      // One that was due while the server was off isn't asked in the middle of the night.
      if (checkIn && now.getTime() - new Date(row.checkInAt).getTime() < 3 * 60 * 60_000) await chat.post({ conversationId: row.id, kind: "checkin", body: checkIn.question });
    }
  }
  /** Disappearing messages, and visits that ran out. Pinned messages and decisions stay. */
  async function forget(now: Date) {
    for (const row of await prisma.chatConversation.findMany({ where: { expireDays: { not: null } }, select: { id: true, expireDays: true } })) {
      const gone = await chat.erase({ conversationId: row.id, createdAt: { lt: new Date(now.getTime() - row.expireDays * 86_400_000) }, pinnedAt: null, decidedAt: null, threadId: null });
      if (gone) for (const userId of (await chat.audienceOf(row.id))?.userIds || []) liveEvents.publish([userId], "chat", { kind: "conversation", conversationId: row.id });
    }
    await prisma.chatParticipant.deleteMany({ where: { visitingUntil: { lt: now } } });
  }
  /** Messages from before encryption, a few hundred at a time until none are left. */
  async function sealOld() {
    const messages = await prisma.chatMessage.findMany({ where: { NOT: [{ body: { startsWith: "enc:v2:" } }, { body: "" }] }, select: { id: true, body: true }, take: 300 });
    for (const row of messages) if (!isSealedText(row.body)) await prisma.chatMessage.updateMany({ where: { id: row.id, body: row.body }, data: { body: sealText(row.body) } });
    return messages.length === 300;
  }

  /** Messages through Contact that nobody confirmed by email. */
  async function dropUnconfirmed(now: Date) {
    await prisma.portalRequestFollow.deleteMany({ where: { confirmedAt: null, createdAt: { lt: new Date(now.getTime() - 3 * 86_400_000) } } });
    for (const row of await prisma.portalRequest.findMany({ where: { pending: true, createdAt: { lt: new Date(now.getTime() - 3 * 86_400_000) } }, select: { id: true, conversationId: true }, take: 100 })) {
      await chat.erase({ conversationId: row.conversationId });
      await prisma.portalRequest.delete({ where: { id: row.id } });
      await prisma.chatConversation.deleteMany({ where: { id: row.conversationId } });
    }
  }

  // ---- What happens in a project shows in its chat ------------------------------------------------
  const live: Record<string, string> = { card: "card", review_asset: "video", build: "build", portal_request: "ticket", calendar_event: "event" };
  /** Something changed that a recent message shows: everyone reading it sees how it stands now. */
  async function refreshShown(kind: string, id: string) {
    const rows = await prisma.chatMessage.findMany({ where: { deletedAt: null, createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) }, objects: { contains: `"${id}"` } }, orderBy: { createdAt: "desc" }, select: { id: true, objects: true }, take: 20 });
    for (const row of rows) if (row.objects.includes(`"kind":"${kind}"`)) await chat.broadcast(row.id, "updated");
  }
  async function followActivity(domainEvent: any) {
    const activity = domainEvent.payload || {}, type = String(activity.type || ""), entity = String(activity.entityType || ""), id = String(activity.entityId || "");
    if (entity === "card" && ["moved", "completed", "reopened", "archived", "restored", "deleted"].includes(type)) await tickets.followCards([id]);
    if (live[entity] && id) await refreshShown(live[entity]!, id);
    const projectId = String(activity.projectId || "");
    if (!projectId || Date.now() - new Date(activity.createdAt || Date.now()).getTime() > 60 * 60_000) return;
    const decision = readData(typeof activity.metadata === "string" ? activity.metadata : JSON.stringify(activity.metadata || {})).decision;
    const update = entity === "build" && type === "created" ? { key: "build", kind: "build", text: "New build" } : entity === "review_asset" && type === "uploaded" ? { key: "review", kind: "video", text: "New video to review" }
      : entity === "review_asset" && decision ? { key: "review", kind: "video", text: decision === "approved" ? "Video approved" : "Changes asked for on a video" }
      : entity === "card" && (type === "completed" || (type === "moved" && await prisma.card.findFirst({ where: { id, list: { isDone: true } }, select: { id: true } }))) ? { key: "card", kind: "card", text: "Card done" }
      : null;
    if (update) await postUpdate(projectId, update.key, update.text, [{ kind: update.kind, id }], activity.id ? String(activity.id) : null, activity.userId || null);
  }
  async function postUpdate(projectId: string, key: string, text: string, objects: any[], source: string | null, actorId: string | null) {
    const space = await prisma.chatConversation.findUnique({ where: { spaceKey: `project:${projectId}` }, select: { id: true, updates: true } });
    if (!space || !JSON.parse(space.updates || "[]").includes(key)) return;
    // The same activity can arrive twice; it's posted once.
    if (source && await prisma.chatMessage.findFirst({ where: { conversationId: space.id, kind: "event", createdAt: { gt: new Date(Date.now() - 86_400_000) }, data: { contains: `"source":"${source}"` } }, select: { id: true } })) return;
    const actor = actorId ? await prisma.user.findUnique({ where: { id: actorId }, select: { displayName: true, preferredName: true, username: true } }) : null;
    await chat.post({ conversationId: space.id, kind: "event", body: actor ? `${text} by ${personName(actor)}` : text, data: { type: key, path: true, ...(source ? { source } : {}) }, objects });
  }
  /** A bug a player reported on a project whose chat follows bugs. */
  async function ticketOpened(row: any) {
    if (row.projectId && CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)].listed) await postUpdate(row.projectId, "bug", row.kind === "bug" ? "New bug report" : "New idea", [{ kind: "ticket", id: row.id }], row.id, null);
  }

  // ---- Discord ------------------------------------------------------------------------------------
  const newer = (a: string, b: string) => BigInt(a || "0") > BigInt(b || "0");
  async function syncDiscord() {
    const linked = await prisma.chatConversation.findMany({ where: { discordChannelId: { not: null } }, take: 50 });
    if (!linked.length) return false;
    const settings = await readSettings();
    if (!settings.discordBotToken) return true;
    const bot = await discordRequest(settings, "/users/@me");
    for (const row of linked) {
      try {
        await fromDiscord(row, settings, String(bot.id));
        await toDiscord(row, settings);
        if (row.discordError) await prisma.chatConversation.update({ where: { id: row.id }, data: { discordError: null } });
      } catch (error: any) {
        const message = error?.hint || `Discord said: ${String(error?.message || "no answer").slice(0, 200)}`;
        if (message !== row.discordError) await prisma.chatConversation.update({ where: { id: row.id }, data: { discordError: message } });
      }
    }
    return true;
  }
  async function fromDiscord(row: any, settings: any, botId: string) {
    const found: any[] = await discordRequest(settings, `/channels/${row.discordChannelId}/messages?limit=${DISCORD_BATCH}${row.discordCursor ? `&after=${row.discordCursor}` : ""}`);
    if (!found.length) return;
    const messages = [...found].sort((a, b) => newer(a.id, b.id) ? 1 : -1), people = messages.filter((message) => message.author?.id !== botId && !message.author?.bot && [0, 19].includes(message.type));
    for (const message of people) {
      const body = [String(message.content || "").replace(/<@!?(\d+)>/g, (_all, id) => `@${message.mentions?.find((entry: any) => entry.id === id)?.username || "someone"}`).replace(/<#\d+>/g, "#channel").replace(/<a?:(\w+):\d+>/g, ":$1:"), ...(message.attachments || []).map((file: any) => file.url)].filter(Boolean).join("\n").slice(0, 8000);
      if (!body) continue;
      const linkedUser = await prisma.user.findFirst({ where: { discordUserId: String(message.author.id), archived: false }, select: { id: true } }).catch(() => null);
      const inIt = linkedUser && (await chat.audienceOf(row.id))?.userIds.includes(String(linkedUser.id));
      const avatarUrl = message.author.avatar ? `https://cdn.discordapp.com/avatars/${message.author.id}/${message.author.avatar}.png?size=64` : null;
      await chat.post({ conversationId: row.id, authorId: inIt ? linkedUser.id : null, body, data: { discord: { id: message.author.id, name: message.member?.nick || message.author.global_name || message.author.username, avatarUrl } }, discordId: String(message.id), at: new Date() }).catch((error: any) => { if (error?.code !== "P2002") throw error; });
    }
    await prisma.chatConversation.update({ where: { id: row.id }, data: { discordCursor: String(messages[messages.length - 1].id) } });
    // Without the intent Discord hands over messages with nothing in them.
    if (people.length && people.every((message) => !message.content && !message.attachments?.length && !message.embeds?.length && !message.sticker_items?.length)) throw Object.assign(new Error("empty"), { hint: "Discord sends empty messages. Turn on Message Content Intent for the bot in Discord's developer page." });
  }
  async function toDiscord(row: any, settings: any) {
    const waiting = await prisma.chatMessage.findMany({ where: { conversationId: row.id, discordId: null, deletedAt: null, kind: { in: ["message", "poll"] }, threadId: null, authorId: { not: null }, createdAt: { gt: new Date(Date.now() - 60 * 60_000), lt: new Date(Date.now() - 1500) } }, orderBy: { createdAt: "asc" }, take: 20, include: { author: true, attachments: { select: { fileName: true } } } });
    const linkedAt = await prisma.chatMessage.findFirst({ where: { conversationId: row.id, kind: "event", data: { contains: "\"type\":\"discord\"" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    for (const message of waiting) {
      if (linkedAt && message.createdAt < linkedAt.createdAt) continue;
      const text = [openText(message.body), message.attachments.length ? `(${message.attachments.map((file: any) => file.fileName).join(", ")} in Cluster)` : ""].filter(Boolean).join("\n");
      const sent = await discordRequest(settings, `/channels/${row.discordChannelId}/messages`, { method: "POST", body: { content: `**${personName(message.author).replace(/[*_`~|]/g, "")}**: ${text || "Shared something in Cluster"}`.slice(0, 1990), allowed_mentions: { parse: [] } } });
      await prisma.chatMessage.update({ where: { id: message.id }, data: { discordId: String(sent.id) } });
    }
  }

  const safely = async (name: string, run: () => Promise<unknown>) => { try { return await run(); } catch (error) { warn(error, `chat: ${name} failed`); return null; } };
  return {
    followActivity, ticketOpened, syncDiscord, sealOld,
    /** Every half minute. */
    async tick() { const now = new Date(); await safely("sending later", () => sendDue(now)); await safely("reminders", () => remindDue(now)); await safely("check-ins", () => askDue(now)); },
    /** Every ten minutes. */
    async tidy() { await safely("disappearing messages", () => forget(new Date())); await safely("unconfirmed", () => dropUnconfirmed(new Date())); await safely("members", () => chat.syncSpaces()); await safely("files", () => chat.files.tidy()); await safely("cards", () => tickets.followCards()); return Boolean(await safely("encrypting", sealOld)); },
  };
}
