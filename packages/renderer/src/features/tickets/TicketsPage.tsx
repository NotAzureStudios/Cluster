import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CLUSTER_TICKET_KIND_INFO, CLUSTER_TICKET_KINDS, type ClusterTicketKind } from "@cluster/shared";
import { api } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { formatRelativeTime } from "../../core/format";
import { useLiveEvent } from "../../core/live-events";
import { ClusterIcon } from "../../components/ClusterIcon";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { openClusterMenu } from "../../components/cluster-menu-service";
import type { User } from "../application/application-models";
import { MakeDialog } from "../chat/ChatDialogs";
import { TicketTrendPanel } from "../trends/TrendPanels";
import { CLUSTER_TICKET_OPEN_EVENT, CLUSTER_TICKET_WORKSPACE_EVENT, hasPendingTicketWorkspaceContext, takePendingTicket } from "./ticket-navigation";
import { TicketInboxNotificationMenu } from "./TicketInboxNotificationMenu";
import { TicketView } from "./TicketView";
import { KIND_ICON, type TicketRow } from "./ticket-types";
import "./ticket-inbox.css";

type View = "open" | "mine" | "teams" | "held" | "all";
const EMPTY: Record<View, string> = { open: "Nothing waiting to be picked up.", mine: "Nothing is yours right now.", teams: "Nothing for your teams.", held: "Nothing waits to be shown.", all: "No tickets." };

/** Tickets. Inbox: everything that comes in from outside, each with its number,
 *  routed to people, teams and departments. Tracker: tickets on project boards. */
export function TicketsPage({ currentUserId, tracker, currentUser, onUserUpdated }: { currentUserId: string; tracker: ReactNode; currentUser?: User; onUserUpdated?: (user: User) => void }) {
  const [tab, setTab] = useState<"inbox" | "tracker">(() => hasPendingTicketWorkspaceContext() ? "tracker" : "inbox"), [openId, setOpenId] = useState<string | null>(takePendingTicket);
  useEffect(() => {
    const track = () => setTab("tracker"), open = () => { const id = takePendingTicket(); if (id) { setTab("inbox"); setOpenId(id); } };
    window.addEventListener(CLUSTER_TICKET_WORKSPACE_EVENT, track); window.addEventListener(CLUSTER_TICKET_OPEN_EVENT, open);
    return () => { window.removeEventListener(CLUSTER_TICKET_WORKSPACE_EVENT, track); window.removeEventListener(CLUSTER_TICKET_OPEN_EVENT, open); };
  }, []);
  const switcher = <div className="tix__seg tix__tabs" role="tablist" aria-label="Tickets">{(["inbox", "tracker"] as const).map((id) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{id === "inbox" ? "Inbox" : "Tracker"}</button>)}</div>;
  if (tab === "tracker") return <div className="tix-tracker">{switcher}{tracker}</div>;
  return <TicketInbox me={currentUserId} openId={openId} onOpen={setOpenId} switcher={switcher} notify={currentUser && onUserUpdated ? <TicketInboxNotificationMenu currentUser={currentUser} onUserUpdated={onUserUpdated} /> : null} />;
}

function TicketInbox({ me, openId, onOpen, switcher, notify }: { me: string; openId: string | null; onOpen: (id: string | null) => void; switcher: ReactNode; notify: ReactNode }) {
  const [filter, setFilter] = useState({ view: "open" as View, status: "active", kind: "all", sort: "recent", q: "" }), [rows, setRows] = useState<TicketRow[] | null>(null), [manager, setManager] = useState(false), [held, setHeld] = useState(0), [making, setMaking] = useState(false), [error, setError] = useState("");
  const load = useCallback(() => Promise.all([
    api<{ tickets: TicketRow[]; manager: boolean }>(`/api/studio/tickets?${new URLSearchParams({ ...filter, ...(filter.q.trim() ? { view: "all", status: "all" } : {}) })}`).then((value) => { setRows(value.tickets); setManager(value.manager); setError(""); }).catch((reason) => { setRows([]); setError(reason instanceof Error ? reason.message : "Tickets are unavailable."); }),
    api<{ held: number }>("/api/studio/tickets/summary").then((value) => setHeld(value.held)).catch(() => undefined),
  ]), [filter]);
  useEffect(() => { const timer = window.setTimeout(() => void load(), filter.q ? 250 : 0); return () => window.clearTimeout(timer); }, [load]);
  useLiveEvent(["tickets"], () => { void load(); });
  const set = (patch: Partial<typeof filter>) => setFilter({ ...filter, ...patch });
  const menu = (row: TicketRow): ClusterActionMenuItem[] => {
    const patch = (body: object) => api(`/api/studio/tickets/${row.id}`, { method: "PATCH", body: JSON.stringify(body) }).then(() => load()).then(() => undefined);
    return [
      { id: "open", label: "Open", icon: "ticket", onSelect: () => onOpen(row.id) },
      row.assignee?.id === me ? { id: "release", label: "Let go", icon: "minus", onSelect: () => patch({ assigneeUserId: null }) } : { id: "claim", label: "Take it", icon: "user", disabled: Boolean(row.assignee) && !manager, onSelect: () => patch({ assigneeUserId: me }) },
      ...(row.visibility === "held" ? [{ id: "show", label: "Show publicly", icon: "globe", onSelect: () => patch({ visibility: "public" }) } as ClusterActionMenuItem, { id: "hide", label: "Keep private", icon: "lock", onSelect: () => patch({ visibility: "private" }) } as ClusterActionMenuItem] : []),
      { id: "copy", label: `Copy ${row.code}`, icon: "copy", onSelect: () => copyClusterText(row.code).then(() => undefined) },
    ];
  };
  const views: Array<[View, string]> = [["open", "Free"], ["mine", "Mine"], ["teams", "Teams"], ...(held || filter.view === "held" ? [["held", `To show ${held || ""}`.trim()] as [View, string]] : []), ["all", "All"]];
  return <main className="tix" data-open={openId || undefined} aria-label="Tickets">
    <aside className="tix__list">
      <header className="tix__list-head">
        <div className="tix__title"><h1>Tickets</h1><span className="tix__title-tools"><button type="button" className="tix__icon" aria-label="New ticket" title="New ticket" onClick={() => setMaking(true)}><ClusterIcon name="plus" /></button>{notify}{switcher}</span></div>
        <label className="tix__find"><ClusterIcon name="search" /><input value={filter.q} placeholder="Number, title or name" aria-label="Search tickets" onChange={(event) => set({ q: event.target.value })} /></label>
        <div className="tix__seg" role="tablist" aria-label="Show">{views.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={!filter.q && filter.view === id} onClick={() => set({ view: id, q: "" })}>{label}</button>)}</div>
        <div className="tix__filters"><div className="tix__seg tix__seg--small" role="tablist" aria-label="Status">{[["active", "Active"], ["done", "Done"]].map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={filter.status === id} onClick={() => set({ status: id! })}>{label}</button>)}</div>
          <select value={filter.kind} aria-label="Type" onChange={(event) => set({ kind: event.target.value })}><option value="all">Every type</option>{CLUSTER_TICKET_KINDS.map((kind) => <option key={kind} value={kind}>{CLUSTER_TICKET_KIND_INFO[kind].plural}</option>)}</select>
          <select value={filter.sort} aria-label="Order" onChange={(event) => set({ sort: event.target.value })}><option value="recent">Latest</option><option value="new">Newest</option><option value="votes">Most votes</option></select></div>
      </header>
      {rows === null ? <p className="tix__empty">Loading…</p> : error ? <p className="tix__empty" role="alert">{error}</p> : !rows.length ? <p className="tix__empty">{filter.q ? "No matches" : EMPTY[filter.view]}</p>
        : <ul>{rows.map((row) => <li key={row.id}><button type="button" aria-current={openId === row.id || undefined} onClick={() => onOpen(row.id)} onContextMenu={(event) => openClusterMenu(event, row.title, menu(row))}>
          <span className="tix__kind" data-kind={row.kind} title={CLUSTER_TICKET_KIND_INFO[row.kind as ClusterTicketKind]?.label}><ClusterIcon name={KIND_ICON[row.kind] || "ticket"} /></span>
          <span className="tix__row"><span className="tix__row-top"><b>{row.code}</b>{row.priority === "high" || row.priority === "urgent" ? <em data-priority={row.priority}>{row.priority === "urgent" ? "Urgent" : "High"}</em> : null}{row.visibility === "public" ? <ClusterIcon name="globe" /> : null}{row.awaitingStudio && row.assignee ? <i className="tix__dot" aria-label="Needs a reply" /> : null}{row.votes ? <span>{row.votes}<ClusterIcon name="chevron-up" /></span> : null}<time>{formatRelativeTime(row.lastActivityAt)}</time></span>
            <strong>{row.title}</strong>
            <small><u data-tone={row.tone}>{row.statusLabel}</u>{[row.assignee?.name || row.team?.name || row.department?.name, row.project?.name, [row.contactName, row.contactCompany].filter(Boolean).join(", ")].filter(Boolean).join(" · ")}</small></span>
        </button></li>)}</ul>}
    </aside>
    {openId ? <TicketView key={openId} id={openId} me={me} manager={manager} onChanged={() => void load()} onOpen={onOpen} onClose={() => onOpen(null)} /> : <div className="tix__none"><TicketTrendPanel fallback={<div className="tix__empty">Pick a ticket.</div>} /></div>}
    {making ? <MakeDialog kind="ticket" text="" conversation={{ id: "", kind: "direct", projectId: null, people: [] }} onClose={() => setMaking(false)} onSend={async (outgoing) => { const id = outgoing.objects?.[0]?.id; if (id) onOpen(id); void load(); return null; }} /> : null}
  </main>;
}
