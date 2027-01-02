import {
  notificationGroupDelivery,
  notificationQuietHoursForZone,
  type NotificationCategory,
  type NotificationGroup,
  type NotificationPriority,
  type NotificationProjectMode,
  type NotificationSignal,
} from "@cluster/shared";
import { parseObject } from "./notification-classify.js";

export function notificationQuietHoursActive(user: any, now = new Date()) {
  return notificationQuietHoursForZone(parseObject(user?.preferences), user?.workingPattern?.timezone || "UTC", now);
}

export function notificationsPausedUntil(preferences: Record<string, any>, now = new Date()): string | null {
  const until = new Date(String(preferences.notificationsPausedUntil || ""));
  return Number.isFinite(until.getTime()) && until > now ? until.toISOString() : null;
}

/** Whether one person keeps this, sees it pop up, and gets it on their phone. Every
 *  notification goes through here once; nothing downstream decides again. */
export function evaluateNotificationPolicy(user: any, input: {
  group: NotificationGroup;
  category: NotificationCategory | string;
  priority: NotificationPriority | string;
  projectId?: string | null;
  signal: NotificationSignal | string;
  requiresAction?: boolean;
}, now = new Date()) {
  const preferences = parseObject(user?.preferences);
  const delivery = notificationGroupDelivery(preferences, input.group);
  // A serious security or server problem always reaches the people it concerns.
  const mandatory = input.category === "system" && ["security", "failure"].includes(String(input.signal)) && input.priority === "critical";
  const projectModes = parseObject(preferences.notificationProjectModes);
  const projectMode: NotificationProjectMode = input.projectId && ["important", "off"].includes(projectModes[input.projectId]) ? projectModes[input.projectId] : "all";
  const important = ["high", "critical"].includes(String(input.priority)) || Boolean(input.requiresAction);
  const addressed = input.group === "needs" || input.group === "messages" || input.group === "system";
  // Someone asked for their report at this time, so it arrives whatever the group does and through quiet hours.
  const asked = input.signal === "report";
  const show = mandatory || asked || (delivery.show && (addressed || projectMode === "all" || (projectMode === "important" && important)));
  const quietHours = notificationQuietHoursActive(user, now);
  const quietBehavior = ["silent", "normal"].includes(String(preferences.notificationQuietHoursBehavior)) ? String(preferences.notificationQuietHoursBehavior) : "critical-only";
  const held = Boolean(notificationsPausedUntil(preferences, now)) || (quietHours && (quietBehavior === "silent" || (quietBehavior === "critical-only" && input.priority !== "critical")));
  return {
    show,
    popup: mandatory || (asked && !notificationsPausedUntil(preferences, now)) || (show && delivery.popup && !held),
    phone: mandatory || (asked && !notificationsPausedUntil(preferences, now)) || (show && delivery.phone && !held),
    held,
    projectMode,
    quietHours,
  };
}
