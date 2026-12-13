import { useCallback, useEffect, useState } from "react";
import { api, API_URL } from "../../core/api";
import { renderMarkdown } from "../../core/markdown";
import { formatRelativeTime } from "../../core/format";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { StudioFormRunner, type StudioFormDocument } from "../studio-systems/StudioFormRunner";
import type { PortalContext } from "./portal-context";
import { PortalThemeToggle } from "./portal-theme";
import { PortalComposer, type PortalProject, type PortalSubmitResult } from "./PortalRequestForm";
import { ClusterStudioMark } from "../../components/ClusterStudioMark";

type Saved = { code: string; key: string; title: string; kind: string };
type Ticket = { code: string; kind: string; title: string; body: string; status: string; stage: string | null; createdAt: string; attachments: Array<{ id: string; name: string; type: string; url: string }>; messages: Array<{ id: string; from: "studio" | "you"; body: string; createdAt: string }> };
type Application = { id: string; key: string; title: string; description?: string | null; versions?: StudioFormDocument["version"][] };
type Page = { name: "home" } | { name: "apply"; key?: string } | { name: "ticket"; code: string; key: string };
type News = { id: string; title: string; body: string; publishedAt: string };
type Project = PortalProject & { color?: string | null };

const STATUS: Record<string, string> = { open: "Open", in_progress: "In progress", waiting: "Waiting on you", resolved: "Resolved", closed: "Closed" };
const STORE = "cluster.portal.requests";
const readSaved = (): Saved[] => { try { const value = JSON.parse(localStorage.getItem(STORE) || "[]"); return Array.isArray(value) ? value : []; } catch { return []; } };
const remember = (entry: Saved) => { try { localStorage.setItem(STORE, JSON.stringify([entry, ...readSaved().filter((item) => item.code !== entry.code)].slice(0, 20))); } catch { /* private mode */ } };

/** The player portal: no account. Players report bugs, ask for help, send
 *  feedback, apply, and follow each conversation by its code and key. */
export function PlayerPortal({ context, base, onSignIn }: { context: PortalContext; base: string; onSignIn?: () => void }) {
  const [page, setPageState] = useState<Page>(() => pageFromLocation(base));
  const [news, setNews] = useState<News[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [archive, setArchive] = useState<Array<Project & { archivedAt: string }>>([]);
  const [applications, setApplications] = useState<Application[] | null>(null);
  const setPage = useCallback((next: Page) => {
    const path = next.name === "ticket" ? `${base}/t/${next.code}#k=${next.key}` : `${base || "/"}`;
    window.history.pushState(null, "", path);
    setPageState(next);
    window.scrollTo({ top: 0 });
  }, [base]);
  useEffect(() => { const back = () => setPageState(pageFromLocation(base)); window.addEventListener("popstate", back); return () => window.removeEventListener("popstate", back); }, [base]);
  useEffect(() => {
    document.title = `${context.studioName} · Community`;
    void api<{ announcements: News[]; projects: Project[]; archive: Array<Project & { archivedAt: string }> }>("/api/portal/public/home").then((value) => { setNews(value.announcements); setProjects(value.projects || []); setArchive(value.archive || []); }).catch(() => undefined);
    void api<{ applications: Application[] }>("/api/public/v1/studio-cover").then((value) => setApplications(value.applications)).catch(() => setApplications([]));
  }, []);

  return <div className="portal" data-audience="player">
    <header className="portal__bar">
      <button type="button" className="portal__brand--link" onClick={() => setPage({ name: "home" })}><ClusterStudioMark className="portal__brand" studioName={context.studioName} studioLogoUrl={context.studioLogoUrl} /></button>
      <span className="portal__spacer" />
      <PortalThemeToggle />
      {context.user ? <span className="portal__muted">Signed in as {context.user.name}</span> : onSignIn ? <ClusterButton size="compact" variant="quiet" onClick={onSignIn}>Sign in</ClusterButton> : null}
    </header>
    <main className="portal__main portal__main--narrow">
      {page.name === "home" ? <PlayerHome news={news} projects={projects} archive={archive} applications={applications || []} go={setPage} /> : null}
      {page.name === "apply" ? <Apply applications={applications} initialKey={page.key} onBack={() => setPage({ name: "home" })} onCreated={(saved) => { remember(saved); setPage({ name: "ticket", code: saved.code, key: saved.key }); }} /> : null}
      {page.name === "ticket" ? <TicketView code={page.code} secret={page.key} onBack={() => setPage({ name: "home" })} /> : null}
    </main>
  </div>;
}

function pageFromLocation(base: string): Page {
  const path = window.location.pathname.slice(base.length);
  const match = /^\/t\/([A-Z0-9-]{4,20})$/i.exec(path);
  const key = new URLSearchParams(window.location.hash.slice(1)).get("k") || "";
  return match && key ? { name: "ticket", code: match[1].toUpperCase(), key } : { name: "home" };
}

/** A request link pasted into search opens that request. */
function linkedRequest(value: string) {
  try {
    const url = new URL(value.trim());
    const match = /\/t\/([A-Z0-9-]{4,20})$/i.exec(url.pathname);
    const key = new URLSearchParams(url.hash.slice(1)).get("k");
    return match && key ? { code: match[1].toUpperCase(), key } : null;
  } catch { return null; }
}

function PlayerHome({ news, projects, archive, applications, go }: { news: News[]; projects: Project[]; archive: Array<Project & { archivedAt: string }>; applications: Application[]; go: (page: Page) => void }) {
  const [saved, setSaved] = useState(readSaved);
  const [query, setQuery] = useState("");
  const [projectId, setProjectId] = useState<string | undefined>();
  const [notice, setNotice] = useState("");
  const needle = query.trim().toLowerCase();
  const linked = linkedRequest(query);
  const hit = (text: string) => !needle || text.toLowerCase().includes(needle);
  const shownSaved = saved.filter((item) => hit(`${item.code} ${item.title}`));
  const shownNews = news.filter((item) => hit(`${item.title} ${item.body}`));
  const shownProjects = projects.filter((project) => hit(project.name));
  const shownArchive = archive.filter((project) => hit(project.name));
  const shownApplications = applications.filter((item) => hit(`${item.title} ${item.description || ""}`));
  return <div className="pp">
    <label className="pp__search"><ClusterIcon name="search" /><input value={query} placeholder="Search, or paste a request link" aria-label="Search" onChange={(event) => setQuery(event.target.value)} />
      {query ? <button type="button" aria-label="Clear" onClick={() => setQuery("")}><ClusterIcon name="close" /></button> : null}</label>
    {linked ? <button type="button" className="pp__open" onClick={() => go({ name: "ticket", ...linked })}><ClusterIcon name="ticket" />Open request {linked.code}<ClusterIcon name="chevron-right" /></button> : null}
    {notice ? <p className="pp__notice" role="status">{notice}</p> : null}
    <div id="pp-composer"><PortalComposer kinds={["bug", "help", "feedback"]} projects={projects} projectId={projectId} contact
      onSubmit={(payload) => api<PortalSubmitResult>("/api/portal/public/requests", { method: "POST", body: JSON.stringify(payload) })}
      attachmentTarget={(result) => ({ base: `/api/portal/public/requests/${result.code}/attachments`, query: `&key=${encodeURIComponent(result.key || "")}` })}
      onDone={(result, title, kind, failed) => {
        if (!result.key) return;
        const entry = { code: result.code, key: result.key, title, kind };
        remember(entry); setSaved(readSaved());
        if (failed) setNotice(`Sent as ${result.code}, but the files didn't upload.`);
        else go({ name: "ticket", code: result.code, key: result.key });
      }} /></div>
    {shownApplications.length ? <nav className="pp__apps" aria-label="Applications">{shownApplications.map((item) => <button key={item.key} type="button" className="pp__apply" onClick={() => go({ name: "apply", key: item.key })}>
      <ClusterIcon name="users" /><span><strong>{item.title}</strong>{item.description ? <small>{item.description}</small> : null}</span><ClusterIcon name="chevron-right" />
    </button>)}</nav> : null}
    {shownProjects.length ? <section className="pp__section"><h2>Projects</h2>
      <div className="pp__tiles">{shownProjects.map((project) => <button key={project.id} type="button" aria-pressed={projectId === project.id} onClick={() => { setProjectId(project.id); document.getElementById("pp-composer")?.scrollIntoView({ behavior: "smooth", block: "center" }); }}>
        <i style={{ background: project.color || "var(--portal-accent)" }} /><span>{project.name}</span></button>)}</div>
    </section> : null}
    {shownSaved.length ? <section className="pp__section"><h2>Your requests</h2>
      <ul className="pp__list">{shownSaved.map((item) => <li key={item.code}><button type="button" onClick={() => go({ name: "ticket", code: item.code, key: item.key })}><code>{item.code}</code><span>{item.title}</span><ClusterIcon name="chevron-right" /></button></li>)}</ul>
    </section> : null}
    {shownNews.length ? <section className="pp__section"><h2>News</h2>
      {shownNews.map((item) => <article key={item.id} className="pp__news"><header><strong>{item.title}</strong><time>{formatRelativeTime(item.publishedAt)}</time></header><div className="pp__md">{renderMarkdown(item.body)}</div></article>)}
    </section> : null}
    {shownArchive.length ? <section className="pp__section"><h2>Archive</h2>
      <div className="pp__tiles pp__tiles--archive">{shownArchive.map((project) => <div key={project.id}><i style={{ background: project.color || "var(--portal-accent)" }} /><span>{project.name}</span><time>{new Date(project.archivedAt).getFullYear()}</time></div>)}</div>
    </section> : null}
    {needle && !linked && !shownSaved.length && !shownNews.length && !shownProjects.length && !shownArchive.length && !shownApplications.length ? <p className="portal__empty">No matches</p> : null}
  </div>;
}

function Apply({ applications, initialKey = "", onBack, onCreated }: { applications: Application[] | null; initialKey?: string; onBack: () => void; onCreated: (saved: Saved) => void }) {
  const [key, setKey] = useState(initialKey);
  const [privacy, setPrivacy] = useState(false);
  useEffect(() => { if (applications?.length && !applications.some((item) => item.key === key)) setKey(applications[0].key); }, [applications]);
  const selected = applications?.find((item) => item.key === key) || null;
  const version = selected?.versions?.[0] || null;
  const document: StudioFormDocument | null = selected && version ? { form: { id: selected.id, key: selected.key, title: selected.title, description: selected.description } as StudioFormDocument["form"], version } : null;
  return <section className="portal__page">
    <header className="portal__page-head"><button type="button" className="pp__back" aria-label="Back" onClick={onBack}><ClusterIcon name="chevron-left" /></button><h1>{selected?.title || "Apply"}</h1></header>
    {selected?.description ? <p className="portal__muted">{selected.description}</p> : null}
    {applications === null ? <p className="portal__empty">Loading…</p> : !document ? <p className="portal__empty">No open applications right now.</p> : <div className="portal__panel">
      <StudioFormRunner drafts={false} showHeading={false} document={document} submitLabel="Submit application"
        beforeSubmit={<label className="pp__consent"><input type="checkbox" checked={privacy} onChange={(event) => setPrivacy(event.target.checked)} /> I consent to the studio using this information to review my application.</label>}
        submit={async (payload) => {
        if (!privacy) throw new Error("Confirm the privacy notice before submitting your application.");
        const result = await api<{ code?: string; key?: string; confirmationMessage?: string }>(`/api/public/v1/applications/${document.form.key}/submissions`, { method: "POST", body: JSON.stringify({ ...payload, privacyAccepted: true, website: "" }) });
        if (result.code && result.key) onCreated({ code: result.code, key: result.key, title: document.form.title, kind: "application" });
        return result;
      }} />
    </div>}
  </section>;
}

function TicketView({ code, secret, onBack }: { code: string; secret: string; onBack: () => void }) {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [error, setError] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Ticket>(`/api/portal/public/requests/${code}?key=${encodeURIComponent(secret)}`).then((value) => { setTicket(value); setError(""); }).catch(() => setError("We couldn't find that request. Check the link.")), [code, secret]);
  useEffect(() => { void load(); const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000); return () => window.clearInterval(timer); }, [load]);
  async function send() {
    if (!reply.trim()) return;
    setBusy(true);
    try { await api(`/api/portal/public/requests/${code}/messages`, { method: "POST", body: JSON.stringify({ key: secret, body: reply.trim() }) }); setReply(""); await load(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send."); }
    finally { setBusy(false); }
  }
  const link = `${window.location.origin}${window.location.pathname}#k=${secret}`;
  return <section className="portal__page">
    <header className="portal__page-head"><button type="button" className="pp__back" onClick={onBack}><ClusterIcon name="chevron-left" /></button><h1>{ticket?.title || code}</h1>
      {ticket ? <span className="pp__status" data-status={ticket.status}>{ticket.stage || STATUS[ticket.status] || ticket.status}</span> : null}
    </header>
    {error && !ticket ? <p className="portal__empty">{error}</p> : null}
    {ticket ? <>
      <p className="pp__keep"><code>{ticket.code}</code><button type="button" onClick={() => void navigator.clipboard?.writeText(link)}>Copy link</button></p>
      <div className="portal__panel pp__thread">
        {ticket.body ? <article className="pp__msg" data-from="you"><div className="pp__md">{renderMarkdown(ticket.body)}</div>
          {ticket.attachments?.length ? <PortalMedia files={ticket.attachments} query={`?key=${encodeURIComponent(secret)}`} /> : null}
          <time>{formatRelativeTime(ticket.createdAt)}</time></article> : null}
        {ticket.kind === "application" && !ticket.messages.length ? <p className="portal__muted">Your application was received. The studio will reply here.</p> : null}
        {ticket.messages.map((message) => <article key={message.id} className="pp__msg" data-from={message.from}><strong>{message.from === "studio" ? "Studio" : "You"}</strong><div className="pp__md">{renderMarkdown(message.body)}</div><time>{formatRelativeTime(message.createdAt)}</time></article>)}
      </div>
      {ticket.status !== "closed" ? <form className="portal__panel pp__reply" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea value={reply} rows={3} maxLength={8000} placeholder="Reply" onChange={(event) => setReply(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } }} />
        <ClusterButton type="submit" variant="primary" busy={busy} disabled={!reply.trim()}>Send</ClusterButton>
        {error ? <p className="portal__error" role="alert">{error}</p> : null}
      </form> : <p className="portal__muted">This conversation is closed.</p>}
    </> : null}
  </section>;
}

/** Pictures and videos sent with a ticket. */
export function PortalMedia({ files, query = "" }: { files: Array<{ id: string; name: string; type: string; url: string }>; query?: string }) {
  return <div className="pp__media">{files.map((file) => file.type.startsWith("video/")
    ? <video key={file.id} src={`${API_URL}${file.url}${query}#t=0.1`} controls preload="metadata" playsInline crossOrigin="use-credentials" />
    : <a key={file.id} href={`${API_URL}${file.url}${query}`} target="_blank" rel="noreferrer"><img src={`${API_URL}${file.url}${query}`} alt={file.name} loading="lazy" crossOrigin="use-credentials" /></a>)}</div>;
}
