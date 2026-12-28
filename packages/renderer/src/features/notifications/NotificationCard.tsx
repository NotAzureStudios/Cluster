import { Fragment, useState, type FormEvent, type ReactNode } from "react";
import type { NotificationAction, NotificationItem, NotificationLayout } from "@cluster/shared";
import { localizeTimestamps } from "../../core/date-time";
import { formatRelativeTime } from "../../core/format";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterTextarea } from "../../components/ClusterNativeControls";
import { PersonPicture } from "../../components/PersonAvatar";
import { notificationIcon, notificationTone, notificationWaiting, snoozeTimes } from "./notification-client";
import type { NotificationFeedState } from "./use-notification-feed";
import "./notify.css";

/** Names stand out, so a list reads as who and what. */
export function NotificationTitle({ item }: { item: NotificationItem }): ReactNode {
  const names = [item.person?.name || item.actor, item.subject].filter((name): name is string => Boolean(name && item.title.includes(name))).sort((left, right) => item.title.indexOf(left) - item.title.indexOf(right));
  const parts: ReactNode[] = [];
  let rest = item.title;
  for (const name of names) {
    const at = rest.indexOf(name);
    if (at < 0) continue;
    parts.push(rest.slice(0, at), <b>{name}</b>);
    rest = rest.slice(at + name.length);
  }
  return <>{[...parts, rest].map((part, index) => <Fragment key={index}>{part}</Fragment>)}</>;
}

export function NotificationFace({ item }: { item: NotificationItem }) {
  const icon = <ClusterIcon name={notificationIcon(item)} />;
  return item.person
    ? <span className="nt-face" aria-hidden="true"><span><PersonPicture userId={item.person.id} name={item.person.name} imageUrl={item.person.avatarUrl} /></span><i>{icon}</i></span>
    : <span className="nt-face" data-icon="" aria-hidden="true">{icon}</span>;
}

/** Words for an action: a reply, or why something was sent back. Enter sends. */
export function NotificationComposer({ action, onSend, onCancel }: { action: NotificationAction; onSend: (text: string) => Promise<boolean | void>; onCancel: () => void }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const enough = text.trim().length >= (action.input?.min || 1);
  async function send(event?: FormEvent) {
    event?.preventDefault();
    if (!enough || sending) return;
    setSending(true);
    const done = await onSend(text.trim());
    setSending(false);
    if (done !== false) onCancel();
  }
  return <form className="nt-compose" onSubmit={(event) => void send(event)}>
    <ClusterTextarea autoFocus rows={2} value={text} maxLength={2000} placeholder={action.input?.placeholder} aria-label={action.input?.placeholder || action.label} disabled={sending}
      onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
        if (event.key === "Escape") { event.stopPropagation(); onCancel(); }
      }} />
    <ClusterButton size="compact" variant="quiet" onClick={onCancel}>Cancel</ClusterButton>
    <ClusterButton type="submit" size="compact" variant="primary" busy={sending} disabled={!enough} title={!enough && action.input?.min ? `At least ${action.input.min} characters` : undefined}>{action.id === "reply" ? "Send" : action.label}</ClusterButton>
  </form>;
}

const localInput = (at: Date) => new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** One notification, the same in the panel and on the page. */
export function NotificationCard({ item, layout, feed, snoozed = false, onOpen }: { item: NotificationItem; layout: NotificationLayout; feed: NotificationFeedState; snoozed?: boolean; onOpen?: (item: NotificationItem) => void }) {
  const [composing, setComposing] = useState<NotificationAction | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const busy = feed.busy.has(item.id), waiting = notificationWaiting(item);
  const actions = (item.actions || []).filter((action) => !action.menu), extra = (item.actions || []).filter((action) => action.menu);
  const words = item.quote ? null : item.message ? localizeTimestamps(item.message) : null;
  const pick = (action: NotificationAction) => action.input ? setComposing(action) : void feed.run(item, action);
  const snooze: ClusterActionMenuItem[] = [
    ...snoozeTimes().map((time) => ({ id: time.id, label: time.label, onSelect: () => { void feed.snooze([item], time.at); } })),
    { id: "pick", label: "Pick a time…", separatorBefore: true, onSelect: () => setPicking(localInput(new Date(Date.now() + 86_400_000))) },
  ];
  const menu: ClusterActionMenuItem[] = [
    { id: "read", label: item.read ? "Mark unread" : "Mark read", icon: item.read ? "mail" : "check", onSelect: () => { void feed.read([item], !item.read); } },
    ...(waiting ? [{ id: "finish", label: "Mark dealt with", icon: "check" as const, onSelect: () => { void feed.finish(item); } }] : []),
    ...extra.map((action, index) => ({ id: action.id, label: action.label, icon: action.id === "unfollow" ? "mute" as const : "bell" as const, separatorBefore: index === 0, onSelect: () => { void feed.run(item, action); } })),
    { id: "dismiss", label: "Dismiss", icon: "close", separatorBefore: true, onSelect: () => { void feed.dismiss([item]); } },
  ];
  // "Robin uploaded 3 files" lists all three; a busy thread lists what came before.
  const folded = item.stack?.length ? [...(item.subject ? [] : [{ id: item.id, message: String(item.metadata.subject || "") || item.message || null, createdAt: String(item.createdAt) }]), ...item.stack] : [];
  const long = Boolean(words && (words.length > 160 || words.includes("\n")));
  const open = () => onOpen ? onOpen(item) : setExpanded((value) => !value);

  return <article className="nt-card" data-style={layout.style} data-unread={!item.read || undefined} data-tone={notificationTone(item)} data-waiting={waiting || undefined} aria-busy={busy || undefined}>
    <ClusterButton unstyled type="button" className="nt-card__open" onClick={open} aria-label={`Open: ${item.title}`} aria-expanded={onOpen ? undefined : expanded} />
    <NotificationFace item={item} />
    <div className="nt-card__copy">
      <p className="nt-card__title"><NotificationTitle item={item} /></p>
      {layout.quotes && item.quote ? <blockquote>{item.quote}</blockquote> : null}
      {words ? <p className="nt-card__words" data-open={expanded || undefined}>{words}</p> : null}
      <p className="nt-card__meta">
        <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()}>{snoozed && item.snoozedUntil ? `Back ${new Date(item.snoozedUntil).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}` : formatRelativeTime(item.createdAt)}</time>
        {item.projectName ? <span>{item.projectName}</span> : null}
        {item.metadata.reminderOf ? <span><ClusterIcon name="clock" />Reminder</span> : null}
        {folded.length || long ? <ClusterButton unstyled type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>{expanded ? "Less" : folded.length ? item.subject ? `${folded.length} more` : "Show all" : "More"}</ClusterButton> : null}
      </p>
      {expanded && folded.length ? <ul className="nt-card__stack">{folded.map((entry) => <li key={entry.id}><span>{entry.message || item.title}</span><time>{formatRelativeTime(entry.createdAt)}</time></li>)}</ul> : null}
      {composing ? <NotificationComposer action={composing} onSend={(text) => feed.run(item, composing, text)} onCancel={() => setComposing(null)} />
        : picking !== null ? <form className="nt-compose" onSubmit={(event) => { event.preventDefault(); const at = new Date(picking); if (at.getTime() > Date.now()) void feed.snooze([item], at); }}>
          <ClusterInput type="datetime-local" autoFocus value={picking} min={localInput(new Date())} aria-label="Remind me at" onChange={(event) => setPicking(event.target.value)} />
          <ClusterButton size="compact" variant="quiet" onClick={() => setPicking(null)}>Cancel</ClusterButton>
          <ClusterButton type="submit" size="compact" variant="primary" disabled={!(new Date(picking).getTime() > Date.now())}>Remind me</ClusterButton>
        </form>
        : actions.length && !snoozed ? <div className="nt-card__actions">{actions.map((action) => <ClusterButton key={action.id} size="compact" variant={action.tone === "primary" ? "primary" : "secondary"} disabled={busy} onClick={() => pick(action)}>{action.label}</ClusterButton>)}</div> : null}
    </div>
    <div className="nt-card__tools">
      {snoozed ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void feed.wake([item])}>Bring back</ClusterButton> : <ClusterActionMenu iconOnly icon="clock" label="Remind me later" items={snooze} />}
      <ClusterActionMenu iconOnly label="More" items={menu} />
    </div>
  </article>;
}
