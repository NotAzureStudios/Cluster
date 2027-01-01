import { randomInt } from "node:crypto";
import {
  CLUSTER_CONTACT_REASONS, CLUSTER_TICKET_ACTIVE, CLUSTER_TICKET_INBOX_LABELS, CLUSTER_TICKET_KIND_INFO, clusterTicketCode, clusterTicketFirstStatus, clusterTicketKind, clusterTicketStatusLabel, clusterTicketStatuses,
  normalizeProjectPublicPage, ticketInboxFor, ticketInboxSubscribed, type ClusterTicketKind,
} from "@cluster/shared";
import type { AnnouncedAttachment } from "../../core/chunked-attachments.js";
import { constantTimeTextEqual, decryptClusterValue, encryptClusterValue, signClusterPayload, verifyClusterPayload } from "../../core/crypto-service.js";
import { liveEvents } from "../../core/live-events.js";
import { describeMailConfiguration } from "../../core/mail-transport.js";
import type { ChatCore } from "../chat/chat-core.js";
import { isExternalAccount, readPortalSettings } from "./portal-boundary.js";
import { canSeeTicket, type TicketViewerScope } from "./ticket-visibility.js";

/**
 * Tickets, whoever opens them and wherever they're answered. Every ticket has
 * one number and one chat. What the public page shows is kept apart from the
 * chat (publicTitle, publicBody), so a private conversation can never show by
 * making its ticket public.
 */
type Deps = {
  prisma: any; authorization: any; chat: ChatCore;
  readSettings: (force?: boolean) => Promise<any>;
  logActivity: (input: any) => Promise<unknown>;
  jobQueue: { enqueue: (input: any) => Promise<unknown> };
  decorateUserForClient: (user: any) => Promise<any>;
};

const KEY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", KEY_LENGTH = 6;
const newKey = () => Array.from({ length: KEY_LENGTH }, () => KEY_ALPHABET[randomInt(KEY_ALPHABET.length)]).join("");
const readKey = (row: any) => { try { return row.accessKey ? decryptClusterValue("ticket-key", row.accessKey) : ""; } catch { return ""; } };
export const ticketKeyMatches = (row: any, key: string) => { const own = readKey(row); return Boolean(own && key) && constantTimeTextEqual(own, String(key).trim().toUpperCase()); };
export const isActive = (status: string) => CLUSTER_TICKET_ACTIVE.includes(status);
export const readDetail = (value: string) => { try { return JSON.parse(value) || {}; } catch { return {}; } };

/** Applicant-facing stage for an application submission's status. */
export function applicationStage(status: string) {
  const value = String(status || "submitted").toLowerCase();
  if (["accepted", "approved", "offer"].includes(value)) return "Accepted";
  if (["converted", "joined", "onboarded"].includes(value)) return "Joined";
  if (["rejected", "declined", "withdrawn"].includes(value)) return "Closed";
  if (["reviewing", "in_review", "under_review", "interview", "shortlisted"].includes(value)) return "In review";
  return "Received";
}

/** Why something written for the public page should wait for the studio, or "". */
export function heldReason(text: string, blockedWords: string[]) {
  if (/https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|io|gg|co|ru|xyz|me|tv|info|link|top|shop|site|online|app|dev)\b/i.test(text)) return "It has a link in it.";
  if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(text)) return "It has an email address in it.";
  if (/(?:\d[\s().-]{0,3}){10,}/.test(text)) return "It looks like it has a phone number in it.";
  // Letters swapped for look-alikes still count.
  const plain = (value: string) => value.toLowerCase().replace(/[0@]/g, "o").replace(/[1!|]/g, "i").replace(/3/g, "e").replace(/[4]/g, "a").replace(/[5$]/g, "s").replace(/7/g, "t");
  const words = ` ${plain(text).replace(/[^\p{L}\p{N}]+/gu, " ")} `;
  return blockedWords.some((word) => words.includes(` ${plain(word).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `)) ? "It has a word on your blocked list." : "";
}

/** Players write plain text: no formatting, pictures or links reach the page. */
export const plainText = (value: string) => value.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, "").replace(/\n{4,}/g, "\n\n\n").trim();

export type NewTicket = {
  audience: "player" | "client" | "studio"; kind: ClusterTicketKind; title: string; body: string; files?: AnnouncedAttachment[]; authorId?: string | null;
  projectId?: string | null; category?: string | null; version?: string | null; platform?: string | null; contactName?: string | null; contactEmail?: string | null; contactCompany?: string | null; contactId?: string | null;
  requesterUserId?: string | null; submissionId?: string | null; senderHash?: string | null; keepPrivate?: boolean; pending?: boolean; notified?: string[];
};

export function createTicketService({ prisma, authorization, chat, readSettings, logActivity, jobQueue, decorateUserForClient }: Deps) {
  /** Set by the chat: what a new ticket does there. */
  let opened: (row: any) => Promise<unknown> = async () => undefined;
  const portal = async () => readPortalSettings(await readSettings());
  const mailOn = async () => describeMailConfiguration(await readSettings()).configured;
  /** An email address can only be confirmed when there's mail, and an address for the link in it. */
  const canConfirm = async () => await mailOn() && Boolean((await addressOf("player")).url);
  /** Tickets pages and badges refresh; the event carries only the ticket's id. */
  const changed = (id: string) => liveEvents.broadcast("tickets", { id });

  // ---- Who sees and hears about a ticket ---------------------------------------
  async function scopeFor(user: any): Promise<(TicketViewerScope & { user: any }) | null> {
    if (!user || user.archived || isExternalAccount(user) || ["SUSPENDED", "DISABLED", "PRIVACY_ERASED"].includes(String(user.accountState || "").toUpperCase())) return null;
    const decorated = user.workspaceRole !== undefined ? user : await decorateUserForClient(user), role = decorated?.workspaceRole || null;
    const manager = Boolean(decorated?.isAdmin) || authorization.hasToolPermission(user, role, "settings", "edit");
    if (!manager && !authorization.hasToolPermission(user, role, "tickets", "view")) return null;
    const userId = String(user.id);
    const [teams, employment, extra] = await Promise.all([
      prisma.studioTeamMember.findMany({ where: { userId, archived: false, team: { archived: false } }, select: { teamId: true } }),
      prisma.employment.findMany({ where: { userId, active: true }, select: { departmentId: true } }),
      prisma.userDepartment.findMany({ where: { userId }, select: { departmentId: true } }),
    ]);
    return { user, manager, userId, teamIds: teams.map((row: any) => String(row.teamId)), departmentIds: [...new Set([...employment, ...extra].map((row: any) => row.departmentId).filter(Boolean).map(String))] as string[] };
  }
  /** Managers see everything; others what's theirs, their team's or department's, not routed yet, or a chat they were brought into. */
  const visibleWhere = (scope: TicketViewerScope) => ({ pending: false, ...(scope.manager ? {} : { OR: [
    { assigneeUserId: scope.userId },
    ...(scope.teamIds.length ? [{ teamId: { in: scope.teamIds } }] : []),
    ...(scope.departmentIds.length ? [{ departmentId: { in: scope.departmentIds } }] : []),
    { assigneeUserId: null, teamId: null, departmentId: null },
    { conversation: { participants: { some: { userId: scope.userId, visitingUntil: null } } } },
  ] }) });
  chat.setTicketAccess(async (user, request) => { if (request.pending) return false; const scope = await scopeFor(user).catch(() => null); return Boolean(scope && canSeeTicket(scope, request)); });

  async function managers() {
    const rows = await prisma.workspaceMember.findMany({ where: { role: { in: ["owner", "admin"] }, user: { archived: false } }, select: { userId: true } });
    return [...new Set<string>(rows.map((row: any) => String(row.userId)))];
  }
  /** Whoever a ticket is routed to: its person, team or department, else the managers. */
  async function audienceOf(row: any): Promise<string[]> {
    if (row.assigneeUserId) return [String(row.assigneeUserId)];
    const ids = [...(row.teamId ? await chat.spaceMembers(`team:${row.teamId}`) : []), ...(row.departmentId ? await chat.spaceMembers(`department:${row.departmentId}`) : [])];
    return ids.length ? [...new Set(ids)] : managers();
  }
  async function notifyStudio(row: any, title: string, message: string, options: { isNew?: boolean; messageId?: string; notified?: string[] } = {}) {
    const userIds = (await audienceOf(row)).filter((id) => !options.notified?.includes(id));
    if (userIds.length) await logActivity({ type: "created", entityType: "portal_request", entityId: row.id, title, message, metadata: { userIds, notifyInbox: true, notificationSignal: "assignment", requiresAction: true, ...(options.messageId ? { messageId: options.messageId } : {}) } }).catch(() => undefined);
    if (options.isNew) await notifySubscribers(row, [...userIds, ...(options.notified || [])]).catch(() => undefined);
    changed(row.id);
  }
  /** People who subscribed to the inbox a new ticket came in through hear about it, if they can see it. */
  async function notifySubscribers(row: any, already: string[]) {
    const inbox = ticketInboxFor(row), skip = new Set(already.map(String)), userIds: string[] = [];
    for (const user of await prisma.user.findMany({ where: { archived: false, preferences: { contains: "ticketInboxSubscriptions" } }, take: 2_000 })) {
      if (skip.has(String(user.id))) continue;
      let preferences: any = {};
      try { preferences = JSON.parse(String(user.preferences || "{}")); } catch { continue; }
      if (!ticketInboxSubscribed(preferences?.ticketInboxSubscriptions, inbox)) continue;
      const scope = await scopeFor(user).catch(() => null);
      if (scope && canSeeTicket(scope, row)) userIds.push(String(user.id));
    }
    if (userIds.length) await logActivity({ type: "created", entityType: "portal_request", entityId: row.id, title: inbox === "applications" ? "New application" : `New ticket in ${CLUSTER_TICKET_INBOX_LABELS[inbox]}`, message: `${clusterTicketCode(row.number)} · ${row.title}`, metadata: {
      userIds, notifyInbox: true, notificationTool: "tickets", notificationCategory: "work", notificationSignal: "activity", notificationGroupKey: `ticket-inbox:${row.id}`, ticketInbox: inbox, ticketInboxSubscription: true,
    } });
  }

  // ---- Links and email ------------------------------------------------------------
  async function addressOf(audience: string) {
    const settings = await readSettings(), site = readPortalSettings(settings)[audience === "client" ? "client" : "player"];
    const main = String(settings.publicWebUrl || "").replace(/\/+$/, "");
    return { studio: String(settings.studioName || settings.workspaceName || "The studio"), url: site.host ? `https://${site.host}` : main ? `${main}/portal` : "" };
  }
  async function linkFor(row: any) {
    const { url } = await addressOf(row.audience), key = readKey(row);
    if (!url) return "";
    return row.audience === "client" ? url : `${url}/t/${row.number}${key ? `#k=${key}` : ""}`;
  }
  /** A ticket from before keys, or one whose link got out, gets a new one. */
  async function renewKey(id: string) {
    const row = await prisma.portalRequest.update({ where: { id }, data: { accessKey: encryptClusterValue("ticket-key", newKey()) } });
    return { key: readKey(row), link: await linkFor(row) };
  }
  async function email(to: string, subject: string, lines: string[], reason: string) {
    if (!to || !(await mailOn())) return;
    await jobQueue.enqueue({ type: "mail.send", queue: "default", maxAttempts: 5, priority: 20, costUnits: 1, payload: { to, subject: subject.slice(0, 200), text: lines.join("\n"), reason } }).catch(() => undefined);
  }
  async function requesterEmail(row: any) {
    const account = row.requesterUserId ? await prisma.user.findUnique({ where: { id: row.requesterUserId }, select: { email: true } }) : null;
    return String(account?.email || row.contactEmail || "").trim();
  }
  const confirmToken = (row: any) => signClusterPayload("ticket-confirm", String(row.id)).digest;

  // ---- Following --------------------------------------------------------------------
  const followToken = (id: string, purpose: "ticket-follow" | "ticket-unfollow") => `${id}.${signClusterPayload(purpose, id).digest}`;
  async function followOf(token: string, purpose: "ticket-follow" | "ticket-unfollow") {
    const id = token.split(".")[0] || "";
    return id && constantTimeTextEqual(token, followToken(id, purpose)) ? prisma.portalRequestFollow.findUnique({ where: { id }, include: { request: { select: { number: true } } } }) : null;
  }
  /** Asks the address first: nobody gets mail because someone else typed it in. */
  async function follow(row: any, address: string) {
    const entry = await prisma.portalRequestFollow.upsert({ where: { requestId_email: { requestId: row.id, email: address } }, create: { requestId: row.id, email: address }, update: {} });
    if (entry.confirmedAt) return;
    const { studio, url } = await addressOf("player");
    await email(address, `Follow ${clusterTicketCode(row.number)}?`, [`Open this link to get an email when ${studio} moves "${row.publicTitle || row.title}" along:`, "", `${url}/t/${row.number}#follow=${followToken(entry.id, "ticket-follow")}`, "", "If you didn't ask for this, ignore this email."], "portal-follow");
  }
  async function confirmFollow(token: string): Promise<number | null> {
    const entry = await followOf(token, "ticket-follow");
    if (entry && !entry.confirmedAt) { await prisma.portalRequestFollow.update({ where: { id: entry.id }, data: { confirmedAt: new Date() } }); changed(entry.requestId); }
    return entry?.request.number ?? null;
  }
  async function unfollow(token: string): Promise<boolean> {
    const entry = await followOf(token, "ticket-unfollow");
    if (entry) { await prisma.portalRequestFollow.deleteMany({ where: { id: entry.id } }); changed(entry.requestId); }
    return Boolean(entry);
  }
  /** A public ticket moved: everyone following it hears, except whoever reported it, who already did. */
  async function tellFollowers(row: any, line: string, reporter: string) {
    if (row.visibility !== "public" || !(await portal()).player.follows) return;
    const { url } = await addressOf("player");
    for (const entry of await prisma.portalRequestFollow.findMany({ where: { requestId: row.id, confirmedAt: { not: null }, email: { not: reporter.toLowerCase() } }, take: 2_000 }))
      await email(entry.email, `${clusterTicketCode(row.number)}: ${line}`, [row.publicTitle || row.title, line, "", `${url}/t/${row.number}`, "", `Stop these emails: ${url}/t/${row.number}#unfollow=${followToken(entry.id, "ticket-unfollow")}`], "portal-follow");
  }

  // ---- History --------------------------------------------------------------------
  const event = (requestId: string, type: string, detail: Record<string, unknown> = {}, options: { public?: boolean; actorUserId?: string | null } = {}) =>
    prisma.portalRequestEvent.create({ data: { requestId, type, detail: JSON.stringify(detail), public: Boolean(options.public), actorUserId: options.actorUserId || null } });

  // ---- Opening one ------------------------------------------------------------------
  /** Bugs go to the project's team, and contacts to whoever handles that reason. */
  async function routeFor(input: NewTicket): Promise<Record<string, string>> {
    if (input.kind === "contact") {
      const route = (await portal()).player.contact.reasons.find((reason) => reason.key === input.category)?.route;
      if (route) return route.kind === "user" ? { assigneeUserId: route.id } : route.kind === "team" ? { teamId: route.id } : { departmentId: route.id };
    }
    if (input.kind === "bug" && input.projectId) {
      const team = await prisma.studioTeam.findUnique({ where: { projectId: input.projectId }, select: { id: true, archived: true } });
      if (team && !team.archived) return { teamId: team.id };
    }
    return {};
  }
  async function visibilityFor(input: NewTicket): Promise<{ visibility: string; heldReason?: string }> {
    if (!CLUSTER_TICKET_KIND_INFO[input.kind].listed || input.keepPrivate || input.audience === "client") return { visibility: "private" };
    if (input.audience === "studio") return { visibility: "public" };
    const project = input.projectId ? await prisma.project.findUnique({ where: { id: input.projectId }, select: { publicPage: true } }) : null;
    const reason = heldReason(`${input.title}\n${input.body}\n${input.version || ""} ${input.platform || ""}`, (await portal()).player.blockedWords);
    if (reason) return { visibility: "held", heldReason: reason };
    return normalizeProjectPublicPage(project?.publicPage).checkFirst ? { visibility: "held", heldReason: "This project checks tickets first." } : { visibility: "public" };
  }
  const NEW_TITLE: Record<string, string> = { bug: "Bug report", idea: "New idea", support: "Support ticket", contact: "New message through Contact", request: "New request", application: "New application" };

  async function open(input: NewTicket) {
    const [route, shown] = await Promise.all([routeFor(input), visibilityFor(input)]);
    const listed = CLUSTER_TICKET_KIND_INFO[input.kind].listed && shown.visibility !== "private", key = newKey();
    const row = await prisma.portalRequest.create({ data: {
      audience: input.audience, kind: input.kind, title: input.title, status: clusterTicketFirstStatus(input.kind), accessKey: encryptClusterValue("ticket-key", key), ...shown, ...(listed ? { publicTitle: input.title, publicBody: input.body } : {}),
      projectId: input.projectId || null, category: input.category || null, version: input.version || null, platform: input.platform || null, contactName: input.contactName || null, contactEmail: input.contactEmail || null, contactCompany: input.contactCompany || null, contactId: input.contactId || null,
      requesterUserId: input.requesterUserId || null, submissionId: input.submissionId || null, senderHash: input.senderHash || null, pending: Boolean(input.pending), ...route, ...(route.assigneeUserId ? { claimedAt: new Date() } : {}),
      conversation: { create: { kind: "outside" } }, events: { create: { type: "created", public: true } },
    } });
    if (route.assigneeUserId) await join(row, route.assigneeUserId);
    const first = input.body || input.files?.length ? await chat.post({ conversationId: row.conversationId, authorId: input.authorId, body: input.body, files: input.files }) : null;
    if (input.pending) await sendConfirmation(row); else await announce(row, input.notified);
    return { row, key, uploads: first?.uploads || [] };
  }
  async function announce(row: any, notified?: string[]) {
    const from = row.audience === "client" ? ` from ${row.contactName || "a client"}` : row.kind === "contact" ? ` from ${[row.contactName, row.contactCompany].filter(Boolean).join(", ")}` : "";
    await notifyStudio(row, `${NEW_TITLE[row.kind] || "New ticket"}${from}`, `${clusterTicketCode(row.number)} · ${row.title}`, { isNew: true, notified });
    void opened(row).catch(() => undefined);
  }
  async function sendConfirmation(row: any) {
    const { studio, url } = await addressOf(row.audience);
    await email(row.contactEmail, `Confirm your message to ${studio}`, [`Open this link to send your message "${row.title}" to ${studio}:`, "", `${url}/t/${row.number}#k=${readKey(row)}&confirm=${confirmToken(row)}`, "", "If you didn't write to them, ignore this email and nothing is sent."], "portal-confirm");
  }
  async function confirm(row: any, token: string) {
    if (!row.pending) return row;
    if (!constantTimeTextEqual(token, confirmToken(row)) && !verifyClusterPayload("ticket-confirm", String(row.id), { ...signClusterPayload("ticket-confirm", String(row.id)), digest: token })) return null;
    const saved = await prisma.portalRequest.update({ where: { id: row.id }, data: { pending: false, createdAt: new Date(), lastActivityAt: new Date() } });
    await announce(saved);
    return saved;
  }

  // ---- Talking ------------------------------------------------------------------------
  /** The studio's side of a ticket's chat. */
  const join = (row: any, userId: string, added = false) => prisma.chatParticipant.upsert({ where: { conversationId_userId: { conversationId: row.conversationId, userId } }, create: { conversationId: row.conversationId, userId, added }, update: { visitingUntil: null, ...(added ? { added } : {}) } });
  async function requesterWrote(row: any, body: string, options: { files?: AnnouncedAttachment[]; authorId?: string | null } = {}) {
    const reopened = clusterTicketStatuses(row.kind).some((status) => status.id === "open") && ["resolved", "waiting"].includes(row.status);
    const sent = await chat.post({ conversationId: row.conversationId, authorId: options.authorId, body, files: options.files });
    await prisma.portalRequest.update({ where: { id: row.id }, data: { lastActivityAt: new Date(), lastFrom: "requester", ...(reopened ? { status: "open" } : {}) } });
    await notifyStudio(row, row.audience === "client" ? "New reply from a client" : "New reply on a ticket", `${clusterTicketCode(row.number)} · ${row.title}`, { messageId: sent.id });
    return sent;
  }
  /** After someone at the studio wrote in a ticket's chat: claim it, mark it answered and tell the person. */
  async function studioWrote(row: any, author: any, text: string, status?: string) {
    const now = new Date(), chatStatuses = CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)].chat;
    await prisma.portalRequest.update({ where: { id: row.id }, data: {
      lastActivityAt: now, lastFrom: "studio", studioRepliedAt: now, ...(status ? { status } : chatStatuses && row.status === "open" ? { status: "waiting" } : {}),
      ...(row.firstResponseAt ? {} : { firstResponseAt: now }), ...(row.assigneeUserId ? {} : { assigneeUserId: author.id, claimedAt: now }),
    } });
    await join(row, author.id);
    if (row.requesterUserId) await logActivity({ userId: author.id, type: "commented", entityType: "portal_request", entityId: row.id, title: "The studio replied to your request", message: row.title, metadata: { userIds: [row.requesterUserId], notifyInbox: true } }).catch(() => undefined);
    const { studio } = await addressOf(row.audience), link = await linkFor(row);
    await email(await requesterEmail(row), `Reply to ${clusterTicketCode(row.number)}: ${row.title}`, [`${studio} replied to ${clusterTicketCode(row.number)}: ${row.title}`, "", text, "", ...(link ? [`Answer or follow it here: ${link}`] : [])], "portal-reply");
    changed(row.id);
  }

  // ---- Moving along ---------------------------------------------------------------------
  async function setStatus(row: any, next: { status: string; fixedIn?: string | null; duplicateOfId?: string | null; quiet?: boolean }, actorUserId: string | null) {
    const fixedIn = next.status === "fixed" ? next.fixedIn ?? row.fixedIn ?? null : null, duplicateOfId = next.status === "duplicate" ? next.duplicateOfId ?? row.duplicateOfId ?? null : null;
    if (row.status === next.status && row.fixedIn === fixedIn && row.duplicateOfId === duplicateOfId) return row;
    const saved = await prisma.portalRequest.update({ where: { id: row.id }, data: { status: next.status, fixedIn, duplicateOfId, lastActivityAt: new Date() }, include: { duplicateOf: { select: { number: true } } } });
    const label = clusterTicketStatusLabel(saved.kind, saved.status, saved.fixedIn);
    await event(row.id, "status", { status: saved.status, label, ...(saved.fixedIn ? { fixedIn: saved.fixedIn } : {}), ...(saved.duplicateOf ? { duplicateOf: saved.duplicateOf.number } : {}) }, { public: true, actorUserId });
    // Chats tell the person themselves; a bug or idea they reported speaks through its status.
    if (!next.quiet && CLUSTER_TICKET_KIND_INFO[clusterTicketKind(saved.kind)].listed) {
      const to = await requesterEmail(saved), link = await linkFor(saved), now = `Now: ${label}${saved.duplicateOf ? ` of ${clusterTicketCode(saved.duplicateOf.number)}` : ""}`;
      await email(to, `${clusterTicketCode(saved.number)} is now ${label}`, [`${saved.title}`, now, ...(link ? ["", link] : [])], "portal-status");
      await tellFollowers(saved, now, to);
    }
    changed(row.id);
    return saved;
  }
  /** Everyone behind the duplicate counts on the original from now on. */
  async function mergeInto(row: any, target: any, actorUserId: string) {
    const root = target.duplicateOfId ? await prisma.portalRequest.findUnique({ where: { id: target.duplicateOfId } }) || target : target;
    const voters = await prisma.portalRequestVote.findMany({ where: { requestId: row.id }, select: { voter: true } });
    const from = [...voters.map((vote: any) => String(vote.voter)), `ticket:${row.id}`];
    await prisma.portalRequestVote.createMany({ data: from.map((voter) => ({ requestId: root.id, voter })), skipDuplicates: true });
    await prisma.portalRequest.update({ where: { id: root.id }, data: { votes: await prisma.portalRequestVote.count({ where: { requestId: root.id } }) } });
    await prisma.portalRequest.updateMany({ where: { duplicateOfId: row.id }, data: { duplicateOfId: root.id } });
    const merged = await setStatus(row, { status: "duplicate", duplicateOfId: root.id }, actorUserId);
    // Its followers hear that it moved, and follow the original from then on.
    const already = await prisma.portalRequestFollow.findMany({ where: { requestId: root.id }, select: { email: true } });
    await prisma.portalRequestFollow.deleteMany({ where: { requestId: row.id, email: { in: already.map((entry: any) => entry.email) } } });
    await prisma.portalRequestFollow.updateMany({ where: { requestId: row.id }, data: { requestId: root.id } });
    return merged;
  }
  /** Hand a ticket on. People who no longer see it leave its chat, except those brought in by hand. */
  async function transfer(row: any, to: { assigneeUserId?: string | null; teamId?: string | null; departmentId?: string | null }, actor: any) {
    const saved = await prisma.portalRequest.update({ where: { id: row.id }, data: { ...to, ...(to.assigneeUserId !== undefined ? { claimedAt: to.assigneeUserId ? new Date() : null } : {}), lastActivityAt: new Date() } });
    if (saved.assigneeUserId) await join(saved, saved.assigneeUserId);
    for (const entry of await prisma.chatParticipant.findMany({ where: { conversationId: row.conversationId, added: false, visitingUntil: null }, include: { user: true } })) {
      const scope = await scopeFor(entry.user).catch(() => null);
      if (!scope || !canSeeTicket(scope, saved)) { await prisma.chatParticipant.delete({ where: { id: entry.id } }); liveEvents.publish([entry.userId], "chat", { kind: "conversation", conversationId: row.conversationId }); }
    }
    const [assignee, team, department] = await Promise.all([
      saved.assigneeUserId ? prisma.user.findUnique({ where: { id: saved.assigneeUserId }, select: { displayName: true, preferredName: true, username: true } }) : null,
      saved.teamId ? prisma.studioTeam.findUnique({ where: { id: saved.teamId }, select: { name: true } }) : null,
      saved.departmentId ? prisma.department.findUnique({ where: { id: saved.departmentId }, select: { name: true } }) : null,
    ]);
    await event(row.id, "handed", { to: assignee ? assignee.preferredName || assignee.displayName || assignee.username : team?.name || department?.name || null }, { actorUserId: actor.id });
    if (saved.assigneeUserId !== actor.id) await notifyStudio(saved, "A ticket was handed to you", `${clusterTicketCode(row.number)} · ${row.title}`);
    else changed(row.id);
    return saved;
  }
  /** What a ticket is. Its number stays, and what was said in it stays private. */
  async function changeKind(row: any, kind: ClusterTicketKind, actorUserId: string) {
    const info = CLUSTER_TICKET_KIND_INFO[kind], before = CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)];
    const saved = await prisma.portalRequest.update({ where: { id: row.id }, data: { kind, status: clusterTicketFirstStatus(kind), fixedIn: null, duplicateOfId: null, category: null, lastActivityAt: new Date(), ...(info.listed && before.listed ? {} : { visibility: "private", heldReason: null, publicTitle: null, publicBody: null }) } });
    await event(row.id, "kind", { from: before.label, to: info.label }, { public: true, actorUserId });
    changed(row.id);
    return saved;
  }
  async function setVisibility(row: any, next: { visibility: "public" | "private"; publicTitle?: string; publicBody?: string }, actorUserId: string) {
    const saved = await prisma.portalRequest.update({ where: { id: row.id }, data: { visibility: next.visibility, heldReason: null, ...(next.publicTitle !== undefined ? { publicTitle: next.publicTitle } : {}), ...(next.publicBody !== undefined ? { publicBody: next.publicBody } : {}) } });
    await event(row.id, next.visibility === "public" ? "shown" : "hidden", {}, { actorUserId });
    changed(row.id);
    return saved;
  }

  // ---- Boards ------------------------------------------------------------------------------
  /** A ticket follows its card: started, done, or back again. Only a move moves it. */
  async function followCards(cardIds?: string[]) {
    const rows = await prisma.portalRequest.findMany({ where: { cardId: cardIds ? { in: cardIds } : { not: null } }, take: 2_000 });
    if (!rows.length) return;
    const cards = new Map<string, any>((await prisma.card.findMany({ where: { id: { in: [...new Set(rows.map((row: any) => row.cardId))] } }, select: { id: true, completedAt: true, archived: true, list: { select: { isDone: true, board: { select: { lists: { where: { archived: false }, orderBy: { position: "asc" }, take: 1, select: { id: true } } } } } }, listId: true } })).map((card: any) => [String(card.id), card]));
    for (const row of rows) {
      const card = cards.get(String(row.cardId));
      if (!card) { await prisma.portalRequest.update({ where: { id: row.id }, data: { cardId: null, cardStage: null } }); continue; }
      const stage = card.completedAt || card.list?.isDone ? "done" : card.listId === card.list?.board?.lists?.[0]?.id ? "todo" : "started";
      if (stage === row.cardStage) continue;
      const first = row.cardStage === null;
      await prisma.portalRequest.update({ where: { id: row.id }, data: { cardStage: stage } });
      if (first && stage === "todo") continue;
      const listed = CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)].listed;
      if (!listed) continue;
      if (stage === "done" && isActive(row.status)) await setStatus(row, { status: row.kind === "idea" ? "done" : "fixed" }, null);
      else if (stage === "started" && (isActive(row.status) || ["fixed", "done"].includes(row.status)) && row.status !== "in_progress") await setStatus(row, { status: "in_progress" }, null);
      else if (stage === "todo" && ["fixed", "done", "in_progress"].includes(row.status)) await setStatus(row, { status: row.kind === "idea" ? "planned" : "confirmed" }, null);
    }
  }

  return { onOpened(run: typeof opened) { opened = run; }, portal, canConfirm, follow, confirmFollow, unfollow, changed, scopeFor, visibleWhere, audienceOf, notifyStudio, addressOf, linkFor, renewKey, readKey, event, open, confirm, join, requesterWrote, studioWrote, setStatus, mergeInto, transfer, changeKind, setVisibility, followCards, requesterEmail };
}
export type TicketService = ReturnType<typeof createTicketService>;
export const contactReasonLabel = (key: string | null | undefined) => CLUSTER_CONTACT_REASONS.find((reason) => reason.key === key)?.label || "";
