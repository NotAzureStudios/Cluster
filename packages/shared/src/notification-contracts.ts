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


/** Where tickets come in. Anyone with Tickets can subscribe to one inbox,
 *  several, or all of them, and hears about each new ticket they can see. */
export const CLUSTER_TICKET_INBOXES = ["players", "clients", "applications"] as const;
export type TicketInbox = (typeof CLUSTER_TICKET_INBOXES)[number];
export type TicketInboxSubscription = TicketInbox | "all";

export const CLUSTER_TICKET_INBOX_LABELS: Record<TicketInbox, string> = {
  players: "Player portal",
  clients: "Client portal",
  applications: "Applications",
};

/** Which inbox a ticket came in through. */
export function ticketInboxFor(ticket: { audience?: string | null; kind?: string | null }): TicketInbox {
  if (ticket.kind === "application") return "applications";
  return ticket.audience === "client" ? "clients" : "players";
}

/** "all" stands alone; otherwise the known inboxes, once each, in order. */
export function normalizeTicketInboxSubscriptions(value: unknown): TicketInboxSubscription[] {
  const list = Array.isArray(value) ? value.map(String) : [];
  if (list.includes("all")) return ["all"];
  return CLUSTER_TICKET_INBOXES.filter((inbox) => list.includes(inbox));
}

export function ticketInboxSubscribed(value: unknown, inbox: TicketInbox) {
  const list = normalizeTicketInboxSubscriptions(value);
  return list.includes("all") || list.includes(inbox);
}
