import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { api, API_URL, mutateApi } from "../../core/api";
import { listOfflineMutations } from "../../core/offline-storage";
import { useLiveEvent } from "../../core/live-events";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterToggle } from "../../components/ClusterToggle";
import { ColorField } from "../../components/ColorField";
import { EmojiPicker } from "../../components/EmojiPicker";
import { LibraryIcon } from "../../components/LibraryIcon";
import { copyClusterText } from "../../core/clipboard";
import { detectData, type Detected } from "../../core/data-detectors";
import { showToast } from "../../core/toasts";
import { ResourceIconPicker } from "../../components/ResourceIconPicker";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { uploadPortalAttachments } from "../portal/PortalRequestForm";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { clusterResourceNavigation } from "../workflow/resource-navigation";
import { PersonPicture } from "../../components/PersonAvatar";

export type Person = { id: string; name: string; avatarUrl: string | null; external?: boolean };
export type ChatSettings = { readReceipts: boolean | null; typing: boolean | null; mutedUntil: string | null };
export type Conversation = { id: string; kind: "direct" | "group"; title: string; named: boolean; iconId: string | null; color: string | null; people: Person[]; basic: boolean; lastMessageAt: string; unread: number; preview: string; priority: boolean; settings: ChatSettings };
export const isMuted = (settings?: ChatSettings | null) => Boolean(settings?.mutedUntil && new Date(settings.mutedUntil).getTime() > Date.now());
type Attachment = { id: string; name: string; type: string; size: number; url: string };
type ObjectKind = "project" | "board" | "card" | "whiteboard" | "library" | "packet" | "user" | "contact";
type ChatObject = { kind: ObjectKind; id: string; title: string; detail: string; projectId: string | null; avatarUrl?: string | null };
const OBJECT_ICON: Record<ObjectKind, ClusterIconName> = { project: "project", board: "board", card: "ticket", whiteboard: "whiteboard", library: "file", packet: "packet", user: "user", contact: "book" };
const LIBRARY_ICON: Record<string, ClusterIconName> = { Board: "board", Whiteboard: "whiteboard", Folder: "folder" };
const iconFor = (item: ChatObject): ClusterIconName => item.kind === "library" ? LIBRARY_ICON[item.detail.split(" · ")[0]] || "file" : OBJECT_ICON[item.kind];
const objectKey = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;
const openObject = (item: ChatObject) => openClusterWorkNavigation(clusterResourceNavigation({ kind: item.kind, id: item.id, projectId: item.projectId } as never));
type Reaction = { emoji: string; count: number; mine: boolean; names: string[] };
type Message = {
  id: string; conversationId: string; body: string; createdAt: string; editedAt: string | null; deleted: boolean; priority: "normal" | "high";
  author: Person; replyTo: { id: string; author: string; body: string; deleted: boolean } | null;
  reactions: Reaction[]; attachments: Attachment[]; objects: ChatObject[]; pendingAttachments: number; pending?: boolean; waiting?: boolean;
};
type Seen = Person & { lastReadAt: string };

const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/quicktime,video/webm";
const MAX_FILES = 10;

export function Avatar({ person }: { person: Person | null }) {
  return <span className="chat__avatar"><PersonPicture userId={person?.id} name={person?.name || "?"} imageUrl={person?.avatarUrl} /></span>;
}

/** A group shows its icon; a direct conversation shows the other person. */
export function ConversationMark({ conversation }: { conversation: Conversation }) {
  if (conversation.kind === "group") return <span className="chat__mark" style={{ background: conversation.color || undefined }}>{conversation.iconId ? <ResourceIdentityMark iconId={conversation.iconId} label={conversation.title} /> : <ClusterIcon name="users" />}</span>;
  return <Avatar person={conversation.people[0] || null} />;
}

const dayLabel = (value: string) => {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
};
const clock = (value: string) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Plain text with @mentions picked out. */
/** A message's text: @mentions, links, and dates, emails and phone numbers you can act on. */
function Body({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const spans = [
    ...[...text.matchAll(/@[\w.-]{2,64}/g)].map((match) => ({ start: match.index || 0, end: (match.index || 0) + match[0].length, node: <span key={`m${match.index}`} className="chat__mention">{match[0]}</span> })),
    ...detectData(text).map((item) => ({ start: item.start, end: item.end, node: item.kind === "url"
      ? <a key={`d${item.start}`} href={item.url} target="_blank" rel="noopener noreferrer">{item.text}</a>
      : <Detail key={`d${item.start}`} item={item} message={text} /> })),
  ].sort((a, b) => a.start - b.start);
  let last = 0;
  for (const span of spans) {
    if (span.start < last) continue;
    parts.push(text.slice(last, span.start), span.node);
    last = span.end;
  }
  parts.push(text.slice(last));
  return <div className="chat__md">{parts}</div>;
}

const titleCase = (value: string) => value.replace(/[._-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()).trim();

/** A date, email or phone number in a message, with what you can do with it. */
function Detail({ item, message }: { item: Exclude<Detected, { kind: "url" }>; message: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const anchor = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !anchor.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  async function run(work: () => Promise<void>) {
    setBusy(true);
    try { await work(); setOpen(false); }
    catch (reason) { showToast({ tone: "danger", title: reason instanceof Error ? reason.message : "That didn't work." }); }
    finally { setBusy(false); }
  }
  const addToCalendar = () => run(async () => {
    if (item.kind !== "date") return;
    const title = (message.slice(0, item.start) + message.slice(item.end)).replace(/\s+/g, " ").replace(/\s+([,.!?])/g, "$1").trim().slice(0, 120) || "Event";
    const end = new Date(item.date);
    if (item.hasTime) end.setHours(end.getHours() + 1); else end.setDate(end.getDate() + 1);
    await api("/api/calendar/events", { method: "POST", body: JSON.stringify({ title, eventType: "event", allDay: !item.hasTime, startsAt: item.date.toISOString(), endsAt: end.toISOString(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, visibility: "private", attendeeIds: [], reminderAudience: "owner", reminderMinutes: item.hasTime ? 15 : null }) });
    showToast({ tone: "success", icon: "calendar", title: "Added to your calendar", message: `${title} · ${item.date.toLocaleString([], item.hasTime ? { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { weekday: "short", month: "short", day: "numeric" })}` });
  });
  const saveContact = () => run(async () => {
    const name = item.kind === "email" ? titleCase(item.email.split("@")[0]) : item.text.trim();
    const body = item.kind === "email" ? { name, emails: [{ label: "", value: item.email }] } : { name, phones: [{ label: "", value: item.text.trim() }] };
    const result = await api<{ contact: { id: string } }>("/api/contacts", { method: "POST", body: JSON.stringify(body) });
    showToast({ tone: "success", icon: "book", title: "Saved to Contacts", message: name, action: { label: "Open", onSelect: () => openObject({ kind: "contact", id: result.contact.id } as ChatObject) } });
  });
  return <span ref={anchor} className="chat__detect-anchor">
    <button type="button" className="chat__detect" data-kind={item.kind} aria-expanded={open} onClick={() => setOpen(!open)}>{item.text}</button>
    {open ? <span className="chat__detect-menu" role="menu">
      {item.kind === "date" ? <button type="button" role="menuitem" disabled={busy} onClick={() => void addToCalendar()}><ClusterIcon name="calendar" />Add to calendar</button> : null}
      {item.kind === "email" ? <a role="menuitem" href={`mailto:${item.email}`} onClick={() => setOpen(false)}><ClusterIcon name="mail" />Email</a> : null}
      {item.kind !== "date" ? <button type="button" role="menuitem" disabled={busy} onClick={() => void saveContact()}><ClusterIcon name="book" />Save as contact</button> : null}
      <button type="button" role="menuitem" onClick={() => { void copyClusterText(item.text.trim()); setOpen(false); }}><LibraryIcon set="tabler" name="copy" />Copy</button>
    </span> : null}
  </span>;
}

/** Messages written without a connection, not sent yet. */
async function waitingMessages(id: string, me: string): Promise<Message[]> {
  const rows = await listOfflineMutations().catch(() => []);
  return rows.filter((row) => row.path === `/api/chat/conversations/${id}/messages` && row.status !== "failed").map((row) => ({ id: `pending-${row.id}`, conversationId: id, body: String((row.body as { body?: string })?.body || ""), createdAt: new Date(row.createdAt).toISOString(), editedAt: null, deleted: false, priority: "normal", author: { id: me, name: "You", avatarUrl: null }, replyTo: null, reactions: [], attachments: [], objects: [], pendingAttachments: 0, pending: true, waiting: true }));
}

/** One conversation: messages as they arrive, replies, reactions, pictures, receipts. */
export function ConversationRoom({ id, conversation, me, onRead, onChanged, actions }: { id: string; conversation: Conversation | null; me: string; onRead: () => void; onChanged: () => void; actions?: ReactNode }) {
  const [items, setItems] = useState<Message[] | null>(null);
  const [more, setMore] = useState(false);
  const [basic, setBasic] = useState(Boolean(conversation?.basic));
  const [seen, setSeen] = useState<Seen[]>([]);
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({});
  const [draft, setDraft] = useState("");
  const [replying, setReplying] = useState<Message | null>(null);
  const [editing, setEditing] = useState<Message | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dropping, setDropping] = useState(false);
  const [shared, setShared] = useState<ChatObject[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [anyEmoji, setAnyEmoji] = useState<string | null>(null);
  const moreEmoji = useRef<HTMLButtonElement | null>(null);
  const [error, setError] = useState("");
  const [editingGroup, setEditingGroup] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [important, setImportant] = useState(false);
  const stream = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);
  const stick = useRef(true);
  const lastTyping = useRef(0);
  const markRead = () => api(`/api/chat/conversations/${id}/read`, { method: "POST", body: "{}" }).then(onRead).catch(() => undefined);

  useEffect(() => {
    void api<{ messages: Message[]; more: boolean; basic: boolean; seen: Seen[] }>(`/api/chat/conversations/${id}/messages`)
      .then(async (value) => { const waiting = await waitingMessages(id, me); setItems([...value.messages, ...waiting]); setMore(value.more); setBasic(value.basic); setSeen(value.seen); void markRead(); })
      .catch(() => setError("This conversation couldn't be opened."));
  }, [id]);
  // Typing fades on its own if no message follows.
  useEffect(() => {
    const names = Object.keys(typing);
    if (!names.length) return;
    const timer = window.setTimeout(() => setTyping((current) => Object.fromEntries(Object.entries(current).filter(([, value]) => value.until > Date.now()))), 1000);
    return () => window.clearTimeout(timer);
  }, [typing]);

  useLiveEvent(["chat"], (_type, payload) => {
    if (payload?.conversationId && payload.conversationId !== id && !payload.message) return;
    const message = payload?.message as Message | undefined;
    if (message && message.conversationId !== id) return;
    if (payload?.kind === "message" && message) {
      setItems((current) => current && !current.some((entry) => entry.id === message.id) ? [...current.filter((entry) => !(entry.pending && entry.body === message.body && message.author.id === me)), message] : current);
      setTyping((current) => { const next = { ...current }; delete next[message.author.id]; return next; });
      if (document.visibilityState === "visible") void markRead();
    }
    if (payload?.kind === "updated" && message) setItems((current) => current?.map((entry) => entry.id === message.id ? message : entry) || current);
    if (payload?.kind === "typing" && payload.person) setTyping((current) => ({ ...current, [payload.person.id]: { name: payload.person.name, until: Date.now() + 5000 } }));
    if (payload?.kind === "seen" && payload.person) setSeen((current) => [...current.filter((entry) => entry.id !== payload.person.id), { ...payload.person, lastReadAt: payload.at }]);
    if (payload?.kind === "conversation") onChanged();
  });
  useEffect(() => { if (stick.current) stream.current?.scrollTo({ top: stream.current.scrollHeight }); }, [items?.length]);

  async function older() {
    if (!items?.length) return;
    const value = await api<{ messages: Message[]; more: boolean }>(`/api/chat/conversations/${id}/messages?before=${encodeURIComponent(items[0].createdAt)}`);
    stick.current = false;
    setItems([...value.messages, ...items]);
    setMore(value.more);
  }
  function addFiles(list: FileList | File[] | null) {
    const picked = Array.from(list || []).filter((file) => ACCEPT.split(",").includes(file.type));
    setError(picked.length < (list?.length || 0) ? "Only pictures and videos can be sent." : "");
    setFiles([...files, ...picked].slice(0, MAX_FILES));
    if (picker.current) picker.current.value = "";
  }
  function noteTyping() {
    if (basic || Date.now() - lastTyping.current < 3000) return;
    lastTyping.current = Date.now();
    void api(`/api/chat/conversations/${id}/typing`, { method: "POST", body: "{}" }).catch(() => undefined);
  }
  function startEdit(message: Message) { setEditing(message); setReplying(null); setDraft(message.body); window.setTimeout(() => box.current?.focus(), 0); }
  function messageMenu(message: Message): ClusterActionMenuItem[] {
    const own = message.author.id === me;
    return [
      ...(!basic ? [{ id: "reply", label: "Reply", icon: "undo", quick: true, onSelect: () => { setReplying(message); setEditing(null); window.setTimeout(() => box.current?.focus(), 0); } } as ClusterActionMenuItem] : []),
      ...(message.body ? [{ id: "copy", label: "Copy text", icon: "copy", quick: true, onSelect: () => copyClusterText(message.body).then(() => undefined) } as ClusterActionMenuItem] : []),
      ...(own && message.body ? [{ id: "edit", label: "Edit", icon: "pen", quick: true, onSelect: () => startEdit(message) } as ClusterActionMenuItem] : []),
      ...(own ? [{ id: "delete", label: "Delete", icon: "trash", quick: true, danger: true, onSelect: () => { remove(message); } } as ClusterActionMenuItem] : []),
      ...(!basic ? QUICK.map((emoji, index) => ({ id: `react-${index}`, label: `React ${emoji}`, onSelect: () => { react(message, emoji); } } as ClusterActionMenuItem)) : []),
    ];
  }
  function cancel() { setEditing(null); setReplying(null); setDraft(""); }

  async function send() {
    const body = draft.trim();
    if (editing) {
      if (!body || body === editing.body) { cancel(); return; }
      try { await api(`/api/chat/messages/${editing.id}`, { method: "PATCH", body: JSON.stringify({ body }) }); cancel(); }
      catch (reason) { setError(reason instanceof Error ? reason.message : "That edit didn't save."); }
      return;
    }
    if (!body && !files.length && !shared.length) return;
    const sending = files;
    const sharing = shared;
    const priority = important ? "high" : "normal";
    const replyTo = replying;
    setDraft(""); setFiles([]); setShared([]); setBrowsing(false); setReplying(null); setImportant(false); setError("");
    stick.current = true;
    const pending: Message = { id: `pending-${Date.now()}`, conversationId: id, body, createdAt: new Date().toISOString(), editedAt: null, deleted: false, priority, author: { id: me, name: "You", avatarUrl: null }, replyTo: replyTo ? { id: replyTo.id, author: replyTo.author.name, body: replyTo.body, deleted: false } : null, reactions: [], attachments: [], objects: sharing, pendingAttachments: sending.length, pending: true };
    setItems((current) => [...(current || []), pending]);
    try {
      const sent = await mutateApi<{ message: Message; uploads: Array<{ id: string; name: string }> }>(`/api/chat/conversations/${id}/messages`, { method: "POST", label: `Message to ${conversation?.title || "a conversation"}`, dedupeKey: pending.id, entityType: "chat-message", queueWhenOffline: !sending.length, body: { body, ...(replyTo ? { replyToId: replyTo.id } : {}), attachments: sending.map((file) => ({ name: file.name, type: file.type, size: file.size })), objects: sharing.map((item) => ({ kind: item.kind, id: item.id })), priority } });
      if (sent.queued) { setItems((current) => (current || []).map((entry) => entry.id === pending.id ? { ...entry, waiting: true } : entry)); return; }
      const result = sent.result!;
      setItems((current) => (current || []).filter((entry) => entry.id !== pending.id && entry.id !== result.message.id).concat(result.message));
      if (sending.length) await uploadPortalAttachments("/api/chat/attachments", "", result.uploads, sending, () => undefined).catch(() => setError("Some files didn't upload."));
    } catch (reason) {
      setItems((current) => (current || []).filter((entry) => entry.id !== pending.id));
      setDraft(body); setFiles(sending); setShared(sharing); setReplying(replyTo); setImportant(priority === "high");
      setError(reason instanceof Error ? reason.message : "That didn't send.");
    }
  }
  const react = (message: Message, emoji: string) => { setPicking(null); void api(`/api/chat/messages/${message.id}/reactions`, { method: "POST", body: JSON.stringify({ emoji }) }).catch((reason) => setError(reason instanceof Error ? reason.message : "That reaction didn't save.")); };
  const remove = (message: Message) => { if (window.confirm("Delete this message for everyone?")) void api(`/api/chat/messages/${message.id}`, { method: "DELETE" }).catch(() => setError("That message couldn't be deleted.")); };
  const jumpTo = (messageId: string) => document.getElementById(`chat-msg-${messageId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });

  // Your latest message, and who has read up to it.
  const mine = [...(items || [])].reverse().find((entry) => entry.author.id === me && !entry.pending && !entry.deleted);
  const readers = mine ? seen.filter((entry) => new Date(entry.lastReadAt).getTime() >= new Date(mine.createdAt).getTime()) : [];
  const typers = Object.values(typing).filter((entry) => entry.until > Date.now()).map((entry) => entry.name);

  const rows: Array<{ day?: string; message: Message; first: boolean }> = [];
  (items || []).forEach((message, index) => {
    const previous = items![index - 1];
    const day = !previous || dayLabel(previous.createdAt) !== dayLabel(message.createdAt) ? dayLabel(message.createdAt) : undefined;
    const first = Boolean(day) || !previous || previous.author.id !== message.author.id || Boolean(message.replyTo) || new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() > 5 * 60_000;
    rows.push({ day, message, first });
  });

  const takesFiles = !basic && !editing;
  return <section className="chat__room" data-drop={dropping || undefined}
    onDragOver={(event) => { if (!takesFiles || !event.dataTransfer.types.includes("Files")) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDropping(true); }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }}
    onDrop={(event) => { setDropping(false); if (!takesFiles || !event.dataTransfer.files.length) return; event.preventDefault(); addFiles(event.dataTransfer.files); }}>
    <header className="chat__head">
      {conversation ? <ConversationMark conversation={conversation} /> : null}
      <div><h2>{conversation?.title || "Conversation"}</h2>{conversation?.kind === "group" ? <span>{conversation.people.length + 1} people</span> : basic ? <span>Text only</span> : null}</div>
      {isMuted(conversation?.settings) ? <span className="chat__muted" title={`Muted until ${new Date(conversation!.settings.mutedUntil!).toLocaleString()}`}><ClusterIcon name="mute" /></span> : null}
      {conversation?.kind === "group" && !basic ? <button type="button" className="chat__head-btn" aria-label="Edit group" title="Name and icon" onClick={() => setEditingGroup(!editingGroup)}><ClusterIcon name="pen" /></button> : null}
      {conversation ? <button type="button" className="chat__head-btn" aria-label="Conversation settings" aria-pressed={settingsOpen} title="Mute, receipts, typing" onClick={() => setSettingsOpen(!settingsOpen)}><ClusterIcon name="more" /></button> : null}
      {actions}
    </header>
    {settingsOpen && conversation ? <ConversationSettings conversation={conversation} basic={basic} onChanged={onChanged} /> : null}
    {editingGroup && conversation ? <GroupEditor conversation={conversation} onDone={() => { setEditingGroup(false); onChanged(); }} /> : null}
    <div className="chat__dm" ref={stream} onScroll={(event) => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      {more ? <ClusterButton size="compact" variant="quiet" onClick={() => void older()}>Earlier messages</ClusterButton> : null}
      {items === null ? <p className="chat__empty">{error || "Loading…"}</p> : !items.length ? <p className="chat__empty">Say hello.</p>
        : rows.map(({ day, message, first }) => <Fragment key={message.id}>
          {day ? <span className="chat__day">{day}</span> : null}
          <article id={`chat-msg-${message.id}`} onContextMenu={(event) => { if (!message.pending && !message.deleted && !(event.target as HTMLElement).closest("a, img, video") && !String(window.getSelection() || "")) openClusterMenu(event, "Message", messageMenu(message)); }} className="chat__bubble" data-important={message.priority === "high" && !message.deleted ? "" : undefined} data-first={first ? "" : undefined} data-pending={message.pending ? "" : undefined} data-mine={message.author.id === me ? "" : undefined}>
            <Avatar person={message.author} />
            <div className="chat__bubble-main">
              {first ? <header>{message.author.id === me ? null : <strong>{message.author.name}</strong>}<time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{clock(message.createdAt)}</time></header> : null}
              {message.priority === "high" && !message.deleted ? <span className="chat__important"><ClusterIcon name="warning" />Important</span> : null}
              {message.replyTo ? <button type="button" className="chat__quote" onClick={() => jumpTo(message.replyTo!.id)}><ClusterIcon name="undo" /><strong>{message.replyTo.author}</strong><span>{message.replyTo.deleted ? "Deleted message" : message.replyTo.body || "Attachment"}</span></button> : null}
              {message.deleted ? <div className="chat__md chat__deleted">Message deleted</div> : message.body ? <Body text={message.body} /> : null}
              {message.attachments.length ? <div className="chat__media">{message.attachments.map((file) => file.type.startsWith("video/")
                ? <video key={file.id} src={`${API_URL}${file.url}`} controls preload="metadata" />
                : <a key={file.id} href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><img src={`${API_URL}${file.url}`} alt={file.name} loading="lazy" /></a>)}</div> : null}
              {message.objects.length ? <div className="chat__library">{message.objects.map((item) => <button key={objectKey(item)} type="button" data-kind={item.kind} onClick={() => openObject(item)}>
                {item.kind === "user" && item.avatarUrl ? <img src={`${API_URL}${item.avatarUrl}`} alt="" /> : <ClusterIcon name={iconFor(item)} />}<span><strong>{item.title}</strong><small>{item.detail}</small></span><ClusterIcon name="chevron-right" /></button>)}</div> : null}
              {message.waiting ? <small className="chat__note"><ClusterIcon name="clock" /> Sends when you're back online</small> : null}
              {message.pendingAttachments ? <small className="chat__note">Uploading {message.pendingAttachments} file{message.pendingAttachments === 1 ? "" : "s"}…</small> : null}
              {message.editedAt && !message.deleted ? <small className="chat__note">Edited</small> : null}
              {message.reactions.length ? <div className="chat__reactions">{message.reactions.map((reaction) => <button key={reaction.emoji} type="button" aria-pressed={reaction.mine} title={reaction.names.join(", ")} onClick={() => react(message, reaction.emoji)}>{reaction.emoji}<span>{reaction.count}</span></button>)}</div> : null}
              {picking === message.id ? <div className="chat__quick" role="menu">{QUICK.map((emoji) => <button key={emoji} type="button" role="menuitem" onClick={() => react(message, emoji)}>{emoji}</button>)}<button ref={moreEmoji} type="button" role="menuitem" aria-label="Any emoji" title="Any emoji" onClick={() => setAnyEmoji(message.id)}><ClusterIcon name="plus" /></button></div> : null}
              {anyEmoji === message.id ? <EmojiPicker open anchorRef={moreEmoji} onClose={() => { setAnyEmoji(null); setPicking(null); }} onPick={(emoji) => react(message, emoji)} /> : null}
            </div>
            {!message.pending && !message.deleted ? <div className="chat__actions">
              {!basic ? <button type="button" aria-label="React" title="React" onClick={() => setPicking(picking === message.id ? null : message.id)}><ClusterIcon name="spark" /></button> : null}
              {!basic ? <button type="button" aria-label="Reply" title="Reply" onClick={() => { setReplying(message); setEditing(null); box.current?.focus(); }}><ClusterIcon name="undo" /></button> : null}
              {message.author.id === me && message.body ? <button type="button" aria-label="Edit" title="Edit" onClick={() => startEdit(message)}><ClusterIcon name="pen" /></button> : null}
              {message.author.id === me ? <button type="button" aria-label="Delete" title="Delete" onClick={() => remove(message)}><ClusterIcon name="trash" /></button> : null}
            </div> : null}
          </article>
          {mine && message.id === mine.id && readers.length ? <small className="chat__seen">{conversation?.kind === "group" ? `Seen by ${readers.map((entry) => entry.name).join(", ")}` : "Seen"}</small> : null}
        </Fragment>)}
    </div>
    <div className="chat__typing" aria-live="polite">{typers.length ? `${typers.join(", ")} ${typers.length === 1 ? "is" : "are"} typing…` : ""}</div>
    <form className="chat__send" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      {replying || editing ? <div className="chat__context"><ClusterIcon name={editing ? "pen" : "undo"} /><span>{editing ? "Editing" : <>Replying to <strong>{replying!.author.name}</strong></>}</span><button type="button" aria-label="Cancel" onClick={cancel}><ClusterIcon name="close" /></button></div> : null}
      {browsing ? <ObjectPicker picked={shared} onPick={(item) => { setShared([...shared.filter((entry) => objectKey(entry) !== objectKey(item)), item].slice(0, MAX_FILES)); setBrowsing(false); box.current?.focus(); }} onClose={() => setBrowsing(false)} /> : null}
      {shared.length ? <div className="chat__files">{shared.map((item) => <span key={objectKey(item)}><ClusterIcon name={iconFor(item)} />{item.title}<button type="button" aria-label={`Remove ${item.title}`} onClick={() => setShared(shared.filter((entry) => objectKey(entry) !== objectKey(item)))}><ClusterIcon name="close" /></button></span>)}</div> : null}
      {files.length ? <div className="chat__files">{files.map((file, index) => <span key={`${file.name}-${index}`}><ClusterIcon name={file.type.startsWith("video/") ? "video" : "image"} />{file.name}<button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button></span>)}</div> : null}
      <div className="chat__send-row">
        {!basic && !editing ? <button type="button" className="chat__attach" aria-label="Attach pictures or videos" title="Attach" onClick={() => picker.current?.click()}><ClusterIcon name="image" /></button> : null}
        {!editing && !basic ? <button type="button" className="chat__attach chat__flag" aria-label="Mark important" title="Important: notifies everyone, even if they muted this chat" aria-pressed={important} onClick={() => setImportant(!important)}><ClusterIcon name="warning" /></button> : null}
        {!basic && !editing ? <button type="button" className="chat__attach" aria-label="Share a project, board, card, file, person or contact" title="Share from Cluster" aria-pressed={browsing} onClick={() => setBrowsing(!browsing)}><ClusterIcon name="link" /></button> : null}
        <input ref={picker} type="file" hidden multiple accept={ACCEPT} onChange={(event) => addFiles(event.target.files)} />
        <textarea ref={box} rows={1} value={draft} placeholder={`Message ${conversation?.title || ""}`.trim()} aria-label="Message" maxLength={8000}
          onChange={(event) => { setDraft(event.target.value); noteTyping(); event.target.style.height = "auto"; event.target.style.height = `${event.target.scrollHeight}px`; }}
          onPaste={(event) => { if (!basic && event.clipboardData.files.length) { event.preventDefault(); addFiles(event.clipboardData.files); } }}
          onKeyDown={(event) => {
            if (event.key === "Escape" && (editing || replying)) { event.preventDefault(); cancel(); }
            if (event.key === "ArrowUp" && !draft && mine) { event.preventDefault(); startEdit(mine); }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
          }} />
        <ClusterButton type="submit" variant="primary" size="compact" disabled={!draft.trim() && !files.length && !shared.length} aria-label={editing ? "Save" : "Send"}><ClusterIcon name={editing ? "check" : "forward"} /></ClusterButton>
      </div>
      {error ? <span className="chat__error" role="alert">{error}</span> : null}
    </form>
  </section>;
}

export const MUTE_FOR: Array<[string, number | null]> = [["1 hour", 1], ["8 hours", 8], ["1 day", 24], ["1 week", 168], ["Until I unmute", null]];
const choice = (value: boolean | null) => value === null ? "default" : value ? "on" : "off";

/** Your settings for this conversation: mute, read receipts, typing, and (direct chats) priority person. */
function ConversationSettings({ conversation, basic, onChanged }: { conversation: Conversation; basic: boolean; onChanged: () => void }) {
  const [settings, setSettings] = useState(conversation.settings);
  const [priority, setPriority] = useState(conversation.priority);
  const [error, setError] = useState("");
  const muted = isMuted(settings);
  async function save(patch: Partial<ChatSettings>) {
    const previous = settings;
    setSettings({ ...settings, ...patch }); setError("");
    try { await api(`/api/chat/conversations/${conversation.id}/settings`, { method: "PATCH", body: JSON.stringify(patch) }); onChanged(); }
    catch { setSettings(previous); setError("That setting didn't save."); }
  }
  async function togglePriority() {
    const person = conversation.people[0];
    if (!person) return;
    const current = await api<{ preferences: Record<string, unknown> }>("/api/me/preferences");
    const list = Array.isArray(current.preferences.userChatPriorityPeople) ? (current.preferences.userChatPriorityPeople as string[]) : [];
    const next = priority ? list.filter((id) => id !== person.id) : [...new Set([...list, person.id])];
    await api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ preferences: { userChatPriorityPeople: next } }) });
    setPriority(!priority); onChanged();
  }
  const segment = (label: string, value: boolean | null, key: "readReceipts" | "typing") => <div className="chat__setting"><span>{label}</span>
    <div className="chat__seg" role="radiogroup" aria-label={label}>{(["default", "on", "off"] as const).map((option) => <button key={option} type="button" role="radio" aria-checked={choice(value) === option} onClick={() => void save({ [key]: option === "default" ? null : option === "on" })}>{option === "default" ? "Default" : option === "on" ? "On" : "Off"}</button>)}</div></div>;
  return <div className="chat__settings" role="dialog" aria-label="Conversation settings">
    <div className="chat__setting"><span>{muted ? `Muted until ${new Date(settings.mutedUntil!).getFullYear() > 9000 ? "you unmute" : new Date(settings.mutedUntil!).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : "Mute"}</span>
      <div className="chat__seg">{muted ? <button type="button" onClick={() => void save({ mutedUntil: null })}>Unmute</button>
        : MUTE_FOR.map(([label, hours]) => <button key={label} type="button" onClick={() => void save({ mutedUntil: new Date(hours ? Date.now() + hours * 3_600_000 : Date.UTC(9999, 0, 1)).toISOString() })}>{label}</button>)}</div></div>
    {!basic ? segment("Read receipts", settings.readReceipts, "readReceipts") : null}
    {!basic ? segment("Typing indicator", settings.typing, "typing") : null}
    {conversation.kind === "direct" && conversation.people[0] && !conversation.people[0].external ? <div className="chat__setting"><span>Priority person</span>
      <ClusterToggle checked={priority} onCheckedChange={() => void togglePriority()} aria-label={`${conversation.people[0].name} is a priority person`} title="Their messages reach you even when muted, and their chat stays at the top" /></div> : null}
    {error ? <span className="chat__error" role="alert">{error}</span> : null}
  </div>;
}

const SEARCH_KIND: Record<string, ObjectKind> = { project: "project", board: "board", card: "card", ticket: "card", whiteboard: "whiteboard", file: "library", packet: "packet" };
type SearchResult = { kind: string; id: string; title: string; detail: string; projectId?: string | null };
type Teammate = { id: string; name: string; username: string; avatarUrl: string | null; type: string | null };

/** Find something to share: projects, boards, cards, whiteboards, files, packets, people. Recent files before you type. */
function ObjectPicker({ picked, onPick, onClose }: { picked: ChatObject[]; onPick: (item: ChatObject) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ChatObject[] | null>(null);
  const [people, setPeople] = useState<Teammate[]>([]);
  useEffect(() => { void api<{ people: Teammate[] }>("/api/chat/people").then((value) => setPeople(value.people)).catch(() => undefined); }, []);
  useEffect(() => {
    const controller = new AbortController();
    const needle = query.trim();
    const timer = window.setTimeout(() => {
      const request = needle.length < 2
        ? api<{ items: Array<{ id: string; title: string; type: string; projectId: string | null }> }>("/api/chat/library", { signal: controller.signal }).then((value) => value.items.map((item): ChatObject => ({ kind: "library", id: item.id, title: item.title, detail: item.type.charAt(0).toUpperCase() + item.type.slice(1), projectId: item.projectId })))
        : Promise.all([
          api<{ results: SearchResult[] }>(`/api/command/search?${new URLSearchParams({ q: needle, limit: "30" })}`, { signal: controller.signal }),
          // Contacts may be off for this studio or this person.
          api<{ contacts: Array<{ id: string; name: string; company: string; role: string }> }>(`/api/contacts?${new URLSearchParams({ q: needle, limit: "5" })}`, { signal: controller.signal }).then((value) => value.contacts).catch(() => []),
        ]).then(([value, contacts]) => [
          ...people.filter((entry) => `${entry.name} ${entry.username}`.toLowerCase().includes(needle.toLowerCase())).slice(0, 5)
            .map((entry): ChatObject => ({ kind: "user", id: entry.id, title: entry.name, detail: entry.type ? "Client" : "Person", projectId: null, avatarUrl: entry.avatarUrl })),
          ...contacts.map((entry): ChatObject => ({ kind: "contact", id: entry.id, title: entry.name, detail: [entry.role, entry.company].filter(Boolean).join(" · ") || "Contact", projectId: null })),
          // A board or whiteboard also has a Library entry; show it once.
          ...value.results.filter((row) => SEARCH_KIND[row.kind] && !(row.kind === "file" && value.results.some((other) => ["board", "whiteboard"].includes(other.kind) && other.title === row.title && other.projectId === row.projectId)))
            .map((row): ChatObject => ({ kind: SEARCH_KIND[row.kind], id: row.id, title: row.title, detail: row.detail, projectId: row.projectId || null })),
        ]);
      void request.then(setResults).catch(() => undefined);
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [query, people]);
  return <div className="chat__picker" role="dialog" aria-label="Share from Cluster">
    <input autoFocus value={query} placeholder="Search projects, boards, cards, files, people, contacts" aria-label="Search" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") onClose(); }} />
    <ul>{results === null ? <li className="chat__note">Searching…</li> : !results.length ? <li className="chat__note">No matches</li>
      : results.map((item) => <li key={objectKey(item)}><button type="button" aria-pressed={picked.some((entry) => objectKey(entry) === objectKey(item))} onClick={() => onPick(item)}><ClusterIcon name={iconFor(item)} /><span>{item.title}</span><small>{item.detail}</small></button></li>)}</ul>
  </div>;
}

/** A group's name, icon and colour. */
function GroupEditor({ conversation, onDone }: { conversation: Conversation; onDone: () => void }) {
  const [title, setTitle] = useState(conversation.named ? conversation.title : "");
  const [iconId, setIconId] = useState<string | null>(conversation.iconId);
  const [color, setColor] = useState(conversation.color || "#57c1ff");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try { await api(`/api/chat/conversations/${conversation.id}`, { method: "PATCH", body: JSON.stringify({ title: title.trim(), iconId, color }) }); onDone(); }
    finally { setBusy(false); }
  }
  return <div className="chat__group-edit">
    <input value={title} maxLength={80} placeholder="Group name" aria-label="Group name" onChange={(event) => setTitle(event.target.value)} />
    <ResourceIconPicker label={title || "Group"} value={iconId} onChange={setIconId} />
    <ColorField label="Colour" value={color} onChange={setColor} />
    <ClusterButton size="compact" variant="primary" busy={busy} onClick={() => void save()}>Save</ClusterButton>
  </div>;
}

/** Pick one person for a direct conversation, or several for a named group. */
export function NewConversation({ onStarted }: { onStarted: (id: string) => void }) {
  const [people, setPeople] = useState<Array<Person & { username: string; type: string | null }>>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Teammate[]>([]);
  const [title, setTitle] = useState("");
  const [iconId, setIconId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<{ people: Array<Person & { username: string; type: string | null }> }>("/api/chat/people").then((value) => setPeople(value.people || [])).catch(() => setPeople([]));
  }, []);
  const needle = query.trim().toLowerCase();
  const matches = people.filter((person) => !picked.some((entry) => entry.id === person.id) && (!needle || person.name.toLowerCase().includes(needle) || person.username.toLowerCase().includes(needle))).slice(0, 50);
  const group = picked.length > 1;
  async function start() {
    if (!picked.length) return;
    setBusy(true); setError("");
    try { const result = await api<{ id: string }>("/api/chat/conversations", { method: "POST", body: JSON.stringify({ userIds: picked.map((person) => person.id), ...(group ? { title: title.trim() || undefined, iconId } : {}) }) }); onStarted(result.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "That conversation couldn't be started."); }
    finally { setBusy(false); }
  }
  return <section className="chat__room">
    <header className="chat__head"><div><h2>New message</h2></div><ClusterButton variant="primary" size="compact" busy={busy} disabled={!picked.length} onClick={() => void start()}>{group ? "Start group" : "Start"}</ClusterButton></header>
    <div className="chat__new">
      <input autoFocus value={query} placeholder="Name or username" aria-label="Find people" onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && matches[0]) { event.preventDefault(); setPicked([...picked, matches[0]]); setQuery(""); } }} />
      <div className="chat__picked">{picked.map((person) => <button key={person.id} type="button" onClick={() => setPicked(picked.filter((entry) => entry.id !== person.id))}>{person.name}<ClusterIcon name="close" /></button>)}{error ? <span className="chat__error" role="alert">{error}</span> : null}</div>
      {group ? <div className="chat__group-edit chat__group-edit--new"><input value={title} maxLength={80} placeholder="Group name" aria-label="Group name" onChange={(event) => setTitle(event.target.value)} /><ResourceIconPicker label={title || "Group"} value={iconId} onChange={setIconId} /></div> : null}
      <ul className="chat__people">{matches.map((person) => <li key={person.id}><button type="button" onClick={() => { setPicked([...picked, person]); setQuery(""); }}><Avatar person={person} /><span>{person.name} <small>@{person.username}</small></span>{person.type ? <em>{person.type === "client" ? "Client" : "Contractor"}</em> : null}</button></li>)}</ul>
    </div>
  </section>;
}

/** Whether others see that you've read their messages or are typing. */
export function ChatPrivacy({ onClose }: { onClose: () => void }) {
  const [prefs, setPrefs] = useState<{ receipts: boolean; typing: boolean } | null>(null);
  useEffect(() => {
    void api<{ preferences: Record<string, unknown> }>("/api/me/preferences").then((value) => setPrefs({ receipts: value.preferences.userChatReadReceipts !== false, typing: value.preferences.userChatTyping !== false })).catch(() => setPrefs({ receipts: true, typing: true }));
  }, []);
  async function set(key: "receipts" | "typing", value: boolean) {
    setPrefs((current) => current ? { ...current, [key]: value } : current);
    await api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ preferences: key === "receipts" ? { userChatReadReceipts: value } : { userChatTyping: value } }) }).catch(() => setPrefs((current) => current ? { ...current, [key]: !value } : current));
  }
  return <div className="chat__privacy" role="dialog" aria-label="Chat privacy">
    <ClusterToggle checked={prefs?.receipts ?? true} disabled={!prefs} onCheckedChange={(value) => void set("receipts", value)} label="Read receipts" description="Let people see when you've read their messages" />
    <ClusterToggle checked={prefs?.typing ?? true} disabled={!prefs} onCheckedChange={(value) => void set("typing", value)} label="Typing indicator" description="Let people see when you're typing" />
    <ClusterButton size="compact" variant="quiet" onClick={onClose}>Done</ClusterButton>
  </div>;
}
