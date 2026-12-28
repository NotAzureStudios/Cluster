import { useEffect, useState } from "react";
import type { NotificationFeedFilter, NotificationItem } from "@cluster/shared";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { useResourceChangeRefresh } from "../../core/use-resource-change-refresh";
import { notificationCanOpen, openNotification } from "./open-notification";
import { NotificationFilters, NotificationList, NotificationPaused, NotificationViewMenu } from "./NotificationList";
import { useNotificationFeed } from "./use-notification-feed";
import "./notify.css";

export function NotificationInboxPage({ onOpenUserAdmin, onOpenSettings }: { onOpenUserAdmin: () => void; onOpenSettings: () => void }) {
  const [filter, setFilter] = useState<NotificationFeedFilter>("all");
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => { const timer = window.setTimeout(() => setQuery(typed), 250); return () => window.clearTimeout(timer); }, [typed]);
  const feed = useNotificationFeed({ active: true, filter, query });
  // Losing access to something takes its notifications with it, without a new one arriving to say so.
  useResourceChangeRefresh(() => void feed.load(), {
    kinds: ["project", "user", "team", "department", "job_role", "packet", "policy", "studio_form", "form_submission", "library", "file"],
    debounceMs: 350, visibleOnly: true,
  });
  function open(item: NotificationItem) {
    if (!item.read) void feed.read([item]);
    openNotification(item, { onOpenUserAdmin });
  }
  return <section className="page nt-page">
    <ToolPageHeader title="Notifications" actions={<>
      <ClusterSearchField className="nt-search" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="Search" aria-label="Search notifications" />
      {feed.unread.length ? <ClusterButton variant="secondary" size="compact" onClick={() => void feed.read(feed.unread)}>Mark all read</ClusterButton> : null}
      <NotificationViewMenu page feed={feed} onOpenSettings={onOpenSettings} />
    </>} />
    <NotificationFilters filter={filter} feed={feed} onChange={setFilter} />
    <NotificationPaused feed={feed} />
    <NotificationList feed={feed} filter={filter} searching={Boolean(query.trim())} canOpen={notificationCanOpen} onOpen={open} />
  </section>;
}
