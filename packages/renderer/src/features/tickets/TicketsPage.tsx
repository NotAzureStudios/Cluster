import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { copyClusterText } from "../../core/clipboard";
import { TicketTrendPanel } from "../trends/TrendPanels";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CLUSTER_TICKET_WORKSPACE_EVENT, hasPendingTicketWorkspaceContext } from "./ticket-navigation";
import { CLUSTER_ACCOUNT_TYPE_INFO, clusterAccountType } from "@cluster/shared";
import { api, API_URL, mutateApi, queryApi } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import { formatRelativeTime } from "../../core/format";
import { useLiveEvent } from "../../core/live-events";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { TicketInboxNotificationMenu } from "./TicketInboxNotificationMenu";
import type { User } from "../application/application-models";
import "./ticket-inbox.css";

type Named = { id: string; name: string | null } | null;
type Row = {
  id: string; code: string; audience: string; kind: string; category: string | null; priority: string; title: string; status: string;
  contactName: string | null; lastActivityAt: string; createdAt: string; awaitingStudio: boolean; preview: string; attachments: number;
  assignee: Named; team: Named; department: Named; project: Named;
};
type Attachment = { id: string; name: string; type: string; size: number; url: string };
type Detail = {
  id: string; code: string; audience: string; kind: string; category: string | null; priority: string; title: string; body: string; status: string;
  contactName: string | null; contactEmail: string | null; projectId: string | null; cardId: string | null;
  assigneeUserId: string | null; teamId: string | null; departmentId: string | null; claimedAt: string | null; firstResponseAt: string | null;
  stage: string | null; createdAt: string; attachments: Attachment[];
  messages: Array<{ id: string; authorKind: string; author: string | null; body: string; createdAt: string }>;
};
type View = "open" | "mine" | "teams" | "all";
type Option = { id: string; name: string };

const VIEWS: Array<[View, string]> = [["open", "Up for grabs"], ["mine", "Mine"], ["teams", "My teams"], ["all", "All"]];
const STATUSES: Array<[string, string]> = [["open", "Open"], ["in_progress", "In progress"], ["waiting", "Waiting on them"], ["resolved", "Resolved"], ["closed", "Closed"]];
const PRIORITIES: Array<[string, string]> = [["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]];
const KIND: Record<string, string> = { bug: "Bug", help: "Help", feedback: "Feedback", request: "Request", application: "Application" };
const CATEGORY: Record<string, string> = { account: "Account", gameplay: "Gameplay", purchase: "Purchase", technical: "Technical", idea: "Idea", praise: "Praise", problem: "Problem", other: "Other" };
const done = (status: string) => status === "resolved" || status === "closed";

/** Tickets. Inbox: what's come in from the portals, routed to people, teams
 *  and departments — pick one up, answer it, hand it on, or put it on a board.
 *  Tracker: tickets on project boards (including Discord). */
export function TicketsPage({ currentUserId, tracker, currentUser, onUserUpdated }: { currentUserId: string; tracker: ReactNode; currentUser?: User; onUserUpdated?: (user: User) => void }) {
  const [tab, setTab] = useState<"inbox" | "tracker">(() => hasPendingTicketWorkspaceContext() ? "tracker" : "inbox");
  useEffect(() => {
    const open = () => setTab("tracker");
    window.addEventListener(CLUSTER_TICKET_WORKSPACE_EVENT, open);
    return () => window.removeEventListener(CLUSTER_TICKET_WORKSPACE_EVENT, open);
  }, []);
  const switcher = <div className="tix__seg tix__tabs" role="tablist" aria-label="Tickets">
    {(["inbox", "tracker"] as const).map((id) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{id === "inbox" ? "Inbox" : "Tracker"}</button>)}
  </div>;
  if (tab === "tracker") return <div className="tix-tracker">{switcher}{tracker}</div>;
  const notify = currentUser && onUserUpdated ? <TicketInboxNotificationMenu currentUser={currentUser} onUserUpdated={onUserUpdated} /> : null;
  return <TicketInbox currentUserId={currentUserId} switcher={switcher} notify={notify} />;
}

function TicketInbox({ currentUserId, switcher, notify }: { currentUserId: string; switcher: ReactNode; notify: ReactNode }) {
  const [view, setView] = useState<View>("open");
  const [status, setStatus] = useState<"active" | "done">("active");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [manager, setManager] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ tickets: Row[]; manager: boolean }>(`/api/studio/tickets?view=${view}&status=${status}`)
    .then((value) => { setRows(value.tickets); setManager(value.manager); setError(""); })
    .catch((reason) => { setRows([]); setError(reason instanceof Error ? reason.message : "Tickets are unavailable."); }), [view, status]);
  useEffect(() => { setRows(null); void load(); }, [load]);
  useLiveEvent(["tickets"], () => { void load(); });

  const ticketMenu = (row: Row): ClusterActionMenuItem[] => {
    const patch = (body: object) => api(`/api/studio/tickets/${row.id}`, { method: "PATCH", body: JSON.stringify(body) }).then(() => load());
    return [
      { id: "open", label: "Open", icon: "ticket", onSelect: () => setOpenId(row.id) },
      row.assignee?.id === currentUserId ? { id: "release", label: "Release", icon: "minus", onSelect: () => patch({ assigneeUserId: null }) } : { id: "claim", label: "Claim", icon: "user", disabled: Boolean(row.assignee) && !manager, onSelect: () => patch({ assigneeUserId: currentUserId }) },
      { id: "copy", label: "Copy title", icon: "copy", onSelect: () => copyClusterText(row.title).then(() => undefined) },
    ];
  };
  return <main className="tix" aria-label="Tickets">
    <aside className="tix__list">
      <header className="tix__list-head">
        <div className="tix__title"><h1>Tickets</h1><span className="tix__title-tools">{notify}{switcher}</span></div>
        <div className="tix__seg" role="tablist" aria-label="Show">
          {VIEWS.filter(([id]) => id !== "all" || manager).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => { setView(id); setOpenId(null); }}>{label}</button>)}
        </div>
        <div className="tix__seg tix__seg--small" role="tablist" aria-label="Status">
          {(["active", "done"] as const).map((id) => <button key={id} type="button" role="tab" aria-selected={status === id} onClick={() => setStatus(id)}>{id === "active" ? "Active" : "Done"}</button>)}
        </div>
      </header>
      {rows === null ? <p className="tix__empty">Loading…</p> : error ? <p className="tix__empty" role="alert">{error}</p> : !rows.length
        ? <p className="tix__empty">{view === "open" ? "Nothing waiting to be picked up." : view === "mine" ? "Nothing assigned to you." : "No tickets."}</p>
        : <ul>{rows.map((row) => <li key={row.id}><button type="button" aria-current={openId === row.id || undefined} onClick={() => setOpenId(row.id)} onContextMenu={(event) => openClusterMenu(event, row.title, ticketMenu(row))}>
          <span className="tix__row-top">
            <em data-kind={row.kind}>{KIND[row.kind] || row.kind}</em>
            {row.priority === "high" || row.priority === "urgent" ? <em data-priority={row.priority}>{row.priority === "urgent" ? "Urgent" : "High"}</em> : null}
            {row.awaitingStudio && !done(row.status) ? <i className="tix__dot" aria-label="Needs a reply" /> : null}
            <time>{formatRelativeTime(row.lastActivityAt)}</time>
          </span>
          <strong>{row.title}</strong>
          <small>{[row.assignee?.name || row.team?.name || row.department?.name || "Unassigned", row.project?.name, row.contactName].filter(Boolean).join(" · ")}</small>
        </button></li>)}</ul>}
    </aside>
    {openId ? <TicketThread key={openId} id={openId} currentUserId={currentUserId} manager={manager} onChanged={load} /> : <div className="tix__none"><TicketTrendPanel fallback={<div className="tix__empty">Pick a ticket.</div>} /></div>}
  </main>;
}

function TicketThread({ id, currentUserId, manager, onChanged }: { id: string; currentUserId: string; manager: boolean; onChanged: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reply, setReply] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [people, setPeople] = useState<Option[]>([]);
  const [teams, setTeams] = useState<Option[]>([]);
  const [departments, setDepartments] = useState<Option[]>([]);
  const [projects, setProjects] = useState<Option[]>([]);
  const [cardProject, setCardProject] = useState("");
  const load = useCallback(() => api<Detail>(`/api/studio/tickets/${id}`).then(setDetail).catch((reason) => setError(reason instanceof Error ? reason.message : "Couldn't load.")), [id]);
  useEffect(() => { void load(); }, [load]);
  useLiveEvent(["tickets"], (_type, payload) => { if (payload?.id === id) void load(); });
  useEffect(() => {
    void queryApi<Array<{ id: string; displayName?: string; preferredName?: string; username: string; archived?: boolean; accountType?: string }>>("/api/users?summary=true&limit=1000", { staleMs: 60_000, tags: ["users", "people"] })
      .then((rows) => setPeople((Array.isArray(rows) ? rows : []).filter((row) => !row.archived && !CLUSTER_ACCOUNT_TYPE_INFO[clusterAccountType(row.accountType)].portal).map((row) => ({ id: row.id, name: row.preferredName || row.displayName || row.username })))).catch(() => undefined);
    void api<Array<{ id: string; name: string; archived?: boolean }>>("/api/team/teams").then((rows) => setTeams(rows.filter((row) => !row.archived))).catch(() => undefined);
    void api<Array<{ id: string; name: string; archived?: boolean }> | { departments: Array<{ id: string; name: string; archived?: boolean }> }>("/api/departments")
      .then((value) => setDepartments((Array.isArray(value) ? value : value.departments || []).filter((row) => !row.archived))).catch(() => undefined);
    void queryApi<Array<{ id: string; name: string; archived?: boolean }>>("/api/projects", { staleMs: 60_000, tags: ["projects"] }).then((value) => setProjects((Array.isArray(value) ? value : []).filter((project) => !project.archived))).catch(() => undefined);
  }, []);
  async function run(action: () => Promise<unknown>) {
    setBusy(true); setError("");
    try { await action(); await load(); onChanged(); } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't save."); } finally { setBusy(false); }
  }
  const patch = (body: Record<string, unknown>) => run(() => api(`/api/studio/tickets/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
  async function send() {
    const body = reply.trim();
    if (!body) return;
    await run(async () => {
      const sent = await mutateApi(`/api/studio/tickets/${id}/messages`, { method: "POST", body: { body }, label: `Reply to ${detail?.code || "a ticket"}`, dedupeKey: crypto.randomUUID(), entityType: "ticket-reply" });
      setReply(""); setWaiting(sent.queued);
    });
  }
  if (!detail) return <div className="tix__empty">{error || "Loading…"}</div>;
  const mine = detail.assigneeUserId === currentUserId;
  const canHandOn = manager || mine || !detail.assigneeUserId;
  const assigneeName = people.find((person) => person.id === detail.assigneeUserId)?.name || (detail.assigneeUserId ? "Someone" : null);
  return <section className="tix__thread">
    <header className="tix__head">
      <div>
        <h2>{detail.title}</h2>
        <small><code>{detail.code}</code> · {KIND[detail.kind] || detail.kind}{detail.category ? ` · ${CATEGORY[detail.category] || detail.category}` : ""} from {detail.contactName || (detail.audience === "player" ? "a player" : "a client")}{detail.contactEmail ? ` · ${detail.contactEmail}` : ""}{detail.stage ? ` · ${detail.stage}` : ""} · {formatRelativeTime(detail.createdAt)}</small>
      </div>
      {mine ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void patch({ assigneeUserId: null })}>Release</ClusterButton>
        : !detail.assigneeUserId ? <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void patch({ assigneeUserId: currentUserId })}>Claim</ClusterButton> : null}
    </header>
    <div className="tix__fields">
      <label><span>Status</span><select value={detail.status} disabled={busy} onChange={(event) => void patch({ status: event.target.value })}>{STATUSES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label><span>Priority</span><select value={detail.priority} disabled={busy} onChange={(event) => void patch({ priority: event.target.value })}>{PRIORITIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <label><span>Person</span><select value={detail.assigneeUserId || ""} disabled={busy || !canHandOn} onChange={(event) => void patch({ assigneeUserId: event.target.value || null })}>
        <option value="">{assigneeName && !people.some((person) => person.id === detail.assigneeUserId) ? assigneeName : "Nobody"}</option>{people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>
      <label><span>Team</span><select value={detail.teamId || ""} disabled={busy || !canHandOn} onChange={(event) => void patch({ teamId: event.target.value || null })}><option value="">None</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
      <label><span>Department</span><select value={detail.departmentId || ""} disabled={busy || !canHandOn} onChange={(event) => void patch({ departmentId: event.target.value || null })}><option value="">None</option>{departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
    </div>
    <div className="tix__msgs">
      <article data-from="requester"><strong>{detail.contactName || "Them"}</strong><div className="tix__md">{renderMarkdown(detail.body)}</div><time>{formatRelativeTime(detail.createdAt)}</time></article>
      {detail.attachments.length ? <div className="tix__media">{detail.attachments.map((file) => file.type.startsWith("video/")
        ? <video key={file.id} src={`${API_URL}${file.url}#t=0.1`} controls preload="metadata" playsInline crossOrigin="use-credentials" />
        : <a key={file.id} href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><img src={`${API_URL}${file.url}`} alt={file.name} loading="lazy" crossOrigin="use-credentials" /></a>)}</div> : null}
      {detail.messages.map((message) => <article key={message.id} data-from={message.authorKind}><strong>{message.authorKind === "studio" ? message.author || "Studio" : detail.contactName || "Them"}</strong><div className="tix__md">{renderMarkdown(message.body)}</div><time>{formatRelativeTime(message.createdAt)}</time></article>)}
    </div>
    <div className="tix__card">{detail.cardId ? <span><ClusterIcon name="ticket" /> On a board</span> : <>
      <select aria-label="Project" value={cardProject} onChange={(event) => setCardProject(event.target.value)}><option value="">Add to a project board…</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
      <ClusterButton size="compact" variant="secondary" disabled={!cardProject || busy} onClick={() => void run(() => api(`/api/studio/tickets/${id}/card`, { method: "POST", body: JSON.stringify({ projectId: cardProject }) }))}>Add card</ClusterButton>
    </>}</div>
    <form className="tix__reply" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <textarea rows={3} value={reply} placeholder={detail.assigneeUserId ? "Reply…" : "Reply (you'll pick it up)…"} onChange={(event) => setReply(event.target.value)} aria-label="Reply"
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
      <div>{error ? <span className="tix__error" role="alert">{error}</span> : <span>{waiting ? "Your reply sends when you're back online" : ""}</span>}<ClusterButton type="submit" variant="primary" size="compact" busy={busy} disabled={!reply.trim()}><ClusterIcon name="forward" /> Reply</ClusterButton></div>
    </form>
  </section>;
}
