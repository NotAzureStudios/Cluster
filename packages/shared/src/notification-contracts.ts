export const CLUSTER_NOTIFICATION_CATEGORIES = ["activity", "mentions", "approvals", "delivery", "qa", "schedule", "work", "system"] as const;
export const CLUSTER_NOTIFICATION_PRIORITIES = ["normal", "medium", "high", "critical"] as const;
export const CLUSTER_NOTIFICATION_TOOLS = ["project", "boards", "whiteboards", "review", "builds", "qa", "tickets", "scheduler", "calendar", "timeline", "library", "people", "automation", "system"] as const;
export const CLUSTER_NOTIFICATION_SIGNALS = ["activity", "mention", "assignment", "comment", "review", "version", "approval", "due", "failure", "blocked", "release", "security", "announcement", "digest"] as const;

export type NotificationCategory = (typeof CLUSTER_NOTIFICATION_CATEGORIES)[number];
export type NotificationPriority = (typeof CLUSTER_NOTIFICATION_PRIORITIES)[number];
export type NotificationTool = (typeof CLUSTER_NOTIFICATION_TOOLS)[number];
export type NotificationSignal = (typeof CLUSTER_NOTIFICATION_SIGNALS)[number];
export type NotificationProjectMode = "all" | "important" | "off";
export type NotificationQuietHoursBehavior = "silent" | "critical-only" | "normal";


/* ---------- Who a notification is for ----------
   Each one belongs to one group, and each group has three switches. This is
   the only delivery setting besides quiet hours, a pause, and a project's bell. */
export const CLUSTER_NOTIFICATION_GROUPS = ["needs", "messages", "following", "studio", "system"] as const;
export type NotificationGroup = (typeof CLUSTER_NOTIFICATION_GROUPS)[number];
export type NotificationGroupDelivery = { show: boolean; popup: boolean; phone: boolean };

export const CLUSTER_NOTIFICATION_GROUP_LABELS: Record<NotificationGroup, { label: string; detail: string }> = {
  needs: { label: "Needs you", detail: "Approvals, mentions, assignments, due dates" },
  messages: { label: "Messages", detail: "Chats and replies" },
  following: { label: "Following", detail: "Your work and things you follow" },
  studio: { label: "Studio", detail: "Announcements, releases, channels" },
  system: { label: "System", detail: "Security, backups, server" },
};

const DEFAULT_GROUP_DELIVERY: Record<NotificationGroup, NotificationGroupDelivery> = {
  needs: { show: true, popup: true, phone: true },
  messages: { show: true, popup: true, phone: true },
  following: { show: true, popup: false, phone: false },
  studio: { show: true, popup: false, phone: false },
  system: { show: true, popup: false, phone: false },
};

/** One group's switches. "Needs you" can be quiet but never hidden, and nothing hidden pops up. */
export function notificationGroupDelivery(preferences: unknown, group: NotificationGroup): NotificationGroupDelivery {
  const all = (preferences as { notificationGroups?: Record<string, Partial<NotificationGroupDelivery>> } | null)?.notificationGroups;
  const value = { ...DEFAULT_GROUP_DELIVERY[group], ...(all && typeof all === "object" ? all[group] : null) };
  const show = group === "needs" || value.show !== false;
  return { show, popup: show && value.popup === true, phone: show && value.phone === true };
}

export function notificationGroupFor(item: { entityType?: string | null; category?: string | null; signal?: string | null; tool?: string | null; requiresAction?: boolean | null }, reason?: "following" | "studio" | null): NotificationGroup {
  const entity = String(item.entityType || ""), signal = String(item.signal || "");
  if (item.requiresAction) return "needs";
  if (entity === "chat_conversation") return "messages";
  if (item.category === "mentions" || signal === "mention" || signal === "assignment" || signal === "due") return "needs";
  if (reason) return reason;
  if (item.tool === "system" || item.category === "system" || ["security", "digest"].includes(signal)) return "system";
  if (signal === "comment") return "messages";
  if (item.tool === "youtube" || ["announcement", "release"].includes(signal) || entity === "announcement") return "studio";
  return "following";
}

/* ---------- How the list looks: each person's choice ---------- */
export type NotificationLayout = { style: "cards" | "compact"; order: "needs" | "time" | "project"; quotes: boolean; panel: "popover" | "side" };
export function notificationLayout(preferences: unknown): NotificationLayout {
  const value = (preferences as { notificationLayout?: Partial<NotificationLayout> } | null)?.notificationLayout || {};
  return {
    style: value.style === "compact" ? "compact" : "cards",
    order: value.order === "time" || value.order === "project" ? value.order : "needs",
    quotes: value.quotes !== false,
    panel: value.panel === "side" ? "side" : "popover",
  };
}

/** Something to do without opening it. The app sends the request as the person, so the usual rules apply. */
export type NotificationAction = {
  id: string;
  label: string;
  tone?: "primary" | "danger";
  /** In the ··· menu rather than on the notification. */
  menu?: boolean;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body?: Record<string, unknown>;
  /** Ask for words first and send them as this field of the body. */
  input?: { field: string; placeholder: string; min?: number };
  /** Doing it settles the notification. */
  finishes?: boolean;
};

export type NotificationFeedFilter = "all" | "unread" | "snoozed" | NotificationGroup;


/** Where tickets come in. Anyone with Tickets can subscribe to one inbox,
 *  several, or all of them, and hears about each new ticket they can see. */
export const CLUSTER_TICKET_INBOXES = ["players", "contact", "clients", "applications"] as const;
export type TicketInbox = (typeof CLUSTER_TICKET_INBOXES)[number];
export type TicketInboxSubscription = TicketInbox | "all";

export const CLUSTER_TICKET_INBOX_LABELS: Record<TicketInbox, string> = {
  players: "Player portal",
  contact: "Contact",
  clients: "Client portal",
  applications: "Applications",
};

/** Which inbox a ticket came in through. */
export function ticketInboxFor(ticket: { audience?: string | null; kind?: string | null }): TicketInbox {
  if (ticket.kind === "application") return "applications";
  if (ticket.kind === "contact") return "contact";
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

/* ---------- The daily report: each person's choice ---------- */
export type ClusterDailyReport = { on: boolean; time: string; timeZone: string; parts: Array<"channels" | "work"> };
export function clusterDailyReport(preferences: unknown): ClusterDailyReport {
  const value = (preferences as { userDailyReport?: Partial<ClusterDailyReport> } | null)?.userDailyReport || {};
  let timeZone = "UTC";
  try { new Intl.DateTimeFormat("en", { timeZone: String(value.timeZone || "UTC") }); timeZone = String(value.timeZone || "UTC"); } catch { /* A zone this server doesn't know. */ }
  return { on: value.on === true, time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value.time)) ? String(value.time) : "09:00", timeZone, parts: Array.isArray(value.parts) ? (["channels", "work"] as const).filter((part) => value.parts!.includes(part)) : ["channels", "work"] };
}
