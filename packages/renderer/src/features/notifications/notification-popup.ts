import type { NotificationAction, NotificationItem } from "@cluster/shared";
import { playClusterNotificationSound } from "../../core/cluster-sounds";
import { showToast } from "../../core/toasts";
import { markNotificationsRead, notificationActionDone, notificationIcon, notificationIds, notificationTone, runNotificationAction, snoozeNotifications, snoozeTimes } from "./notification-client";

/** A notification popping up, with its buttons on it. The server already decided it may. */
export function notificationPopup(item: NotificationItem, onOpen: () => void) {
  playClusterNotificationSound();
  const actions = (item.actions || []).filter((action) => !action.menu).slice(0, 3);
  const run = async (action: NotificationAction, text?: string) => {
    await runNotificationAction(item, action, text);
    showToast({ tone: "success", title: notificationActionDone(action), message: action.id === "reply" ? undefined : item.subject || undefined, duration: 2_500 });
  };
  showToast({
    id: `notification-${item.id}`,
    tone: notificationTone(item) || "info",
    icon: notificationIcon(item),
    person: item.person || undefined,
    at: item.createdAt,
    label: item.metadata.reminderOf ? "Reminder" : item.projectName || undefined,
    title: item.title,
    message: item.quote || item.message || undefined,
    duration: item.priority === "critical" ? 0 : actions.length ? 10_000 : 6_500,
    onOpen: () => { void markNotificationsRead(notificationIds(item)).catch(() => undefined); onOpen(); },
    actions: actions.map((action) => ({ label: action.label, primary: action.tone === "primary", input: action.input, onSelect: (text?: string) => run(action, text) })),
    later: snoozeTimes().map((time) => ({ label: time.label, onSelect: () => { void snoozeNotifications([item.id], time.at).catch(() => undefined); } })),
  });
}
