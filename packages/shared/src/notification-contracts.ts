export const CLUSTER_NOTIFICATION_CATEGORIES = ["activity", "mentions", "approvals", "delivery", "qa", "schedule", "work", "system"] as const;
export const CLUSTER_NOTIFICATION_PRIORITIES = ["normal", "medium", "high", "critical"] as const;
export const CLUSTER_NOTIFICATION_TOOLS = ["project", "boards", "whiteboards", "review", "builds", "qa", "tickets", "scheduler", "calendar", "timeline", "library", "people", "automation", "system"] as const;
export const CLUSTER_NOTIFICATION_SIGNALS = ["activity", "mention", "assignment", "comment", "review", "version", "approval", "due", "failure", "blocked", "release", "security", "announcement", "digest"] as const;

export type NotificationCategory = (typeof CLUSTER_NOTIFICATION_CATEGORIES)[number];
export type NotificationPriority = (typeof CLUSTER_NOTIFICATION_PRIORITIES)[number];
export type NotificationTool = (typeof CLUSTER_NOTIFICATION_TOOLS)[number];
export type NotificationSignal = (typeof CLUSTER_NOTIFICATION_SIGNALS)[number];
export type NotificationProjectMode = "all" | "important" | "off";
export type NotificationDeliveryMode = "toast" | "native" | "both" | "silent" | "off";
export type NotificationQuietHoursBehavior = "silent" | "critical-only" | "normal";

