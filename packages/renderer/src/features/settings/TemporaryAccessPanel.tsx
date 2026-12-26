import { useEffect, useRef, useState } from "react";
import { api, apiErrorText } from "../../core/api";
import { compactDateTime } from "../../core/date-time";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import "../admin/admin-ops.css";
import "./settings-pages.css";

type Account = { id: string; username: string; displayName?: string | null; accountType: string; accountState: string; accessExpiresAt: string; profileRevision: number };
type Renewal = { id: string; userId: string; subject?: Account | null; status: string; previousExpiresAt: string; requestedExpiresAt: string; reason: string; reviewReason?: string | null; reviewedAt?: string | null };
type Person = { id: string; username: string; displayName?: string | null; profileRevision: number; accessExpiresAt?: string | null };
type Grant = { id: string; targetId: string; subjectId: string; level: string; expiresAt: string };
type GrantRequest = { id: string; userId: string; targetId: string; operation: string; level: string; expiresAt: string; status: string; reason: string; reviewReason?: string | null; reviewedAt?: string | null };
type Grants = { people: Person[]; projects: Array<{ id: string; name: string }>; grants: Grant[]; requests: GrantRequest[]; truncated: Record<string, boolean> };
type Tab = "accounts" | "projects";

const name = (person?: { displayName?: string | null; username: string } | null) => person?.displayName || person?.username || "Someone who left";
const day = (value: string) => new Date(value).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
/** Access runs to the end of the chosen day, where the admin is. */
const endOf = (date: string) => new Date(`${date}T23:59:59`);
const REASON = 12, REVIEW = 8; // The server's shortest reasons.

function useWork(reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false), [error, setError] = useState("");
  const locked = useRef(false);
  async function run(work: () => Promise<unknown>) {
    if (locked.current) return false;
    locked.current = true; setBusy(true); setError("");
    try { await work(); await reload(); return true; }
    catch (reason) { setError(apiErrorText(reason)); await reload().catch(() => undefined); return false; }
    finally { locked.current = false; setBusy(false); }
  }
  return { busy, error, setError, run };
}

/** One request waiting for a second admin. */
function Waiting({ title, detail, reason, busy, onReview }: { title: string; detail: string; reason: string; busy: boolean; onReview: (decision: "approved" | "rejected", reason: string) => void }) {
  const [note, setNote] = useState("");
  const ready = note.trim().length >= REVIEW;
  return <li><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{title}</b><small className="ao-wrap">{detail} · “{reason}”</small></span>
    <span className="ao-row__end"><ClusterInput aria-label="Why" placeholder="Why (8+ characters)" value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
      <ClusterButton type="button" size="compact" variant="primary" disabled={busy || !ready} onClick={() => onReview("approved", note.trim())}>Approve</ClusterButton>
      <ClusterButton type="button" size="compact" variant="quiet" disabled={busy || !ready} onClick={() => onReview("rejected", note.trim())}>Decline</ClusterButton></span></div></li>;
}

/** People → Temporary access: accounts about to run out, and project access that ends by itself. */
export function TemporaryAccessPanel({ tab, onTabChange }: { tab?: string | null; onTabChange?: (tab: string) => void }) {
  const current: Tab = tab === "projects" ? "projects" : "accounts";
  return <div className="sp">
    <div className="sp-bar"><ClusterSegmentedControl value={current} onChange={(value) => onTabChange?.(value)} label="Temporary access" options={[{ value: "accounts", label: "Accounts running out" }, { value: "projects", label: "Extra project access" }]} />
      <p className="sp-note">Another admin has to approve each request.</p></div>
    {current === "accounts" ? <Accounts /> : <ProjectAccess />}
  </div>;
}

function Accounts() {
  const [data, setData] = useState<{ requests: Renewal[]; expiring: Account[]; nextCursor: string | null } | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState("");
  const [date, setDate] = useState(""), [reason, setReason] = useState("");
  async function load(after?: string) {
    const params = new URLSearchParams({ ...(search.trim() ? { search: search.trim() } : {}), ...(after ? { cursor: after } : {}) });
    const next = await api<{ requests: Renewal[]; expiring: Account[]; nextCursor: string | null }>(`/api/studio-systems/access-renewals${params.size ? `?${params}` : ""}`);
    setData((now) => after && now ? { ...next, expiring: [...now.expiring, ...next.expiring] } : next);
  }
  const { busy, error, setError, run } = useWork(() => load());
  useEffect(() => { const timer = window.setTimeout(() => void load().catch((why) => setError(apiErrorText(why))), search ? 300 : 0); return () => window.clearTimeout(timer); }, [search]);
  if (!data) return <p className={error ? "sp-error" : "sp-note"}>{error || "Loading…"}</p>;
  const waiting = data.requests.filter((row) => row.status === "pending"), decided = data.requests.filter((row) => row.status !== "pending").slice(0, 20);
  async function ask(account: Account) {
    const until = endOf(date);
    if (await run(() => api("/api/studio-systems/access-renewals", { method: "POST", body: JSON.stringify({ userId: account.id, expectedProfileRevision: account.profileRevision, requestedExpiresAt: until.toISOString(), reason: reason.trim() }) }))) { setOpen(""); setDate(""); setReason(""); }
  }
  return <>
    {error ? <p className="sp-error" role="alert">{error}</p> : null}
    {waiting.length ? <section className="sp-card"><header><h2>Waiting for approval</h2></header><ul className="ao-rows">{waiting.map((row) => <Waiting key={row.id} busy={busy} title={name(row.subject)} detail={`${day(row.previousExpiresAt)} → ${day(row.requestedExpiresAt)}`} reason={row.reason}
      onReview={(decision, why) => void run(() => api(`/api/studio-systems/access-renewals/${encodeURIComponent(row.id)}/review`, { method: "POST", body: JSON.stringify({ decision, reason: why }) }))} />)}</ul></section> : null}
    <section className="sp-card">
      <header><h2>Ended, or ending within 30 days</h2><ClusterSearchField value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find someone" aria-label="Find someone" /></header>
      {data.expiring.length ? <ul className="ao-rows">{data.expiring.map((account) => {
        const until = date ? endOf(date) : null, ok = Boolean(until && until > new Date() && until > new Date(account.accessExpiresAt) && reason.trim().length >= REASON);
        return <li key={account.id}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{name(account)}</b><small>{new Date(account.accessExpiresAt) < new Date() ? "Ended" : "Ends"} {day(account.accessExpiresAt)} · {account.accountType}</small></span>
          <span className="ao-row__end"><ClusterButton type="button" size="compact" variant="secondary" disabled={busy || waiting.some((row) => row.userId === account.id)} onClick={() => setOpen(open === account.id ? "" : account.id)}>{waiting.some((row) => row.userId === account.id) ? "Asked" : "Extend"}</ClusterButton></span></div>
          {open === account.id ? <div className="sp-form">
            <label><span>Until the end of</span><ClusterInput type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
            <label className="is-wide"><span>Why (12+ characters)</span><ClusterInput value={reason} onChange={(event) => setReason(event.target.value)} /></label>
            <ClusterButton type="button" variant="primary" disabled={busy || !ok} onClick={() => void ask(account)}>Ask</ClusterButton>
          </div> : null}</li>;
      })}</ul> : <ClusterEmptyState compact kind="empty" title={search ? "Nobody by that name" : "Nobody's access is running out"} />}
      {data.nextCursor ? <ClusterButton type="button" size="compact" variant="quiet" onClick={() => void load(data.nextCursor!).catch((why) => setError(apiErrorText(why)))}>Show more</ClusterButton> : null}
    </section>
    {decided.length ? <section className="sp-card"><header><h2>Decided</h2></header><ul className="ao-rows">{decided.map((row) => <li key={row.id}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{name(row.subject)}</b><small>{row.reviewReason}</small></span><span className="ao-row__end"><small>{row.status} · {row.reviewedAt ? compactDateTime(row.reviewedAt) : ""}</small></span></div></li>)}</ul></section> : null}
  </>;
}

function ProjectAccess() {
  const [data, setData] = useState<Grants | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ userId: "", projectId: "", level: "view", date: "", reason: "" });
  const load = async () => setData(await api<Grants>("/api/studio-systems/scoped-grants"));
  const { busy, error, setError, run } = useWork(load);
  useEffect(() => { void load().catch((why) => setError(apiErrorText(why))); }, []);
  if (!data) return <p className={error ? "sp-error" : "sp-note"}>{error || "Loading…"}</p>;
  const person = data.people.find((row) => row.id === form.userId), held = data.grants.filter((grant) => grant.subjectId === form.userId && grant.targetId === form.projectId);
  const project = (id: string) => data.projects.find((row) => row.id === id)?.name || "A deleted project", who = (id: string) => name(data.people.find((row) => row.id === id));
  const until = form.date ? endOf(form.date) : null;
  const blocker = !person || !form.projectId || !until || form.reason.trim().length < REASON ? "" : held.length > 1 ? "They have more than one grant here. Remove one first." : until <= new Date() ? "Choose a day that's still to come." : person.accessExpiresAt && until > new Date(person.accessExpiresAt) ? `Their account ends ${day(person.accessExpiresAt)}.` : "";
  const ready = Boolean(person && form.projectId && until && form.reason.trim().length >= REASON && !blocker);
  const waiting = data.requests.filter((row) => row.status === "pending"), decided = data.requests.filter((row) => row.status !== "pending").slice(0, 20);
  async function ask() {
    if (!person || !until) return;
    const existing = held[0];
    if (await run(() => api("/api/studio-systems/scoped-grants", { method: "POST", body: JSON.stringify({ userId: person.id, projectId: form.projectId, operation: existing ? "extend" : "grant", accessRuleId: existing?.id, level: existing?.level || form.level, expiresAt: until.toISOString(), expectedProfileRevision: person.profileRevision, reason: form.reason.trim() }) }))) { setAdding(false); setForm({ userId: "", projectId: "", level: "view", date: "", reason: "" }); }
  }
  return <>
    {error ? <p className="sp-error" role="alert">{error}</p> : null}
    {waiting.length ? <section className="sp-card"><header><h2>Waiting for approval</h2></header><ul className="ao-rows">{waiting.map((row) => <Waiting key={row.id} busy={busy} title={`${who(row.userId)} · ${project(row.targetId)}`} detail={`${row.level} until ${day(row.expiresAt)}`} reason={row.reason}
      onReview={(decision, why) => void run(() => api(`/api/studio-systems/scoped-grants/${encodeURIComponent(row.id)}/review`, { method: "POST", body: JSON.stringify({ decision, reason: why }) }))} />)}</ul></section> : null}
    <section className="sp-card">
      <header><h2>In effect</h2><ClusterButton type="button" size="compact" variant={adding ? "quiet" : "primary"} onClick={() => setAdding(!adding)}>{adding ? "Cancel" : "Give access"}</ClusterButton></header>
      {adding ? <div className="sp-form">
        <label><span>Who</span><ClusterNativeSelect value={form.userId} onChange={(event) => setForm({ ...form, userId: event.target.value })}><option value="">Choose</option>{data.people.map((row) => <option key={row.id} value={row.id}>{name(row)}</option>)}</ClusterNativeSelect></label>
        <label><span>Project</span><ClusterNativeSelect value={form.projectId} onChange={(event) => setForm({ ...form, projectId: event.target.value })}><option value="">Choose</option>{data.projects.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</ClusterNativeSelect></label>
        <label><span>Can</span><ClusterNativeSelect value={held[0]?.level || form.level} disabled={Boolean(held.length)} onChange={(event) => setForm({ ...form, level: event.target.value })}><option value="view">View</option><option value="contribute">Contribute</option><option value="manage">Manage</option></ClusterNativeSelect></label>
        <label><span>Until the end of</span><ClusterInput type="date" value={form.date} onChange={(event) => setForm({ ...form, date: event.target.value })} /></label>
        <label className="is-wide"><span>Why (12+ characters)</span><ClusterInput value={form.reason} onChange={(event) => setForm({ ...form, reason: event.target.value })} /></label>
        <ClusterButton type="button" variant="primary" disabled={busy || !ready} onClick={() => void ask()}>{held.length ? "Ask to extend" : "Ask"}</ClusterButton>
        {blocker ? <p className="sp-error">{blocker}</p> : null}
      </div> : null}
      {data.grants.length ? <ul className="ao-rows">{data.grants.map((grant) => <li key={grant.id}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{who(grant.subjectId)}</b><small>{project(grant.targetId)} · {grant.level}</small></span><span className="ao-row__end"><small>Ends {day(grant.expiresAt)}</small></span></div></li>)}</ul> : adding ? null : <ClusterEmptyState compact kind="empty" title="Nobody has temporary project access" />}
      {Object.values(data.truncated).some(Boolean) ? <p className="sp-note">There's more than fits here.</p> : null}
    </section>
    {decided.length ? <section className="sp-card"><header><h2>Decided</h2></header><ul className="ao-rows">{decided.map((row) => <li key={row.id}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{who(row.userId)} · {project(row.targetId)}</b><small>{row.reviewReason}</small></span><span className="ao-row__end"><small>{row.status}</small></span></div></li>)}</ul></section> : null}
  </>;
}
