import { CLUSTER_TICKET_INBOXES, CLUSTER_TICKET_INBOX_LABELS, normalizeTicketInboxSubscriptions, type TicketInbox, type TicketInboxSubscription } from "@cluster/shared";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { api } from "../../core/api";
import type { User } from "../application/application-models";

const DETAILS: Record<TicketInbox, string> = {
  players: "Bugs, ideas and support from players.",
  contact: "People writing through Contact.",
  clients: "Requests from clients.",
  applications: "People applying to the studio.",
};

/** The inboxes someone hears new tickets from, kept with their preferences. */
export function ticketInboxSubscriptions(user: User | null | undefined): TicketInboxSubscription[] {
  return normalizeTicketInboxSubscriptions(user?.preferences?.ticketInboxSubscriptions);
}

/** Turning one inbox on or off. All of them on is the same as "All inboxes". */
export function toggleTicketInbox(current: readonly TicketInboxSubscription[], inbox: TicketInbox): TicketInboxSubscription[] {
  const on = new Set<TicketInbox>(current.includes("all") ? CLUSTER_TICKET_INBOXES : current.filter((value): value is TicketInbox => value !== "all"));
  if (on.has(inbox)) on.delete(inbox); else on.add(inbox);
  if (on.size === CLUSTER_TICKET_INBOXES.length) return ["all"];
  return CLUSTER_TICKET_INBOXES.filter((value) => on.has(value));
}

/* Subscribe to new tickets, next to the tickets. Whoever a ticket is routed
   to hears about it anyway; this is for hearing about the rest. Notifications
   go where the Work row in Settings sends them, and only for tickets you can see. */
export function TicketInboxNotificationMenu({ currentUser, onUserUpdated }: { currentUser: User; onUserUpdated: (user: User) => void }) {
  const current = ticketInboxSubscriptions(currentUser);
  const all = current.includes("all");
  const summary = all ? "All inboxes" : current.length ? current.map((inbox) => CLUSTER_TICKET_INBOX_LABELS[inbox as TicketInbox]).join(", ") : "Off";
  async function save(next: TicketInboxSubscription[]) {
    const result = await api<{ ok: boolean; user: User }>("/api/me/preferences", {
      method: "PATCH",
      body: JSON.stringify({ preferences: { ticketInboxSubscriptions: next } }),
    });
    if (result?.user) onUserUpdated(result.user);
  }
  return <ClusterActionMenu
    iconOnly
    icon="bell"
    className={`tix__notify${current.length ? " tix__notify--on" : ""}`}
    label={`New ticket notifications: ${summary}`}
    items={[
      { id: "ticket-inbox-all", label: "All inboxes", description: "Every new ticket you can see.", checked: all, onSelect: () => save(all ? [] : ["all"]) },
      ...CLUSTER_TICKET_INBOXES.map((inbox, index) => ({
        id: `ticket-inbox-${inbox}`,
        label: CLUSTER_TICKET_INBOX_LABELS[inbox],
        description: DETAILS[inbox],
        checked: all || current.includes(inbox),
        separatorBefore: index === 0,
        onSelect: () => save(toggleTicketInbox(current, inbox)),
      })),
      { id: "ticket-inbox-off", label: "Off", description: "Only tickets routed to you.", checked: !current.length, separatorBefore: true, onSelect: () => save([]) },
    ]}
  />;
}
