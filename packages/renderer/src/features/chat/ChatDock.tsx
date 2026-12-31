import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { emitLive, useLiveEvent } from "../../core/live-events";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ConversationMark, ConversationRoom } from "./ChatConversation";
import type { Conversation } from "./chat-types";
import { closeDockedChat, toggleDockedChat, useChatDock } from "./chat-dock";
import { openChatConversation } from "./chat-navigation";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import "./chat.css";

/* Popped-out chats along the bottom-right edge. Each one is the full
   conversation in a small window; minimized it is a bar with the unread count. */
export function ChatDock({ me }: { me: string }) {
  const docked = useChatDock();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const load = () => api<{ conversations: Conversation[] }>("/api/chat/conversations").then((value) => setConversations(value.conversations)).catch(() => undefined);
  useEffect(() => { if (docked.length) void load(); }, [docked.length]);
  useLiveEvent(["chat"], () => { if (docked.length) void load(); });
  // A conversation the person left or that was deleted closes its window.
  useEffect(() => {
    if (!conversations.length) return;
    for (const item of docked) if (!conversations.some((conversation) => conversation.id === item.id)) closeDockedChat(item.id);
  }, [conversations, docked]);
  if (!docked.length) return null;

  return <div className="chat-dock" aria-label="Popped-out chats">
    {docked.map((item) => {
      const conversation = conversations.find((entry) => entry.id === item.id) || null;
      const title = conversation?.title || "Conversation";
      const controls = <>
        <button type="button" className="chat__head-btn" aria-label={`Minimize ${title}`} title="Minimize" onClick={() => toggleDockedChat(item.id)}><ClusterIcon name="minus" /></button>
        <button type="button" className="chat__head-btn" aria-label={`Open ${title} in Chat`} title="Open in Chat" onClick={() => { closeDockedChat(item.id); openChatConversation(item.id); openClusterWorkNavigation({ screen: "chat" }); }}><ClusterIcon name="fullscreen" /></button>
        <button type="button" className="chat__head-btn" aria-label={`Close ${title}`} title="Close" onClick={() => closeDockedChat(item.id)}><ClusterIcon name="close" /></button>
      </>;
      if (item.minimized) return <div key={item.id} className="chat-dock__bar">
        <button type="button" className="chat-dock__restore" onClick={() => toggleDockedChat(item.id)}>
          {conversation ? <ConversationMark conversation={conversation} /> : null}
          <strong>{title}</strong>
          {conversation?.unread ? <b>{conversation.unread}</b> : null}
        </button>
        <button type="button" className="chat__head-btn" aria-label={`Close ${title}`} onClick={() => closeDockedChat(item.id)}><ClusterIcon name="close" /></button>
      </div>;
      return <div key={item.id} className="chat-dock__window">
        <ConversationRoom id={item.id} conversation={conversation} me={me} actions={controls}
          onRead={() => { void load(); emitLive("chat-read", {}); }} onChanged={() => void load()} />
      </div>;
    })}
  </div>;
}
