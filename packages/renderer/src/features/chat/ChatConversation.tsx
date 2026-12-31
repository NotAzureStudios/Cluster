import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, mutateApi } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { listOfflineMutations } from "../../core/offline-storage";
import { useLiveEvent } from "../../core/live-events";
import { showToast } from "../../core/toasts";
import { ClusterButton } from "../../components/ClusterButton";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterToggle } from "../../components/ClusterToggle";
import { ColorField } from "../../components/ColorField";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ResourceIconPicker } from "../../components/ResourceIconPicker";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { ContactsButton } from "../contacts/ContactsPopup";
import { sendFiles } from "../portal/player/player-api";
import { openTicket } from "../tickets/ticket-navigation";
import { ChatComposer, type ComposerHandle } from "./ChatComposer";
import { MakeDialog } from "./ChatDialogs";
import { Avatar, MessageView, QUICK, type MessageHandlers } from "./ChatMessage";
import { CatchUpPanel, ChatPanel, SearchPanel, SideHead } from "./ChatPanel";
import { takePendingShare } from "./chat-navigation";
import { isMuted, type ChatKind, type ChatSettings, type ChatTicket, type Conversation, type MakeKind, type Message, type Outgoing, type Person, type Seen } from "./chat-types";
import "./chat-room.css";

/** A group shows its icon, a project's chat the project's, and a direct chat the other person. */
export function ConversationMark({ conversation }: { conversation: Conversation }) {
  if (conversation.kind === "direct") return <Avatar person={conversation.people[0] || null} />;
  if (conversation.kind === "outside") return <span className="chat__mark chat__mark--outside" data-new={!conversation.ticket?.assigneeUserId || undefined}><ClusterIcon name={conversation.ticket?.kind === "contact" ? "mail" : conversation.ticket?.kind === "request" ? "ticket" : "comment"} /></span>;
  return <span className="chat__mark" style={{ background: conversation.color || undefined }}>{conversation.iconId ? <ResourceIdentityMark iconId={conversation.iconId} label={conversation.title} /> : <ClusterIcon name={conversation.space?.kind === "project" ? "project" : "users"} />}</span>;
}

const dayLabel = (value: string) => {
  const date = new Date(value), today = new Date(), yesterday = new Date(today.getTime() - 86_400_000);
  return date.toDateString() === today.toDateString() ? "Today" : date.toDateString() === yesterday.toDateString() ? "Yesterday" : date.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
};
const blank = (id: string, me: string, body: string, extra: Partial<Message> = {}): Message => ({ id: `pending-${Date.now()}`, conversationId: id, kind: "message", body, createdAt: new Date().toISOString(), editedAt: null, deleted: false, priority: "normal", author: { id: me, name: "You", avatarUrl: null }, threadId: null, replyTo: null, reactions: [], attachments: [], files: [], objects: [], pendingAttachments: 0, thread: null, pinned: false, decided: null, pending: true, ...extra });
/** Messages written without a connection, not sent yet. */
async function waitingMessages(id: string, me: string): Promise<Message[]> {
  const rows = await listOfflineMutations().catch(() => []);
  return rows.filter((row) => row.path === `/api/chat/conversations/${id}/messages` && row.status !== "failed").map((row) => blank(id, me, String((row.body as { body?: string })?.body || ""), { id: `pending-${row.id}`, createdAt: new Date(row.createdAt).toISOString(), waiting: true }));
}

type Page = { messages: Message[]; more: boolean; newer: boolean; basic: boolean; seen: Seen[]; kind: ChatKind; member: boolean; visiting: boolean; ticket: ChatTicket | null; note: string | null; expireDays: number | null; lastReadAt: string | null };
type Side = { kind: "details" } | { kind: "search" } | { kind: "catchup" } | { kind: "thread"; message: Message } | null;

/** One conversation: messages as they arrive, and everything that can be done with them. */
export function ConversationRoom({ id, conversation, me, onRead, onChanged, actions, inTicket = false, jump }: { id: string; conversation: Conversation | null; me: string; onRead: () => void; onChanged: () => void; actions?: ReactNode; /** Shown inside a ticket, which has its own header. */ inTicket?: boolean; jump?: { id: string } | null }) {
  const [items, setItems] = useState<Message[] | null>(null), [page, setPage] = useState<Omit<Page, "messages" | "seen"> | null>(null), [seen, setSeen] = useState<Seen[]>([]), [error, setError] = useState("");
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({}), [replying, setReplying] = useState<Message | null>(null), [editing, setEditing] = useState<Message | null>(null), [dropping, setDropping] = useState(false), [side, setSide] = useState<Side>(null);
  const [contacts, setContacts] = useState<{ open: boolean; id: string | null }>({ open: false, id: null }), [editingGroup, setEditingGroup] = useState(false), [settingsOpen, setSettingsOpen] = useState(false), [make, setMake] = useState<{ kind: MakeKind; text: string; message?: Message } | null>(null), [flash, setFlash] = useState("");
  const stream = useRef<HTMLDivElement | null>(null), composer = useRef<ComposerHandle | null>(null), stick = useRef(true), lastTyping = useRef(0), openedAt = useRef<string | null>(null);
  const basic = page?.basic ?? Boolean(conversation?.basic), outside = (page?.kind || conversation?.kind) === "outside", newer = Boolean(page?.newer), external = Boolean(basic && conversation?.people.every((person) => !person.external));
  const base = `/api/chat/conversations/${id}`, markRead = () => api(`${base}/read`, { method: "POST", body: "{}" }).then(onRead).catch(() => undefined);
  const show = useCallback(({ messages, seen: readers, ...rest }: Page, extra: Message[] = []) => { setItems([...messages, ...extra]); setSeen(readers); setPage(rest); }, []);
  const load = useCallback(async () => { try { const value = await api<Page>(`${base}/messages`); openedAt.current ??= value.lastReadAt; show(value, await waitingMessages(id, me)); setError(""); void markRead(); } catch { setError("This conversation couldn't be opened."); } }, [id]);
  useEffect(() => { void load(); }, [load]);
  const goTo = useCallback(async (messageId: string) => {
    if (!document.getElementById(`chat-msg-${messageId}`)) { stick.current = false; try { show(await api<Page>(`${base}/messages?around=${messageId}`)); } catch { setError("That message is gone."); return; } }
    window.setTimeout(() => { document.getElementById(`chat-msg-${messageId}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); setFlash(messageId); window.setTimeout(() => setFlash(""), 1800); }, 60);
  }, [id]);
  useEffect(() => { if (jump && items) void goTo(jump.id); }, [jump, items === null]);
  useEffect(() => { if (!items) return; const share = takePendingShare(id); if (share.length) { composer.current?.share(share); composer.current?.focus(); } }, [items === null]);
  // Typing fades on its own if no message follows.
  useEffect(() => {
    if (!Object.keys(typing).length) return;
    const timer = window.setTimeout(() => setTyping((current) => Object.fromEntries(Object.entries(current).filter(([, value]) => value.until > Date.now()))), 1000);
    return () => window.clearTimeout(timer);
  }, [typing]);

  useLiveEvent(["chat"], (_type, payload) => {
    const message = payload?.message as Message | undefined;
    if ((message?.conversationId || payload?.conversationId) !== id) return;
    // Someone reading a ticket's chat without being in it is only told that something changed.
    if (payload?.kind === "outside" && page && !page.member && !newer) { void api<Page>(`${base}/messages`).then((value) => show(value)).catch(() => undefined); return; }
    if (payload?.kind === "message" && message && !message.threadId) {
      if (!newer) setItems((current) => current && !current.some((entry) => entry.id === message.id) ? [...current.filter((entry) => !(entry.pending && entry.body === message.body && message.author.id === me)), message] : current);
      setTyping((current) => { const next = { ...current }; delete next[message.author.id]; return next; });
      if (document.visibilityState === "visible" && !newer) void markRead();
    }
    if (payload?.kind === "updated" && message) setItems((current) => current?.map((entry) => entry.id === message.id ? message : entry) || current);
    if (payload?.kind === "typing" && payload.person) setTyping((current) => ({ ...current, [payload.person.id]: { name: payload.person.name, until: Date.now() + 5000 } }));
    if (payload?.kind === "seen" && payload.person) setSeen((current) => [...current.filter((entry) => entry.id !== payload.person.id), { ...payload.person, lastReadAt: payload.at }]);
    if (payload?.kind === "conversation") { onChanged(); void api<Page>(`${base}/messages`).then((value) => { if (!newer) show(value); }).catch(() => undefined); }
  });
  useEffect(() => { if (stick.current) stream.current?.scrollTo({ top: stream.current.scrollHeight }); }, [items]);
  // The box below grows and shrinks; whoever's at the end stays there.
  useEffect(() => {
    const el = stream.current;
    if (!el) return;
    const watch = new ResizeObserver(() => { if (stick.current) el.scrollTo({ top: el.scrollHeight }); });
    watch.observe(el);
    return () => watch.disconnect();
  }, [Boolean(items)]);

  async function more(direction: "before" | "after") {
    if (!items?.length) return;
    const edge = direction === "before" ? items[0]! : items[items.length - 1]!, value = await api<Page>(`${base}/messages?${direction}=${encodeURIComponent(edge.createdAt)}`), el = stream.current, height = el?.scrollHeight || 0;
    stick.current = false;
    setItems(direction === "before" ? [...value.messages, ...items] : [...items, ...value.messages]);
    setPage((current) => current && { ...current, ...(direction === "before" ? { more: value.more } : { newer: value.newer }) });
    if (direction === "before" && el) requestAnimationFrame(() => { el.scrollTop += el.scrollHeight - height; });
  }
  const noteTyping = () => { if (basic || page?.member === false || Date.now() - lastTyping.current < 3000) return; lastTyping.current = Date.now(); void api(`${base}/typing`, { method: "POST", body: "{}" }).catch(() => undefined); };

  async function post(outgoing: Outgoing, options: { replyTo?: Message | null; threadId?: string; pendingId?: string } = {}): Promise<{ id: string } | null> {
    const files = outgoing.files || [], body = { body: outgoing.body, ...(options.replyTo ? { replyToId: options.replyTo.id } : {}), ...(options.threadId ? { threadId: options.threadId } : {}), ...(files.length ? { attachments: files.map((file) => ({ name: file.name, type: file.type, size: file.size })) } : {}), ...(outgoing.objects?.length ? { objects: outgoing.objects.map((item) => ({ kind: item.kind, id: item.id })) } : {}), ...(outgoing.priority === "high" ? { priority: "high" } : {}), ...(outgoing.note ? { note: true } : {}), ...(outgoing.sendAt ? { sendAt: outgoing.sendAt } : {}), ...(outgoing.poll ? { poll: outgoing.poll } : {}) };
    const sent = await mutateApi<{ message: Message; scheduled?: { sendAt: string }; uploads: Array<{ id: string; name: string }> }>(`${base}/messages`, { method: "POST", label: `Message to ${conversation?.title || "a conversation"}`, dedupeKey: options.pendingId || `send-${Date.now()}`, entityType: "chat-message", queueWhenOffline: !files.length && !outgoing.sendAt && !outgoing.poll, body });
    if (sent.queued) { if (options.pendingId) setItems((current) => (current || []).map((entry) => entry.id === options.pendingId ? { ...entry, waiting: true } : entry)); return null; }
    const result = sent.result!;
    if (result.scheduled) { showToast({ tone: "success", icon: "clock", title: "It's set to send", message: new Date(result.scheduled.sendAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) }); return null; }
    if (!options.threadId) setItems((current) => (current || []).filter((entry) => entry.id !== options.pendingId && entry.id !== result.message.id).concat(result.message));
    if (files.length) { const failed = await sendFiles((file, offset) => `/api/chat/attachments/${file}?offset=${offset}`, result.uploads, files, () => undefined); if (failed.length) setError(`${failed.join(", ")} didn't upload.`); }
    return { id: result.message.id };
  }
  /** Shows the message right away, and takes it back if it didn't go. */
  async function send(outgoing: Outgoing, replyTo: Message | null | undefined = replying) {
    if (outgoing.sendAt) return post(outgoing);
    if (newer) await load();
    stick.current = true; setReplying(null); setError("");
    const pending = blank(id, me, outgoing.body, { kind: outgoing.note ? "note" : "message", priority: outgoing.priority || "normal", objects: (outgoing.objects || []).filter((item) => item.title), pendingAttachments: outgoing.files?.length || 0, replyTo: replyTo ? { id: replyTo.id, author: replyTo.author.name, body: replyTo.body, deleted: false } : null });
    setItems((current) => [...(current || []), pending]);
    try { return await post(outgoing, { replyTo, pendingId: pending.id }); }
    catch (reason) { setItems((current) => (current || []).filter((entry) => entry.id !== pending.id)); throw reason; }
  }
  const act = (work: Promise<unknown>, message = "That didn't save.") => { void work.catch((reason) => setError(reason instanceof Error ? reason.message : message)); };
  const mine = [...(items || [])].reverse().find((entry) => entry.author.id === me && !entry.pending && !entry.deleted);
  const canThread = !basic && !outside && !external;

  const on = useMemo<MessageHandlers>(() => {
    const toggle = (message: Message, what: string) => act(api(`/api/chat/messages/${message.id}/${what}`, { method: "POST", body: "{}" }));
    const handlers: MessageHandlers = {
      react: (message, emoji) => act(api(`/api/chat/messages/${message.id}/reactions`, { method: "POST", body: JSON.stringify({ emoji }) })),
      reply: (message) => { setEditing(null); setReplying(message); }, thread: canThread ? (message) => setSide({ kind: "thread", message }) : undefined, edit: (message) => { setReplying(null); setEditing(message); },
      remove: (message) => { void confirmCluster({ title: "Delete this message?", message: "It goes for everyone.", confirmLabel: "Delete", tone: "danger" }).then((yes) => { if (yes) act(api(`/api/chat/messages/${message.id}`, { method: "DELETE" })); }); },
      jump: (messageId) => void goTo(messageId), contact: (contactId) => setContacts({ open: true, id: contactId }),
      menu: (message) => {
        const own = message.author.id === me, into = (kind: MakeKind) => () => setMake({ kind, text: message.body || message.attachments[0]?.name || "", message }), items: ClusterActionMenuItem[] = [];
        if (!basic) items.push({ id: "reply", label: "Reply", icon: "undo", quick: true, onSelect: () => handlers.reply!(message) });
        if (message.body) items.push({ id: "copy", label: "Copy text", icon: "copy", quick: true, onSelect: () => copyClusterText(message.body).then(() => undefined) });
        if (own && message.body) items.push({ id: "edit", label: "Edit", icon: "pen", quick: true, onSelect: () => handlers.edit(message) });
        if (own) items.push({ id: "delete", label: "Delete", icon: "trash", quick: true, danger: true, onSelect: () => handlers.remove(message) });
        if (external) return items;
        items.push({ id: "into", label: "Turn into", icon: "spark", items: [{ id: "into-card", label: "Card", icon: "board", onSelect: into("card") }, { id: "into-ticket", label: "Ticket", icon: "ticket", onSelect: into("ticket") }, { id: "into-event", label: "Event", icon: "calendar", onSelect: into("event") }, { id: "into-note", label: "Note", icon: "note", onSelect: into("note") }] });
        items.push({ id: "remind", label: "Remind me", icon: "clock", onSelect: into("remind") }, { id: "pin", label: message.pinned ? "Unpin" : "Pin", icon: "pin", onSelect: () => toggle(message, "pin") }, { id: "decision", label: message.decided ? "Not a decision" : "Mark as decision", icon: "check", onSelect: () => toggle(message, "decision") });
        if (own && message.poll && !message.poll.closed) items.push({ id: "close-poll", label: "Close the poll", icon: "lock", onSelect: () => toggle(message, "close-poll") });
        if (!basic) QUICK.forEach((emoji, index) => items.push({ id: `react-${index}`, label: `React ${emoji}`, onSelect: () => handlers.react(message, emoji) }));
        return items;
      },
    };
    return handlers;
  }, [id, me, basic, external, canThread, goTo]);

  const readers = mine ? seen.filter((entry) => new Date(entry.lastReadAt).getTime() >= new Date(mine.createdAt).getTime()) : [], typers = Object.values(typing).filter((entry) => entry.until > Date.now()).map((entry) => entry.name);
  const rows = useMemo(() => (items || []).map((message, index) => {
    const previous = items![index - 1], day = !previous || dayLabel(previous.createdAt) !== dayLabel(message.createdAt) ? dayLabel(message.createdAt) : undefined;
    return { day, message, first: Boolean(day) || !previous || previous.kind === "event" || previous.kind !== message.kind || previous.author.id !== message.author.id || Boolean(message.replyTo) || new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() > 5 * 60_000 };
  }), [items]);
  const fresh = openedAt.current ? rows.find(({ message }) => message.createdAt > openedAt.current! && message.author.id !== me && message.kind !== "event") : null, title = conversation?.title || page?.ticket?.contactName || "", takesFiles = !basic && !editing, visiting = Boolean(page?.visiting), ticket = page?.ticket || conversation?.ticket || null;
  const toggleSide = (kind: "details" | "search" | "catchup") => setSide(side?.kind === kind ? null : { kind });
  const context = { id, kind: page?.kind || conversation?.kind || "direct" as ChatKind, projectId: conversation?.space?.kind === "project" ? conversation.space.id : null, people: (conversation?.people || []) as Person[] };

  return <section className="chat__room" data-drop={dropping || undefined} data-in-ticket={inTicket || undefined}
    onDragOver={(event) => { if (!takesFiles || !event.dataTransfer.types.includes("Files")) return; event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDropping(true); }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false); }}
    onDrop={(event) => { setDropping(false); if (!takesFiles || !event.dataTransfer.files.length) return; event.preventDefault(); composer.current?.files([...event.dataTransfer.files]); }}>
    {inTicket ? null : <header className="chat__head">
      {conversation ? <ConversationMark conversation={conversation} /> : null}
      <div><h2>{title || "Conversation"}</h2>{ticket ? <button type="button" className="chat__ticket" onClick={() => openTicket(ticket.id)} title="Open the ticket"><b>{ticket.code}</b>{ticket.statusLabel}<i>{ticket.assignee || "Nobody has it"}</i></button> : conversation?.kind === "group" || conversation?.kind === "space" ? <span>{conversation.count} people{page?.expireDays ? ` · messages last ${page.expireDays} days` : ""}{conversation.discord ? ` · #${conversation.discord.name}` : ""}</span> : basic ? <span>Text only</span> : page?.expireDays ? <span>Messages last {page.expireDays} days</span> : null}</div>
      {isMuted(conversation?.settings) ? <span className="chat__muted" title={`Muted until ${new Date(conversation!.settings.mutedUntil!).toLocaleString()}`}><ClusterIcon name="mute" /></span> : null}
      {external ? null : <><button type="button" className="chat__head-btn" aria-label="Catch up" aria-pressed={side?.kind === "catchup"} title="Catch up" onClick={() => toggleSide("catchup")}><ClusterIcon name="spark" /></button>
        <button type="button" className="chat__head-btn" aria-label="Search" aria-pressed={side?.kind === "search"} title="Search" onClick={() => toggleSide("search")}><ClusterIcon name="search" /></button></>}
      {external ? null : <ContactsButton open={contacts.open} openId={contacts.id} onOpenChange={(open) => setContacts({ open, id: null })} onSend={basic || outside ? undefined : (contact) => { composer.current?.share([{ kind: "contact", id: contact.id, title: contact.name, detail: [contact.role, contact.company].filter(Boolean).join(" · ") || "Contact", projectId: null }]); composer.current?.focus(); }} />}
      {conversation?.kind === "group" && !basic ? <button type="button" className="chat__head-btn" aria-label="Edit group" title="Name and icon" onClick={() => setEditingGroup(!editingGroup)}><ClusterIcon name="pen" /></button> : null}
      {external ? null : <button type="button" className="chat__head-btn" aria-label="Details" aria-pressed={side?.kind === "details"} title="People, pins and files" onClick={() => toggleSide("details")}><ClusterIcon name="info" /></button>}
      {conversation?.member ? <button type="button" className="chat__head-btn" aria-label="Conversation settings" aria-pressed={settingsOpen} title="Mute, receipts, typing" onClick={() => setSettingsOpen(!settingsOpen)}><ClusterIcon name="more" /></button> : null}
      {actions}
    </header>}
    {settingsOpen && conversation ? <ConversationSettings conversation={conversation} basic={basic} onChanged={onChanged} /> : null}
    {editingGroup && conversation ? <GroupEditor conversation={conversation} onDone={() => { setEditingGroup(false); onChanged(); }} /> : null}
    <div className="chat__body"><div className="chat__main">
      {page?.note && !inTicket ? <button type="button" className="chat__topnote" onClick={() => setSide({ kind: "details" })}><ClusterIcon name="sticky" /><span>{page.note.split("\n")[0]}</span></button> : null}
      <div className="chat__dm" ref={stream} onScroll={(event) => { const el = event.currentTarget; stick.current = !newer && el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {page?.more ? <ClusterButton size="compact" variant="quiet" onClick={() => void more("before")}>Earlier messages</ClusterButton> : null}
        {items === null ? <p className="chat__empty">{error || "Loading…"}</p> : !items.length ? <p className="chat__empty">{outside ? "Nothing said yet." : "Say hello."}</p>
          : rows.map(({ day, message, first }) => <Fragment key={message.id}>
            {day ? <span className="chat__day">{day}</span> : null}{fresh?.message.id === message.id ? <span className="chat__new-line">New</span> : null}
            <div className="chat__row" data-flash={flash === message.id || undefined}><MessageView message={message} me={me} first={first} basic={basic} on={on} /></div>
            {mine && message.id === mine.id && readers.length ? <small className="chat__seen">{conversation?.kind === "direct" ? "Seen" : `Seen by ${readers.length > 4 ? `${readers.length} people` : readers.map((entry) => entry.name).join(", ")}`}</small> : null}
          </Fragment>)}
        {newer ? <ClusterButton size="compact" variant="quiet" onClick={() => void more("after")}>Later messages</ClusterButton> : null}
      </div>
      {newer ? <button type="button" className="chat__latest" onClick={() => { stick.current = true; void load(); }}><ClusterIcon name="chevron-down" />Latest</button> : null}
      <div className="chat__typing" aria-live="polite">{typers.length ? `${typers.join(", ")} ${typers.length === 1 ? "is" : "are"} typing…` : ""}</div>
      {error && items ? <p className="chat__error chat__error--row" role="alert">{error}<button type="button" aria-label="Dismiss" onClick={() => setError("")}><ClusterIcon name="close" /></button></p> : null}
      {visiting ? <p className="chat__visiting"><ClusterIcon name="info" />You're looking in as the owner. Everyone here was told.</p>
        : <ChatComposer id={id} title={title} basic={basic} outside={outside} replying={replying} editing={editing} handle={composer} onCancel={() => { setEditing(null); setReplying(null); }} onTyping={noteTyping} onSend={(outgoing) => send(outgoing)}
          onEdit={(message, body) => api(`/api/chat/messages/${message.id}`, { method: "PATCH", body: JSON.stringify({ body }) }).then(() => undefined)} onMake={(kind, text) => setMake({ kind, text })} onEditLast={() => { if (mine?.body) on.edit(mine); }} />}
    </div>
    {side?.kind === "details" ? <ChatPanel id={id} me={me} onClose={() => setSide(null)} onJump={(messageId) => void goTo(messageId)} onChanged={onChanged} /> : null}
    {side?.kind === "search" ? <SearchPanel conversationId={id} onClose={() => setSide(null)} onOpen={(found) => void goTo(found.id)} /> : null}
    {side?.kind === "catchup" ? <CatchUpPanel id={id} since={openedAt.current} onClose={() => setSide(null)} onJump={(messageId) => void goTo(messageId)} /> : null}
    {side?.kind === "thread" ? <Thread key={side.message.id} root={side.message} me={me} on={on} onClose={() => setSide(null)} onSend={(outgoing) => post(outgoing, { threadId: side.message.id })} onMake={(kind, text) => setMake({ kind, text })} /> : null}</div>
    {make ? <MakeDialog kind={make.kind} text={make.text} message={make.message} conversation={context} onSend={(outgoing, replyTo) => send(outgoing, replyTo || null)} onClose={() => setMake(null)} /> : null}
  </section>;
}

/** The replies under one message. */
function Thread({ root, me, on, onClose, onSend, onMake }: { root: Message; me: string; on: MessageHandlers; onClose: () => void; onSend: (outgoing: Outgoing) => Promise<unknown>; onMake: (kind: MakeKind, text: string) => void }) {
  const [items, setItems] = useState<Message[]>([root]), [editing, setEditing] = useState<Message | null>(null), end = useRef<HTMLDivElement | null>(null);
  // The same menu, but an edit happens in this box.
  const here = useMemo<MessageHandlers>(() => ({ ...on, reply: undefined, thread: undefined, edit: setEditing, menu: (message) => on.menu(message).filter((item) => item.id !== "reply").map((item) => item.id === "edit" ? { ...item, onSelect: () => setEditing(message) } as ClusterActionMenuItem : item) }), [on]);
  const load = () => api<{ messages: Message[] }>(`/api/chat/conversations/${root.conversationId}/messages?thread=${root.id}`).then((value) => setItems(value.messages)).catch(() => undefined);
  useEffect(() => { void load(); }, [root.id]);
  useLiveEvent(["chat"], (_type, payload) => { const message = payload?.message as Message | undefined; if (message && (message.threadId === root.id || message.id === root.id)) void load(); });
  useEffect(() => { end.current?.scrollIntoView({ block: "nearest" }); }, [items.length]);
  return <aside className="chat__side chat__side--thread" aria-label="Thread"><SideHead title="Thread" onClose={onClose} />
    <div className="chat__dm">{items.map((message, index) => <Fragment key={message.id}><MessageView message={{ ...message, thread: null, kind: message.kind === "checkin" ? "message" : message.kind }} me={me} first basic={false} on={here} />{index === 0 && items.length > 1 ? <span className="chat__day">{items.length - 1} {items.length === 2 ? "reply" : "replies"}</span> : null}</Fragment>)}<div ref={end} /></div>
    <ChatComposer id={root.conversationId} title="" thread basic={false} replying={null} editing={editing} onCancel={() => setEditing(null)} onTyping={() => undefined} onSend={onSend} onEdit={(message, body) => api(`/api/chat/messages/${message.id}`, { method: "PATCH", body: JSON.stringify({ body }) }).then(() => load()).then(() => undefined)} onMake={onMake} onEditLast={() => { const last = [...items].reverse().find((entry) => entry.author.id === me && entry.body); if (last) setEditing(last); }} />
  </aside>;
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

type Teammate = { id: string; name: string; username: string; avatarUrl: string | null; type: string | null };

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

const PRIVACY = [["userChatReadReceipts", "Read receipts", "Let people see when you've read their messages", true], ["userChatTyping", "Typing indicator", "Let people see when you're typing", true], ["userChatPrivateNotifications", "Hide text in notifications", "They only say who wrote and where", false]] as const;
/** What others see of you, and what your notifications give away. */
export function ChatPrivacy({ onClose }: { onClose: () => void }) {
  const [prefs, setPrefs] = useState<Record<string, unknown> | null>(null);
  useEffect(() => { void api<{ preferences: Record<string, unknown> }>("/api/me/preferences").then((value) => setPrefs(value.preferences)).catch(() => setPrefs({})); }, []);
  async function set(key: string, value: boolean) {
    const before = prefs;
    setPrefs({ ...prefs, [key]: value });
    await api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ preferences: { [key]: value } }) }).catch(() => setPrefs(before));
  }
  return <div className="chat__privacy" role="dialog" aria-label="Chat privacy">
    {PRIVACY.map(([key, label, description, normal]) => <ClusterToggle key={key} checked={normal ? prefs?.[key] !== false : prefs?.[key] === true} disabled={!prefs} onCheckedChange={(value) => void set(key, value)} label={label} description={description} />)}
    <ClusterButton size="compact" variant="quiet" onClick={onClose}>Done</ClusterButton>
  </div>;
}

