import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import { formatRelativeTime } from "../../core/format";
import { emitLive, useLiveEvent } from "../../core/live-events";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { PresenceAvatar } from "../../components/PresenceAvatar";
import { type StudioAudience } from "@cluster/shared";
import { AnnouncementComposer, AnnouncementReaders, WaitingAnnouncements, loadWaiting, type WaitingAnnouncement } from "./AnnouncementTools";
import { describeAudience, useAudienceCatalog } from "./AudienceField";
import { ChatPrivacy, ConversationMark, ConversationRoom, MUTE_FOR, NewConversation } from "./ChatConversation";
import { SearchPanel } from "./ChatPanel";
import { OwnerLookIn, Reminders } from "./ChatExtras";
import { isMuted, type Conversation } from "./chat-types";
import { openTicket } from "../tickets/ticket-navigation";
import { CHAT_OPEN_EVENT, takePendingChatConversation } from "./chat-navigation";
import { popOutChat } from "./chat-dock";
import { ContactsButton } from "../contacts/ContactsPopup";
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
type Room = { kind: "announcements" } | { kind: "conversation"; id: string } | { kind: "new" } | { kind: "search" } | { kind: "reminders" } | { kind: "lookin" };

const PRIORITY_LABEL: Record<string, string> = { high: "Important", urgent: "Urgent" };

/** Chat. Channels and conversations on the left, the room on the right.
 *  Announcements are the studio's channel; messages are direct conversations
 *  and named groups. Everything arrives live. In the portals (`external`),
 *  clients and contractors reply in conversations the studio started. */
export function ChatPage({ me = "", messages = true, external = false }: { me?: string; messages?: boolean; external?: boolean }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  // On a phone the list and the room take turns: `picked` shows the room.
  const [picked, setPicked] = useState(!messages);
  const [room, show] = useState<Room>(() => { const pending = takePendingChatConversation(); return pending ? { kind: "conversation", id: pending } : { kind: "announcements" }; });
  const setRoom = (next: Room) => { show(next); setPicked(true); };
  const [privacy, setPrivacy] = useState(false), [jump, setJump] = useState<{ id: string } | null>(null), [owner, setOwner] = useState(false);
  const [closed, setClosed] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("cluster.chat.closed") || "[]"); } catch { return []; } });
  const [contacts, setContacts] = useState(false);
  const [conversations, setConversations] = useState<Conversation[] | null>(null);
  const catalog = useAudienceCatalog(Boolean(feed?.manager));
  const scroller = useRef<HTMLDivElement | null>(null);
  const [waiting, setWaiting] = useState<WaitingAnnouncement[]>([]), [showWaiting, setShowWaiting] = useState(false), [editing, setEditing] = useState<WaitingAnnouncement | null>(null), [readers, setReaders] = useState<Announcement | null>(null);
  const refreshWaiting = () => loadWaiting().then(setWaiting).catch(() => setWaiting([]));
  useEffect(() => { if (feed?.manager) void refreshWaiting(); }, [feed]);

  async function load() {
    try { setFeed(await api<Feed>("/api/announcements")); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Announcements are unavailable."); }
  }
  const loadConversations = () => messages ? api<{ conversations: Conversation[] }>("/api/chat/conversations").then((value) => setConversations(value.conversations)).catch(() => setConversations([])) : Promise.resolve();
  useEffect(() => { void load(); void loadConversations(); if (room.kind === "conversation") setPicked(true); }, []);
  // An Inbox mention or reply opens its conversation.
  useEffect(() => {
    const open = () => { const pending = takePendingChatConversation(); if (pending) { setRoom({ kind: "conversation", id: pending }); void loadConversations(); } };
    window.addEventListener(CHAT_OPEN_EVENT, open);
    return () => window.removeEventListener(CHAT_OPEN_EVENT, open);
  }, []);

  // New announcements and messages arrive without a refresh.
  useLiveEvent(["notification", "chat"], (type, payload) => {
    if (type === "notification" && payload?.entityType === "announcement") void load();
    if (type === "chat" && payload?.kind !== "typing") void loadConversations();
  });

  // Oldest first, like a conversation; reading the channel marks it read.
  const announcements = useMemo(() => [...(feed?.announcements || [])].reverse(), [feed]);
  const unread = announcements.filter((item) => item.deliveryId && !item.read);
  useEffect(() => {
    if (room.kind !== "announcements" || !scroller.current?.offsetParent) return;
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
    const ids = unread.map((item) => item.deliveryId!);
    if (ids.length) void api("/api/notifications/read", { method: "POST", body: JSON.stringify({ ids, read: true }) }).then(() => emitLive("chat-read", {})).catch(() => undefined);
  }, [announcements.length, room.kind, picked]);

  async function acknowledge(item: Announcement) {
    if (!item.deliveryId) return;
    await api("/api/notifications/acknowledge", { method: "POST", body: JSON.stringify({ ids: [item.deliveryId], acknowledged: true }) });
    await load();
  }
  async function endBanner(item: Announcement) {
    await api(`/api/announcements/${item.id}/end-banner`, { method: "POST", body: "{}" });
    await load();
  }
  const conversationMenu = (entry: Conversation): ClusterActionMenuItem[] => {
    const mute = (hours: number | null | undefined) => api(`/api/chat/conversations/${entry.id}/settings`, { method: "PATCH", body: JSON.stringify({ mutedUntil: hours === undefined ? null : new Date(hours ? Date.now() + hours * 3_600_000 : Date.UTC(9999, 0, 1)).toISOString() }) }).then(() => loadConversations()).then(() => undefined);
    return [
      { id: "open", label: "Open", icon: "comment", onSelect: () => enter(entry.id) },
      ...(entry.ticket ? [{ id: "ticket", label: `Open ${entry.ticket.code}`, icon: "ticket", onSelect: () => openTicket(entry.ticket!.id) } as ClusterActionMenuItem] : []),
      ...(external ? [] : [{ id: "pop-out", label: "Pop out", icon: "arrow", onSelect: () => { popOutChat(entry.id); } } as ClusterActionMenuItem]),
      ...(!entry.member ? [] : [isMuted(entry.settings) ? { id: "unmute", label: "Unmute", icon: "volume", onSelect: () => mute(undefined) } as ClusterActionMenuItem : { id: "mute", label: "Mute", icon: "mute", items: MUTE_FOR.map(([label, hours]) => ({ id: label, label, onSelect: () => mute(hours) })) } as ClusterActionMenuItem]),
    ];
  };
  const enter = (id: string, messageId?: string) => { setRoom({ kind: "conversation", id }); setJump(messageId ? { id: messageId } : null); };
  const leave = () => { show({ kind: "announcements" }); setPicked(false); };
  const toggleSection = (key: string) => { const next = closed.includes(key) ? closed.filter((entry) => entry !== key) : [...closed, key]; setClosed(next); try { localStorage.setItem("cluster.chat.closed", JSON.stringify(next)); } catch { /* private mode */ } };
  useEffect(() => { if (!external && messages) void api<{ owner?: boolean }>("/api/chat/oversight").then(() => setOwner(true)).catch(() => undefined); }, []);
  // Whoever has a ticket sees it with the rest of theirs; the others wait under Outside, unclaimed first.
  const sections = useMemo(() => {
    const list = conversations || [], outside = list.filter((entry) => entry.kind === "outside" && !entry.ticket?.done), rank = (entry: Conversation) => entry.unread ? 0 : entry.ticket?.assigneeUserId === me ? 1 : entry.ticket?.assigneeUserId ? 3 : 2;
    return [["people", "Messages", list.filter((entry) => entry.kind === "direct" || entry.kind === "group" || entry.visiting)], ["projects", "Projects", list.filter((entry) => entry.space?.kind === "project" && !entry.visiting)], ["teams", "Teams", list.filter((entry) => entry.space && entry.space.kind !== "project" && !entry.visiting)], ["outside", "Outside", [...outside].sort((a, b) => rank(a) - rank(b) || b.lastMessageAt.localeCompare(a.lastMessageAt))]] as Array<[string, string, Conversation[]]>;
  }, [conversations, me]);
  const open = conversations?.find((entry) => room.kind === "conversation" && entry.id === room.id) || null;

  return <main className="chat" aria-label="Chat" data-picked={picked || undefined}>
    <nav className="chat__rail" aria-label="Channels">
      <h1>Chat</h1>
      <ClusterButton unstyled type="button" className={`chat__channel${room.kind === "announcements" ? " is-active" : ""}`} aria-current={room.kind === "announcements" ? "page" : undefined} onClick={() => setRoom({ kind: "announcements" })}>
        <ClusterIcon name="bell" /><span>Announcements</span>{unread.length ? <b>{unread.length}</b> : null}
      </ClusterButton>
      {messages ? <>
        {external ? null : <div className="chat__rail-tools"><button type="button" aria-pressed={room.kind === "search"} onClick={() => setRoom({ kind: "search" })}><ClusterIcon name="search" />Search</button>
          <button type="button" title="New message" aria-label="New message" onClick={() => setRoom({ kind: "new" })}><ClusterIcon name="plus" /></button>
          <button type="button" title="More" aria-label="More" onClick={(event) => openClusterMenu(event, "Chat", [{ id: "reminders", label: "Reminders", icon: "clock", onSelect: () => setRoom({ kind: "reminders" }) }, { id: "privacy", label: "Privacy", icon: "lock", onSelect: () => setPrivacy(!privacy) }, ...(owner ? [{ id: "lookin", label: "Look into a chat", description: "Written down, and its people are told", icon: "info", separatorBefore: true, onSelect: () => setRoom({ kind: "lookin" }) } as ClusterActionMenuItem] : [])])}><ClusterIcon name="more" /></button></div>}
        {privacy ? <ChatPrivacy onClose={() => setPrivacy(false)} /> : null}
        <div className="chat__convos">
          {conversations && !conversations.length && external ? <p className="chat__note">Messages from the studio show here.</p> : null}
          {sections.map(([key, label, list]) => list.length ? <section key={key}>
            {external ? null : <button type="button" className="chat__section" aria-expanded={!closed.includes(key)} onClick={() => toggleSection(key)}>{label}<ClusterIcon name="chevron-down" />{closed.includes(key) && list.some((entry) => entry.unread) ? <b>{list.reduce((sum, entry) => sum + entry.unread, 0)}</b> : null}</button>}
            {closed.includes(key) && !external ? null : list.map((entry) => <ClusterButton key={entry.id} unstyled type="button" data-unread={entry.unread ? "" : undefined}
              className={`chat__channel${room.kind === "conversation" && room.id === entry.id ? " is-active" : ""}`} onClick={() => enter(entry.id)} onContextMenu={(event) => openClusterMenu(event, entry.title, conversationMenu(entry))}>
              <ConversationMark conversation={entry} /><span>{entry.title}{entry.ticket ? <small>{entry.ticket.code} · {entry.ticket.assigneeUserId === me ? "You" : entry.ticket.assignee || "Nobody has it"}</small> : null}</span>{entry.priority ? <ClusterIcon name="star-filled" className="chat__vip" /> : null}{isMuted(entry.settings) ? <ClusterIcon name="mute" className="chat__mute-mark" /> : null}{entry.unread ? <b data-muted={isMuted(entry.settings) ? "" : undefined}>{entry.unread}</b> : null}
            </ClusterButton>)}
          </section> : null)}
        </div>
      </> : null}
    </nav>
    {messages ? <button type="button" className="chat__back" onClick={() => setPicked(false)}><ClusterIcon name="chevron-left" />Chat</button> : null}
    {room.kind === "search" ? <section className="chat__room chat__room--find"><SearchPanel onClose={leave} onOpen={(found) => enter(found.conversationId, found.id)} /></section>
      : room.kind === "reminders" ? <Reminders onOpen={enter} />
      : room.kind === "lookin" ? <OwnerLookIn onOpened={(id) => { void loadConversations(); enter(id); }} />
      : room.kind === "new" ? <NewConversation onStarted={(id) => { void loadConversations(); setRoom({ kind: "conversation", id }); }} />
      : room.kind === "conversation" ? <ConversationRoom key={room.id} id={room.id} conversation={open} me={me} jump={jump} onRead={() => { void loadConversations(); emitLive("chat-read", {}); }} onChanged={() => void loadConversations()}
        actions={<button type="button" className="chat__head-btn" aria-label="Pop out" title="Pop out: keep this chat open while you work" onClick={() => { popOutChat(room.id); leave(); }}><ClusterIcon name="arrow" /></button>} />
      : <section className="chat__room">
        <header className="chat__head"><div><h2>Announcements</h2></div>{external ? null : <ContactsButton open={contacts} onOpenChange={setContacts} />}{feed?.manager ? <div className="chat__seg" role="radiogroup" aria-label="Show">
          <button type="button" role="radio" aria-checked={!showWaiting} onClick={() => { setShowWaiting(false); setEditing(null); }}>Posted</button><button type="button" role="radio" aria-checked={showWaiting} onClick={() => setShowWaiting(true)}>Waiting{waiting.length ? ` ${waiting.length}` : ""}</button></div> : null}</header>
        <div className="chat__stream" ref={scroller}>
          {showWaiting ? <WaitingAnnouncements rows={waiting} catalog={catalog} onEdit={setEditing} onChanged={async (posted) => { setEditing(null); if (posted) setShowWaiting(false); await load(); }} /> : error ? <p className="chat__empty" role="alert">{error}</p> : !feed ? <p className="chat__empty">Loading…</p>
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
                  {item.reach ? <button type="button" className="chat__reach" title="Who has read this" onClick={() => setReaders(item)}>Seen by {item.reach.read}/{item.reach.delivered}{item.requiresAcknowledgement ? ` · ${item.reach.acknowledged} acknowledged` : ""}</button> : null}
                </footer> : null}
              </div>
            </article>)}
        </div>
        {feed?.manager ? <AnnouncementComposer key={editing ? `${editing.id}:${editing.revision}` : "new"} editing={editing} catalog={catalog} onDone={async (posted) => { setEditing(null); setShowWaiting(!posted); await load(); }} /> : null}
        {readers ? <AnnouncementReaders item={readers} onClose={() => setReaders(null)} /> : null}
      </section>}
  </main>;
}
