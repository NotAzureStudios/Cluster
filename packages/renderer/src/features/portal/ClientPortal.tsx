import { useCallback, useEffect, useState } from "react";
import { api, API_URL } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import { formatRelativeTime } from "../../core/format";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ChatPage } from "../chat/ChatPage";
import { HomeBanners } from "../chat/HomeBanners";
import { nativeShell, switchServer } from "../mobile/native-shell";
import type { PortalContext } from "./portal-context";
import { PortalComposer, type PortalProject, type PortalSubmitResult } from "./PortalRequestForm";
import { PortalThemeToggle } from "./portal-theme";
import { PacketsToRead, PortalPackets, usePortalPackets } from "./PortalPackets";
import { PortalMedia } from "./PlayerPortal";
import { ClusterStudioMark } from "../../components/ClusterStudioMark";
import { ClientSponsorships, type SponsorView } from "./ClientSponsorships";

type Ticket = { title: string; stage: string; done: boolean; archived: boolean } | null;
type Row = { code: string; kind: string; title: string; status: string; lastActivityAt: string; studioReplied: boolean; ticket: Ticket };
type Detail = { code: string; kind: string; title: string; body: string; status: string; createdAt: string; ticket: Ticket; attachments: Array<{ id: string; name: string; type: string; url: string }>; messages: Array<{ id: string; from: "studio" | "you"; body: string; createdAt: string }> };
type View = "home" | "projects" | "packets" | "sponsorships" | "requests" | "announcements";
type ClientProject = { id: string; name: string; color: string | null; status: string; targetDate: string | null; progress: { done: number; total: number }; milestones: Array<{ id: string; title: string; date: string; past: boolean }>; deliveries: Array<{ id: string; title: string; version: string; platform: string; publishedAt: string | null; notes: string; features: string[]; fixes: string[] }> };
const KIND: Record<string, string> = { request: "Request", bug: "Bug", help: "Get help", feedback: "Feedback" };
const STATUS: Record<string, string> = { open: "Open", in_progress: "In progress", waiting: "Waiting on you", resolved: "Resolved", closed: "Closed" };
const VIEWS: Array<[View, string, ClusterIconName]> = [["home", "Home", "home"], ["projects", "Projects", "project"], ["packets", "Packets", "packet"], ["sponsorships", "Sponsorships", "video"], ["requests", "Requests", "ticket"], ["announcements", "Chat", "comment"]];

/** The client portal: send the studio requests and tickets, follow their
 *  status (and the tickets they became), talk it through, and read
 *  announcements meant for clients. */
export function ClientPortal({ context, onSignOut }: { context: PortalContext; onSignOut: () => void }) {
  const user = context.user!;
  const [view, setView] = useState<View>(() => { const hash = window.location.hash.slice(1) as View; return VIEWS.some(([id]) => id === hash) ? hash : "home"; });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [openCode, setOpenCode] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [menu, setMenu] = useState(false);
  const load = useCallback(() => api<{ requests: Row[] }>("/api/portal/client/requests").then((value) => setRows(value.requests)).catch(() => setRows([])), []);
  useEffect(() => { void load(); }, [load]);
  // Sponsorships only appear for client accounts that are a sponsor's contact.
  const [sponsorships, setSponsorships] = useState<SponsorView[] | null>(null);
  const loadSponsorships = useCallback(() => api<{ sponsors: SponsorView[] }>("/api/portal/client/sponsorships").then((value) => setSponsorships(value.sponsors)).catch(() => setSponsorships([])), []);
  useEffect(() => { void loadSponsorships(); }, [loadSponsorships]);
  const { packets, load: loadPackets } = usePortalPackets(), [packetId, setPacketId] = useState<string | null>(null);
  const views = VIEWS.filter(([id]) => id === "sponsorships" ? Boolean(sponsorships?.length) : id === "packets" ? packets.length > 0 || view === "packets" : true);
  const waitingOnYou = (sponsorships || []).flatMap((sponsor) => sponsor.deals.flatMap((deal) => deal.deliverables.filter((row) => row.status === "review").map((row) => ({ ...row, sponsor: sponsor.name }))));
  useEffect(() => { window.history.replaceState(null, "", `#${view}`); }, [view]);
  const open = (code: string) => { setView("requests"); setComposing(false); setOpenCode(code); };
  const active = (rows || []).filter((row) => !["resolved", "closed"].includes(row.status));

  return <div className="portal" data-audience="client">
    <header className="portal__bar">
      <ClusterStudioMark className="portal__brand" studioName={context.studioName} studioLogoUrl={context.studioLogoUrl} label="Client portal" />
      <nav className="portal__nav" aria-label="Portal">{views.map(([id, label, icon]) => <button key={id} type="button" aria-current={view === id ? "page" : undefined} onClick={() => { setView(id); setPacketId(null); setOpenCode(null); setComposing(false); void load(); }}><ClusterIcon name={icon} /><span>{label}</span></button>)}</nav>
      <PortalThemeToggle />
      <div className="portal__account">
        <button type="button" className="portal__me" aria-expanded={menu} onClick={() => setMenu(!menu)}>{user.avatarUrl ? <img src={`${API_URL}${user.avatarUrl}`} alt="" /> : <span>{user.name.slice(0, 1).toUpperCase()}</span>}</button>
        {menu ? <div className="portal__menu" role="menu"><p><strong>{user.name}</strong><small>@{user.username} · Client</small></p>
          {nativeShell ? <button type="button" role="menuitem" onClick={switchServer}>Switch server</button> : null}
          <button type="button" role="menuitem" onClick={onSignOut}>Sign out</button></div> : null}
      </div>
    </header>
    <main className="portal__main">
      {view === "home" ? <div className="portal__home">
        <header className="portal__hello"><h1>Hi, {user.name.split(" ")[0]}</h1></header>
        <HomeBanners />
        <div className="portal__grid">
          <PacketsToRead packets={packets} onOpen={(id) => { setPacketId(id); setView("packets"); }} />
          {waitingOnYou.length ? <section className="portal__panel">
            <header><h2>Waiting on you</h2><button type="button" onClick={() => setView("sponsorships")}>Sponsorships</button></header>
            <ul className="sp-portal__waiting">{waitingOnYou.map((row) => <li key={row.id}><button type="button" onClick={() => setView("sponsorships")}><strong>{row.title}</strong><small>{row.sponsor} · draft to review</small></button></li>)}</ul>
          </section> : null}
          <section className="portal__panel">
            <header><h2>Open requests</h2><button type="button" onClick={() => { setView("requests"); setComposing(true); setOpenCode(null); }}>New request</button></header>
            {rows === null ? <p className="portal__empty">Loading…</p> : active.length ? <RequestList rows={active.slice(0, 8)} onOpen={open} /> : <p className="portal__empty">No open requests.</p>}
          </section>
        </div>
      </div> : null}
      {view === "requests" ? composing ? <NewClientRequest onCancel={() => setComposing(false)} onCreated={(code) => { void load(); open(code); }} />
        : openCode ? <ClientThread code={openCode} onBack={() => { setOpenCode(null); void load(); }} />
        : <section className="portal__page">
          <header className="portal__page-head"><h1>Requests</h1><ClusterButton size="compact" variant="primary" onClick={() => setComposing(true)}><ClusterIcon name="plus" />New request</ClusterButton></header>
          <section className="portal__panel">{rows === null ? <p className="portal__empty">Loading…</p> : rows.length ? <RequestList rows={rows} onOpen={open} /> : <p className="portal__empty">You haven't sent any requests yet.</p>}</section>
        </section> : null}
      {view === "projects" ? <ClientProjects /> : null}
      {view === "packets" ? <PortalPackets packets={packets} openId={packetId} onOpen={setPacketId} reload={() => void loadPackets()} /> : null}
      {view === "sponsorships" ? <ClientSponsorships sponsors={sponsorships} onChanged={() => void loadSponsorships()} /> : null}
      {view === "announcements" ? <div className="portal__chat"><ChatPage me={user.id} external /></div> : null}
    </main>
  </div>;
}

function RequestList({ rows, onOpen }: { rows: Row[]; onOpen: (code: string) => void }) {
  return <ul className="pp__list cp__list">{rows.map((row) => <li key={row.code}><button type="button" onClick={() => onOpen(row.code)}>
    <code>{row.code}</code>
    <span><strong>{row.title}</strong><small>{KIND[row.kind] || row.kind} · {row.ticket ? `Ticket: ${row.ticket.done ? "Done" : row.ticket.stage}` : STATUS[row.status] || row.status} · {formatRelativeTime(row.lastActivityAt)}</small></span>
    {row.studioReplied && !["resolved", "closed"].includes(row.status) ? <i className="cp__dot" aria-label="Studio replied" /> : <ClusterIcon name="chevron-right" />}
  </button></li>)}</ul>;
}

function NewClientRequest({ onCancel, onCreated }: { onCancel: () => void; onCreated: (code: string) => void }) {
  const [projects, setProjects] = useState<PortalProject[]>([]);
  useEffect(() => { void api<{ projects: PortalProject[] }>("/api/portal/client/projects").then((value) => setProjects(value.projects.map((project) => ({ id: project.id, name: project.name })))).catch(() => undefined); }, []);
  return <section className="portal__page">
    <header className="portal__page-head"><button type="button" className="pp__back" onClick={onCancel} aria-label="Back"><ClusterIcon name="chevron-left" /></button><h1>New request</h1></header>
    <PortalComposer kinds={["request", "bug", "help", "feedback"]} projects={projects} contact={false}
      onSubmit={(payload) => api<PortalSubmitResult>("/api/portal/client/requests", { method: "POST", body: JSON.stringify(payload) })}
      attachmentTarget={(result) => ({ base: `/api/portal/client/requests/${result.code}/attachments`, query: "" })}
      onDone={(result) => onCreated(result.code)} />
  </section>;
}

function ClientThread({ code, onBack }: { code: string; onBack: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => api<Detail>(`/api/portal/client/requests/${code}`).then(setDetail).catch(() => setError("That request isn't available.")), [code]);
  useEffect(() => { void load(); const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000); return () => window.clearInterval(timer); }, [load]);
  async function send() {
    if (!reply.trim()) return;
    setBusy(true);
    try { await api(`/api/portal/client/requests/${code}/messages`, { method: "POST", body: JSON.stringify({ body: reply.trim() }) }); setReply(""); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send."); }
    finally { setBusy(false); }
  }
  return <section className="portal__page">
    <header className="portal__page-head"><button type="button" className="pp__back" onClick={onBack}><ClusterIcon name="chevron-left" /></button><h1>{detail?.title || code}</h1>
      {detail ? <span className="pp__status" data-status={detail.status}>{STATUS[detail.status] || detail.status}</span> : null}</header>
    {error && !detail ? <p className="portal__empty">{error}</p> : null}
    {detail ? <>
      {detail.ticket ? <p className="cp__ticket"><ClusterIcon name="ticket" /> Ticket <strong>{detail.ticket.title}</strong> · {detail.ticket.done ? "Done" : detail.ticket.stage}</p> : null}
      <div className="portal__panel pp__thread">
        <article className="pp__msg" data-from="you"><div className="pp__md">{renderMarkdown(detail.body)}</div>{detail.attachments?.length ? <PortalMedia files={detail.attachments} /> : null}<time>{formatRelativeTime(detail.createdAt)}</time></article>
        {detail.messages.map((message) => <article key={message.id} className="pp__msg" data-from={message.from}><strong>{message.from === "studio" ? "Studio" : "You"}</strong><div className="pp__md">{renderMarkdown(message.body)}</div><time>{formatRelativeTime(message.createdAt)}</time></article>)}
      </div>
      {detail.status !== "closed" ? <form className="portal__panel pp__reply" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea value={reply} rows={3} maxLength={8000} placeholder="Reply" onChange={(event) => setReply(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
        <ClusterButton type="submit" variant="primary" busy={busy} disabled={!reply.trim()}>Send</ClusterButton>
        {error ? <p className="portal__error" role="alert">{error}</p> : null}
      </form> : <p className="portal__muted">This conversation is closed.</p>}
    </> : null}
  </section>;
}

const shortDate = (value: string | null) => value ? new Date(value).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : "";

/** How each project is going: progress, milestones and what's been delivered. */
function ClientProjects() {
  const [projects, setProjects] = useState<ClientProject[] | null>(null);
  useEffect(() => { void api<{ projects: ClientProject[] }>("/api/portal/client/projects").then((value) => setProjects(value.projects)).catch(() => setProjects([])); }, []);
  if (projects === null) return <section className="portal__page"><p className="portal__empty">Loading…</p></section>;
  if (!projects.length) return <section className="portal__page"><header className="portal__page-head"><h1>Projects</h1></header><p className="portal__empty">The studio hasn't added you to a project yet.</p></section>;
  return <section className="portal__page cp__projects">
    <header className="portal__page-head"><h1>Projects</h1></header>
    {projects.map((project) => {
      const share = project.progress.total ? Math.round((project.progress.done / project.progress.total) * 100) : 0;
      const next = project.milestones.find((row) => !row.past);
      return <article key={project.id} className="portal__panel cp__project">
        <header><i className="cp__swatch" style={{ background: project.color || "var(--accent)" }} /><h2>{project.name}</h2><span className="portal__muted">{project.targetDate ? `Due ${shortDate(project.targetDate)}` : ""}</span></header>
        <div className="cp__progress"><div><b>{share}%</b><small>{project.progress.done} of {project.progress.total} tasks done</small></div><i><i style={{ width: `${share}%` }} /></i></div>
        {project.milestones.length ? <div className="cp__section"><h3>Milestones{next ? <small>Next: {next.title} · {shortDate(next.date)}</small> : null}</h3>
          <ol className="cp__milestones">{project.milestones.map((row) => <li key={row.id} data-past={row.past || undefined}><i /><span>{row.title}</span><time>{shortDate(row.date)}</time></li>)}</ol>
        </div> : null}
        <div className="cp__section"><h3>Deliveries</h3>
          {project.deliveries.length ? <ul className="cp__deliveries">{project.deliveries.map((row) => <li key={row.id}><details>
            <summary><strong>{row.title}</strong><span className="portal__muted">{[row.version, row.platform, shortDate(row.publishedAt)].filter(Boolean).join(" · ")}</span></summary>
            {row.notes ? <div className="pp__md">{renderMarkdown(row.notes)}</div> : null}
            {row.features.length ? <><h4>New</h4><ul>{row.features.map((item, index) => <li key={index}>{item}</li>)}</ul></> : null}
            {row.fixes.length ? <><h4>Fixed</h4><ul>{row.fixes.map((item, index) => <li key={index}>{item}</li>)}</ul></> : null}
          </details></li>)}</ul> : <p className="portal__muted">Nothing delivered yet.</p>}
        </div>
      </article>;
    })}
  </section>;
}
