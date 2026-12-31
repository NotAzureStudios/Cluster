import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { formatRelativeTime } from "../../core/format";
import { ClusterIcon } from "../../components/ClusterIcon";
import { promptCluster } from "../../components/cluster-dialog-service";
import { Avatar } from "./ChatMessage";
import { when, type Person } from "./chat-types";

type Reminder = { id: string; at: string; messageId: string; conversationId: string; author: string; text: string };
/** Messages someone asked to be reminded about. */
export function Reminders({ onOpen }: { onOpen: (conversationId: string, messageId: string) => void }) {
  const [rows, setRows] = useState<Reminder[] | null>(null);
  const load = () => api<{ reminders: Reminder[] }>("/api/chat/reminders").then((value) => setRows(value.reminders)).catch(() => setRows([]));
  useEffect(() => { void load(); }, []);
  return <section className="chat__room"><header className="chat__head"><div><h2>Reminders</h2></div></header><div className="chat__new">
    {!rows ? <p className="chat__empty">Loading…</p> : !rows.length ? <p className="chat__empty">Right-click a message and pick Remind me.</p> : <ul className="chat__kept">{rows.map((row) => <li key={row.id}><button type="button" onClick={() => onOpen(row.conversationId, row.messageId)}><small><ClusterIcon name="clock" />{when(row.at)}<i>{row.author}</i></small><span>{row.text || "A message"}</span></button><button type="button" className="chat__head-btn" aria-label="Remove" title="Remove" onClick={() => void api(`/api/chat/reminders/${row.id}`, { method: "DELETE" }).then(load)}><ClusterIcon name="trash" /></button></li>)}</ul>}
  </div></section>;
}

type Listed = { id: string; kind: string; title: string; people: Person[]; lastMessageAt: string; messages: number };
/** The owner opens a chat they're not in, with a reason its people can read. */
export function OwnerLookIn({ onOpened }: { onOpened: (id: string) => void }) {
  const [chats, setChats] = useState<Listed[] | null>(null), [query, setQuery] = useState(""), [error, setError] = useState("");
  useEffect(() => { void api<{ chats: Listed[] }>("/api/chat/oversight").then((value) => setChats(value.chats)).catch(() => setError("Only the owner can do that.")); }, []);
  async function open(chat: Listed) {
    const reason = await promptCluster({ title: `Open ${chat.title}?`, message: "You can read it for an hour. It goes in the security log, and everyone in the chat sees that you opened it and why.", label: "Reason", confirmLabel: "Open" });
    if (!reason?.trim()) return;
    try { onOpened((await api<{ id: string }>(`/api/chat/conversations/${chat.id}/visit`, { method: "POST", body: JSON.stringify({ reason: reason.trim() }) })).id); } catch (cause) { setError(cause instanceof Error ? cause.message : "It didn't open."); }
  }
  const shown = chats?.filter((chat) => !query.trim() || `${chat.title} ${chat.people.map((person) => person.name).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="chat__room"><header className="chat__head"><div><h2>Look into a chat</h2><span>Written down, and its people are told</span></div></header><div className="chat__new">
    <input value={query} placeholder="Name" aria-label="Find a chat" onChange={(event) => setQuery(event.target.value)} />{error ? <p className="chat__error" role="alert">{error}</p> : null}
    {!shown ? null : !shown.length ? <p className="chat__empty">You're in every chat there is.</p> : <ul className="chat__people">{shown.map((chat) => <li key={chat.id}><button type="button" onClick={() => void open(chat)}><Avatar person={chat.people[0] || null} /><span>{chat.title}<small> {chat.messages} messages · {formatRelativeTime(chat.lastMessageAt)}</small></span></button></li>)}</ul>}
  </div></section>;
}
