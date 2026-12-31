import { clusterTicketStatusLabel } from "@cluster/shared";
import type { ChatCore } from "../chat/chat-core.js";
import { isExternalAccount } from "./portal-boundary.js";

/** A ticket's chat as the person outside sees it: never notes, names of the
 *  team, or what the studio thinks of a file. They open what the studio sent;
 *  clients also what they sent themselves. */
export async function outsideMessages(prisma: any, chat: ChatCore, ticket: any, fileUrl: (id: string) => string, ownFiles = false) {
  const rows = await prisma.chatMessage.findMany({ where: { conversationId: ticket.conversationId, deletedAt: null, kind: "message", threadId: null }, orderBy: { createdAt: "desc" }, take: 500, include: { author: { select: { accountType: true, displayName: true } }, attachments: { orderBy: { createdAt: "asc" } } } });
  return rows.reverse().map((message: any) => {
    const view = chat.serialize({ ...message, author: null, reactions: [], pollVotes: [] }, "", new Map(), ticket), studio = message.author ? !isExternalAccount(message.author) : view.author.id === "studio";
    return {
      id: message.id, from: studio ? "studio" : "you", body: view.body, at: message.createdAt,
      files: message.attachments.map((file: any) => ({ id: file.id, name: file.fileName, type: file.mimeType, state: file.state, note: file.state === "blocked" ? file.note : null, url: file.state === "ready" && (studio || ownFiles) ? fileUrl(file.id) : null })),
    };
  });
}
/** One file in this ticket's chat the person outside may open. */
export async function outsideFile(prisma: any, ticket: any, id: string, ownFiles = false) {
  const file = await prisma.chatAttachment.findFirst({ where: { id, message: { conversationId: ticket.conversationId, deletedAt: null, kind: "message" } }, include: { message: { select: { author: { select: { accountType: true } } } } } });
  return file && (ownFiles || (file.message.author && !isExternalAccount(file.message.author))) ? file : null;
}
/** The status as they read it: what waits on them says so. */
export const outsideStatusLabel = (row: any) => row.status === "waiting" ? "Waiting on you" : clusterTicketStatusLabel(row.kind, row.status, row.fixedIn);
