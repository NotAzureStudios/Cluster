import { useCallback, useEffect, useRef, useState } from "react";
import type { NotificationAction, NotificationFeed, NotificationFeedFilter, NotificationItem, NotificationLayout } from "@cluster/shared";
import { api } from "../../core/api";
import { dismissToasts, showToast } from "../../core/toasts";
import { useVisibleRefresh } from "../../core/visible-refresh";
import { CLUSTER_LIVE_NOTIFICATION_EVENT, CLUSTER_NOTIFICATION_READ_STATE_EVENT } from "./notification-events";
import { dismissNotifications, finishNotifications, markNotificationsRead, notificationActionDone, notificationIds, notificationWaiting, restoreNotifications, runNotificationAction, snoozeNotifications } from "./notification-client";

type Sections = NotificationFeed["sections"];

function append(current: Sections, next: Sections): Sections {
  const merged = current.map((section) => ({ ...section, items: [...section.items] }));
  for (const section of next) {
    const known = merged.find((entry) => entry.key === section.key);
    if (known) known.items.push(...section.items); else merged.push(section);
  }
  return merged;
}

/** The person's notifications, laid out as they like, and everything they can do to them.
 *  Used by the bell's panel and the full page, which only differ in size. */
export function useNotificationFeed({ active, filter, query = "" }: { active: boolean; filter: NotificationFeedFilter; query?: string }) {
  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const sequence = useRef(0);
  const timer = useRef(0);

  const path = useCallback((cursor?: string | null) => {
    const params = new URLSearchParams({ filter, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
    if (query.trim()) params.set("q", query.trim());
    if (cursor) params.set("cursor", cursor);
    return `/api/notifications/feed?${params}`;
  }, [filter, query]);

  const load = useCallback(async () => {
    const ticket = ++sequence.current;
    try {
      const next = await api<NotificationFeed>(path());
      if (ticket === sequence.current) { setFeed(next); setError(null); }
    } catch (reason) { if (ticket === sequence.current) setError(reason); }
  }, [path]);
  const soon = useCallback(() => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => void load(), 250); }, [load]);

  useEffect(() => {
    if (!active) return;
    setFeed((current) => current && { ...current, sections: [] });
    void load();
    dismissToasts("notification-");
    window.addEventListener(CLUSTER_LIVE_NOTIFICATION_EVENT, soon);
    window.addEventListener(CLUSTER_NOTIFICATION_READ_STATE_EVENT, soon);
    return () => {
      sequence.current += 1;
      window.clearTimeout(timer.current);
      window.removeEventListener(CLUSTER_LIVE_NOTIFICATION_EVENT, soon);
      window.removeEventListener(CLUSTER_NOTIFICATION_READ_STATE_EVENT, soon);
    };
  }, [active, load, soon]);
  useVisibleRefresh(() => load(), { enabled: active, intervalMs: 5 * 60_000, requireOnline: true });

  async function loadMore() {
    if (!feed?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    const ticket = sequence.current;
    try {
      const next = await api<NotificationFeed>(path(feed.nextCursor));
      if (ticket === sequence.current) setFeed((current) => current && { ...current, sections: append(current.sections, next.sections), nextCursor: next.nextCursor });
    } catch (reason) { failed(reason); } finally { setLoadingMore(false); }
  }

  const failed = (reason: unknown) => { showToast({ tone: "warning", title: reason instanceof Error ? reason.message : "That didn't work. Try again.", duration: 5_000 }); };
  const change = (update: (item: NotificationItem) => NotificationItem | null) => setFeed((current) => current && { ...current,
    sections: current.sections.map((section) => ({ ...section, items: section.items.flatMap((item) => update(item) || []) })).filter((section) => section.items.length) });

  /** Shows the result at once; puts things back by reloading if the server disagrees. */
  async function act(items: NotificationItem[], update: ((item: NotificationItem) => NotificationItem | null) | null, work: () => Promise<unknown>): Promise<boolean> {
    const ids = new Set(items.map((item) => item.id));
    setBusy((current) => new Set([...current, ...ids]));
    if (update) { sequence.current += 1; change((item) => ids.has(item.id) ? update(item) : item); }
    try { await work(); return true; }
    catch (reason) { failed(reason); void load(); return false; }
    finally { setBusy((current) => new Set([...current].filter((id) => !ids.has(id)))); }
  }
  const all = (items: NotificationItem[]) => items.flatMap(notificationIds);

  return {
    feed, error, loading: !feed && !error, busy, loadingMore, load, loadMore,
    read: (items: NotificationItem[], read = true) => act(items, (item) => ({ ...item, read }), () => markNotificationsRead(all(items), read)),
    finish: (item: NotificationItem) => act([item], null, () => finishNotifications([item.id])),
    dismiss: async (items: NotificationItem[]) => {
      const ids = all(items);
      if (await act(items, () => null, () => dismissNotifications(ids)))
        showToast({ tone: "info", icon: "archive", title: ids.length === 1 ? "Dismissed" : `Dismissed ${ids.length}`, duration: 5_000, action: { label: "Undo", onSelect: () => { void restoreNotifications(ids).catch(failed); } } });
    },
    snooze: async (items: NotificationItem[], until: Date) => {
      const ids = all(items);
      if (await act(items, () => null, () => snoozeNotifications(ids, until)))
        showToast({ tone: "info", icon: "clock", title: `Back ${until.toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`, duration: 5_000, action: { label: "Undo", onSelect: () => { void snoozeNotifications(ids, null).catch(failed); } } });
    },
    wake: (items: NotificationItem[]) => act(items, () => null, () => snoozeNotifications(all(items), null)),
    run: async (item: NotificationItem, action: NotificationAction, text?: string) => {
      const done = await act([item], null, () => runNotificationAction(item, action, text));
      if (done) { showToast({ tone: "success", title: notificationActionDone(action), message: action.id === "reply" ? undefined : item.subject || undefined, duration: 2_500 }); if (!action.finishes) void load(); }
      return done;
    },
    setLayout: async (layout: Partial<NotificationLayout>) => {
      setFeed((current) => current && { ...current, layout: { ...current.layout, ...layout } });
      await api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ preferences: { notificationLayout: layout } }) }).then(() => load(), failed);
    },
    pause: (until: Date | null) => api("/api/me/preferences", { method: "PATCH", body: JSON.stringify({ preferences: { notificationsPausedUntil: until ? until.toISOString() : null } }) }).then(() => load(), failed),
    unread: (feed?.sections || []).flatMap((section) => section.items).filter((item) => !item.read && !notificationWaiting(item)),
  };
}
export type NotificationFeedState = ReturnType<typeof useNotificationFeed>;
