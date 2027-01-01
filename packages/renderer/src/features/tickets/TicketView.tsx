import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CLUSTER_TICKET_KIND_INFO, clusterTicketCode, clusterTicketKind, parseClusterTicketCode, type ClusterTicketKind } from "@cluster/shared";
import { api } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { formatRelativeTime } from "../../core/format";
import { useLiveEvent } from "../../core/live-events";
import { showToast } from "../../core/toasts";
import { ClusterButton } from "../../components/ClusterButton";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { ConversationRoom } from "../chat/ChatConversation";
import { ListPicker } from "../chat/ChatDialogs";
import { ItemPicker } from "../picker";
import { clusterResourceNavigation } from "../workflow/resource-navigation";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { KIND_ICON, type TicketDetail } from "./ticket-types";
import "../chat/chat.css";

type Named = { id: string; name: string };
type Routes = { people: Named[]; teams: Named[]; departments: Named[]; manager: boolean };
const PRIORITIES = [["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]] as const;

const Fact = ({ icon, label, children, action }: { icon: ClusterIconName; label: string; children: ReactNode; action?: ReactNode }) => <section className="tix__fact"><header><ClusterIcon name={icon} /><h4>{label}</h4>{action}</header>{children}</section>;

/** One ticket: its chat in the middle, and what's known and decided about it beside that. */
export function TicketView({ id, me, manager, onChanged, onOpen, onClose }: { id: string; me: string; manager: boolean; onChanged: () => void; onOpen: (id: string) => void; onClose: () => void }) {
  const [ticket, setTicket] = useState<TicketDetail | null>(null), [routes, setRoutes] = useState<Routes | null>(null), [projects, setProjects] = useState<Named[]>([]), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [facts, setFacts] = useState(() => window.innerWidth > 1180), [boarding, setBoarding] = useState(false), [listId, setListId] = useState(""), [picking, setPicking] = useState<"card" | "contact" | null>(null), [publishing, setPublishing] = useState(false);
  const load = useCallback(() => api<TicketDetail>(`/api/studio/tickets/${id}`).then((value) => { setTicket(value); setError(""); }).catch((reason) => setError(reason instanceof Error ? reason.message : "It didn't load.")), [id]);
  useEffect(() => { void load(); void api<Routes>("/api/studio/tickets-routes").then(setRoutes).catch(() => undefined); void api<Array<Named & { archived?: boolean }>>("/api/projects").then((rows) => setProjects((Array.isArray(rows) ? rows : []).filter((row) => !row.archived))).catch(() => undefined); }, [load]);
  useLiveEvent(["tickets"], (_type, payload) => { if (payload?.id === id) void load(); });
  const run = async (work: () => Promise<unknown>) => { setBusy(true); setError(""); try { await work(); await load(); onChanged(); return true; } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't save."); return false; } finally { setBusy(false); } };
  const patch = (body: Record<string, unknown>) => run(() => api(`/api/studio/tickets/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
  const post = (path: string, body: object = {}) => api<any>(`/api/studio/tickets/${id}/${path}`, { method: "POST", body: JSON.stringify(body) });
  if (!ticket) return <div className="tix__empty">{error || "Loading…"}</div>;
  const info = CLUSTER_TICKET_KIND_INFO[clusterTicketKind(ticket.kind)], mine = ticket.assigneeUserId === me, canHand = manager || mine || !ticket.assigneeUserId, holder = ticket.assignee?.name || ticket.team?.name || ticket.department?.name;

  async function setStatus(status: string) {
    if (status === "fixed") { const fixedIn = await promptCluster({ title: "Fixed in which version?", message: "Players see it on the ticket.", label: "Version", initialValue: ticket!.fixedIn || "" }); if (fixedIn === null) return; await patch({ status, fixedIn: fixedIn.trim() || null }); return; }
    if (status === "duplicate") { await merge(); return; }
    await patch({ status });
  }
  async function merge() {
    const typed = await promptCluster({ title: "Duplicate of which ticket?", message: "Its votes move over, and players are sent there.", label: "Number", placeholder: "#0142" }), code = typed ? parseClusterTicketCode(typed) : null;
    if (typed && !code) setError("Type the number, like #0142.");
    if (code) await run(() => post("merge", { number: code.number }));
  }
  const hand = (event: React.MouseEvent) => {
    const to = (body: Record<string, unknown>) => () => void patch(body), group = (label: string, icon: ClusterIconName, rows: Named[], key: string): ClusterActionMenuItem[] => rows.length ? [{ id: key, label, icon, items: rows.map((row) => ({ id: row.id, label: row.name, checked: (ticket as any)[key] === row.id, onSelect: to({ assigneeUserId: key === "assigneeUserId" ? row.id : null, teamId: key === "teamId" ? row.id : null, departmentId: key === "departmentId" ? row.id : null }) }) as ClusterActionMenuItem) } as ClusterActionMenuItem] : [];
    openClusterMenu(event, "Hand to", [...(mine ? [] : [{ id: "me", label: "Me", icon: "user", onSelect: to({ assigneeUserId: me }) } as ClusterActionMenuItem]), ...group("Someone", "user", (routes?.people || []).filter((person) => person.id !== me), "assigneeUserId"), ...group("A team", "users", routes?.teams || [], "teamId"), ...group("A department", "users", routes?.departments || [], "departmentId"), ...(holder ? [{ id: "nobody", label: "Nobody", icon: "minus", separatorBefore: true, onSelect: to({ assigneeUserId: null, teamId: null, departmentId: null }) } as ClusterActionMenuItem] : [])]);
  };
  async function link(renew = false) {
    if (renew && !(await confirmCluster({ title: "Make a new link?", message: "The old link and key stop working right away.", confirmLabel: "New link" }))) return;
    await run(async () => { const value = await post("link", { renew }); await copyClusterText(value.link || `${ticket!.code}-${value.key}`); showToast({ tone: "success", icon: "link", title: value.link ? "Link copied" : "Number and key copied" }); });
  }
  async function block(kind: "email" | "sender") { if (await confirmCluster({ title: kind === "email" ? `Block ${ticket!.contactEmail}?` : "Block this connection?", message: "Nothing they send comes in anymore. You can undo it in the portal's settings.", confirmLabel: "Block", tone: "danger" })) await run(() => post("block", { kind })); }
  async function erase() { if (await confirmCluster({ title: `Delete ${ticket!.code}?`, message: "Everything said and sent in it goes for good. Its number isn't used again.", confirmLabel: "Delete", tone: "danger" })) { try { await api(`/api/studio/tickets/${id}`, { method: "DELETE" }); onChanged(); onClose(); } catch (reason) { setError(reason instanceof Error ? reason.message : "It wasn't deleted."); } } }
  const kinds = (["bug", "idea", "support", "contact", "request"] as ClusterTicketKind[]).filter((kind) => kind !== ticket.kind);
  const more: ClusterActionMenuItem[] = [
    { id: "rename", label: "Rename", icon: "pen", onSelect: async () => { const title = await promptCluster({ title: "Rename", message: "Only the studio sees this title.", label: "Title", initialValue: ticket.title }); if (title?.trim()) await patch({ title: title.trim() }); } },
    ...(ticket.audience === "client" ? [] : [{ id: "link", label: "Copy their link", icon: "link", onSelect: () => link() } as ClusterActionMenuItem, { id: "newlink", label: "Make a new link", icon: "refresh", onSelect: () => link(true) } as ClusterActionMenuItem]),
    ...(ticket.submissionId ? [] : [{ id: "kind", label: "Change its type", icon: KIND_ICON[ticket.kind], items: kinds.map((kind) => ({ id: kind, label: CLUSTER_TICKET_KIND_INFO[kind].label, icon: KIND_ICON[kind], onSelect: async () => { if (await confirmCluster({ title: `Make it ${kind === "idea" ? "an" : "a"} ${CLUSTER_TICKET_KIND_INFO[kind].label.toLowerCase()}?`, message: info.listed && !CLUSTER_TICKET_KIND_INFO[kind].listed ? "It keeps its number and leaves the public list." : "It keeps its number. What was said in it stays private.", confirmLabel: "Change" })) await patch({ kind }); } }) as ClusterActionMenuItem) } as ClusterActionMenuItem]),
    ...(info.listed ? [{ id: "merge", label: "Merge into another", icon: "copy", onSelect: () => merge() } as ClusterActionMenuItem] : []),
    ...(ticket.contactEmail ? [{ id: "block-email", label: "Block this email", icon: "minus", separatorBefore: true, onSelect: () => block("email") } as ClusterActionMenuItem] : []), ...(ticket.hasSender ? [{ id: "block-sender", label: "Block this connection", icon: "minus", onSelect: () => block("sender") } as ClusterActionMenuItem] : []),
    ...(manager && !ticket.submissionId ? [{ id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: () => erase() } as ClusterActionMenuItem] : []),
  ];
  const go = (kind: string, target: string, projectId: string | null = null) => openClusterWorkNavigation(clusterResourceNavigation({ kind, id: target, projectId } as never));
  return <section className="tix__thread" data-facts={facts || undefined}>
    <header className="tix__head">
      <button type="button" className="tix__icon tix__back" aria-label="Back to the list" onClick={onClose}><ClusterIcon name="chevron-left" /></button>
      <span className="tix__kind" data-kind={ticket.kind}><ClusterIcon name={KIND_ICON[ticket.kind] || "ticket"} /></span>
      <div><h2>{ticket.title}</h2><small><button type="button" title="Copy" onClick={() => void copyClusterText(ticket.code)}>{ticket.code}</button>{info.label}{ticket.category ? ` · ${ticket.category}` : ""}{ticket.contactName ? ` · ${ticket.contactName}` : ""} · {formatRelativeTime(ticket.createdAt)}</small></div>
      <select className="tix__status" data-tone={ticket.tone} value={ticket.status} disabled={busy} aria-label="Status" onChange={(event) => void setStatus(event.target.value)}>{ticket.statuses.map((status) => <option key={status.id} value={status.id}>{status.id === ticket.status ? ticket.statusLabel : status.label}</option>)}{ticket.statuses.some((status) => status.id === ticket.status) ? null : <option value={ticket.status}>{ticket.statusLabel}</option>}</select>
      {!holder ? <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void patch({ assigneeUserId: me })}>Take it</ClusterButton> : null}
      <button type="button" className="tix__hand" disabled={busy || !canHand} title={canHand ? "Hand it to someone else" : "Only whoever has it, or a manager, can hand it on"} onClick={hand}><ClusterIcon name="user" />{holder ? mine ? "You" : holder : "Hand to"}<ClusterIcon name="chevron-down" /></button>
      <button type="button" className="tix__icon" aria-label="Details" aria-pressed={facts} title="Details" onClick={() => setFacts(!facts)}><ClusterIcon name="info" /></button>
      <button type="button" className="tix__icon" aria-label="More" title="More" onClick={(event) => openClusterMenu(event, ticket.code, more)}><ClusterIcon name="more" /></button>
    </header>
    {error ? <p className="tix__error" role="alert">{error}</p> : null}
    {ticket.visibility === "held" ? <div className="tix__held"><ClusterIcon name="pause" /><span>Not public yet. {ticket.heldReason}</span><ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void patch({ visibility: "private" })}>Keep private</ClusterButton><ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => setPublishing(true)}>Edit first</ClusterButton><ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void patch({ visibility: "public" })}>Show it</ClusterButton></div> : null}
    <div className="tix__body">
      <ConversationRoom key={ticket.conversationId} id={ticket.conversationId} conversation={null} me={me} inTicket onRead={() => undefined} onChanged={() => void load()} />
      {facts ? <aside className="tix__facts" aria-label="Details">
        <Fact icon="board" label="Board" action={ticket.card ? <button type="button" className="tix__icon" aria-label="Take it off the card" title="Take it off the card" onClick={() => void run(() => api(`/api/studio/tickets/${id}/card`, { method: "DELETE" }))}><ClusterIcon name="minus" /></button> : null}>
          {ticket.card ? <button type="button" className="tix__link" onClick={() => go("card", ticket.card!.id, ticket.card!.projectId)}><b>{ticket.card.title}</b><small>{ticket.card.boardName} · {ticket.card.list}</small></button>
            : boarding ? <form onSubmit={(event) => { event.preventDefault(); void run(() => post("card", { listId })).then((ok) => ok && setBoarding(false)); }}><ListPicker projectId={ticket.projectId} value={listId} onChange={setListId} /><footer><button type="button" className="tix__text" onClick={() => setPicking("card")}>Use a card I have</button><ClusterButton type="submit" size="compact" variant="primary" disabled={!listId || busy}>Add</ClusterButton></footer></form>
            : <button type="button" className="tix__text" onClick={() => setBoarding(true)}><ClusterIcon name="plus" />Add to board</button>}</Fact>
        {info.listed ? <Fact icon="globe" label="Player portal" action={<button type="button" role="switch" className="tix__switch" aria-checked={ticket.visibility === "public"} aria-label="Shown publicly" disabled={busy} onClick={() => ticket.visibility === "public" ? void patch({ visibility: "private" }) : setPublishing(true)}><i /></button>}>
          {ticket.visibility === "public" ? <button type="button" className="tix__link" title="Edit what it says" onClick={() => setPublishing(true)}><b>{ticket.publicTitle}</b><small>{ticket.votes} {ticket.votes === 1 ? "vote" : "votes"}{ticket.followers ? ` · ${ticket.followers} following` : ""}</small></button> : <p>Only the studio{ticket.contactEmail || ticket.hasSender ? " and whoever sent it" : ""} sees it.</p>}</Fact> : null}
        <Fact icon="project" label="About"><select value={ticket.projectId || ""} aria-label="Project" disabled={busy} onChange={(event) => void patch({ projectId: event.target.value || null })}><option value="">No project</option>{ticket.projectId && !projects.some((project) => project.id === ticket.projectId) ? <option value={ticket.projectId}>{ticket.project?.name || "A project"}</option> : null}{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select>
          <div className="tix__pair">{(["version", "platform"] as const).map((field) => <input key={field} defaultValue={ticket[field] || ""} maxLength={40} placeholder={field === "version" ? "Version" : "Platform"} aria-label={field === "version" ? "Version" : "Platform"} onBlur={(event) => { if (event.target.value.trim() !== (ticket[field] || "")) void patch({ [field]: event.target.value.trim() || null }); }} />)}</div>
          <div className="tix__seg">{PRIORITIES.map(([value, label]) => <button key={value} type="button" role="radio" aria-selected={ticket.priority === value} aria-checked={ticket.priority === value} disabled={busy} onClick={() => void patch({ priority: value })}>{label}</button>)}</div></Fact>
        {ticket.contactName || ticket.contactEmail || ticket.contactId ? <Fact icon="user" label="From"><p><b>{ticket.contactName || ticket.contactEmail}</b>{ticket.contactCompany ? <small>{ticket.contactCompany}</small> : null}{ticket.contactName && ticket.contactEmail ? <a href={`mailto:${ticket.contactEmail}`}>{ticket.contactEmail}</a> : null}</p>
          {ticket.contactId ? <button type="button" className="tix__text" onClick={() => go("contact", ticket.contactId!)}><ClusterIcon name="book" />Open in Contacts</button> : ticket.audience === "client" ? null : <footer><button type="button" className="tix__text" disabled={busy} onClick={() => void run(() => post("contact"))}><ClusterIcon name="book" />Save to Contacts</button><button type="button" className="tix__text" onClick={() => setPicking("contact")}>It's someone we have</button></footer>}</Fact> : null}
        {ticket.stage ? <Fact icon="users" label="Application"><p><b>{ticket.stage}</b></p>{ticket.submissionId ? <button type="button" className="tix__text" onClick={() => go("form_submission", ticket.submissionId!)}><ClusterIcon name="list" />Open the answers</button> : null}</Fact> : null}
        {ticket.duplicateOf || ticket.duplicates.length ? <Fact icon="copy" label={ticket.duplicateOf ? "Duplicate of" : "Duplicates"}>{(ticket.duplicateOf ? [ticket.duplicateOf] : ticket.duplicates).map((row) => <button key={row.id} type="button" className="tix__link" onClick={() => onOpen(row.id)}><b>{row.code}</b><small>{row.title}</small></button>)}</Fact> : null}
        <Fact icon="activity" label="History"><ol>{ticket.history.map((entry) => <li key={entry.id}><span>{entry.type === "created" ? "Sent" : entry.type === "status" ? `${entry.label}${entry.duplicateOf ? ` of ${clusterTicketCode(entry.duplicateOf)}` : ""}` : entry.type === "handed" ? entry.to ? `To ${entry.to}` : "Let go" : entry.type === "kind" ? `Now ${entry.to?.toLowerCase()}` : entry.type === "shown" ? "Shown publicly" : entry.type === "hidden" ? "Hidden" : entry.type}</span><small>{entry.by ? `${entry.by} · ` : ""}{formatRelativeTime(entry.at)}</small></li>)}</ol></Fact>
      </aside> : null}
    </div>
    {publishing ? <PublicText ticket={ticket} busy={busy} onClose={() => setPublishing(false)} onSave={async (body) => { if (await patch({ ...body, visibility: "public" })) setPublishing(false); }} /> : null}
    {picking ? <ItemPicker title={picking === "card" ? "Which card?" : "Who is it?"} action="Use" onClose={() => setPicking(null)} onChoose={(items) => { const item = items[0], want = picking; setPicking(null); if (item?.kind !== want) { if (item) setError(want === "card" ? "Pick a card." : "Pick a contact."); return; } void run(() => want === "card" ? post("card", { cardId: item.id }) : post("contact", { contactId: item.id })).then(() => setBoarding(false)); }} /> : null}
  </section>;
}

/** The studio writes what the public page says; nothing from the chat goes there by itself. */
function PublicText({ ticket, busy, onSave, onClose }: { ticket: TicketDetail; busy: boolean; onSave: (body: { publicTitle: string; publicBody: string }) => Promise<void>; onClose: () => void }) {
  const [title, setTitle] = useState(ticket.publicTitle || ticket.title), [body, setBody] = useState(ticket.publicBody || "");
  return <form className="tix__public" onSubmit={(event) => { event.preventDefault(); void onSave({ publicTitle: title.trim(), publicBody: body.trim() }); }}>
    <header><h3>On the player portal</h3><button type="button" className="tix__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <input autoFocus value={title} maxLength={120} aria-label="Title" placeholder="Title" onChange={(event) => setTitle(event.target.value)} /><textarea rows={5} value={body} maxLength={8000} aria-label="Text" placeholder="What everyone reads" onChange={(event) => setBody(event.target.value)} />
    <footer><span>Anyone can read this. Files never show.</span><ClusterButton type="submit" size="compact" variant="primary" busy={busy} disabled={!title.trim()}>{ticket.visibility === "public" ? "Save" : "Show it"}</ClusterButton></footer>
  </form>;
}
