import { clusterTicketCode } from "@cluster/shared";
import { api } from "../../core/api";
import { showToast } from "../../core/toasts";
import { bindSessionHandoff, unwrapSessionHandoff, type SessionBoundHandoff } from "../../core/session-bound-handoff";
import { openClusterWorkNavigation } from "../workflow/work-navigation";

export const CLUSTER_TICKET_WORKSPACE_EVENT = "cluster:open-ticket-workspace";

export type ClusterTicketWorkspaceContext = {
  assigneeId?: string | null;
  projectId?: string | null;
  query?: string | null;
};

let pendingTicketWorkspaceContext: SessionBoundHandoff<ClusterTicketWorkspaceContext> | null = null;

function normalizeContext(context: ClusterTicketWorkspaceContext): ClusterTicketWorkspaceContext {
  return {
    assigneeId: context.assigneeId?.trim() || null,
    projectId: context.projectId?.trim() || null,
    query: context.query?.trim().slice(0, 240) || null,
  };
}

export function openTicketWorkspace(context: ClusterTicketWorkspaceContext = {}) {
  const normalized = normalizeContext(context);
  const handoff = bindSessionHandoff(normalized);
  pendingTicketWorkspaceContext = handoff;
  openClusterWorkNavigation({ screen: "tickets", projectId: normalized.projectId || null });
  if (typeof window !== "undefined") {
    window.setTimeout(() => {
      // A delayed event must not restore another account's filters.
      if (handoff && unwrapSessionHandoff(handoff))
        window.dispatchEvent(new CustomEvent<ClusterTicketWorkspaceContext>(CLUSTER_TICKET_WORKSPACE_EVENT, { detail: normalized }));
    }, 0);
  }
}

export function readPendingTicketWorkspaceContext(): ClusterTicketWorkspaceContext | null {
  const pending = pendingTicketWorkspaceContext;
  pendingTicketWorkspaceContext = null;
  return unwrapSessionHandoff(pending);
}

/** Whether a ticket workspace handoff is waiting, without taking it. */
export function hasPendingTicketWorkspaceContext() {
  return Boolean(pendingTicketWorkspaceContext);
}

export const CLUSTER_TICKET_OPEN_EVENT = "cluster:ticket-open";
let pendingTicket: string | null = null;
/** Open one ticket in Tickets, by its id. */
export function openTicket(id: string) {
  pendingTicket = id;
  openClusterWorkNavigation({ screen: "tickets" });
  window.setTimeout(() => window.dispatchEvent(new CustomEvent(CLUSTER_TICKET_OPEN_EVENT)), 0);
}
export function takePendingTicket() { const id = pendingTicket; pendingTicket = null; return id; }
/** "#0142" written anywhere opens that ticket. */
export async function openTicketNumber(number: number) {
  try { openTicket((await api<{ ticket: { id: string } }>(`/api/studio/tickets/number/${number}`)).ticket.id); }
  catch { showToast({ tone: "warning", title: `There's no ${clusterTicketCode(number)} you can see` }); }
}
