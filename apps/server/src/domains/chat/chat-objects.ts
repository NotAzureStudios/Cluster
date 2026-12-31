import { z } from "zod";
import { CLUSTER_TICKET_KIND_INFO, clusterTicketCode, clusterTicketKind, clusterTicketStatus, clusterTicketStatusLabel } from "@cluster/shared";

/**
 * Cluster objects shared in a chat message: a project, board, card (or card
 * ticket), whiteboard, Library item, packet, person or contact. The sender must be able
 * to open what they share; everyone in the conversation sees its title, and
 * opening it still checks their own access.
 */
export const CHAT_OBJECT_KINDS = ["project", "board", "card", "whiteboard", "library", "packet", "user", "contact", "ticket", "video", "build", "event"] as const;
export type ChatObjectKind = (typeof CHAT_OBJECT_KINDS)[number];
export type ChatObjectRef = { kind: ChatObjectKind; id: string };
export type ChatObjectView = ChatObjectRef & { title: string; detail: string; projectId: string | null; avatarUrl?: string | null;
  /** How it stands right now, for things that can be acted on from the chat. */
  live?: { state: string; tone: "info" | "good" | "warning" | "neutral"; done?: boolean; boardId?: string; url?: string; version?: number; updatedAt?: Date; reviewerId?: string | null } };

export const chatObjectsSchema = z.array(z.object({ kind: z.enum(CHAT_OBJECT_KINDS), id: z.string().min(1).max(200) })).max(10).default([]);

export const objectKey = (ref: ChatObjectRef) => `${ref.kind}:${ref.id}`;

export function parseChatObjects(message: { objects?: string | null }): ChatObjectRef[] {
  try {
    const value = JSON.parse(String(message.objects || "[]"));
    return Array.isArray(value) ? value.filter((entry) => entry && CHAT_OBJECT_KINDS.includes(entry.kind) && typeof entry.id === "string") : [];
  } catch { return []; }
}

const personName = (user: any) => String(user?.preferredName || user?.displayName || user?.username || "Someone");

/** Titles and details for the objects in these messages, read fresh so renames show. */
export async function describeChatObjects(prisma: any, refs: ChatObjectRef[]) {
  const ids = (kind: ChatObjectKind) => [...new Set(refs.filter((ref) => ref.kind === kind).map((ref) => ref.id))];
  const views = new Map<string, ChatObjectView>();
  const put = (view: ChatObjectView) => views.set(objectKey(view), view);
  const [projects, boards, cards, whiteboards, library, people, contacts, tickets, videos, builds, events] = await Promise.all([
    ids("project").length ? prisma.project.findMany({ where: { id: { in: ids("project") } }, select: { id: true, name: true, status: true } }) : [],
    ids("board").length ? prisma.board.findMany({ where: { id: { in: ids("board") } }, select: { id: true, name: true, projectId: true, project: { select: { name: true } } } }) : [],
    ids("card").length ? prisma.card.findMany({ where: { id: { in: ids("card") } }, select: { id: true, title: true, completedAt: true, archived: true, list: { select: { title: true, isDone: true, board: { select: { id: true, name: true, projectId: true } } } } } }) : [],
    ids("whiteboard").length ? prisma.whiteboard.findMany({ where: { id: { in: ids("whiteboard") } }, select: { id: true, name: true, projectId: true } }) : [],
    [...ids("library"), ...ids("packet")].length ? prisma.libraryItem.findMany({ where: { id: { in: [...ids("library"), ...ids("packet")] } }, select: { id: true, title: true, type: true, projectId: true, status: true } }) : [],
    ids("user").length ? prisma.user.findMany({ where: { id: { in: ids("user") } }, select: { id: true, displayName: true, preferredName: true, username: true, avatarUrl: true } }) : [],
    ids("contact").length ? prisma.contact.findMany({ where: { id: { in: ids("contact") } }, select: { id: true, name: true, company: true, role: true } }) : [],
    ids("ticket").length ? prisma.portalRequest.findMany({ where: { id: { in: ids("ticket") } }, select: { id: true, number: true, kind: true, title: true, status: true, fixedIn: true, projectId: true } }) : [],
    ids("video").length ? prisma.reviewAsset.findMany({ where: { id: { in: ids("video") } }, select: { id: true, title: true, projectId: true, versionNumber: true, approvalState: true, reviewerId: true, updatedAt: true } }) : [],
    ids("build").length ? prisma.deliveryBuild.findMany({ where: { id: { in: ids("build") }, archived: false }, select: { id: true, title: true, version: true, platform: true, projectId: true, qaStatus: true, artifactUrl: true } }) : [],
    ids("event").length ? prisma.calendarEvent.findMany({ where: { id: { in: ids("event") } }, select: { id: true, title: true, startsAt: true, status: true, projectId: true } }) : [],
  ]);
  for (const row of projects) put({ kind: "project", id: row.id, title: row.name, detail: "Project", projectId: row.id });
  for (const row of boards) put({ kind: "board", id: row.id, title: row.name, detail: ["Board", row.project?.name].filter(Boolean).join(" · "), projectId: row.projectId });
  for (const row of cards) {
    const done = Boolean(row.completedAt || row.list?.isDone);
    put({ kind: "card", id: row.id, title: row.title, detail: ["Card", row.list?.board?.name, row.list?.title].filter(Boolean).join(" · "), projectId: row.list?.board?.projectId || null, live: { state: row.archived ? "Archived" : row.list?.title || "", tone: done ? "good" : "info", done, boardId: row.list?.board?.id } });
  }
  for (const row of whiteboards) put({ kind: "whiteboard", id: row.id, title: row.name, detail: "Whiteboard", projectId: row.projectId || null });
  for (const row of library) {
    if (row.status !== "active") continue;
    for (const kind of ["library", "packet"] as const) if (ids(kind).includes(row.id)) put({ kind, id: row.id, title: row.title, detail: kind === "packet" ? "Packet" : row.type === "folder" ? "Folder" : row.type.charAt(0).toUpperCase() + row.type.slice(1), projectId: row.projectId || null });
  }
  for (const row of people) put({ kind: "user", id: row.id, title: personName(row), detail: "Person", projectId: null, avatarUrl: row.avatarUrl || null });
  for (const row of contacts) put({ kind: "contact", id: row.id, title: row.name, detail: [row.role, row.company].filter(Boolean).join(" · ") || "Contact", projectId: null });
  for (const row of tickets) put({ kind: "ticket", id: row.id, title: row.title, detail: `${CLUSTER_TICKET_KIND_INFO[clusterTicketKind(row.kind)].label} ${clusterTicketCode(row.number)}`, projectId: row.projectId, live: { state: clusterTicketStatusLabel(row.kind, row.status, row.fixedIn), tone: clusterTicketStatus(row.kind, row.status).tone, done: Boolean(clusterTicketStatus(row.kind, row.status).done) } });
  const approval: Record<string, NonNullable<ChatObjectView["live"]>> = { approved: { state: "Approved", tone: "good", done: true }, changes: { state: "Changes asked for", tone: "warning" } };
  for (const row of videos) put({ kind: "video", id: row.id, title: row.title, detail: `Video · version ${row.versionNumber}`, projectId: row.projectId, live: { ...(approval[row.approvalState] || { state: "Waiting for review", tone: "info" }), version: row.versionNumber, updatedAt: row.updatedAt, reviewerId: row.reviewerId } });
  for (const row of builds) put({ kind: "build", id: row.id, title: row.title, detail: ["Build", row.version, row.platform].filter(Boolean).join(" · "), projectId: row.projectId, live: { state: row.qaStatus === "passed" ? "Tests passed" : row.qaStatus === "failed" ? "Tests failed" : "Not tested", tone: row.qaStatus === "passed" ? "good" : row.qaStatus === "failed" ? "warning" : "neutral", url: row.artifactUrl || undefined } });
  for (const row of events) put({ kind: "event", id: row.id, title: row.title, detail: new Date(row.startsAt).toISOString(), projectId: row.projectId || null, ...(row.status === "cancelled" ? { live: { state: "Cancelled", tone: "neutral" as const } } : {}) });
  return views;
}

/** Whether the sender may share this object: they must be able to open it. */
export async function canShareChatObject(deps: { prisma: any; authorization: any; canViewLibraryItem: (request: any, id: string) => Promise<boolean>; canSeeContact: (id: string) => Promise<boolean>; canSeeTicket: (id: string) => Promise<boolean> }, request: any, ref: ChatObjectRef) {
  const { prisma, authorization } = deps;
  if (ref.kind === "contact") return deps.canSeeContact(ref.id);
  if (ref.kind === "ticket") return deps.canSeeTicket(ref.id);
  if (ref.kind === "video" || ref.kind === "build" || ref.kind === "event") {
    const row = await prisma[ref.kind === "video" ? "reviewAsset" : ref.kind === "build" ? "deliveryBuild" : "calendarEvent"].findUnique({ where: { id: ref.id }, include: { project: true } });
    return Boolean(row) && (row.project ? authorization.requestCanTarget(request, "project", row.project.id, row.project, "view") : ref.kind === "event");
  }
  if (ref.kind === "library" || ref.kind === "packet") return deps.canViewLibraryItem(request, ref.id);
  if (ref.kind === "user") return Boolean(await prisma.user.findFirst({ where: { id: ref.id, archived: false }, select: { id: true } }));
  if (ref.kind === "project") {
    const project = await prisma.project.findUnique({ where: { id: ref.id } });
    return Boolean(project) && authorization.requestCanTarget(request, "project", project.id, project, "view");
  }
  if (ref.kind === "board") {
    const board = await prisma.board.findUnique({ where: { id: ref.id }, include: { project: true } });
    return Boolean(board) && authorization.requestCanTarget(request, "board", board.id, board.project, "view");
  }
  if (ref.kind === "card") {
    const card = await prisma.card.findUnique({ where: { id: ref.id }, include: { list: { include: { board: { include: { project: true } } } } } });
    return Boolean(card?.list?.board) && authorization.requestCanTarget(request, "card", card.id, card.list.board.project, "view");
  }
  if (ref.kind === "whiteboard") {
    const whiteboard = await prisma.whiteboard.findUnique({ where: { id: ref.id }, include: { project: true } });
    return Boolean(whiteboard) && authorization.requestCanTarget(request, "whiteboard", whiteboard.id, whiteboard.project || null, "view");
  }
  return false;
}
