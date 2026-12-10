import { z } from "zod";

/**
 * Cluster objects shared in a chat message: a project, board, card (or card
 * ticket), whiteboard, Library item, packet, person or contact. The sender must be able
 * to open what they share; everyone in the conversation sees its title, and
 * opening it still checks their own access.
 */
export const CHAT_OBJECT_KINDS = ["project", "board", "card", "whiteboard", "library", "packet", "user", "contact"] as const;
export type ChatObjectKind = (typeof CHAT_OBJECT_KINDS)[number];
export type ChatObjectRef = { kind: ChatObjectKind; id: string };
export type ChatObjectView = ChatObjectRef & { title: string; detail: string; projectId: string | null; avatarUrl?: string | null };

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
  const [projects, boards, cards, whiteboards, library, people, contacts] = await Promise.all([
    ids("project").length ? prisma.project.findMany({ where: { id: { in: ids("project") } }, select: { id: true, name: true, status: true } }) : [],
    ids("board").length ? prisma.board.findMany({ where: { id: { in: ids("board") } }, select: { id: true, name: true, projectId: true, project: { select: { name: true } } } }) : [],
    ids("card").length ? prisma.card.findMany({ where: { id: { in: ids("card") } }, select: { id: true, title: true, list: { select: { title: true, board: { select: { id: true, name: true, projectId: true } } } } } }) : [],
    ids("whiteboard").length ? prisma.whiteboard.findMany({ where: { id: { in: ids("whiteboard") } }, select: { id: true, name: true, projectId: true } }) : [],
    [...ids("library"), ...ids("packet")].length ? prisma.libraryItem.findMany({ where: { id: { in: [...ids("library"), ...ids("packet")] } }, select: { id: true, title: true, type: true, projectId: true, status: true } }) : [],
    ids("user").length ? prisma.user.findMany({ where: { id: { in: ids("user") } }, select: { id: true, displayName: true, preferredName: true, username: true, avatarUrl: true } }) : [],
    ids("contact").length ? prisma.contact.findMany({ where: { id: { in: ids("contact") } }, select: { id: true, name: true, company: true, role: true } }) : [],
  ]);
  for (const row of projects) put({ kind: "project", id: row.id, title: row.name, detail: "Project", projectId: row.id });
  for (const row of boards) put({ kind: "board", id: row.id, title: row.name, detail: ["Board", row.project?.name].filter(Boolean).join(" · "), projectId: row.projectId });
  for (const row of cards) put({ kind: "card", id: row.id, title: row.title, detail: ["Card", row.list?.board?.name, row.list?.title].filter(Boolean).join(" · "), projectId: row.list?.board?.projectId || null });
  for (const row of whiteboards) put({ kind: "whiteboard", id: row.id, title: row.name, detail: "Whiteboard", projectId: row.projectId || null });
  for (const row of library) {
    if (row.status !== "active") continue;
    for (const kind of ["library", "packet"] as const) if (ids(kind).includes(row.id)) put({ kind, id: row.id, title: row.title, detail: kind === "packet" ? "Packet" : row.type === "folder" ? "Folder" : row.type.charAt(0).toUpperCase() + row.type.slice(1), projectId: row.projectId || null });
  }
  for (const row of people) put({ kind: "user", id: row.id, title: personName(row), detail: "Person", projectId: null, avatarUrl: row.avatarUrl || null });
  for (const row of contacts) put({ kind: "contact", id: row.id, title: row.name, detail: [row.role, row.company].filter(Boolean).join(" · ") || "Contact", projectId: null });
  return views;
}

/** Whether the sender may share this object: they must be able to open it. */
export async function canShareChatObject(deps: { prisma: any; authorization: any; canViewLibraryItem: (request: any, id: string) => Promise<boolean>; canSeeContact: (id: string) => Promise<boolean> }, request: any, ref: ChatObjectRef) {
  const { prisma, authorization } = deps;
  if (ref.kind === "contact") return deps.canSeeContact(ref.id);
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
