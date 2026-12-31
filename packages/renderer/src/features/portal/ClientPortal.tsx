import { CLUSTER_TICKET_ACTIVE } from "@cluster/shared";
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
import { PortalThemeToggle } from "./portal-theme";
import { PacketsToRead, PortalPackets, usePortalPackets } from "./PortalPackets";
import { sendFiles, type TicketMessage } from "./player/player-api";
import { FilePicker, KIND, Status } from "./player/player-parts";
import { Files } from "./player/PlayerTicket";
import "./player/player.css";
import { ClusterStudioMark } from "../../components/ClusterStudioMark";
import { ClientSponsorships, type SponsorView } from "./ClientSponsorships";

type Card = { title: string; stage: string; done: boolean; archived: boolean } | null;
type Row = { number: number; code: string; kind: string; title: string; status: string; statusLabel: string; tone: string; lastActivityAt: string; studioReplied: boolean; ticket: Card };
type Detail = Row & { messages: TicketMessage[] };
type View = "home" | "projects" | "packets" | "sponsorships" | "requests" | "announcements";
type ClientProject = { id: string; name: string; color: string | null; status: string; targetDate: string | null; progress: { done: number; total: number }; milestones: Array<{ id: string; title: string; date: string; past: boolean }>; deliveries: Array<{ id: string; title: string; version: string; platform: string; publishedAt: string | null; notes: string; features: string[]; fixes: string[] }> };
const VIEWS: Array<[View, string, ClusterIconName]> = [["home", "Home", "home"], ["projects", "Projects", "project"], ["packets", "Packets", "packet"], ["sponsorships", "Sponsorships", "video"], ["requests", "Requests", "ticket"], ["announcements", "Chat", "comment"]];

/** The client portal: send the studio requests and tickets, follow their
 *  status (and the tickets they became), talk it through, and read
 *  announcements meant for clients. */
export function ClientPortal({ context, onSignOut }: { context: PortalContext; onSignOut: () => void }) {
  const user = context.user!;
  const [view, setView] = useState<View>(() => { const hash = window.location.hash.slice(1) as View; return VIEWS.some(([id]) => id === hash) ? hash : "home"; });
  const [rows, setRows] = useState<Row[] | null>(null);
  const [openCode, setOpenCode] = useState<number | null>(null);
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
  const open = (code: number) => { setView("requests"); setComposing(false); setOpenCode(code); };
  const active = (rows || []).filter((row) => CLUSTER_TICKET_ACTIVE.includes(row.status));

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
      {view === "requests" ? composing ? <NewClientRequest onCancel={() => setComposing(false)} onCreated={(number) => { void load(); open(number); }} />
        : openCode ? <ClientThread number={openCode} onBack={() => { setOpenCode(null); void load(); }} />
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

function RequestList({ rows, onOpen }: { rows: Row[]; onOpen: (number: number) => void }) {
  return <ul className="pw-list cp__list">{rows.map((row) => <li key={row.number}><button type="button" className="pw-row" onClick={() => onOpen(row.number)}>
    <span className="pw-row__kind" data-kind={row.kind}><ClusterIcon name={KIND[row.kind]?.icon || "ticket"} /></span>
    <span className="pw-row__main"><strong>{row.title}</strong><small><b>{row.code}</b>{row.ticket ? <span>{row.ticket.done ? "Work done" : row.ticket.stage}</span> : null}<time>{formatRelativeTime(row.lastActivityAt)}</time></small></span>
    {row.studioReplied && CLUSTER_TICKET_ACTIVE.includes(row.status) ? <i className="pw-dot" aria-label="The studio replied" /> : null}<Status ticket={row} />
  </button></li>)}</ul>;
}

const CLIENT_KINDS = ["request", "bug", "support"] as const;
function NewClientRequest({ onCancel, onCreated }: { onCancel: () => void; onCreated: (number: number) => void }) {
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]), [draft, setDraft] = useState({ kind: "request" as string, title: "", body: "", projectId: "" }), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [progress, setProgress] = useState<number | null>(null), [error, setError] = useState("");
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  useEffect(() => { void api<{ projects: Array<{ id: string; name: string }> }>("/api/portal/client/projects").then((value) => { setProjects(value.projects); if (value.projects.length === 1) setDraft((current) => ({ ...current, projectId: value.projects[0]!.id })); }).catch(() => undefined); }, []);
  async function send() {
    if (busy) return;
    if (draft.title.trim().length < 3 || !draft.body.trim()) { setError("Add a title and some details."); return; }
    setBusy(true); setError("");
    try {
      const result = await api<{ number: number; uploads: Array<{ id: string; name: string }> }>("/api/portal/client/requests", { method: "POST", body: JSON.stringify({ ...draft, files: files.map((file) => ({ name: file.name, type: file.type, size: file.size })) }) });
      if (result.uploads.length) await sendFiles((id, offset) => `/api/portal/client/requests/${result.number}/files/${id}?offset=${offset}`, result.uploads, files, setProgress);
      onCreated(result.number);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send."); } finally { setBusy(false); setProgress(null); }
  }
  return <section className="pw-page pw-page--narrow">
    <header className="pw-page__head"><button type="button" className="pw-back" onClick={onCancel} aria-label="Back"><ClusterIcon name="chevron-left" /></button><h1>New request</h1></header>
    <form className="pw-card pw-form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <div className="pw-kinds" role="tablist">{CLIENT_KINDS.map((kind) => <button key={kind} type="button" role="tab" aria-selected={draft.kind === kind} onClick={() => set({ kind })}><ClusterIcon name={KIND[kind]!.icon} />{KIND[kind]!.label}</button>)}</div>
      {projects.length ? <label><span>Project</span><select value={draft.projectId} onChange={(event) => set({ projectId: event.target.value })}><option value="">None in particular</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label> : null}
      <label><span>Title</span><input value={draft.title} maxLength={120} onChange={(event) => set({ title: event.target.value })} /></label>
      <label><span>Details</span><textarea value={draft.body} rows={6} maxLength={8000} onChange={(event) => set({ body: event.target.value })} /></label>
      <FilePicker files={files} onChange={setFiles} onError={setError} pdf />
      {progress !== null ? <div className="pw-progress"><i style={{ width: `${progress}%` }} /></div> : null}{error ? <p className="pw-error" role="alert">{error}</p> : null}
      <footer><ClusterButton type="submit" variant="primary" busy={busy}>Send</ClusterButton></footer>
    </form>
  </section>;
}

function ClientThread({ number, onBack }: { number: number; onBack: () => void }) {
  const [detail, setDetail] = useState<Detail | null>(null), [reply, setReply] = useState(""), [files, setFiles] = useState<File[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const load = useCallback(() => api<Detail>(`/api/portal/client/requests/${number}`).then(setDetail).catch(() => setError("That request isn't available.")), [number]);
  useEffect(() => { void load(); const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000); return () => window.clearInterval(timer); }, [load]);
  async function send() {
    if (busy || (!reply.trim() && !files.length)) return;
    setBusy(true); setError("");
    try {
      const result = await api<{ uploads: Array<{ id: string; name: string }> }>(`/api/portal/client/requests/${number}/messages`, { method: "POST", body: JSON.stringify({ body: reply.trim(), files: files.map((file) => ({ name: file.name, type: file.type, size: file.size })) }) });
      const failed = await sendFiles((id, offset) => `/api/portal/client/requests/${number}/files/${id}?offset=${offset}`, result.uploads, files, () => undefined);
      if (failed.length) setError(`${failed.join(", ")} didn't upload.`);
      setReply(""); setFiles([]); await load();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send."); } finally { setBusy(false); }
  }
  return <section className="pw-page">
    <header className="pw-page__head"><button type="button" className="pw-back" aria-label="Back" onClick={onBack}><ClusterIcon name="chevron-left" /></button><div>{detail ? <small className="pw-kicker" data-kind={detail.kind}><ClusterIcon name={KIND[detail.kind]?.icon || "ticket"} />{KIND[detail.kind]?.label}<code>{detail.code}</code></small> : null}<h1>{detail?.title || ""}</h1></div>{detail ? <Status ticket={detail} /> : null}</header>
    {error && !detail ? <p className="pw-empty">{error}</p> : null}
    {detail ? <>
      {detail.ticket ? <p className="cp__ticket"><ClusterIcon name="board" /><strong>{detail.ticket.title}</strong>{detail.ticket.done ? "Done" : detail.ticket.stage}</p> : null}
      <section className="pw-card pw-thread">{detail.messages.map((message) => <article key={message.id} data-from={message.from}><small>{message.from === "studio" ? "Studio" : "You"}<time>{formatRelativeTime(message.at)}</time></small>{message.body ? <p>{message.body}</p> : null}<Files message={message} /></article>)}
        {detail.status !== "closed" ? <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <textarea value={reply} rows={3} maxLength={8000} placeholder="Write a reply" onChange={(event) => setReply(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
          {error ? <p className="pw-error" role="alert">{error}</p> : null}
          <footer><FilePicker files={files} onChange={setFiles} onError={setError} pdf /><ClusterButton type="submit" variant="primary" size="compact" busy={busy} disabled={!reply.trim() && !files.length}>Send</ClusterButton></footer>
        </form> : <p className="pw-empty">This one is closed.</p>}</section>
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
