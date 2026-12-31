import { randomBytes } from "node:crypto";
import { CLUSTER_TICKET_ACTIVE, clusterTicketCode, clusterTicketStatusLabel } from "@cluster/shared";
import { attachmentsWaiting, attachmentView, createAttachmentStore, newAttachment, type AnnouncedAttachment } from "../../core/chunked-attachments.js";
import { liveEvents } from "../../core/live-events.js";
import { openText, sealText } from "../../core/sealed-text.js";
import { isExternalAccount } from "../portal/portal-boundary.js";
import { describeChatObjects, objectKey, parseChatObjects, type ChatObjectRef, type ChatObjectView } from "./chat-objects.js";

/**
 * What every chat shares, whoever posts to it: the chat page, a ticket's
 * replies, Discord, project updates and check-ins. Who's in a chat depends on
 * its kind: the people added to a direct chat or group, everyone on the
 * project, team or department behind a space, and whoever can see the ticket
 * behind an outside chat.
 */
export const personSelect = { id: true, displayName: true, preferredName: true, username: true, avatarUrl: true, accountType: true, preferences: true };
export const personName = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Someone");
export const person = (user: any) => ({ id: user.id, name: personName(user), avatarUrl: user.avatarUrl || null, ...(isExternalAccount(user) ? { external: true } : {}) });
export const readData = (value: unknown): any => { try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" ? parsed : {}; } catch { return {}; } };
export const messageInclude = {
  author: { select: personSelect },
  replyTo: { select: { id: true, body: true, deletedAt: true, data: true, author: { select: personSelect } } },
  reactions: { select: { emoji: true, userId: true, user: { select: personSelect } }, orderBy: { createdAt: "asc" as const } },
  attachments: { orderBy: { createdAt: "asc" as const } },
  pollVotes: { select: { option: true, userId: true, user: { select: personSelect } } },
  threadReplies: { where: { deletedAt: null }, orderBy: { createdAt: "desc" as const }, take: 3, select: { createdAt: true, data: true, author: { select: personSelect } } },
  _count: { select: { threadReplies: { where: { deletedAt: null } } } },
};
export type SpaceKind = "project" | "team" | "department";
export const readSpaceKey = (key: string | null | undefined) => { const match = /^(project|team|department):(.+)$/.exec(String(key || "")); return match ? { kind: match[1] as SpaceKind, id: match[2]! } : null; };
/** Tickets that show as a chat: the ones that are conversations, and any other the studio wrote back on. */
export const chatTicketWhere = { OR: [{ kind: { in: ["support", "contact", "request"] } }, { studioRepliedAt: { not: null } }] };

export type PostInput = {
  conversationId: string; authorId?: string | null; body?: string; kind?: "message" | "note" | "poll" | "checkin" | "event"; data?: Record<string, unknown>;
  files?: AnnouncedAttachment[]; objects?: ChatObjectRef[]; priority?: "normal" | "high"; replyToId?: string | null; threadId?: string | null; discordId?: string | null; at?: Date;
};

export function createChatCore({ prisma, attachmentsRoot, portalRoot, warn }: { prisma: any; attachmentsRoot: string; portalRoot: string; warn: (error: unknown, message: string) => void }) {
  /** Set by the ticket service: whether this person can see a ticket. */
  let ticketAccess: (user: any, request: any) => Promise<boolean> = async () => false;

  // ---- Spaces ---------------------------------------------------------------
  const studioOnly = (rows: any[]) => [...new Set<string>(rows.filter((row) => row.user && !row.user.archived && !isExternalAccount(row.user)).map((row) => String(row.userId)))];
  const memberUser = { select: { archived: true, accountType: true } };
  const activeMembership = () => ({ status: "active", AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: new Date() } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }] });
  /** The studio members behind a space, read fresh so leaving a project closes its chat right away. */
  async function spaceMembers(key: string): Promise<string[]> {
    const space = readSpaceKey(key);
    if (!space) return [];
    if (space.kind === "project") return studioOnly(await prisma.projectMembership.findMany({ where: { projectId: space.id, project: { archived: false }, ...activeMembership() }, select: { userId: true, user: memberUser } }));
    if (space.kind === "team") return studioOnly(await prisma.studioTeamMember.findMany({ where: { teamId: space.id, archived: false, team: { archived: false } }, select: { userId: true, user: memberUser } }));
    const [jobs, extra] = await Promise.all([
      prisma.employment.findMany({ where: { departmentId: space.id, active: true, department: { archived: false } }, select: { userId: true, user: memberUser } }),
      prisma.userDepartment.findMany({ where: { departmentId: space.id, department: { archived: false } }, select: { userId: true, user: memberUser } }),
    ]);
    return studioOnly([...jobs, ...extra]);
  }
  async function spaceInfo(key: string): Promise<{ title: string; iconId: string | null; color: string | null } | null> {
    const space = readSpaceKey(key);
    if (!space) return null;
    const row = space.kind === "project" ? await prisma.project.findUnique({ where: { id: space.id }, select: { name: true, iconId: true, color: true } })
      : space.kind === "team" ? await prisma.studioTeam.findUnique({ where: { id: space.id }, select: { name: true, color: true } }) : await prisma.department.findUnique({ where: { id: space.id }, select: { name: true, color: true } });
    return row ? { title: row.name, iconId: row.iconId || null, color: row.color || null } : null;
  }
  /** Give everyone in a space their place in its chat, and take it from those who left. */
  async function syncSpace(conversation: { id: string; spaceKey: string }) {
    const members = await spaceMembers(conversation.spaceKey);
    const current = await prisma.chatParticipant.findMany({ where: { conversationId: conversation.id }, select: { userId: true, visitingUntil: true } });
    const gone = current.filter((row: any) => !row.visitingUntil && !members.includes(row.userId)).map((row: any) => row.userId), missing = members.filter((id) => !current.some((row: any) => row.userId === id));
    if (gone.length) { await prisma.chatParticipant.deleteMany({ where: { conversationId: conversation.id, userId: { in: gone } } }); liveEvents.publish(gone, "chat", { kind: "conversation", conversationId: conversation.id }); }
    if (missing.length) await prisma.chatParticipant.createMany({ data: missing.map((userId) => ({ conversationId: conversation.id, userId })), skipDuplicates: true });
    return members;
  }
  async function ensureSpace(key: string) {
    const existing = await prisma.chatConversation.findUnique({ where: { spaceKey: key }, select: { id: true, spaceKey: true } });
    const row = existing || await prisma.chatConversation.create({ data: { kind: "space", spaceKey: key, updates: JSON.stringify(readSpaceKey(key)?.kind === "project" ? ["build", "review", "bug"] : []) }, select: { id: true, spaceKey: true } })
      .catch(() => prisma.chatConversation.findUnique({ where: { spaceKey: key }, select: { id: true, spaceKey: true } }));
    await syncSpace(row);
    return String(row.id);
  }
  /** Every project, team and department with at least two people gets a chat. A project's own team shares the project's. */
  async function syncSpaces() {
    const [projects, teams, departments] = await Promise.all([
      prisma.project.findMany({ where: { archived: false }, select: { id: true } }),
      prisma.studioTeam.findMany({ where: { archived: false, projectId: null }, select: { id: true } }),
      prisma.department.findMany({ where: { archived: false }, select: { id: true } }),
    ]);
    const keys = [...projects.map((row: any) => `project:${row.id}`), ...teams.map((row: any) => `team:${row.id}`), ...departments.map((row: any) => `department:${row.id}`)];
    const existing = new Set((await prisma.chatConversation.findMany({ where: { kind: "space" }, select: { id: true, spaceKey: true } })).map((row: any) => String(row.spaceKey)));
    for (const key of keys) if (existing.has(key) || (await spaceMembers(key)).length > 1) await ensureSpace(key);
    // Archived ones close: nobody's in them until they're back.
    for (const key of existing) if (!keys.includes(key as string)) { const row = await prisma.chatConversation.findUnique({ where: { spaceKey: key }, select: { id: true, spaceKey: true } }); if (row) await syncSpace(row); }
  }

  // ---- Reading ----------------------------------------------------------------
  /** The chat, if this person may read it, with everyone in it. */
  async function conversationFor(id: string, user: any) {
    const row = await prisma.chatConversation.findUnique({ where: { id }, include: { request: true, participants: { include: { user: { select: personSelect } } } } });
    if (!row) return null;
    const own = row.participants.find((entry: any) => entry.userId === user.id), visiting = Boolean(own?.visitingUntil && new Date(own.visitingUntil) > new Date());
    const participants = row.participants.filter((entry: any) => !entry.visitingUntil);
    if (row.kind === "space") {
      const members = await spaceMembers(row.spaceKey);
      if (!members.includes(String(user.id)) && !visiting) return null;
      return { ...row, participants, own, visiting, basic: false, userIds: members };
    }
    if (row.kind === "outside") {
      const inIt = Boolean(own && !own.visitingUntil);
      if (!row.request || isExternalAccount(user) || (!inIt && !visiting && !(await ticketAccess(user, row.request)))) return null;
      return { ...row, participants, own, visiting: visiting && !inIt, basic: false, userIds: participants.map((entry: any) => String(entry.userId)) as string[] };
    }
    if (!own || (own.visitingUntil && !visiting)) return null;
    return { ...row, participants, own, visiting, basic: participants.some((entry: any) => isExternalAccount(entry.user)), userIds: participants.map((entry: any) => String(entry.userId)) as string[] };
  }
  const objectViews = (messages: any[]) => describeChatObjects(prisma, messages.flatMap(parseChatObjects));
  function authorOf(message: any, request?: any) {
    if (message.author) return person(message.author);
    const data = readData(message.data);
    if (data.discord) return { id: `discord:${data.discord.id || ""}`, name: String(data.discord.name || "Discord"), avatarUrl: data.discord.avatarUrl || null, via: "Discord" };
    if (message.kind === "event" || message.kind === "checkin") return { id: "cluster", name: "Cluster", avatarUrl: null, system: true };
    if (data.studio) return { id: "studio", name: "Studio", avatarUrl: null };
    return { id: "guest", name: request?.contactName || (request?.audience === "client" ? "Client" : "Player"), avatarUrl: null, external: true };
  }
  function serialize(message: any, viewerId: string, objects: Map<string, ChatObjectView> = new Map(), request?: any) {
    const deleted = Boolean(message.deletedAt), data = readData(message.data);
    const reactions = new Map<string, { emoji: string; count: number; mine: boolean; names: string[] }>();
    for (const reaction of deleted ? [] : message.reactions || []) {
      const entry = reactions.get(reaction.emoji) || { emoji: reaction.emoji, count: 0, mine: false, names: [] as string[] };
      entry.count += 1; entry.mine ||= reaction.userId === viewerId; entry.names.push(personName(reaction.user));
      reactions.set(reaction.emoji, entry);
    }
    const votes = message.pollVotes || [];
    return {
      id: message.id, conversationId: message.conversationId, createdAt: message.createdAt, editedAt: message.editedAt || null, priority: message.priority === "high" ? "high" : "normal",
      kind: message.kind, deleted, body: deleted ? "" : openText(message.body), author: authorOf(message, request), threadId: message.threadId || null,
      replyTo: message.replyTo ? { id: message.replyTo.id, author: authorOf(message.replyTo, request).name, body: message.replyTo.deletedAt ? "" : openText(message.replyTo.body).slice(0, 160), deleted: Boolean(message.replyTo.deletedAt) } : null,
      reactions: [...reactions.values()],
      attachments: deleted ? [] : attachmentView(message.attachments || [], "/api/chat/attachments"),
      files: deleted ? [] : attachmentsWaiting(message.attachments || []),
      objects: deleted ? [] : parseChatObjects(message).map((ref) => objects.get(objectKey(ref))).filter(Boolean),
      pendingAttachments: deleted ? 0 : (message.attachments || []).filter((row: any) => row.state === "uploading" || row.state === "checking").length,
      thread: message._count?.threadReplies ? { count: message._count.threadReplies, lastAt: message.threadReplies?.[0]?.createdAt || null, people: [...new Map((message.threadReplies || []).map((reply: any) => { const who = authorOf(reply, request); return [who.id, who]; })).values()] } : null,
      pinned: Boolean(message.pinnedAt), decided: message.decidedAt || null,
      ...(message.kind === "poll" && !deleted ? { poll: { options: (Array.isArray(data.options) ? data.options : []).map((label: string, option: number) => { const chosen = votes.filter((vote: any) => vote.option === option); return { label, count: chosen.length, mine: chosen.some((vote: any) => vote.userId === viewerId), names: chosen.map((vote: any) => personName(vote.user)) }; }), multiple: data.multiple === true, closed: Boolean(data.closedAt), voters: new Set(votes.map((vote: any) => vote.userId)).size } } : {}),
      ...(message.kind === "checkin" ? { checkin: true } : {}),
      ...(message.kind === "event" ? { event: { type: String(data.type || ""), path: data.path || null } } : {}),
    };
  }

  // ---- Writing ----------------------------------------------------------------
  /** Everyone reading an outside chat from Tickets hears that something changed, without what. */
  const nudge = (conversation: { id: string; kind: string }) => { if (conversation.kind === "outside") liveEvents.broadcast("chat", { kind: "outside", conversationId: conversation.id }); };
  async function audienceOf(conversationId: string) {
    const row = await prisma.chatConversation.findUnique({ where: { id: conversationId }, include: { request: true, participants: { select: { userId: true, visitingUntil: true } } } });
    if (!row) return null;
    return { ...row, userIds: row.kind === "space" ? await spaceMembers(row.spaceKey) : row.participants.filter((entry: any) => !entry.visitingUntil).map((entry: any) => String(entry.userId)) as string[] };
  }
  /** Tell everyone in the chat; each viewer's copy marks their own reactions and votes. */
  async function broadcast(messageId: string, kind: "message" | "updated") {
    const message = await prisma.chatMessage.findUnique({ where: { id: messageId }, include: messageInclude });
    const conversation = message && await audienceOf(message.conversationId);
    if (!message || !conversation) return null;
    const objects = await objectViews([message]);
    for (const userId of conversation.userIds) liveEvents.publish([userId], "chat", { kind, message: serialize(message, userId, objects, conversation.request) });
    nudge(conversation);
    if (message.threadId && kind === "message") await broadcast(message.threadId, "updated");
    return { message, objects, conversation };
  }
  async function post(input: PostInput) {
    const at = input.at || new Date(), id = randomBytes(12).toString("hex");
    const files = (input.files || []).map((file) => newAttachment(id, randomBytes(12).toString("hex"), file));
    await prisma.$transaction([
      prisma.chatMessage.create({ data: { id, conversationId: input.conversationId, authorId: input.authorId || null, kind: input.kind || "message", body: sealText(String(input.body || "")), data: JSON.stringify(input.data || {}), replyToId: input.replyToId || null, threadId: input.threadId || null, objects: JSON.stringify(input.objects || []), priority: input.priority || "normal", discordId: input.discordId || null, createdAt: at, attachments: { create: files } } }),
      prisma.chatConversation.update({ where: { id: input.conversationId }, data: { lastMessageAt: at } }),
      ...(input.authorId ? [prisma.chatParticipant.updateMany({ where: { conversationId: input.conversationId, userId: input.authorId }, data: { lastReadAt: at } })] : []),
    ]);
    const sent = await broadcast(id, "message");
    return { id, sent: sent!, uploads: files.map((file) => ({ id: file.id, name: file.fileName })) };
  }

  const files = createAttachmentStore({
    root: attachmentsRoot, portalRoot, rows: prisma.chatAttachment, warn,
    isOutside: async (messageId) => {
      const message = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { author: { select: { accountType: true } } } });
      return !message?.author || isExternalAccount(message.author);
    },
    changed: (attachment) => broadcast(attachment.messageId, "updated"),
  });

  /** Remove messages and their files for good. */
  async function erase(where: any) {
    const messages = await prisma.chatMessage.findMany({ where, select: { id: true, attachments: true }, take: 500 });
    if (!messages.length) return 0;
    await prisma.chatMessage.deleteMany({ where: { id: { in: messages.map((row: any) => row.id) } } });
    for (const message of messages) if (message.attachments.length) await files.removeMessage(message.id, message.attachments);
    return messages.length;
  }

  const ticketView = (request: any, names: Map<string, string> = new Map()) => request ? {
    id: request.id, number: request.number, code: clusterTicketCode(request.number), kind: request.kind, title: request.title, status: request.status, statusLabel: clusterTicketStatusLabel(request.kind, request.status, request.fixedIn),
    done: !CLUSTER_TICKET_ACTIVE.includes(request.status), priority: request.priority, contactName: request.contactName, contactCompany: request.contactCompany, contactId: request.contactId, assigneeUserId: request.assigneeUserId, assignee: names.get(String(request.assigneeUserId)) || null, awaitingStudio: request.lastFrom !== "studio",
  } : null;

  const ticketOf = async (request: any) => {
    const holder = request?.assigneeUserId ? await prisma.user.findUnique({ where: { id: request.assigneeUserId }, select: personSelect }) : null;
    return ticketView(request, new Map(holder ? [[String(holder.id), personName(holder)]] : []));
  };

  return {
    files, conversationFor, spaceMembers, spaceInfo, ensureSpace, syncSpaces, serialize, objectViews, authorOf, broadcast, post, erase, ticketView, ticketOf, audienceOf, nudge,
    setTicketAccess(check: typeof ticketAccess) { ticketAccess = check; },
  };
}
export type ChatCore = ReturnType<typeof createChatCore>;
