import { useEffect } from "react";
import type { NotificationItem } from "@cluster/shared";
import { requestDesktopNotificationPermission, showDesktopNotification } from "../../core/desktop";
import { CLUSTER_LIVE_NOTIFICATION_EVENT } from "./notification-events";
import { runNotificationAction, snoozeNotifications } from "./notification-client";
import { deliverNativeNotificationTokens } from "./native-notification-claims";
import { notificationDesktopRoute, notificationWorkNavigation } from "./notification-navigation";

const MAX_SEEN = 256;
/** Sent by the desktop app when a button on a Windows notification is pressed. */
const ACTION_EVENT = "cluster:desktop-notification-action";

const token = (item: NotificationItem) => `${item.id}:${item.escalationLevel || 0}:${item.createdAt}`;

function seenStore(userId: string) {
  const key = `cluster.desktop.native-notifications:${userId}`;
  return {
    read: () => { try { const value = JSON.parse(window.localStorage.getItem(key) || "[]"); return Array.isArray(value) ? value.filter((id) => typeof id === "string") : []; } catch { return []; } },
    write: (ids: string[]) => { try { window.localStorage.setItem(key, JSON.stringify([...new Set(ids)].slice(-MAX_SEEN))); } catch { /* Showing it matters more than remembering it. */ } },
  };
}

/** What pops up in Cluster also shows as a Windows or browser notification when Cluster isn't in front.
 *  Windows puts the same buttons on it, and a reply can be typed right there. */
export function useDesktopNotificationSync({ enabled, userId, onOpen }: { enabled: boolean; userId: string; onOpen: (item: NotificationItem) => void }) {
  useEffect(() => {
    if (!enabled) return;
    const store = seenStore(userId), recent = new Map<string, NotificationItem>();

    async function show(item: NotificationItem) {
      if (!(await requestDesktopNotificationPermission().catch(() => false))) return false;
      recent.set(item.id, item);
      if (recent.size > 64) recent.delete(recent.keys().next().value!);
      const actions = (item.actions || []).filter((action) => !action.menu).slice(0, 3);
      return showDesktopNotification({
        title: item.title,
        body: item.quote || item.message || item.projectName || undefined,
        route: notificationDesktopRoute(notificationWorkNavigation(item)),
        tag: `${item.id}:${Date.parse(String(item.createdAt)) || 0}`,
        priority: item.priority,
        actions: [
          ...actions.map((action) => ({ id: action.id, label: action.id === "reply" ? "Send" : action.label, ...(action.input ? { placeholder: action.input.placeholder } : {}) })),
          { id: "later", label: "Remind me in an hour" },
        ],
        subject: item.id,
      }, () => onOpen(item)).catch(() => false);
    }
    const live = (event: Event) => {
      const item = (event as CustomEvent<NotificationItem>).detail;
      if (!item?.id || !item.popup || item.read) return;
      const locks = navigator.locks;
      void deliverNativeNotificationTokens({
        tokens: [token(item)], primeIfMissing: false, read: store.read, write: store.write, deliver: () => show(item),
        // Several windows hear about it; one of them shows it.
        exclusive: locks?.request ? async (work) => await locks.request(`cluster-native-notifications:${userId}`, { mode: "exclusive" }, async () => await work()) : undefined,
      }).catch(() => undefined);
    };
    const pressed = (event: Event) => {
      const { subject, action: id, text } = (event as CustomEvent<{ subject?: string; action?: string; text?: string }>).detail || {};
      const item = subject ? recent.get(subject) : undefined;
      if (!item) return;
      const action = item.actions?.find((entry) => entry.id === id), words = String(text || "").trim();
      const work = id === "later" ? snoozeNotifications([item.id], new Date(Date.now() + 3_600_000))
        : !action ? Promise.resolve()
        : action.input && words.length < (action.input.min || 1) ? Promise.reject(new Error(action.input.min && words ? `Say a little more: at least ${action.input.min} characters.` : `${action.input.placeholder.replace(/\?$/, "")} first.`))
        : runNotificationAction(item, action, words);
      void work.catch((reason) => showDesktopNotification({ title: "That didn't go through", body: reason instanceof Error ? reason.message : item.title, route: notificationDesktopRoute(notificationWorkNavigation(item)), priority: "high" }));
    };
    window.addEventListener(CLUSTER_LIVE_NOTIFICATION_EVENT, live);
    window.addEventListener(ACTION_EVENT, pressed);
    return () => {
      window.removeEventListener(CLUSTER_LIVE_NOTIFICATION_EVENT, live);
      window.removeEventListener(ACTION_EVENT, pressed);
    };
  }, [enabled, userId]);
}
