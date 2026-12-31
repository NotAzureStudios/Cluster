import { useCallback, useEffect, useState } from "react";
import { api } from "../../core/api";
import { emitLive } from "../../core/live-events";
import { ConversationRoom } from "./ChatConversation";
import type { Conversation } from "./chat-types";
import "./chat.css";

/** The chat of one project, team or department, wherever that lives. */
export function SpaceChat({ space, me }: { space: string; me: string }) {
  const [id, setId] = useState(""), [conversation, setConversation] = useState<Conversation | null>(null), [error, setError] = useState("");
  const load = useCallback((chat = id) => chat ? api<{ conversations: Conversation[] }>("/api/chat/conversations").then((value) => setConversation(value.conversations.find((entry) => entry.id === chat) || null)).catch(() => undefined) : Promise.resolve(), [id]);
  useEffect(() => { void api<{ id: string }>("/api/chat/spaces", { method: "POST", body: JSON.stringify({ key: space }) }).then((value) => { setId(value.id); void load(value.id); }).catch((reason) => setError(reason instanceof Error ? reason.message : "This chat didn't open.")); }, [space]);
  return <div className="chat chat--space">{id ? <ConversationRoom key={id} id={id} conversation={conversation} me={me} onRead={() => emitLive("chat-read", {})} onChanged={() => void load()} /> : <p className="chat__empty">{error || "Loading…"}</p>}</div>;
}
