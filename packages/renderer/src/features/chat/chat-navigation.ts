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
