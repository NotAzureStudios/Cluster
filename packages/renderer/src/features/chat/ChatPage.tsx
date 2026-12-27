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
import { ChatPrivacy, ConversationMark, ConversationRoom, MUTE_FOR, NewConversation, isMuted, type Conversation } from "./ChatConversation";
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
type Room = { kind: "announcements" } | { kind: "conversation"; id: string } | { kind: "new" };

const PRIORITY_LABEL: Record<string, string> = { high: "Important", urgent: "Urgent" };

/** Chat. Channels and conversations on the left, the room on the right.
 *  Announcements are the studio's channel; messages are direct conversations
 *  and named groups. Everything arrives live. In the portals (`external`),
 *  clients and contractors reply in conversations the studio started. */
export function ChatPage({ me = "", messages = true, external = false }: { me?: string; messages?: boolean; external?: boolean }) {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [error, setError] = useState("");
  const [room, setRoom] = useState<Room>(() => { const pending = takePendingChatConversation(); return pending ? { kind: "conversation", id: pending } : { kind: "announcements" }; });
  const [privacy, setPrivacy] = useState(false);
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
  useEffect(() => { void load(); void loadConversations(); }, []);
  // An Inbox mention or reply opens its conversation.
  useEffect(() => {
    const open = () => { const pending = takePendingChatConversation(); if (pending) setRoom({ kind: "conversation", id: pending }); };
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
  const conversationMenu = (entry: Conversation): ClusterActionMenuItem[] => {
    const mute = (hours: number | null | undefined) => api(`/api/chat/conversations/${entry.id}/settings`, { method: "PATCH", body: JSON.stringify({ mutedUntil: hours === undefined ? null : new Date(hours ? Date.now() + hours * 3_600_000 : Date.UTC(9999, 0, 1)).toISOString() }) }).then(() => loadConversations()).then(() => undefined);
    return [
      { id: "open", label: "Open", icon: "comment", onSelect: () => setRoom({ kind: "conversation", id: entry.id }) },
      ...(external ? [] : [{ id: "pop-out", label: "Pop out", icon: "arrow", onSelect: () => { popOutChat(entry.id); } } as ClusterActionMenuItem]),
      isMuted(entry.settings) ? { id: "unmute", label: "Unmute", icon: "volume", onSelect: () => mute(undefined) } : { id: "mute", label: "Mute", icon: "mute", items: MUTE_FOR.map(([label, hours]) => ({ id: label, label, onSelect: () => mute(hours) })) },
    ];
  };
  const open = conversations?.find((entry) => room.kind === "conversation" && entry.id === room.id) || null;

  return <main className="chat" aria-label="Chat">
    <nav className="chat__rail" aria-label="Channels">
      <h1>Chat</h1>
      <h2>Channels</h2>
      <ClusterButton unstyled type="button" className={`chat__channel${room.kind === "announcements" ? " is-active" : ""}`} aria-current={room.kind === "announcements" ? "page" : undefined} onClick={() => setRoom({ kind: "announcements" })}>
        <ClusterIcon name="bell" /><span>Announcements</span>{unread.length ? <b>{unread.length}</b> : null}
      </ClusterButton>
      {messages ? <>
        <div className="chat__rail-head"><h2>Messages</h2>{external ? null : <span>
          <button type="button" title="Read receipts and typing" aria-label="Chat privacy" aria-pressed={privacy} onClick={() => setPrivacy(!privacy)}><ClusterIcon name="settings" /></button>
          <button type="button" title="New message" aria-label="New message" onClick={() => setRoom({ kind: "new" })}><ClusterIcon name="plus" /></button></span>}</div>
        {privacy ? <ChatPrivacy onClose={() => setPrivacy(false)} /> : null}
        <div className="chat__convos">
          {conversations && !conversations.length && external ? <p className="chat__note">Messages from the studio show here.</p> : null}
          {conversations?.map((entry) => <ClusterButton key={entry.id} unstyled type="button" data-unread={entry.unread ? "" : undefined}
            className={`chat__channel${room.kind === "conversation" && room.id === entry.id ? " is-active" : ""}`} onClick={() => setRoom({ kind: "conversation", id: entry.id })} onContextMenu={(event) => openClusterMenu(event, entry.title, conversationMenu(entry))}>
            <ConversationMark conversation={entry} /><span>{entry.title}</span>{entry.priority ? <ClusterIcon name="star-filled" className="chat__vip" /> : null}{isMuted(entry.settings) ? <ClusterIcon name="mute" className="chat__mute-mark" /> : null}{entry.unread ? <b data-muted={isMuted(entry.settings) ? "" : undefined}>{entry.unread}</b> : null}
          </ClusterButton>)}
        </div>
      </> : null}
    </nav>
    {room.kind === "new" ? <NewConversation onStarted={(id) => { void loadConversations(); setRoom({ kind: "conversation", id }); }} />
      : room.kind === "conversation" ? <ConversationRoom key={room.id} id={room.id} conversation={open} me={me} onRead={() => { void loadConversations(); emitLive("chat-read", {}); }} onChanged={() => void loadConversations()}
        actions={<button type="button" className="chat__head-btn" aria-label="Pop out" title="Pop out: keep this chat open while you work" onClick={() => { popOutChat(room.id); setRoom({ kind: "announcements" }); }}><ClusterIcon name="arrow" /></button>} />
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
