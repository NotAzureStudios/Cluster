import {
  notificationQuietHoursForZone,
  type NotificationCategory,
  type NotificationDeliveryMode,
  type NotificationPriority,
  type NotificationProjectMode,
  type NotificationSignal,
  type NotificationTool,
} from "@cluster/shared";

const priorityRank: Record<NotificationPriority, number> = { normal: 0, medium: 1, high: 2, critical: 3 };

function parseObject(value: unknown): Record<string, any> {
  if (!value) return {};
  if (typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function enumValue<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  const text = String(value || "").trim() as T;
  return values.includes(text) ? text : fallback;
}

function preferenceRecord(preferences: Record<string, any>, key: string) {
  return parseObject(preferences[key]);
}

export function notificationQuietHoursActive(user: any, now = new Date()) {
  const preferences = parseObject(user?.preferences);
  return notificationQuietHoursForZone(preferences, user?.workingPattern?.timezone || "UTC", now);
}

export function notificationDeliveryMode(user: any, category: NotificationCategory): NotificationDeliveryMode {
  const preferences = parseObject(user?.preferences);
  const delivery = preferenceRecord(preferences, "notificationCategoryDelivery");
  const explicit = String(delivery[category] || "");
  if (["toast", "native", "both", "silent", "off"].includes(explicit)) return explicit as NotificationDeliveryMode;
  return "toast";
}

export function evaluateNotificationPolicy(user: any, input: {
  category: NotificationCategory;
  priority: NotificationPriority;
  projectId?: string | null;
  tool: NotificationTool;
  signal: NotificationSignal;
  requiresAction: boolean;
}, now = new Date()) {
  // Each choice has one setting: the category grid decides delivery, and the
  // project's own bell decides that project's level. Retired controls
  // (minimum priority, tool levels, escalation mode) are no longer read.
  const preferences = parseObject(user?.preferences);
  const priority = input.priority;
  // Studio security incidents are mandatory inbox evidence, even when the
  // recipient has muted routine System notifications or is in quiet hours.
  // Only genuinely critical security signals get this override.
  const mandatorySecurity = input.category === "system" && input.signal === "security" && priority === "critical";
  const configuredDeliveryMode = notificationDeliveryMode(user, input.category);
  const deliveryMode = mandatorySecurity && (configuredDeliveryMode === "off" || configuredDeliveryMode === "silent")
    ? "toast" : configuredDeliveryMode;
  const bypassScopeMute = input.category === "mentions" || input.category === "system" || input.signal === "security";

  const projectModes = preferenceRecord(preferences, "notificationProjectModes");
  const projectMode = input.projectId ? enumValue(["all", "important", "off"] as const, projectModes[input.projectId], "all") : "all";
  const importantEnough = priorityRank[priority] >= 2;

  let store = deliveryMode !== "off";
  const reasons: string[] = [];
  if (!store) reasons.push("category-off");
  if (!bypassScopeMute && projectMode === "off") { store = false; reasons.push("project-off"); }
  if (!bypassScopeMute && projectMode === "important" && !importantEnough) { store = false; reasons.push("project-important-only"); }

  const quietHours = notificationQuietHoursActive(user, now);
  const quietBehavior = enumValue(["silent", "critical-only", "normal"] as const, preferences.notificationQuietHoursBehavior, "critical-only");
  let interruptive = store && deliveryMode !== "silent" && deliveryMode !== "off";
  if (quietHours && quietBehavior === "silent") interruptive = false;
  if (quietHours && quietBehavior === "critical-only" && priority !== "critical") interruptive = false;
  if (mandatorySecurity) interruptive = true;

  return {
    store,
    interruptive,
    priority,
    deliveryMode,
    projectMode: projectMode as NotificationProjectMode,
    quietHours,
    quietBehavior,
    reasons,
  };
}
