import { z } from "zod";
import { clusterTicketCode } from "@cluster/shared";
import type { AnnouncedAttachment } from "../../core/chunked-attachments.js";
import { isExternalAccount } from "../portal/portal-boundary.js";
import type { TicketService } from "../portal/ticket-service.js";
import { personName, readSpaceKey, type ChatCore } from "./chat-core.js";
import type { ChatObjectRef } from "./chat-objects.js";

/** Sending as a person, whether they pressed send now or picked a time, and telling the people it's for. */
export const prefs = (user: any) => { try { return JSON.parse(String(user?.preferences || "{}")) || {}; } catch { return {}; } };
export const priorityPeople = (user: any): string[] => Array.isArray(prefs(user).userChatPriorityPeople) ? prefs(user).userChatPriorityPeople.map(String) : [];
export const isMuted = (entry: any) => Boolean(entry?.mutedUntil && new Date(entry.mutedUntil).getTime() > Date.now());
export const CHECK_DAYS = z.array(z.number().int().min(0).max(6)).min(1).max(7);

export type Outgoing = { body: string; kind?: "message" | "note" | "poll"; data?: Record<string, unknown>; files?: AnnouncedAttachment[]; objects?: ChatObjectRef[]; priority?: "normal" | "high"; replyTo?: { id: string; authorId: string | null } | null; threadId?: string | null };

export function createChatSender({ prisma, chat, tickets, notifications }: { prisma: any; chat: ChatCore; tickets: TicketService; notifications: any }) {
  async function nameOf(conversation: any) {
    if (conversation.title) return conversation.title;
    if (conversation.kind === "space") return (await chat.spaceInfo(conversation.spaceKey))?.title || "a chat";
    if (conversation.kind === "outside") return conversation.request ? clusterTicketCode(conversation.request.number) : "a ticket";
    return "a group";
  }
  /** One line in someone's Inbox. People who keep message text out of notifications get only who and where. */
  async function tell(user: any, input: { title: string; body: string; signal: string; conversationId: string; messageId: string; actor?: any; important?: boolean; basic?: boolean }) {
    const quiet = prefs(user).userChatPrivateNotifications === true;
    const row = await prisma.notificationInboxItem.create({ data: {
      userId: user.id, category: "mentions", priority: input.important ? "high" : "normal", signal: input.signal, tool: "inbox", requiresAction: Boolean(input.important),
      title: input.title, message: quiet ? "Open Cluster to read it." : input.body.slice(0, 280), entityType: "chat_conversation", entityId: input.conversationId, actorLabel: input.actor ? personName(input.actor) : null,
      metadata: JSON.stringify({ messageId: input.messageId, ...(input.actor ? { actorId: input.actor.id } : {}), ...(input.basic ? { basic: true } : {}), ...(quiet ? { quiet: true } : {}) }),
    } }).catch(() => null);
    if (row) notifications?.publishRecord?.(row);
  }
  /** @mentions, replies and important messages land in the Inbox of the people they're for. */
  async function notifyInbox(conversation: any, author: any, messageId: string, input: Outgoing) {
    const others = conversation.participants.filter((entry: any) => entry.userId !== author.id && !(input.kind === "note" && isExternalAccount(entry.user)));
    const handles = new Set([...input.body.matchAll(/@([\w.-]{2,64})/g)].map((match) => match[1]!.toLowerCase())), many = conversation.kind !== "direct";
    const targets = new Map<string, "mention" | "comment" | "important">();
    for (const entry of others) if (handles.has(String(entry.user.username || "").toLowerCase()) || (handles.has("everyone") && many)) targets.set(String(entry.userId), "mention");
    const thread = input.threadId ? await prisma.chatMessage.findMany({ where: { OR: [{ id: input.threadId }, { threadId: input.threadId }], authorId: { not: null } }, select: { authorId: true }, distinct: ["authorId"], take: 50 }) : [];
    for (const authorId of [input.replyTo?.authorId, ...thread.map((row: any) => row.authorId)].filter(Boolean)) {
      const target = others.find((entry: any) => entry.userId === authorId);
      // A reply in a muted chat stays quiet unless the author is one of your priority people.
      if (target && !targets.has(target.userId) && (!isMuted(target) || priorityPeople(target.user).includes(author.id))) targets.set(String(target.userId), "comment");
    }
    if (input.priority === "high") for (const entry of others) targets.set(String(entry.userId), "important");
    if (!targets.size) return;
    const where = many ? ` in ${await nameOf(conversation)}` : "", verb = { mention: "mentioned you", comment: "replied to you", important: "sent an important message" };
    for (const [userId, signal] of targets) await tell(others.find((entry: any) => entry.userId === userId).user, { title: `${personName(author)} ${verb[signal]}${where}`, body: input.body || (input.files?.length ? "Sent a file" : ""), signal: signal === "important" ? "mention" : signal, conversationId: conversation.id, messageId, actor: author, important: signal === "important", basic: conversation.basic });
  }
  async function send(conversation: any, author: any, input: Outgoing) {
    const sent = await chat.post({ conversationId: conversation.id, authorId: author.id, body: input.body, kind: input.kind, data: input.data, files: input.files, objects: input.objects, priority: input.priority, replyToId: input.replyTo?.id, threadId: input.threadId });
    // Outside, a reply is also an answer to the ticket.
    if (conversation.kind === "outside" && conversation.request) { if (input.kind !== "note" && !input.threadId) await tickets.studioWrote(conversation.request, author, input.body || "Sent you a file."); else tickets.changed(conversation.request.id); }
    void notifyInbox(conversation, author, sent.id, input).catch(() => undefined);
    return sent;
  }
  return { send, tell, nameOf };
}
export type ChatSender = ReturnType<typeof createChatSender>;

/** A question asked on set days, at a time in the time zone of whoever set it up. */
export type CheckIn = { question: string; days: number[]; time: string; tz: string };
const timeZone = z.string().max(80).refine((value) => { try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; } }, "Unknown time zone.");
export const checkInSchema = z.object({ question: z.string().trim().min(3).max(300), days: CHECK_DAYS, time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), tz: timeZone }).strict();
/** How far ahead of UTC that zone's clock is at that moment. */
function zoneAhead(tz: string, at: Date) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(at).map((part) => [part.type, Number(part.value)]));
  return Date.UTC(parts.year!, parts.month! - 1, parts.day, parts.hour, parts.minute) - Math.floor(at.getTime() / 60_000) * 60_000;
}
export function nextCheckIn(value: CheckIn, after = new Date()) {
  const [hours, minutes] = value.time.split(":").map(Number), local = new Date(after.getTime() + zoneAhead(value.tz, after));
  for (let ahead = 0; ahead < 9; ahead += 1) {
    const wall = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + ahead, hours, minutes), at = new Date(wall - zoneAhead(value.tz, new Date(wall - zoneAhead(value.tz, new Date(wall)))));
    if (value.days.includes(new Date(wall).getUTCDay()) && at > after) return at;
  }
  return null;
}
export const readCheckIn = (value: string | null): CheckIn | null => { try { return value ? checkInSchema.parse(JSON.parse(value)) : null; } catch { return null; } };
export const spaceProjectId = (conversation: any) => { const space = readSpaceKey(conversation.spaceKey); return space?.kind === "project" ? space.id : null; };
