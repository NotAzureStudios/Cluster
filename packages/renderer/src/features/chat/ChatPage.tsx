import { useEffect, useMemo, useRef, useState } from "react";
import { api, API_URL } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import { formatRelativeTime } from "../../core/format";
import { emitLive, useLiveEvent } from "../../core/live-events";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { PresenceAvatar } from "../../components/PresenceAvatar";
import { type StudioAudience } from "@cluster/shared";
import { AudienceField, describeAudience, useAudienceCatalog, type AudienceCatalog } from "./AudienceField";
import "./chat.css";

type Announcement = {
  id: string; title: string; body: string; priority: "low" | "normal" | "high" | "urgent";
  requiresAcknowledgement: boolean; publishedAt: string;
  author: { id: string; name: string; avatarUrl: string | null } | null;
  deliveryId: string | null; read: boolean; acknowledgedAt: string | null;
  reach: { delivered: number; read: number; acknowledged: number } | null;
  homeBanner: boolean; bannerActive: boolean; audience: StudioAudience | null; channels?: string[];
};
type Feed = { manager: boolean; announcements: Announcement[] };
type Person = { id: string; name: string; avatarUrl: string | null };
type Conversation = { id: string; kind: "direct" | "group"; title: string; people: Person[]; lastMessageAt: string; unread: number; preview: string };
type Message = { id: string; conversationId: string; body: string; createdAt: string; author: Person; pending?: boolean };
type Room = { kind: "announcements" } | { kind: "conversation"; id: string } | { kind: "new" };

const PRIORITY_LABEL: Record<string, string> = { high: "Important", urgent: "Urgent" };

function Avatar({ person }: { person: Person | null }) {
  return <span className="chat__avatar">{person?.avatarUrl ? <img src={`${API_URL}${person.avatarUrl}`} alt="" /> : (person?.name || "?").slice(0, 1).toUpperCase()}</span>;
}

/** Chat. Channels and conversations on the left, the room on the right.
 *  Announcements are the studio's channel; messages are direct and small-group
 *  conversations. Everything arrives live. */
export function ChatPage({ messages = true }: { messages?: boolean }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [room, setRoom] = useState<Room>({ kind: "announcements" });
  const [conversations, setConversations] = useState<Conversation[] | null>(null);
  const catalog = useAudienceCatalog(Boolean(feed?.manager));
  const scroller = useRef<HTMLDivElement | null>(null);

  async function load() {
    try { setFeed(await api<Feed>("/api/announcements")); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Announcements are unavailable."); }
  }
  const loadConversations = () => messages ? api<{ conversations: Conversation[] }>("/api/chat/conversations").then((value) => setConversations(value.conversations)).catch(() => setConversations([])) : Promise.resolve();
  useEffect(() => { void load(); void loadConversations(); }, []);

  // New announcements and messages arrive without a refresh.
  useLiveEvent(["notification", "chat"], (type, payload) => {
    if (type === "notification" && payload?.entityType === "announcement") void load();
    if (type === "chat") void loadConversations();
  });

  // Oldest first, like a conversation; reading the channel marks it read.
  const announcements = useMemo(() => [...(feed?.announcements || [])].reverse(), [feed]);
  const unread = announcements.filter((item) => item.deliveryId && !item.read);
  useEffect(() => {
    if (room.kind !== "announcements") return;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    const ids = unread.map((item) => item.deliveryId!);
    if (ids.length) void api("/api/notifications/read", { method: "POST", body: JSON.stringify({ ids, read: true }) }).then(() => emitLive("chat-read", {})).catch(() => undefined);
  }, [announcements.length, room.kind]);

  async function acknowledge(item: Announcement) {
    if (!item.deliveryId) return;
    await api("/api/notifications/acknowledge", { method: "POST", body: JSON.stringify({ ids: [item.deliveryId], acknowledged: true }) });
    await load();
  }
  async function endBanner(item: Announcement) {
    await api(`/api/announcements/${item.id}/end-banner`, { method: "POST", body: "{}" });
    await load();
  }
  const open = conversations?.find((entry) => room.kind === "conversation" && entry.id === room.id) || null;

  return <main className="chat" aria-label="Chat">
    <nav className="chat__rail" aria-label="Channels">
      <h1>Chat</h1>
      <h2>Channels</h2>
      <ClusterButton unstyled type="button" className={`chat__channel${room.kind === "announcements" ? " is-active" : ""}`} aria-current={room.kind === "announcements" ? "page" : undefined} onClick={() => setRoom({ kind: "announcements" })}>
        <ClusterIcon name="bell" /><span>Announcements</span>{unread.length ? <b>{unread.length}</b> : null}
      </ClusterButton>
      {messages ? <>
        <div className="chat__rail-head"><h2>Messages</h2><button type="button" title="New message" aria-label="New message" onClick={() => setRoom({ kind: "new" })}><ClusterIcon name="plus" /></button></div>
        <div className="chat__convos">
          {conversations?.map((entry) => <ClusterButton key={entry.id} unstyled type="button" data-unread={entry.unread ? "" : undefined}
            className={`chat__channel${room.kind === "conversation" && room.id === entry.id ? " is-active" : ""}`} onClick={() => setRoom({ kind: "conversation", id: entry.id })}>
            <Avatar person={entry.people[0] || null} /><span>{entry.title}</span>{entry.unread ? <b>{entry.unread}</b> : null}
          </ClusterButton>)}
        </div>
      </> : null}
    </nav>
    {room.kind === "new" ? <NewConversation onStarted={(id) => { void loadConversations(); setRoom({ kind: "conversation", id }); }} />
      : room.kind === "conversation" ? <ConversationRoom key={room.id} id={room.id} conversation={open} onRead={() => { void loadConversations(); emitLive("chat-read", {}); }} />
      : <section className="chat__room">
        <header className="chat__head"><div><h2>Announcements</h2></div></header>
        <div className="chat__stream" ref={scroller}>
          {error ? <p className="chat__empty" role="alert">{error}</p> : !feed ? <p className="chat__empty">Loading…</p>
            : !announcements.length ? <p className="chat__empty">No announcements yet.</p>
            : announcements.map((item) => <article key={item.id} className="chat__msg" data-priority={item.priority}>
              <PresenceAvatar userId={item.author?.id} imageUrl={item.author?.avatarUrl} label={item.author?.name || "Cluster"} fallback={(item.author?.name || "C").slice(0, 1).toUpperCase()} />
              <div className="chat__msg-body">
                <header><strong>{item.author?.name || "Cluster"}</strong><time dateTime={item.publishedAt} title={new Date(item.publishedAt).toLocaleString()}>{formatRelativeTime(item.publishedAt)}</time>{PRIORITY_LABEL[item.priority] ? <span className="chat__tag" data-priority={item.priority}>{PRIORITY_LABEL[item.priority]}</span> : null}{item.bannerActive ? <span className="chat__tag" data-banner>On Home</span> : null}{item.channels?.includes("player") ? <span className="chat__tag" data-players>Players</span> : null}{item.channels?.includes("client") ? <span className="chat__tag" data-clients>Clients</span> : null}{item.audience ? <span className="chat__to-note">to {describeAudience(item.audience, catalog)}</span> : null}</header>
                <h3>{item.title}</h3>
                <div className="chat__md">{renderMarkdown(item.body)}</div>
                {(item.requiresAcknowledgement && item.deliveryId) || item.reach || (feed?.manager && item.bannerActive) ? <footer>
                  {item.requiresAcknowledgement && item.deliveryId ? item.acknowledgedAt
                    ? <span className="chat__ack"><ClusterIcon name="check" /> Acknowledged</span>
                    : <ClusterButton size="compact" variant="primary" onClick={() => void acknowledge(item)}>Acknowledge</ClusterButton> : null}
                  {feed?.manager && item.bannerActive ? <ClusterButton size="compact" variant="quiet" onClick={() => void endBanner(item)}>End banner</ClusterButton> : null}
                  {item.reach ? <span className="chat__reach">Seen by {item.reach.read}/{item.reach.delivered}{item.requiresAcknowledgement ? ` · ${item.reach.acknowledged} acknowledged` : ""}</span> : null}
                </footer> : null}
              </div>
            </article>)}
        </div>
        {feed?.manager ? <AnnouncementComposer onPosted={load} catalog={catalog} /> : null}
      </section>}
  </main>;
}

const dayLabel = (value: string) => {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  if (date.toDateString() === today.toDateString()) return "Today";
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
};

/** One conversation: messages as they arrive, Enter to send. */
function ConversationRoom({ id, conversation, onRead }: { id: string; conversation: Conversation | null; onRead: () => void }) {
  const [items, setItems] = useState<Message[] | null>(null);
  const [more, setMore] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const stream = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  const markRead = () => api(`/api/chat/conversations/${id}/read`, { method: "POST", body: "{}" }).then(onRead).catch(() => undefined);
  useEffect(() => {
    void api<{ messages: Message[]; more: boolean }>(`/api/chat/conversations/${id}/messages`).then((value) => { setItems(value.messages); setMore(value.more); void markRead(); }).catch(() => setError("This conversation couldn't be opened."));
  }, [id]);
  useLiveEvent(["chat"], (_type, payload) => {
    const message = payload?.message as Message | undefined;
    if (payload?.kind !== "message" || !message || message.conversationId !== id) return;
    setItems((current) => current && !current.some((entry) => entry.id === message.id) ? [...current.filter((entry) => !(entry.pending && entry.body === message.body && entry.author.id === message.author.id)), message] : current);
    if (document.visibilityState === "visible") void markRead();
  });
  useEffect(() => { if (stick.current) stream.current?.scrollTo({ top: stream.current.scrollHeight }); }, [items?.length]);

  async function older() {
    if (!items?.length) return;
    const value = await api<{ messages: Message[]; more: boolean }>(`/api/chat/conversations/${id}/messages?before=${encodeURIComponent(items[0].createdAt)}`);
    stick.current = false;
    setItems([...value.messages, ...items]);
    setMore(value.more);
  }
  async function send() {
    const body = draft.trim();
    if (!body) return;
    setDraft(""); setError("");
    stick.current = true;
    const pending: Message = { id: `pending-${Date.now()}`, conversationId: id, body, createdAt: new Date().toISOString(), author: { id: "me", name: "You", avatarUrl: null }, pending: true };
    setItems((current) => [...(current || []), pending]);
    try {
      const result = await api<{ message: Message }>(`/api/chat/conversations/${id}/messages`, { method: "POST", body: JSON.stringify({ body }) });
      setItems((current) => (current || []).filter((entry) => entry.id !== pending.id && entry.id !== result.message.id).concat(result.message));
    } catch (reason) {
      setItems((current) => (current || []).filter((entry) => entry.id !== pending.id));
      setDraft(body);
      setError(reason instanceof Error ? reason.message : "That didn't send.");
    }
  }

  const rows: Array<{ day?: string; message: Message; first: boolean }> = [];
  (items || []).forEach((message, index) => {
    const previous = items![index - 1];
    const day = !previous || dayLabel(previous.createdAt) !== dayLabel(message.createdAt) ? dayLabel(message.createdAt) : undefined;
    const first = Boolean(day) || !previous || previous.author.id !== message.author.id || new Date(message.createdAt).getTime() - new Date(previous.createdAt).getTime() > 5 * 60_000;
    rows.push({ day, message, first });
  });
  return <section className="chat__room">
    <header className="chat__head"><div><h2>{conversation?.title || "Conversation"}</h2>{conversation?.kind === "group" ? <span>{conversation.people.length + 1} people</span> : null}</div></header>
    <div className="chat__dm" ref={stream} onScroll={(event) => { const el = event.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      {more ? <ClusterButton size="compact" variant="quiet" onClick={() => void older()}>Earlier messages</ClusterButton> : null}
      {items === null ? <p className="chat__empty">{error || "Loading…"}</p> : !items.length ? <p className="chat__empty">Say hello.</p>
        : rows.map(({ day, message, first }) => <div key={message.id} style={{ display: "contents" }}>
          {day ? <span className="chat__day">{day}</span> : null}
          <article className="chat__bubble" data-first={first ? "" : undefined} data-pending={message.pending ? "" : undefined}>
            <Avatar person={message.author} />
            <div>{first ? <header><strong>{message.author.name}</strong><time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{new Date(message.createdAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</time></header> : null}
              <div className="chat__md">{message.body}</div></div>
          </article>
        </div>)}
    </div>
    <form className="chat__send" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea rows={1} value={draft} placeholder={`Message ${conversation?.title || ""}`.trim()} aria-label="Message" maxLength={8000}
        onChange={(event) => { setDraft(event.target.value); event.target.style.height = "auto"; event.target.style.height = `${event.target.scrollHeight}px`; }}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }} />
      {error ? <span className="chat__error" role="alert">{error}</span> : null}
      <ClusterButton type="submit" variant="primary" size="compact" disabled={!draft.trim()} aria-label="Send"><ClusterIcon name="forward" /></ClusterButton>
    </form>
  </section>;
}

/** Pick one person for a direct conversation, or several for a group. */
function NewConversation({ onStarted }: { onStarted: (id: string) => void }) {
  const [people, setPeople] = useState<Array<Person & { username: string }>>([]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<{ people: Array<Person & { username: string }> }>("/api/chat/people").then((value) => setPeople(value.people || [])).catch(() => setPeople([]));
  }, []);
  const needle = query.trim().toLowerCase();
  const matches = people.filter((person) => !picked.some((entry) => entry.id === person.id) && (!needle || person.name.toLowerCase().includes(needle) || person.username.toLowerCase().includes(needle))).slice(0, 50);
  async function start() {
    if (!picked.length) return;
    setBusy(true); setError("");
    try { const result = await api<{ id: string }>("/api/chat/conversations", { method: "POST", body: JSON.stringify({ userIds: picked.map((person) => person.id) }) }); onStarted(result.id); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "That conversation couldn't be started."); }
    finally { setBusy(false); }
  }
  return <section className="chat__room">
    <header className="chat__head"><div><h2>New message</h2></div><ClusterButton variant="primary" size="compact" busy={busy} disabled={!picked.length} onClick={() => void start()}>{picked.length > 1 ? "Start group" : "Start"}</ClusterButton></header>
    <div className="chat__new">
      <input autoFocus value={query} placeholder="Name or username" aria-label="Find people" onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && matches[0]) { event.preventDefault(); setPicked([...picked, matches[0]]); setQuery(""); } }} />
      <div className="chat__picked">{picked.map((person) => <button key={person.id} type="button" onClick={() => setPicked(picked.filter((entry) => entry.id !== person.id))}>{person.name}<ClusterIcon name="close" /></button>)}{error ? <span className="chat__error" role="alert">{error}</span> : null}</div>
      <ul className="chat__people">{matches.map((person) => <li key={person.id}><button type="button" onClick={() => { setPicked([...picked, person]); setQuery(""); }}><Avatar person={person} /><span>{person.name} <small>@{person.username}</small></span></button></li>)}</ul>
    </div>
  </section>;
}

function AnnouncementComposer({ onPosted, catalog }: { onPosted: () => Promise<void>; catalog: AudienceCatalog | null }) {
  const [audience, setAudience] = useState<StudioAudience>({ mode: "all", targets: [] });
  const [banner, setBanner] = useState(false);
  const [bannerUntil, setBannerUntil] = useState("");
  const [where, setWhere] = useState<Array<"studio" | "player" | "client">>(["studio"]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<"normal" | "high" | "urgent">("normal");
  const [ack, setAck] = useState(false);
  const [discord, setDiscord] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = title.trim() && body.trim() && !busy;

  async function post() {
    if (!ready) return;
    setBusy(true); setError("");
    try {
      const created = await api<{ id: string }>("/api/studio-systems/announcements", { method: "POST", body: JSON.stringify({
        createIntentId: crypto.randomUUID(), title: title.trim(), body: body.trim(), priority,
        requiresAcknowledgement: ack, discordDeliveryRequested: discord, audience,
        channels: where,
        homeBanner: banner, bannerEndsAt: banner && bannerUntil ? new Date(bannerUntil).toISOString() : null,
      }) });
      await api(`/api/studio-systems/announcements/${created.id}/publish`, { method: "POST", body: "{}" });
      setTitle(""); setBody(""); setPriority("normal"); setAck(false); setDiscord(false); setAudience({ mode: "all", targets: [] }); setBanner(false); setBannerUntil(""); setWhere(["studio"]);
      await onPosted();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The announcement wasn't posted."); }
    finally { setBusy(false); }
  }

  return <form className="chat__composer" onSubmit={(event) => { event.preventDefault(); void post(); }}>
    {where.includes("studio") ? <AudienceField value={audience} onChange={setAudience} catalog={catalog} /> : <p className="chat__to"><span className="chat__to-label">To</span><span className="chat__chip chat__chip--all">{where.map((value) => value === "player" ? "Player portal" : "Clients").join(" and ")}</span></p>}
    <input className="chat__composer-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" maxLength={200} aria-label="Announcement title" />
    <textarea className="chat__composer-body" value={body} onChange={(event) => setBody(event.target.value)} placeholder="Write an announcement…" rows={3} aria-label="Announcement message"
      onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void post(); } }} />
    <div className="chat__composer-bar">
      <div className="chat__seg" role="radiogroup" aria-label="Priority">
        {(["normal", "high", "urgent"] as const).map((value) => <button key={value} type="button" role="radio" aria-checked={priority === value} data-priority={value} onClick={() => setPriority(value)}>{value === "normal" ? "Normal" : PRIORITY_LABEL[value]}</button>)}
      </div>
      <label className="chat__opt"><input type="checkbox" checked={ack} onChange={(event) => setAck(event.target.checked)} /> Require acknowledgement</label>
      <div className="chat__seg" role="group" aria-label="Post to">
        {([["studio", "Studio"], ["client", "Clients"], ["player", "Players"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={where.includes(value)} aria-checked={where.includes(value)} onClick={() => setWhere((current) => current.includes(value) ? (current.length > 1 ? current.filter((entry) => entry !== value) : current) : [...current, value])}>{label}</button>)}
      </div>
      <label className="chat__opt" title="Show this as a banner on Home"><input type="checkbox" checked={banner} onChange={(event) => setBanner(event.target.checked)} /> Home banner</label>
      {banner ? <label className="chat__opt">until <input className="chat__until" type="datetime-local" value={bannerUntil} onChange={(event) => setBannerUntil(event.target.value)} aria-label="Banner ends" /></label> : null}
      <label className="chat__opt"><input type="checkbox" checked={discord} onChange={(event) => setDiscord(event.target.checked)} /> Discord</label>
      {error ? <span className="chat__error" role="alert">{error}</span> : null}
      <ClusterButton type="submit" variant="primary" size="compact" busy={busy} disabled={!ready} title="Post · Ctrl/Cmd+Enter"><ClusterIcon name="forward" /> Post</ClusterButton>
    </div>
  </form>;
}
