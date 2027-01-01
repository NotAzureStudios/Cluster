/** Tickets: what kinds there are, and what each one goes through. */
export const CLUSTER_TICKET_KINDS = ["bug", "idea", "support", "contact", "application", "request"] as const;
export type ClusterTicketKind = (typeof CLUSTER_TICKET_KINDS)[number];

/** `listed`: shows on the player portal's public list. `chat`: a conversation both ways. */
export const CLUSTER_TICKET_KIND_INFO: Readonly<Record<ClusterTicketKind, { label: string; plural: string; listed: boolean; chat: boolean }>> = {
  bug: { label: "Bug", plural: "Bugs", listed: true, chat: false },
  idea: { label: "Idea", plural: "Ideas", listed: true, chat: false },
  support: { label: "Support", plural: "Support", listed: false, chat: true },
  contact: { label: "Contact", plural: "Contact", listed: false, chat: true },
  application: { label: "Application", plural: "Applications", listed: false, chat: false },
  request: { label: "Request", plural: "Requests", listed: false, chat: true },
};
export const clusterTicketKind = (value: unknown): ClusterTicketKind => (CLUSTER_TICKET_KINDS as readonly string[]).includes(String(value)) ? value as ClusterTicketKind : "support";

export type ClusterTicketStatus = { id: string; label: string; tone: "info" | "good" | "warning" | "neutral"; done?: boolean };
const CHAT: ClusterTicketStatus[] = [
  { id: "open", label: "Open", tone: "info" }, { id: "in_progress", label: "In progress", tone: "info" }, { id: "waiting", label: "Waiting on them", tone: "warning" },
  { id: "resolved", label: "Resolved", tone: "good", done: true }, { id: "closed", label: "Closed", tone: "neutral", done: true },
];
const STATUSES: Record<ClusterTicketKind, ClusterTicketStatus[]> = {
  bug: [
    { id: "new", label: "New", tone: "info" }, { id: "confirmed", label: "Confirmed", tone: "warning" }, { id: "in_progress", label: "In progress", tone: "info" }, { id: "fixed", label: "Fixed", tone: "good", done: true },
    { id: "duplicate", label: "Duplicate", tone: "neutral", done: true }, { id: "cant_reproduce", label: "Can't reproduce", tone: "neutral", done: true }, { id: "intended", label: "Intended", tone: "neutral", done: true },
    { id: "wont_fix", label: "Won't fix", tone: "neutral", done: true }, { id: "closed", label: "Closed", tone: "neutral", done: true },
  ],
  idea: [
    { id: "new", label: "New", tone: "info" }, { id: "planned", label: "Planned", tone: "warning" }, { id: "in_progress", label: "In progress", tone: "info" }, { id: "done", label: "Done", tone: "good", done: true },
    { id: "duplicate", label: "Duplicate", tone: "neutral", done: true }, { id: "declined", label: "Not planned", tone: "neutral", done: true }, { id: "closed", label: "Closed", tone: "neutral", done: true },
  ],
  support: CHAT, contact: CHAT, request: CHAT, application: CHAT,
};
const WITHDRAWN: ClusterTicketStatus = { id: "withdrawn", label: "Withdrawn", tone: "neutral", done: true };
export const clusterTicketStatuses = (kind: unknown) => STATUSES[clusterTicketKind(kind)];
export const clusterTicketStatus = (kind: unknown, status: unknown): ClusterTicketStatus => status === "withdrawn" ? WITHDRAWN : clusterTicketStatuses(kind).find((entry) => entry.id === status) || { id: String(status), label: String(status || "Open").replace(/_/g, " "), tone: "neutral" };
export const clusterTicketStatusLabel = (kind: unknown, status: unknown, fixedIn?: string | null) => status === "fixed" && fixedIn ? `Fixed in ${fixedIn}` : clusterTicketStatus(kind, status).label;
export const CLUSTER_TICKET_ACTIVE = [...new Set(Object.values(STATUSES).flat().filter((entry) => !entry.done).map((entry) => entry.id))];
export const CLUSTER_TICKET_DONE = [...new Set([...Object.values(STATUSES).flat().filter((entry) => entry.done).map((entry) => entry.id), "withdrawn"])];
export const clusterTicketFirstStatus = (kind: unknown) => clusterTicketStatuses(kind)[0]!.id;

/** #0142 */
export const clusterTicketCode = (number: number) => `#${String(number).padStart(4, "0")}`;
/** "#142", "0142" or "142-k7qf2p" as someone types it. */
export function parseClusterTicketCode(value: string): { number: number; key: string } | null {
  const match = /^\s*#?\s*0*(\d{1,9})(?:\s*[-\s]\s*([A-Za-z0-9]{4,12}))?\s*$/.exec(value);
  return match && Number(match[1]) > 0 ? { number: Number(match[1]), key: (match[2] || "").toUpperCase() } : null;
}

export const CLUSTER_TICKET_LIMITS = { title: 120, idea: 1000, bug: 4000, support: 4000, contact: 4000, request: 8000, files: 6 } as const;

/** What a saved reply can fill in by itself, as {name}. */
export const CLUSTER_TICKET_REPLY_FIELDS = [["name", "Their first name"], ["ticket", "Ticket number"], ["project", "Project"], ["version", "Version"], ["me", "Your name"]] as const;
export type ClusterTicketReplyFacts = Record<(typeof CLUSTER_TICKET_REPLY_FIELDS)[number][0], string>;
/** A name that isn't known leaves no gap: "Hi {name}," becomes "Hi,". Anything else not known stays, for the person answering to fill in. */
export function fillTicketReply(text: string, facts: ClusterTicketReplyFacts): string {
  return (facts.name ? text : text.replace(/^\{name\}[,:]? */gm, "").replace(/ ?\{name\}/g, "")).replace(/\{(name|ticket|project|version|me)\}/g, (whole, field: keyof ClusterTicketReplyFacts) => facts[field] || whole);
}
/** The first thing a reply still needs, like "{project}". */
export const unfilledTicketReply = (text: string) => /\{(?:name|ticket|project|version|me)\}/.exec(text)?.[0] || null;
