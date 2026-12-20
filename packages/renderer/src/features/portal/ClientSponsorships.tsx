import { useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextArea } from "../../components/ClusterTextArea";

type Results = { videoId: string; title: string; thumbnailUrl: string | null; publishedAt: string | null; views: number; views7d: number | null; likes: number; comments: number; ctr28d: number; avgViewPercent28d: number } | null;
type Deliverable = { id: string; kind: string; title: string; dueAt: string | null; status: string; draftUrl: string | null; draftNote: string | null; reviewNote: string | null; reviewedAt: string | null; results: Results };
type Invoice = { id: string; number: string | null; amountCents: number; dueAt: string | null; paidAt: string | null; state: "sent" | "overdue" | "paid" | "draft" };
type Deal = { id: string; title: string; status: string; startsAt: string | null; endsAt: string | null; valueCents: number; currency: string; deliverables: Deliverable[]; invoices: Invoice[] };
export type SponsorView = { id: string; name: string; deals: Deal[] };

const KIND: Record<string, string> = { integration: "Integration", dedicated: "Dedicated video", short: "Short", post: "Post", other: "Other" };
const STATUS: Record<string, string> = { planned: "Planned", drafting: "In production", review: "Your review", changes: "Being changed", approved: "Approved", published: "Live" };
const DEAL: Record<string, string> = { negotiating: "In talks", signed: "Signed", live: "Running", complete: "Complete" };
const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
const money = (cents: number, currency: string) => new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
const shortDate = (value: string | null) => value ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";

/** A sponsor's view of their deals: what's due and when, drafts to approve, how the videos did and what's been paid. */
export function ClientSponsorships({ sponsors, onChanged }: { sponsors: SponsorView[] | null; onChanged: () => void }) {
  if (sponsors === null) return <section className="portal__page"><p className="portal__empty">Loading…</p></section>;
  return <section className="portal__page sp-portal">
    <header className="portal__page-head"><h1>Sponsorships</h1></header>
    {sponsors.map((sponsor) => sponsor.deals.length ? sponsor.deals.map((deal) => <DealPanel key={deal.id} sponsor={sponsor.name} deal={deal} onChanged={onChanged} />)
      : <p key={sponsor.id} className="portal__empty">Nothing set up for {sponsor.name} yet.</p>)}
  </section>;
}

function DealPanel({ sponsor, deal, onChanged }: { sponsor: string; deal: Deal; onChanged: () => void }) {
  const live = deal.deliverables.filter((row) => row.results);
  const paid = deal.invoices.filter((invoice) => invoice.paidAt).reduce((sum, invoice) => sum + invoice.amountCents, 0);
  const billed = deal.invoices.reduce((sum, invoice) => sum + invoice.amountCents, 0);
  return <article className="portal__panel sp-portal__deal">
    <header>
      <div><h2>{deal.title}</h2><span className="portal__muted">{[sponsor, deal.startsAt ? `${shortDate(deal.startsAt)}${deal.endsAt ? ` – ${shortDate(deal.endsAt)}` : ""}` : null].filter(Boolean).join(" · ")}</span></div>
      <span className="sp-portal__pill">{DEAL[deal.status] || deal.status}</span>
    </header>
    {live.length ? <div className="sp-portal__totals">
      <div><b>{compact(live.reduce((sum, row) => sum + row.results!.views, 0))}</b><small>Views</small></div>
      <div><b>{compact(live.reduce((sum, row) => sum + row.results!.likes, 0))}</b><small>Likes</small></div>
      <div><b>{compact(live.reduce((sum, row) => sum + row.results!.comments, 0))}</b><small>Comments</small></div>
      <div><b>{live.length}/{deal.deliverables.length}</b><small>Live</small></div>
    </div> : null}
    <div className="cp__section"><h3>Deliverables</h3>
      {deal.deliverables.length ? <ul className="sp-portal__list">{deal.deliverables.map((row) => <DeliverableItem key={row.id} row={row} onChanged={onChanged} />)}</ul> : <p className="portal__muted">Nothing scheduled yet.</p>}
    </div>
    {deal.invoices.length || deal.valueCents ? <div className="cp__section"><h3>Payments{billed ? <small>{money(paid, deal.currency)} of {money(billed, deal.currency)} paid</small> : null}</h3>
      {deal.valueCents ? <p className="portal__muted">Deal value {money(deal.valueCents, deal.currency)}</p> : null}
      {deal.invoices.length ? <ul className="sp-portal__invoices">{deal.invoices.map((invoice) => <li key={invoice.id} data-state={invoice.state}>
        <span><strong>{money(invoice.amountCents, deal.currency)}</strong><small>{[invoice.number ? `Invoice ${invoice.number}` : "Invoice", invoice.dueAt ? `due ${shortDate(invoice.dueAt)}` : null].filter(Boolean).join(" · ")}</small></span>
        <i>{invoice.state === "paid" ? `Paid ${shortDate(invoice.paidAt)}` : invoice.state === "overdue" ? "Overdue" : "Due"}</i>
      </li>)}</ul> : null}
    </div> : null}
  </article>;
}

function DeliverableItem({ row, onChanged }: { row: Deliverable; onChanged: () => void }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function review(decision: "approve" | "changes") {
    setBusy(true); setError("");
    try { await api(`/api/portal/client/sponsor-deliverables/${row.id}/review`, { method: "POST", body: JSON.stringify({ decision, ...(note.trim() ? { note: note.trim() } : {}) }) }); onChanged(); }
    catch (cause) { setError(apiErrorPresentation(cause).message); setBusy(false); }
  }
  return <li data-status={row.status}>
    <div className="sp-portal__row">
      <span><strong>{row.title}</strong><small>{[KIND[row.kind] || row.kind, row.dueAt ? `due ${shortDate(row.dueAt)}` : null].filter(Boolean).join(" · ")}</small></span>
      <i>{STATUS[row.status] || row.status}</i>
    </div>
    {row.status === "review" ? <div className="sp-portal__review">
      {row.draftNote ? <p>{row.draftNote}</p> : null}
      {row.draftUrl ? <a href={row.draftUrl} target="_blank" rel="noreferrer"><ClusterIcon name="play" />Watch the draft</a> : null}
      {asking ? <ClusterTextArea aria-label="What should change" placeholder="What should change?" value={note} maxLength={2000} rows={3} onChange={(event) => setNote(event.target.value)} /> : null}
      <div className="sp-portal__actions">
        {asking ? <>
          <ClusterButton size="compact" variant="quiet" onClick={() => setAsking(false)}>Cancel</ClusterButton>
          <ClusterButton size="compact" variant="primary" busy={busy} disabled={!note.trim()} onClick={() => void review("changes")}>Send changes</ClusterButton>
        </> : <>
          <ClusterButton size="compact" variant="secondary" onClick={() => setAsking(true)}>Ask for changes</ClusterButton>
          <ClusterButton size="compact" variant="primary" busy={busy} onClick={() => void review("approve")}><ClusterIcon name="check" />Approve</ClusterButton>
        </>}
      </div>
      {error ? <p className="sp-portal__error">{error}</p> : null}
    </div> : row.reviewNote ? <p className="sp-portal__note">You said: {row.reviewNote}</p> : null}
    {row.results ? <a className="sp-portal__video" href={`https://www.youtube.com/watch?v=${row.results.videoId}`} target="_blank" rel="noreferrer">
      {row.results.thumbnailUrl ? <img src={row.results.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : null}
      <span><strong>{row.results.title}</strong><small>{[`${compact(row.results.views)} views`, row.results.views7d != null ? `${compact(row.results.views7d)} first week` : null, row.results.ctr28d ? `${row.results.ctr28d.toFixed(1)}% click-through` : null, row.results.avgViewPercent28d ? `${Math.round(row.results.avgViewPercent28d)}% watched` : null].filter(Boolean).join(" · ")}</small></span>
    </a> : null}
  </li>;
}
