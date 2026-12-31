import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { api, API_URL } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { detectData, type Detected } from "../../core/data-detectors";
import { showToast } from "../../core/toasts";
import { ClusterIcon } from "../../components/ClusterIcon";
import { EmojiPicker } from "../../components/EmojiPicker";
import { LibraryIcon } from "../../components/LibraryIcon";
import { PersonPicture } from "../../components/PersonAvatar";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { openClusterMenu, showClusterMenu } from "../../components/cluster-menu-service";
import { promptCluster } from "../../components/cluster-dialog-service";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { clusterResourceNavigation } from "../workflow/resource-navigation";
import { openTicket, openTicketNumber } from "../tickets/ticket-navigation";
import { clock, fileIcon, iconFor, objectKey, type ChatObject, type Message, type Person } from "./chat-types";

export const QUICK = ["👍", "❤️", "😂", "😮", "😢", "🎉"];
export const openObject = (item: Pick<ChatObject, "kind" | "id" | "projectId">) => {
  if (item.kind === "ticket") return openTicket(item.id);
  if (item.kind === "video") return openClusterWorkNavigation(clusterResourceNavigation({ kind: "review_asset", id: item.id, projectId: item.projectId } as never));
  if (item.kind === "event") return openClusterWorkNavigation(clusterResourceNavigation({ kind: "calendar", id: item.id, projectId: item.projectId } as never));
  return openClusterWorkNavigation(clusterResourceNavigation({ kind: item.kind, id: item.id, projectId: item.projectId } as never));
};

export function Avatar({ person }: { person: Person | null }) {
  if (person?.system) return <span className="chat__avatar chat__avatar--cluster"><ClusterIcon name="activity" /></span>;
  return <span className="chat__avatar"><PersonPicture userId={person?.external || person?.via ? undefined : person?.id} name={person?.name || "?"} imageUrl={person?.avatarUrl} /></span>;
}

/** An address outside the studio says where it goes before it opens. */
function OutsideLink({ url, text, check }: { url: string; text: string; check: boolean }) {
  const [asking, setAsking] = useState(false), host = (() => { try { return new URL(url).hostname; } catch { return url; } })();
  if (!check) return <a href={url} target="_blank" rel="noopener noreferrer">{text}</a>;
  return <span className="chat__detect-anchor"><button type="button" className="chat__detect" aria-expanded={asking} onClick={() => setAsking(!asking)}>{text}</button>
    {asking ? <span className="chat__detect-menu chat__link-check" role="dialog" aria-label="Check this link"><b>{host}</b><small>{url.slice(0, 200)}</small><a href={url} target="_blank" rel="noopener noreferrer" onClick={() => setAsking(false)}><ClusterIcon name="arrow" />Open</a></span> : null}</span>;
}

/** A message's text: @mentions, links, and dates, emails and phone numbers you can act on. */
export function Body({ text, checkLinks = false }: { text: string; checkLinks?: boolean }) {
  const parts: ReactNode[] = [];
  const spans = [
    ...[...text.matchAll(/@[\w.-]{2,64}/g)].map((match) => ({ start: match.index || 0, end: (match.index || 0) + match[0].length, node: <span key={`m${match.index}`} className="chat__mention">{match[0]}</span> })),
    ...[...text.matchAll(/(?<![\w&/#])#(\d{4,9})\b/g)].map((match) => ({ start: match.index || 0, end: (match.index || 0) + match[0].length, node: <button key={`t${match.index}`} type="button" className="chat__detect" onClick={() => void openTicketNumber(Number(match[1]))}>{match[0]}</button> })),
    ...detectData(text).map((item) => ({ start: item.start, end: item.end, node: item.kind === "url" ? <OutsideLink key={`d${item.start}`} url={item.url} text={item.text} check={checkLinks} /> : <Detail key={`d${item.start}`} item={item} message={text} /> })),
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
/** A file someone attached. */
export function Files({ message }: { message: Message }) {
  const media = message.attachments.filter((file) => file.type !== "application/pdf"), papers = message.attachments.filter((file) => file.type === "application/pdf");
  return <>
    {media.length ? <div className="chat__media">{media.map((file) => file.type.startsWith("video/") ? <video key={file.id} src={`${API_URL}${file.url}`} controls preload="metadata" /> : <a key={file.id} href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><img src={`${API_URL}${file.url}`} alt={file.name} loading="lazy" /></a>)}</div> : null}
    {papers.length || message.files.length ? <div className="chat__papers">{papers.map((file) => <a key={file.id} href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><ClusterIcon name={fileIcon(file.type)} />{file.name}</a>)}
      {message.files.map((file) => <span key={file.id} data-state={file.state} title={file.note || undefined}><ClusterIcon name={file.state === "blocked" ? "warning" : "sync"} />{file.name}<small>{file.state === "blocked" ? file.note || "Refused" : file.state === "checking" ? "Checking" : "Uploading"}</small></span>)}</div> : null}
  </>;
}

/** Something from Cluster in a message, with how it stands now and what can be done about it here. */
function ObjectCard({ item, me, onContact }: { item: ChatObject; me: string; onContact: (id: string) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<unknown>) => { setBusy(true); try { await work(); } catch (reason) { showToast({ tone: "danger", title: reason instanceof Error ? reason.message : "That didn't work." }); } finally { setBusy(false); } };
  const move = (event: React.MouseEvent) => { const spot = { x: event.clientX, y: event.clientY }, target = event.currentTarget as HTMLElement; void run(async () => {
    const value = await api<{ listId: string; revision: number; lists: Array<{ id: string; title: string; isDone: boolean }> }>(`/api/chat/cards/${item.id}/lists`);
    showClusterMenu(spot, target, "Move to", value.lists.map((list) => ({ id: list.id, label: list.title, checked: list.id === value.listId, onSelect: () => run(() => api(`/api/cards/${item.id}/move`, { method: "POST", body: JSON.stringify({ listId: list.id, expectedRevision: value.revision }) })) } as ClusterActionMenuItem)));
  }); };
  const decide = (decision: "approved" | "changes") => run(async () => {
    const reason = decision === "changes" ? await promptCluster({ title: "What should change?", message: "", label: "Changes" }) : "";
    if (reason === null) return;
    await api(`/api/review-assets/${item.id}/decision`, { method: "POST", body: JSON.stringify({ decision, reason, expectedVersionNumber: item.live?.version, expectedUpdatedAt: item.live?.updatedAt }) });
  });
  const live = item.live, waiting = item.kind === "video" && live?.state === "Waiting for review" && live.reviewerId === me;
  const detail = item.kind === "event" && item.detail ? new Date(item.detail).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : item.detail;
  return <div className="chat__object" data-kind={item.kind} data-busy={busy || undefined}>
    <button type="button" onClick={() => item.kind === "contact" ? onContact(item.id) : openObject(item)}>{item.kind === "user" && item.avatarUrl ? <img src={`${API_URL}${item.avatarUrl}`} alt="" /> : <ClusterIcon name={iconFor(item)} />}<span><strong>{item.title}</strong><small>{detail}</small></span></button>
    {live ? item.kind === "card" ? <button type="button" className="chat__live" data-tone={live.tone} disabled={busy} title="Move it" onClick={move}>{live.state}<ClusterIcon name="chevron-down" /></button> : waiting ? null : <span className="chat__live" data-tone={live.tone}>{live.state}</span> : null}
    {waiting ? <span className="chat__object-actions"><button type="button" disabled={busy} onClick={() => void decide("changes")}>Changes</button><button type="button" data-primary disabled={busy} onClick={() => void decide("approved")}>Approve</button></span> : null}
    {item.kind === "build" && live?.url && /^https?:/.test(live.url) ? <a className="chat__live" data-tone="info" href={live.url} target="_blank" rel="noreferrer"><ClusterIcon name="download" />Get it</a> : null}
  </div>;
}

function PollView({ message }: { message: Message }) {
  const poll = message.poll!, most = Math.max(1, ...poll.options.map((option) => option.count));
  return <div className="chat__poll">{poll.options.map((option, index) => <button key={index} type="button" aria-pressed={option.mine} disabled={poll.closed} title={option.names.join(", ")} onClick={() => void api(`/api/chat/messages/${message.id}/vote`, { method: "POST", body: JSON.stringify({ option: index }) }).catch(() => undefined)}><i style={{ width: `${option.count / most * 100}%` }} /><span>{option.mine ? <ClusterIcon name="check" /> : null}{option.label}</span><b>{option.count}</b></button>)}
    <small>{poll.voters} {poll.voters === 1 ? "vote" : "votes"}{poll.multiple ? " · more than one" : ""}{poll.closed ? " · closed" : ""}</small></div>;
}

export type MessageHandlers = {
  react: (message: Message, emoji: string) => void; reply?: (message: Message) => void; thread?: (message: Message) => void; edit: (message: Message) => void; remove: (message: Message) => void; jump: (id: string) => void; contact: (id: string) => void; menu: (message: Message) => ClusterActionMenuItem[];
};
export const MessageView = memo(function MessageView({ message, me, first, basic, on }: { message: Message; me: string; first: boolean; basic: boolean; on: MessageHandlers }) {
  const [picking, setPicking] = useState(false), [anyEmoji, setAnyEmoji] = useState(false), more = useRef<HTMLButtonElement | null>(null);
  const mine = message.author.id === me, settled = !message.pending && !message.deleted, react = (emoji: string) => { setPicking(false); setAnyEmoji(false); on.react(message, emoji); };
  const objects = message.objects.length ? <div className="chat__objects">{message.objects.map((item) => <ObjectCard key={objectKey(item)} item={item} me={me} onContact={on.contact} />)}</div> : null;
  if (message.kind === "event") return <div id={`chat-msg-${message.id}`} className="chat__event" data-plain={objects ? undefined : ""}><p>{message.body}<time>{clock(message.createdAt)}</time></p>{objects}</div>;
  return <article id={`chat-msg-${message.id}`} className="chat__bubble" data-kind={message.kind} data-important={message.priority === "high" && !message.deleted ? "" : undefined} data-first={first ? "" : undefined} data-pending={message.pending ? "" : undefined} data-mine={mine ? "" : undefined}
    onContextMenu={(event) => { if (settled && !(event.target as HTMLElement).closest("a, img, video") && !String(window.getSelection() || "")) openClusterMenu(event, "Message", on.menu(message)); }}>
    <Avatar person={message.author} />
    <div className="chat__bubble-main">
      {first ? <header>{mine ? null : <strong>{message.author.name}</strong>}{message.author.via ? <em>{message.author.via}</em> : null}<time dateTime={message.createdAt} title={new Date(message.createdAt).toLocaleString()}>{clock(message.createdAt)}</time></header> : null}
      {message.priority === "high" && !message.deleted ? <span className="chat__important"><ClusterIcon name="warning" />Important</span> : null}
      {message.kind === "note" ? <span className="chat__inside"><ClusterIcon name="lock" />Only the studio</span> : null}
      {message.pinned || message.decided ? <span className="chat__marks">{message.decided ? <i><ClusterIcon name="check" />Decision</i> : null}{message.pinned ? <i><ClusterIcon name="pin" />Pinned</i> : null}</span> : null}
      {message.replyTo ? <button type="button" className="chat__quote" onClick={() => on.jump(message.replyTo!.id)}><ClusterIcon name="undo" /><strong>{message.replyTo.author}</strong><span>{message.replyTo.deleted ? "Deleted message" : message.replyTo.body || "Attachment"}</span></button> : null}
      {message.deleted ? <div className="chat__md chat__deleted">Message deleted</div> : message.body ? <Body text={message.body} checkLinks={Boolean(message.author.external || message.author.via)} /> : null}
      {message.poll ? <PollView message={message} /> : null}
      <Files message={message} />
      {objects}
      {message.waiting ? <small className="chat__note"><ClusterIcon name="clock" /> Sends when you're back online</small> : null}
      {message.pending && message.pendingAttachments ? <small className="chat__note">Uploading {message.pendingAttachments} file{message.pendingAttachments === 1 ? "" : "s"}…</small> : null}
      {message.editedAt && !message.deleted ? <small className="chat__note">Edited</small> : null}
      {message.reactions.length ? <div className="chat__reactions">{message.reactions.map((reaction) => <button key={reaction.emoji} type="button" aria-pressed={reaction.mine} title={reaction.names.join(", ")} onClick={() => react(reaction.emoji)}>{reaction.emoji}<span>{reaction.count}</span></button>)}</div> : null}
      {message.thread && on.thread ? <button type="button" className="chat__thread" onClick={() => on.thread!(message)}>{message.thread.people.slice(0, 3).map((person) => <Avatar key={person.id} person={person} />)}<b>{message.thread.count} {message.thread.count === 1 ? "reply" : "replies"}</b></button>
        : message.kind === "checkin" && on.thread ? <button type="button" className="chat__thread" onClick={() => on.thread!(message)}><ClusterIcon name="comment" /><b>Answer</b></button> : null}
      {picking ? <div className="chat__quick" role="menu">{QUICK.map((emoji) => <button key={emoji} type="button" role="menuitem" onClick={() => react(emoji)}>{emoji}</button>)}<button ref={more} type="button" role="menuitem" aria-label="Any emoji" title="Any emoji" onClick={() => setAnyEmoji(true)}><ClusterIcon name="plus" /></button></div> : null}
      {anyEmoji ? <EmojiPicker open anchorRef={more} onClose={() => { setAnyEmoji(false); setPicking(false); }} onPick={react} /> : null}
    </div>
    {settled ? <div className="chat__actions">
      {!basic ? <button type="button" aria-label="React" title="React" onClick={() => setPicking(!picking)}><ClusterIcon name="spark" /></button> : null}
      {!basic && on.reply ? <button type="button" aria-label="Reply" title="Reply" onClick={() => on.reply!(message)}><ClusterIcon name="undo" /></button> : null}
      {on.thread ? <button type="button" aria-label="Reply in a thread" title="Thread" onClick={() => on.thread!(message)}><ClusterIcon name="comment" /></button> : null}
      {mine && message.body ? <button type="button" aria-label="Edit" title="Edit" onClick={() => on.edit(message)}><ClusterIcon name="pen" /></button> : null}
      <button type="button" aria-label="More" title="More" onClick={(event) => openClusterMenu(event, "Message", on.menu(message))}><ClusterIcon name="more" /></button>
    </div> : null}
  </article>;
});
