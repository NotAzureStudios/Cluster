import { CLUSTER_NOTIFICATION_GROUPS, CLUSTER_NOTIFICATION_GROUP_LABELS, type NotificationFeedFilter, type NotificationItem, type NotificationLayout } from "@cluster/shared";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { LoadingState } from "../../components/LoadingState";
import { RequestErrorState } from "../../components/RequestState";
import { NotificationCard } from "./NotificationCard";
import { snoozeTimes } from "./notification-client";
import type { NotificationFeedState } from "./use-notification-feed";

export const NOTIFICATION_FILTERS: Array<{ id: NotificationFeedFilter; label: string }> = [
  { id: "all", label: "All" }, { id: "unread", label: "Unread" },
  ...CLUSTER_NOTIFICATION_GROUPS.map((group) => ({ id: group, label: CLUSTER_NOTIFICATION_GROUP_LABELS[group].label })),
  { id: "snoozed", label: "Snoozed" },
];

export function NotificationFilters({ filter, feed, onChange }: { filter: NotificationFeedFilter; feed: NotificationFeedState; onChange: (filter: NotificationFeedFilter) => void }) {
  const summary = feed.feed?.summary;
  const count = (id: NotificationFeedFilter) => id === "all" ? 0 : id === "unread" ? summary?.unread || 0 : id === "snoozed" ? summary?.snoozed || 0 : summary?.groups[id] || 0;
  return <nav className="nt-filters" aria-label="Show">
    {NOTIFICATION_FILTERS.filter((entry) => entry.id !== "snoozed" || filter === "snoozed" || count("snoozed")).map((entry) => <ClusterButton unstyled type="button" key={entry.id} aria-current={filter === entry.id || undefined} onClick={() => onChange(entry.id)}>
      {entry.label}{count(entry.id) ? <b>{count(entry.id) > 99 ? "99+" : count(entry.id)}</b> : null}
    </ClusterButton>)}
  </nav>;
}

/** Layout, pause and settings, one click from the list they change. */
export function NotificationViewMenu({ feed, page = false, onOpenSettings }: { feed: NotificationFeedState; page?: boolean; onOpenSettings: () => void }) {
  const layout = feed.feed?.layout, paused = feed.feed?.pausedUntil;
  if (!layout) return null;
  const choice = <K extends keyof NotificationLayout>(key: K, value: NotificationLayout[K], label: string): ClusterActionMenuItem => ({ id: `${key}-${value}`, label, checked: layout[key] === value, onSelect: () => { void feed.setLayout({ [key]: value }); } });
  return <ClusterActionMenu iconOnly label="View and settings" items={[
    { id: "style", label: "Size", icon: "list", items: [choice("style", "cards", "Cards"), choice("style", "compact", "Compact")] },
    { id: "order", label: "Order", icon: "sync", items: [choice("order", "needs", "Needs you first"), choice("order", "time", "Newest first"), choice("order", "project", "By project")] },
    { id: "quotes", label: "Show what people wrote", icon: "comment", checked: layout.quotes, onSelect: () => { void feed.setLayout({ quotes: !layout.quotes }); } },
    ...(page ? [] : [{ id: "panel", label: "Open as a side panel", icon: "panel-open" as const, checked: layout.panel === "side", onSelect: () => { void feed.setLayout({ panel: layout.panel === "side" ? "popover" : "side" }); } }]),
    paused ? { id: "resume", label: "Resume pop-ups", icon: "bell", separatorBefore: true, onSelect: () => { void feed.pause(null); } }
      : { id: "pause", label: "Pause pop-ups", icon: "mute", separatorBefore: true, items: snoozeTimes().map((time) => ({ id: time.id, label: time.id === "hour" ? "For an hour" : `Until ${time.label.replace(/^This/, "this").replace(/^Tomorrow/, "tomorrow")}`, onSelect: () => { void feed.pause(time.at); } })) },
    { id: "settings", label: "Notification settings", icon: "settings", onSelect: onOpenSettings },
  ]} />;
}

export function NotificationPaused({ feed }: { feed: NotificationFeedState }) {
  const until = feed.feed?.pausedUntil;
  return until ? <p className="nt-paused"><ClusterIcon name="mute" /><span>Pop-ups paused until {new Date(until).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}</span><ClusterButton size="compact" variant="quiet" onClick={() => void feed.pause(null)}>Resume</ClusterButton></p> : null;
}

export function NotificationList({ feed, filter, searching = false, canOpen, onOpen }: { feed: NotificationFeedState; filter: NotificationFeedFilter; searching?: boolean; canOpen: (item: NotificationItem) => boolean; onOpen: (item: NotificationItem) => void }) {
  if (feed.loading) return <LoadingState label="Loading notifications" rows={6} compact />;
  if (!feed.feed) return <RequestErrorState error={feed.error} title="Notifications unavailable" onRetry={() => void feed.load()} compact />;
  const { sections, layout, nextCursor } = feed.feed;
  if (!sections.length) return <div className="nt-empty"><ClusterIcon name={searching ? "search" : "check"} /><strong>{searching ? "Nothing matches" : filter === "needs" ? "Nothing needs you" : "All caught up"}</strong></div>;
  return <div className="nt-list" data-style={layout.style}>
    {sections.map((section) => {
      const unread = section.items.filter((item) => !item.read);
      return <section key={section.key} data-section={section.key === "needs" ? "needs" : undefined} aria-label={section.label}>
        <header><h3>{section.label}</h3>{section.key === "needs" ? <b>{section.items.length}</b> : unread.length ? <ClusterButton unstyled type="button" onClick={() => void feed.read(unread)}>Mark read</ClusterButton> : null}</header>
        {section.items.map((item) => <NotificationCard key={item.id} item={item} layout={layout} feed={feed} snoozed={filter === "snoozed"} onOpen={canOpen(item) ? onOpen : undefined} />)}
      </section>;
    })}
    {nextCursor ? <ClusterButton className="nt-more" variant="quiet" size="compact" busy={feed.loadingMore} onClick={() => void feed.loadMore()}>Show older</ClusterButton> : null}
  </div>;
}
