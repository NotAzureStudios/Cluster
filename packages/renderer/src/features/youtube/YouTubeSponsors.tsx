import { compact } from "../../components/ClusterCharts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterMultiSelect } from "../../components/ClusterMultiSelect";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { openClusterWorkNavigation } from "../workflow/work-navigation";

type Results = { videoId: string; title: string; views: number; views7d: number | null; likes: number; comments: number; ctr28d: number; avgViewPercent28d: number } | null;
type Deliverable = { id: string; kind: string; title: string; dueAt: string | null; status: string; projectId: string | null; projectName: string | null; videoId: string | null; draftUrl: string | null; draftNote: string | null; reviewNote: string | null; reviewedAt: string | null; results: Results };
type Invoice = { id: string; number: string | null; amountCents: number; dueAt: string | null; sentAt: string | null; paidAt: string | null; state: "draft" | "sent" | "overdue" | "paid" };
type Deal = { id: string; title: string; status: string; startsAt: string | null; endsAt: string | null; notes: string | null; valueCents?: number; currency?: string; deliverables: Deliverable[]; invoices?: Invoice[] };
type Sponsor = { id: string; name: string; website: string | null; notes: string | null; contacts: Array<{ id: string; name: string; username: string }>; deals: Deal[] };
type Data = { canEdit: boolean; canManage: boolean; sponsors: Sponsor[] };

export const DEAL_STATUS = [["negotiating", "Negotiating"], ["signed", "Signed"], ["live", "Live"], ["complete", "Complete"], ["cancelled", "Cancelled"]] as const;
export const DELIVERABLE_KIND = [["integration", "Integration"], ["dedicated", "Dedicated video"], ["short", "Short"], ["post", "Post"], ["other", "Other"]] as const;
export const DELIVERABLE_STATUS = [["planned", "Planned"], ["drafting", "Drafting"], ["review", "With sponsor"], ["changes", "Changes asked"], ["approved", "Approved"], ["published", "Published"]] as const;
const label = (list: readonly (readonly [string, string])[], value: string) => list.find(([key]) => key === value)?.[1] || value;
export const money = (cents: number, currency = "USD") => new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
const toCents = (value: string) => Math.round(Number(value.replace(/[^0-9.]/g, "")) * 100) || 0;
const dayValue = (value: string | null) => value ? new Date(value).toISOString().slice(0, 10) : "";
const fromDay = (value: string) => value ? new Date(`${value}T12:00:00`).toISOString() : null;
const shortDate = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";

/** Sponsors, their deals, what's owed to them and what they've paid. */
export function SponsorsPanel({ projects, videos }: { projects: Array<{ id: string; name: string }>; videos: Array<{ videoId: string; title: string }> }) {
  const [data, setData] = useState<Data | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const load = useCallback(() => api<Data>("/api/youtube/sponsors").then((result) => {
    setData(result);
    setSelected((current) => result.sponsors.some((sponsor) => sponsor.id === current) ? current : result.sponsors[0]?.id || "");
  }).catch((cause) => setError(apiErrorPresentation(cause).message)), []);
  useEffect(() => { void load(); }, [load]);
  const run = useCallback(async (work: () => Promise<unknown>) => {
    setError("");
    try { await work(); await load(); } catch (cause) { setError(apiErrorPresentation(cause).message); }
  }, [load]);
  async function addSponsor() {
    await run(async () => { const result = await api<{ id: string }>("/api/youtube/sponsors", { method: "POST", body: JSON.stringify({ name: name.trim() }) }); setSelected(result.id); });
    setName(""); setAdding(false);
  }
  if (!data) return error ? <p className="muted">{error}</p> : <p className="muted">Loading…</p>;
  const sponsor = data.sponsors.find((entry) => entry.id === selected) || null;
  const nextDue = (entry: Sponsor) => entry.deals.flatMap((deal) => deal.deliverables).filter((row) => row.dueAt && row.status !== "published").sort((a, b) => a.dueAt!.localeCompare(b.dueAt!))[0];
  return <div className="sp">
    <aside className="sp__list yt__panel">
      <header><strong>Sponsors <span className="muted">{data.sponsors.length}</span></strong>{data.canEdit ? <button type="button" className="yt__icon" aria-label="Add sponsor" title="Add sponsor" onClick={() => setAdding(true)}><ClusterIcon name="plus" /></button> : null}</header>
      {adding ? <form className="sp__inline" onSubmit={(event) => { event.preventDefault(); if (name.trim()) void addSponsor(); }}>
        <ClusterTextInput autoFocus aria-label="Sponsor name" placeholder="Sponsor name" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        <ClusterButton size="compact" variant="primary" type="submit" disabled={!name.trim()}>Add</ClusterButton>
      </form> : null}
      {!data.sponsors.length && !adding ? <p className="muted">No sponsors yet.</p> : null}
      <ul>{data.sponsors.map((entry) => {
        const due = nextDue(entry);
        const live = entry.deals.filter((deal) => ["signed", "live"].includes(deal.status)).length;
        return <li key={entry.id}><button type="button" aria-current={entry.id === selected || undefined} onClick={() => setSelected(entry.id)}>
          <strong>{entry.name}</strong>
          <small>{[live ? `${live} active` : entry.deals.length ? `${entry.deals.length} deal${entry.deals.length === 1 ? "" : "s"}` : "No deals", due ? `next ${shortDate(due.dueAt)}` : null].filter(Boolean).join(" · ")}</small>
        </button></li>;
      })}</ul>
    </aside>
    <div className="sp__detail">
      {error ? <p className="yt__error">{error}</p> : null}
      {sponsor ? <SponsorDetail key={sponsor.id} sponsor={sponsor} data={data} projects={projects} videos={videos} run={run} /> : <p className="yt__empty">Add a sponsor to track deals, deliverables and payments.</p>}
    </div>
  </div>;
}

type Run = (work: () => Promise<unknown>) => Promise<void>;
const send = (path: string, method: string, body?: unknown) => api(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

function SponsorDetail({ sponsor, data, projects, videos, run }: { sponsor: Sponsor; data: Data; projects: Array<{ id: string; name: string }>; videos: Array<{ videoId: string; title: string }>; run: Run }) {
  const [accounts, setAccounts] = useState<Array<{ id: string; name: string; username: string }> | null>(null);
  const [newDeal, setNewDeal] = useState("");
  useEffect(() => { if (data.canEdit) void api<{ accounts: Array<{ id: string; name: string; username: string }> }>("/api/youtube/sponsors/client-accounts").then((result) => setAccounts(result.accounts)).catch(() => setAccounts([])); }, [data.canEdit]);
  const edit = data.canEdit;
  return <>
    <section className="yt__panel sp__head">
      <header>
        {edit ? <ClusterTextInput className="sp__name" aria-label="Sponsor name" defaultValue={sponsor.name} maxLength={120} onBlur={(event) => { const value = event.target.value.trim(); if (value && value !== sponsor.name) void run(() => send(`/api/youtube/sponsors/${sponsor.id}`, "PATCH", { name: value })); }} /> : <strong>{sponsor.name}</strong>}
        {edit ? <ClusterButton size="compact" variant="quiet" onClick={() => void run(() => send(`/api/youtube/sponsors/${sponsor.id}`, "PATCH", { archived: true }))}>Archive</ClusterButton> : null}
      </header>
      <dl className="sp__facts">
        <div><dt>Website</dt><dd>{edit ? <ClusterTextInput aria-label="Website" type="url" placeholder="https://" defaultValue={sponsor.website || ""} onBlur={(event) => { const value = event.target.value.trim(); if (value !== (sponsor.website || "")) void run(() => send(`/api/youtube/sponsors/${sponsor.id}`, "PATCH", { website: value || null })); }} />
          : sponsor.website ? <a href={sponsor.website} target="_blank" rel="noreferrer">{sponsor.website.replace(/^https:\/\//, "")}</a> : "—"}</dd></div>
        <div><dt title="Client accounts that see this sponsor's deals in the client portal">Portal access</dt><dd>{edit && accounts
          ? <ClusterMultiSelect ariaLabel="Portal contacts" placeholder={accounts.length ? "Client accounts" : "No client accounts yet"} values={sponsor.contacts.map((contact) => contact.id)} options={accounts.map((account) => ({ value: account.id, label: `${account.name} · @${account.username}` }))}
              onChange={(userIds) => void run(() => send(`/api/youtube/sponsors/${sponsor.id}/contacts`, "PUT", { userIds }))} />
          : sponsor.contacts.length ? sponsor.contacts.map((contact) => contact.name).join(", ") : "Nobody"}</dd></div>
      </dl>
    </section>
    {sponsor.deals.map((deal) => <DealCard key={deal.id} deal={deal} data={data} projects={projects} videos={videos} run={run} />)}
    {edit ? <form className="sp__inline sp__adddeal" onSubmit={(event) => { event.preventDefault(); if (!newDeal.trim()) return; void run(() => send(`/api/youtube/sponsors/${sponsor.id}/deals`, "POST", { title: newDeal.trim() })); setNewDeal(""); }}>
      <ClusterTextInput aria-label="New deal" placeholder="New deal, e.g. Q1 integrations" value={newDeal} maxLength={160} onChange={(event) => setNewDeal(event.target.value)} />
      <ClusterButton size="compact" variant="secondary" type="submit" disabled={!newDeal.trim()}><ClusterIcon name="plus" />Add deal</ClusterButton>
    </form> : null}
  </>;
}

function DealCard({ deal, data, projects, videos, run }: { deal: Deal; data: Data; projects: Array<{ id: string; name: string }>; videos: Array<{ videoId: string; title: string }>; run: Run }) {
  const edit = data.canEdit;
  const patch = (body: Record<string, unknown>) => run(() => send(`/api/youtube/sponsor-deals/${deal.id}`, "PATCH", body));
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState("integration");
  const [due, setDue] = useState("");
  const [amount, setAmount] = useState("");
  const [invoiceDue, setInvoiceDue] = useState("");
  const done = deal.deliverables.filter((row) => row.status === "published").length;
  const invoiced = (deal.invoices || []).reduce((sum, invoice) => sum + invoice.amountCents, 0);
  const paid = (deal.invoices || []).filter((invoice) => invoice.paidAt).reduce((sum, invoice) => sum + invoice.amountCents, 0);
  const projectOptions = useMemo(() => [{ value: "", label: "No project" }, ...projects.map((project) => ({ value: project.id, label: project.name }))], [projects]);
  const videoOptions = useMemo(() => [{ value: "", label: "Not out yet" }, ...videos.map((video) => ({ value: video.videoId, label: video.title }))], [videos]);
  return <section className="yt__panel sp__deal">
    <header>
      <div className="sp__dealtitle">
        {edit ? <ClusterTextInput aria-label="Deal" defaultValue={deal.title} maxLength={160} onBlur={(event) => { const value = event.target.value.trim(); if (value && value !== deal.title) void patch({ title: value }); }} /> : <strong>{deal.title}</strong>}
        <small>{done}/{deal.deliverables.length} delivered{data.canManage && deal.valueCents ? ` · ${money(deal.valueCents, deal.currency)}` : ""}{data.canManage && invoiced ? ` · ${money(paid, deal.currency)} of ${money(invoiced, deal.currency)} paid` : ""}</small>
      </div>
      {edit ? <ClusterSelect ariaLabel="Deal status" value={deal.status} onChange={(status) => void patch({ status })} options={DEAL_STATUS.map(([value, text]) => ({ value, label: text }))} /> : <span className="sp__pill">{label(DEAL_STATUS, deal.status)}</span>}
    </header>
    {edit ? <div className="sp__row">
      <label><span>Starts</span><ClusterTextInput type="date" defaultValue={dayValue(deal.startsAt)} onBlur={(event) => { if (event.target.value !== dayValue(deal.startsAt)) void patch({ startsAt: fromDay(event.target.value) }); }} /></label>
      <label><span>Ends</span><ClusterTextInput type="date" defaultValue={dayValue(deal.endsAt)} onBlur={(event) => { if (event.target.value !== dayValue(deal.endsAt)) void patch({ endsAt: fromDay(event.target.value) }); }} /></label>
      {data.canManage ? <label><span>Value ({deal.currency})</span><ClusterTextInput inputMode="decimal" defaultValue={deal.valueCents ? String(deal.valueCents / 100) : ""} placeholder="0" onBlur={(event) => { const cents = toCents(event.target.value); if (cents !== deal.valueCents) void patch({ valueCents: cents }); }} /></label> : null}
    </div> : null}

    <table className="sp__table">
      <thead><tr><th>Deliverable</th><th>Due</th><th>Status</th><th>Project</th><th>Video</th><th aria-label="Actions" /></tr></thead>
      <tbody>{deal.deliverables.map((row) => <DeliverableRow key={row.id} row={row} edit={edit} projectOptions={projectOptions} videoOptions={videoOptions} run={run} />)}
        {!deal.deliverables.length ? <tr><td colSpan={6} className="muted">Nothing owed yet.</td></tr> : null}</tbody>
    </table>
    {edit ? <form className="sp__inline" onSubmit={(event) => { event.preventDefault(); if (!title.trim()) return; void run(() => send(`/api/youtube/sponsor-deals/${deal.id}/deliverables`, "POST", { title: title.trim(), kind, dueAt: fromDay(due) })); setTitle(""); setDue(""); }}>
      <ClusterSelect ariaLabel="Kind" value={kind} onChange={setKind} options={DELIVERABLE_KIND.map(([value, text]) => ({ value, label: text }))} />
      <ClusterTextInput aria-label="Deliverable" placeholder="e.g. 60s read in the March video" value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} />
      <ClusterTextInput aria-label="Due" type="date" value={due} onChange={(event) => setDue(event.target.value)} />
      <ClusterButton size="compact" variant="secondary" type="submit" disabled={!title.trim()}>Add</ClusterButton>
    </form> : null}

    {data.canManage ? <>
      <h4>Invoices</h4>
      {deal.invoices?.length ? <ul className="sp__invoices">{deal.invoices.map((invoice) => <li key={invoice.id} data-state={invoice.state}>
        <span><strong>{money(invoice.amountCents, deal.currency)}</strong><small>{[invoice.number ? `#${invoice.number}` : null, invoice.dueAt ? `due ${shortDate(invoice.dueAt)}` : null].filter(Boolean).join(" · ")}</small></span>
        <i>{invoice.state === "paid" ? `Paid ${shortDate(invoice.paidAt)}` : invoice.state === "overdue" ? "Overdue" : invoice.state === "sent" ? "Sent" : "Not sent"}</i>
        {!invoice.sentAt && !invoice.paidAt ? <ClusterButton size="compact" variant="quiet" onClick={() => void run(() => send(`/api/youtube/sponsor-invoices/${invoice.id}`, "PATCH", { sentAt: new Date().toISOString() }))}>Mark sent</ClusterButton> : null}
        {!invoice.paidAt ? <ClusterButton size="compact" variant="quiet" onClick={() => void run(() => send(`/api/youtube/sponsor-invoices/${invoice.id}`, "PATCH", { paidAt: new Date().toISOString() }))}>Mark paid</ClusterButton>
          : <ClusterButton size="compact" variant="quiet" onClick={() => void run(() => send(`/api/youtube/sponsor-invoices/${invoice.id}`, "PATCH", { paidAt: null }))}>Undo paid</ClusterButton>}
        <button type="button" className="yt__icon" aria-label="Delete invoice" title="Delete" onClick={() => void run(() => send(`/api/youtube/sponsor-invoices/${invoice.id}`, "DELETE"))}><ClusterIcon name="close" /></button>
      </li>)}</ul> : <p className="muted">No invoices.</p>}
      <form className="sp__inline" onSubmit={(event) => { event.preventDefault(); const cents = toCents(amount); if (!cents) return; void run(() => send(`/api/youtube/sponsor-deals/${deal.id}/invoices`, "POST", { amountCents: cents, dueAt: fromDay(invoiceDue) })); setAmount(""); setInvoiceDue(""); }}>
        <ClusterTextInput aria-label="Amount" inputMode="decimal" placeholder={`Amount (${deal.currency})`} value={amount} onChange={(event) => setAmount(event.target.value)} />
        <ClusterTextInput aria-label="Invoice due" type="date" value={invoiceDue} onChange={(event) => setInvoiceDue(event.target.value)} />
        <ClusterButton size="compact" variant="secondary" type="submit" disabled={!toCents(amount)}>Add invoice</ClusterButton>
      </form>
    </> : null}
  </section>;
}

function DeliverableRow({ row, edit, projectOptions, videoOptions, run }: { row: Deliverable; edit: boolean; projectOptions: Array<{ value: string; label: string }>; videoOptions: Array<{ value: string; label: string }>; run: Run }) {
  const patch = (body: Record<string, unknown>) => run(() => send(`/api/youtube/sponsor-deliverables/${row.id}`, "PATCH", body));
  const [drafting, setDrafting] = useState(false);
  const [draftUrl, setDraftUrl] = useState(row.draftUrl || "");
  const [draftNote, setDraftNote] = useState(row.draftNote || "");
  return <>
    <tr data-status={row.status}>
      <td><strong>{row.title}</strong><small>{label(DELIVERABLE_KIND, row.kind)}{row.results ? ` · ${compact(row.results.views)} views` : ""}</small></td>
      <td>{edit ? <ClusterTextInput aria-label="Due" type="date" defaultValue={dayValue(row.dueAt)} onBlur={(event) => { if (event.target.value !== dayValue(row.dueAt)) void patch({ dueAt: fromDay(event.target.value) }); }} /> : shortDate(row.dueAt) || "—"}</td>
      <td>{edit ? <ClusterSelect ariaLabel="Status" value={row.status} onChange={(status) => status === "review" && !row.draftUrl ? setDrafting(true) : void patch({ status })} options={DELIVERABLE_STATUS.map(([value, text]) => ({ value, label: text }))} /> : <span className="sp__pill">{label(DELIVERABLE_STATUS, row.status)}</span>}</td>
      <td>{edit ? <ClusterSelect ariaLabel="Project" value={row.projectId || ""} onChange={(projectId) => void patch({ projectId: projectId || null })} options={projectOptions} />
        : row.projectId ? <button type="button" className="sp__link" onClick={() => openClusterWorkNavigation({ screen: "project", projectId: row.projectId! })}>{row.projectName}</button> : "—"}</td>
      <td>{edit ? <ClusterSelect ariaLabel="Video" value={row.videoId || ""} onChange={(videoId) => void patch({ videoId: videoId || null, ...(videoId ? { status: "published" } : {}) })} options={videoOptions} /> : row.results?.title || "—"}</td>
      <td>{edit ? <span className="sp__rowactions">
        <button type="button" className="yt__icon" aria-label="Draft for the sponsor" title="Send a draft to the sponsor" onClick={() => setDrafting(!drafting)}><ClusterIcon name="link" /></button>
        <button type="button" className="yt__icon" aria-label={`Remove ${row.title}`} title="Remove" onClick={() => void run(() => send(`/api/youtube/sponsor-deliverables/${row.id}`, "DELETE"))}><ClusterIcon name="close" /></button>
      </span> : null}</td>
    </tr>
    {row.reviewNote || (row.status === "approved" && row.reviewedAt) ? <tr className="sp__review" data-status={row.status}><td colSpan={6}><ClusterIcon name={row.status === "changes" ? "comment" : "check"} />{row.status === "changes" ? "Changes asked" : "Approved"}{row.reviewedAt ? ` ${shortDate(row.reviewedAt)}` : ""}{row.reviewNote ? `: ${row.reviewNote}` : ""}</td></tr> : null}
    {drafting ? <tr className="sp__draft"><td colSpan={6}><form className="sp__inline" onSubmit={(event) => { event.preventDefault(); void patch({ draftUrl: draftUrl.trim() || null, draftNote: draftNote.trim() || null, status: "review" }); setDrafting(false); }}>
      <ClusterTextInput aria-label="Draft link" type="url" placeholder="Unlisted video or file link (https://)" value={draftUrl} onChange={(event) => setDraftUrl(event.target.value)} required />
      <ClusterTextInput aria-label="Note for the sponsor" placeholder="Note for the sponsor (optional)" value={draftNote} maxLength={2000} onChange={(event) => setDraftNote(event.target.value)} />
      <ClusterButton size="compact" variant="primary" type="submit" disabled={!draftUrl.trim()}>Send for review</ClusterButton>
      <ClusterButton size="compact" variant="quiet" type="button" onClick={() => setDrafting(false)}>Cancel</ClusterButton>
    </form></td></tr> : null}
  </>;
}
