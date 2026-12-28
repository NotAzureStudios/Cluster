import type { NotificationAction, NotificationItem } from "@cluster/shared";
import { api } from "../../core/api";
import type { ClusterIconName } from "../../components/ClusterIcon";
import { CLUSTER_NOTIFICATION_READ_STATE_EVENT } from "./notification-events";

/** A folded row stands for every notification under it. */
export const notificationIds = (item: NotificationItem) => [item.id, ...(item.stack || []).map((entry) => entry.id)];
export const notificationWaiting = (item: NotificationItem) => Boolean(item.requiresAction && !item.acknowledgedAt);

const post = (path: string, body: unknown) => api(`/api/notifications/${path}`, { method: "POST", body: JSON.stringify(body) })
  .then(() => { window.dispatchEvent(new Event(CLUSTER_NOTIFICATION_READ_STATE_EVENT)); });

export const markNotificationsRead = (ids: string[], read = true) => post("read", { ids, read });
export const finishNotifications = (ids: string[]) => post("acknowledge", { ids, acknowledged: true });
export const dismissNotifications = (ids: string[]) => post("dismiss", { ids });
export const restoreNotifications = (ids: string[]) => post("restore", { ids });
export const snoozeNotifications = (ids: string[], until: Date | null) => post("snooze", { ids, until: until ? until.toISOString() : null });

const DONE: Record<string, string> = { reply: "Reply sent", approve: "Approved", changes: "Changes requested", decline: "Declined", going: "You're going", maybe: "Marked maybe", unfollow: "You won't hear about this one", quieter: "Only important updates from here" };
export const notificationActionDone = (action: NotificationAction) => DONE[action.id] || "Done";
/** "Can't go" answers an invitation, not a request. */
export const notificationActionIcon: Record<string, ClusterIconName> = { reply: "comment", approve: "check", going: "check", unfollow: "mute", quieter: "bell" };

/** Sends the action as this person, then settles the notification it was on. */
export async function runNotificationAction(item: NotificationItem, action: NotificationAction, text?: string) {
  const body = { ...action.body, ...(action.input ? { [action.input.field]: text } : {}) };
  await api(action.path, { method: action.method, ...(Object.keys(body).length ? { body: JSON.stringify(body) } : {}) });
  if (action.finishes) await (notificationWaiting(item) ? finishNotifications([item.id]) : markNotificationsRead(notificationIds(item)));
}

/** When a snoozed notification can come back. Only times still ahead, soonest first. */
export function snoozeTimes(now = new Date()): Array<{ id: string; label: string; at: Date }> {
  const at = (days: number, hour: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour);
  const untilMonday = ((8 - now.getDay()) % 7) || 7;
  return [
    { id: "hour", label: "In an hour", at: new Date(now.getTime() + 3_600_000) },
    ...(now.getHours() < 16 ? [{ id: "evening", label: "This evening", at: at(0, 18) }] : []),
    { id: "tomorrow", label: "Tomorrow morning", at: at(1, 9) },
    ...(untilMonday > 1 ? [{ id: "week", label: "Monday morning", at: at(untilMonday, 9) }] : []),
  ];
}

export function notificationIcon(item: Pick<NotificationItem, "signal" | "entityType" | "tool" | "group">): ClusterIconName {
  if (item.entityType === "chat_conversation" || item.signal === "comment" || item.signal === "mention") return "comment";
  if (item.signal === "approval" || item.signal === "review") return "check";
  if (item.entityType === "announcement") return "bell";
  if (item.entityType === "calendar_event") return "calendar";
  if (String(item.tool) === "youtube" || item.tool === "review") return "video";
  const byTool: Record<string, ClusterIconName> = { tickets: "ticket", boards: "board", whiteboards: "whiteboard", builds: "packet", qa: "check", scheduler: "calendar", calendar: "calendar", timeline: "timeline", library: "file", people: "user", automation: "sync", packets: "book" };
  if (item.signal === "due") return "clock";
  return byTool[String(item.tool)] || (item.group === "system" ? "settings" : "bell");
}

export function notificationTone(item: Pick<NotificationItem, "priority">): "danger" | "warning" | undefined {
  return item.priority === "critical" ? "danger" : item.priority === "high" ? "warning" : undefined;
}
