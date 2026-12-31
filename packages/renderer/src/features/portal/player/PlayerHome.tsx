import { useEffect, useMemo, useState } from "react";
import { api } from "../../../core/api";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterButton } from "../../../components/ClusterButton";
import { savedTickets, type PortalHome, type PublicTicket } from "./player-api";
import { LookUp } from "./PlayerPortal";
import { Cover, Faq, KIND, NewsList, TicketRow, type Go } from "./player-parts";

export function PlayerHome({ home, go }: { home: PortalHome; base: string; go: Go }) {
  const featured = home.projects.find((project) => project.id === home.featuredProjectId) || null, kinds = (["bug", "idea", "support"] as const).filter((kind) => home.types[kind]);
  return <div className="pw-home">
    <Cover className="pw-hero" path={featured?.cover || null} color={featured?.color || null} width={1920}>
      <div><h1>{home.tagline || home.studioName}</h1>{featured ? <button type="button" className="pw-hero__project" onClick={() => go(`/p/${featured.id}`)}>{featured.logo ? <Cover className="pw-logo" path={featured.logo} color={featured.color} width={96} /> : null}<span><strong>{featured.name}</strong>{featured.summary ? <small>{featured.summary}</small> : null}</span><ClusterIcon name="chevron-right" /></button> : null}</div>
    </Cover>
    {home.paused ? <p className="pw-notice"><ClusterIcon name="pause" />{home.paused}</p> : null}
    <section className="pw-ask">
      {home.paused ? null : <div className="pw-ask__kinds">{kinds.map((kind) => <button key={kind} type="button" data-kind={kind} onClick={() => go(`/new/${kind}`)}><ClusterIcon name={KIND[kind]!.icon} /><span>{KIND[kind]!.ask}</span></button>)}{home.contact ? <button type="button" data-kind="contact" onClick={() => go("/contact")}><ClusterIcon name="mail" /><span>Contact us</span></button> : null}</div>}
      <LookUp go={go} />
    </section>
    <YourTickets go={go} />
    {home.projects.length > (featured ? 1 : 0) ? <section className="pw-block"><h2>Projects</h2><div className="pw-projects">{home.projects.map((project) => <button key={project.id} type="button" onClick={() => go(`/p/${project.id}`)}><Cover path={project.cover} color={project.color} width={480}>{project.logo ? <Cover className="pw-logo" path={project.logo} color={project.color} width={96} /> : null}</Cover><strong>{project.name}</strong>{project.summary ? <small>{project.summary}</small> : null}</button>)}</div></section> : null}
    {home.join ? <button type="button" className="pw-join" onClick={() => go("/join")}><Cover path={home.join.cover} color={null} width={960} /><span><strong>Join the studio</strong><small>{home.join.open ? home.join.intro.split("\n")[0] || home.join.title : "Applications are closed right now"}</small></span><ClusterIcon name="chevron-right" /></button> : null}
    {home.forms.length ? <section className="pw-block"><h2>Forms</h2><div className="pw-forms">{home.forms.map((form) => <button key={form.key} type="button" onClick={() => go(`/f/${form.key}`)}><ClusterIcon name="list" /><span><strong>{form.title}</strong>{form.description ? <small>{form.description}</small> : null}</span><ClusterIcon name="chevron-right" /></button>)}</div></section> : null}
    {home.types.bug || home.types.idea ? <TicketList go={go} projects={home.projects} /> : null}
    <NewsList items={home.news} /><Faq entries={home.faq} />
    {home.archive.length ? <section className="pw-block"><h2>Earlier work</h2><div className="pw-archive">{home.archive.map((project) => <span key={project.id}><Cover path={project.cover} color={project.color} width={96} />{project.name}<time>{new Date(project.archivedAt).getFullYear()}</time></span>)}</div></section> : null}
  </div>;
}

/** Tickets sent from this browser, and whether the studio answered since. */
function YourTickets({ go }: { go: Go }) {
  const [tickets, setTickets] = useState<PublicTicket[]>([]), saved = useMemo(savedTickets, []);
  useEffect(() => { if (saved.length) void api<{ tickets: PublicTicket[] }>("/api/portal/public/tickets/mine", { method: "POST", body: JSON.stringify({ items: saved.map(({ number, key }) => ({ number, key })) }) }).then((value) => setTickets(value.tickets)).catch(() => undefined); }, [saved]);
  const seen = new Map(saved.map((entry) => [entry.number, entry.seenAt || ""]));
  return tickets.length ? <section className="pw-block"><h2>Yours</h2><ul className="pw-list">{tickets.map((ticket) => <TicketRow key={ticket.number} ticket={ticket} project unread={Boolean(ticket.repliedAt && ticket.repliedAt > (seen.get(ticket.number) || ""))} go={go} />)}</ul></section> : null;
}

/** What players reported and asked for, with where each one stands. */
export function TicketList({ go, projectId, projects = [], onAsk }: { go: Go; projectId?: string; projects?: PortalHome["projects"]; onAsk?: () => void }) {
  const [filter, setFilter] = useState({ kind: "", show: "open", project: "", sort: "recent", q: "" });
  const [state, setState] = useState<{ tickets: PublicTicket[]; more: boolean; counts: { open: number; done: number } } | null>(null);
  const query = (offset: number) => `/api/portal/public/tickets?${new URLSearchParams({ show: filter.show, sort: filter.sort, offset: String(offset), ...(filter.kind ? { kind: filter.kind } : {}), ...(filter.q.trim() ? { q: filter.q.trim() } : {}), ...(projectId || filter.project ? { projectId: projectId || filter.project } : {}) })}`;
  useEffect(() => { let current = true; const timer = setTimeout(() => void api<NonNullable<typeof state>>(query(0)).then((value) => { if (current) setState(value); }).catch(() => undefined), filter.q ? 300 : 0); return () => { current = false; clearTimeout(timer); }; }, [filter, projectId]);
  const set = (patch: Partial<typeof filter>) => setFilter({ ...filter, ...patch }), touched = Boolean(filter.q || filter.kind || filter.project);
  if (!state || (!touched && !state.counts.open && !state.counts.done)) return onAsk && state ? <section className="pw-block"><h2>Bugs and ideas</h2><p className="pw-empty">Nothing yet. <button type="button" className="pw-link" onClick={onAsk}>Be the first</button></p></section> : null;
  return <section className="pw-block"><header className="pw-block__head"><h2>Bugs and ideas</h2>
      <div className="pw-seg">{[["open", "Open", state.counts.open], ["done", "Done", state.counts.done]].map(([id, label, count]) => <button key={id} type="button" aria-pressed={filter.show === id} onClick={() => set({ show: String(id) })}>{label}<i>{count}</i></button>)}</div></header>
    <div className="pw-filters"><label className="pw-find"><ClusterIcon name="search" /><input value={filter.q} placeholder="Search" aria-label="Search tickets" onChange={(event) => set({ q: event.target.value })} /></label>
      <select value={filter.kind} aria-label="Type" onChange={(event) => set({ kind: event.target.value })}><option value="">Everything</option><option value="bug">Bugs</option><option value="idea">Ideas</option></select>
      {!projectId && projects.length > 1 ? <select value={filter.project} aria-label="Project" onChange={(event) => set({ project: event.target.value })}><option value="">All projects</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select> : null}
      <select value={filter.sort} aria-label="Order" onChange={(event) => set({ sort: event.target.value })}><option value="recent">Latest change</option><option value="votes">Most votes</option><option value="new">Newest</option></select></div>
    {state.tickets.length ? <ul className="pw-list">{state.tickets.map((ticket) => <TicketRow key={ticket.number} ticket={ticket} project={!projectId} go={go} />)}</ul> : <p className="pw-empty">{touched ? "No matches" : filter.show === "open" ? "Nothing open" : "Nothing done yet"}</p>}
    {state.more ? <ClusterButton variant="quiet" onClick={() => void api<NonNullable<typeof state>>(query(state.tickets.length)).then((next) => setState({ ...next, tickets: [...state.tickets, ...next.tickets] }))}>Show more</ClusterButton> : null}
  </section>;
}
