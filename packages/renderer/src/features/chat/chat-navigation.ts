import { api } from "../../core/api";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import type { ChatObject } from "./chat-types";

/** Opening a conversation from elsewhere (an Inbox mention or reply). */
export const CHAT_OPEN_EVENT = "cluster:chat-open";
let pending: string | null = null;

export function openChatConversation(id: string) {
  pending = id;
  window.dispatchEvent(new CustomEvent(CHAT_OPEN_EVENT));
}

export function takePendingChatConversation() {
  const id = pending;
  pending = null;
  return id;
}

/** Open the chat of a project, team or department, or a direct chat with someone. */
export async function openChatWith(target: { space: string } | { userId: string }, share: ChatObject[] = []) {
  const { id } = await ("space" in target ? api<{ id: string }>("/api/chat/spaces", { method: "POST", body: JSON.stringify({ key: target.space }) }) : api<{ id: string }>("/api/chat/conversations", { method: "POST", body: JSON.stringify({ userIds: [target.userId] }) }));
  openClusterWorkNavigation({ screen: "chat" });
  if (share.length) pendingShare = { id, share };
  openChatConversation(id);
}
let pendingShare: { id: string; share: ChatObject[] } | null = null;
/** What someone meant to talk about when they opened this chat; it waits in the message box. */
export function takePendingShare(id: string) { const found = pendingShare?.id === id ? pendingShare.share : []; if (found.length) pendingShare = null; return found; }
