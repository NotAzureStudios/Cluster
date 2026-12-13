import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import "./inventory.css";

/** The parts every Inventory section shares: one toolbar, one list, one item panel. */

export type Person = { id: string; displayName: string; username: string; profileRevision: number };
export type Tone = "danger" | "warning" | "good" | "info";
export type InventoryArea = "overview" | "mine" | "equipment" | "licenses" | "keys" | "secrets" | "domains" | "approvals";

const DAY_MS = 86_400_000;
/** Date-only fields (renewals, warranties, domain expiry) are stored at midnight or noon UTC:
 *  read them as that calendar day everywhere, not shifted into the viewer's time zone. */
export function calendarDate(value: string) {
  const date = new Date(value);
  return /T(00|12):00:00(\.000)?Z$/.test(value) ? new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) : date;
}
const dayStart = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
export const daysFrom = (date?: string | null) => date ? Math.round((dayStart(calendarDate(date)) - dayStart(new Date())) / DAY_MS) : null;
export const shortDate = (date?: string | null) => {
  if (!date) return "";
  const value = calendarDate(date);
  return value.toLocaleDateString(undefined, { month: "short", day: "numeric", year: value.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
};
/** "Renews in 12d", "Overdue 3d" — and how loud to say it. */
export function due(date: string | null | undefined, soon = "Renews", late = "Overdue", warnDays = 30): { label: string; tone?: Tone } | null {
  const days = daysFrom(date);
  if (days === null) return null;
  if (days < 0) return { label: `${late} ${-days}d`, tone: "danger" };
  if (days === 0) return { label: `${soon} today`, tone: "warning" };
  return { label: days > 60 ? `${soon} in ${Math.round(days / 30)} mo` : `${soon} in ${days}d`, tone: days <= warnDays ? "warning" : undefined };
}
export const assetIcon = (kind: string): ClusterIconName => kind === "license" || kind === "digital" ? "ticket" : kind === "equipment" ? "tools" : "archive";
export const errorText = (failure: unknown) => failure instanceof Error ? failure.message : "Inventory request failed; reload before trying again.";
export const personName = (people: Person[], id?: string | null) => people.find((person) => person.id === id)?.displayName || people.find((person) => person.id === id)?.username || "Former member";

export type Flag = { label: string; tone?: Tone };
/** Shell services a section can call: reopen an item elsewhere, refresh the sidebar counts,
 *  and look up the attention list's verdict on an item so rows, panels and badges agree. */
export const InventoryContext = createContext<{ open: (area: InventoryArea, id?: string) => void; refreshCounts: () => void; flag: (id: string) => Flag | null }>({ open: () => undefined, refreshCounts: () => undefined, flag: () => null });
export const useInventory = () => useContext(InventoryContext);

let peopleCache: Promise<Person[]> | null = null;
/** The roster for assignment pickers, loaded once per visit and only when a picker needs it. */
export function usePeople(enabled = true) {
  const [people, setPeople] = useState<Person[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    peopleCache ||= api<{ people: Person[] }>("/api/admin/inventory/access-requests/options").then((result) => result.people || []).catch((failure) => { peopleCache = null; throw failure; });
    void peopleCache.then((rows) => { if (active) setPeople(rows); }).catch(() => undefined);
    return () => { active = false; };
  }, [enabled]);
  return people;
}

/** One write at a time, with the outcome shown in the panel. */
export function useMutation(after?: () => Promise<unknown> | void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const running = useRef(false);
  const { refreshCounts } = useInventory();
  async function run(task: () => Promise<unknown>, done?: string) {
    if (running.current) return false;
    running.current = true; setBusy(true); setError(""); setMessage("");
    try { await task(); if (done) setMessage(done); await after?.(); refreshCounts(); return true; }
    catch (failure) { setError(`${errorText(failure)} Refresh before retrying.`); return false; }
    finally { running.current = false; setBusy(false); }
  }
  return { busy, error, message, run, setError, setMessage, clear: () => { setError(""); setMessage(""); } };
}

export function InvToolbar({ search, onSearch, placeholder, filter, view, onView, children }: {
  search: string; onSearch: (value: string) => void; placeholder: string; filter?: ReactNode;
  view?: "list" | "grid"; onView?: (view: "list" | "grid") => void; children?: ReactNode;
}) {
  return <div className="inv-toolbar">
    <ClusterSearchField aria-label={placeholder} value={search} placeholder={placeholder} onChange={(event) => onSearch(event.target.value)} />
    {filter}
    <span className="inv-toolbar__spacer" />
    {view && onView ? <span className="inv-toolbar__views" role="group" aria-label="Layout">
      <ClusterButton size="compact" variant="quiet" selected={view === "list"} aria-pressed={view === "list"} aria-label="List" title="List" onClick={() => onView("list")}><ClusterIcon name="list" /></ClusterButton>
      <ClusterButton size="compact" variant="quiet" selected={view === "grid"} aria-pressed={view === "grid"} aria-label="Grid" title="Grid" onClick={() => onView("grid")}><ClusterIcon name="grid" /></ClusterButton>
    </span> : null}
    {children}
  </div>;
}

/** A compact state filter shown as a select so the toolbar never wraps into a second row. */
export function InvFilter<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: Array<[T, string]>; onChange: (value: T) => void }) {
  return <ClusterNativeSelect className="inv-filter" aria-label={label} value={value} onChange={(event) => onChange(event.target.value as T)}>{options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</ClusterNativeSelect>;
}

/** The list beside the panel. Collapses to nothing while an item is open full page. */
export function InvView({ open, expanded, list, panel }: { open: boolean; expanded: boolean; list: ReactNode; panel: ReactNode }) {
  return <div className="inv-view" data-panel={open ? expanded ? "full" : "side" : undefined}>
    <div className="inv-view__list">{list}</div>
    {open ? panel : null}
  </div>;
}

export function InvList({ mode = "list", label, loading, empty, more, children }: { mode?: "list" | "grid"; label: string; loading?: boolean; empty?: ReactNode; more?: ReactNode; children: ReactNode }) {
  const rows = Array.isArray(children) ? children.flat().filter(Boolean) : children ? [children] : [];
  return <>
    <div className={`inv-list inv-list--${mode}`} role="list" aria-label={label}>
      {rows.length ? children : loading ? [1, 2, 3].map((row) => <div key={row} className="inv-row inv-row--skeleton" aria-hidden="true"><span /><span /></div>) : null}
    </div>
    {!rows.length && !loading ? empty : null}
    {more}
  </>;
}

export function InvRow({ icon, photo, title, subtitle, status, trailing, selected, onClick }: {
  icon: ClusterIconName; photo?: string | null; title: string; subtitle?: ReactNode; status?: { label: string; tone?: Tone } | null;
  trailing?: ReactNode; selected: boolean; onClick: () => void;
}) {
  return <button type="button" role="listitem" className="inv-row" aria-current={selected || undefined} onClick={onClick}>
    <span className="inv-row__icon">{photo ? <img src={photo} alt="" /> : <ClusterIcon name={icon} />}</span>
    <span className="inv-row__copy"><strong>{title}</strong>{subtitle ? <small>{subtitle}</small> : null}</span>
    {trailing ? <span className="inv-row__trail">{trailing}</span> : null}
    {status ? <span className="inv-pill" data-tone={status.tone}>{status.label}</span> : null}
  </button>;
}

/** The item view: a side panel that can open out to the full page. */
export function InvPanel({ icon, photo, title, subtitle, status, expanded, onExpand, onClose, actions, notice, children }: {
  icon: ClusterIconName; photo?: string | null; title: string; subtitle?: ReactNode; status?: { label: string; tone?: Tone } | null;
  expanded: boolean; onExpand: () => void; onClose: () => void; actions?: ReactNode; notice?: { error?: string; message?: string; clear?: () => void }; children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !(event.target as HTMLElement)?.closest?.("input,textarea,select,[role=dialog]")) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <article className="inv-panel" aria-label={title}>
    <header className="inv-panel__head">
      <span className="inv-panel__icon">{photo ? <img src={photo} alt="" /> : <ClusterIcon name={icon} />}</span>
      <div className="inv-panel__title"><h2>{title}</h2>{subtitle ? <small>{subtitle}</small> : null}</div>
      {status ? <span className="inv-pill" data-tone={status.tone}>{status.label}</span> : null}
      <ClusterButton size="compact" variant="quiet" aria-label={expanded ? "Show beside the list" : "Open full page"} title={expanded ? "Show beside the list" : "Open full page"} onClick={onExpand}><ClusterIcon name={expanded ? "minimize" : "fullscreen"} /></ClusterButton>
      <ClusterButton size="compact" variant="quiet" aria-label="Close" title="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterButton>
    </header>
    {actions ? <div className="inv-panel__actions">{actions}</div> : null}
    {notice?.error ? <p className="inv-note inv-note--error" role="alert">{notice.error}{notice.clear ? <button type="button" aria-label="Dismiss" onClick={notice.clear}><ClusterIcon name="close" /></button> : null}</p> : null}
    {notice?.message ? <p className="inv-note" role="status">{notice.message}{notice.clear ? <button type="button" aria-label="Dismiss" onClick={notice.clear}><ClusterIcon name="close" /></button> : null}</p> : null}
    <div className="inv-panel__body">{children}</div>
  </article>;
}

export function InvBlock({ title, aside, className = "", children }: { title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return <section className={`inv-block ${className}`}><header><h3>{title}</h3>{aside}</header>{children}</section>;
}

/** Label/value pairs; empty values are left out rather than shown as dashes. */
export function InvFacts({ rows }: { rows: Array<[string, ReactNode]> }) {
  const shown = rows.filter(([, value]) => value !== null && value !== undefined && value !== "" && value !== false);
  return shown.length ? <dl className="inv-facts">{shown.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
}

/** An inline form inside the panel, with its own confirm and cancel. */
export function InvForm({ title, children, submit, disabled, busy, tone = "primary", onSubmit, onCancel }: {
  title: string; children: ReactNode; submit: string; disabled?: boolean; busy?: boolean; tone?: "primary" | "danger"; onSubmit: () => void; onCancel: () => void;
}) {
  return <form className="inv-form" onSubmit={(event) => { event.preventDefault(); if (!disabled && !busy) onSubmit(); }}>
    <h3>{title}</h3>
    <div className="inv-form__fields">{children}</div>
    <div className="inv-form__actions"><ClusterButton type="button" size="compact" variant="quiet" onClick={onCancel}>Cancel</ClusterButton><ClusterButton type="submit" size="compact" variant={tone} disabled={disabled || busy}>{submit}</ClusterButton></div>
  </form>;
}

export function InvField({ label, wide, children }: { label: string; wide?: boolean; children: ReactNode }) {
  return <label className={`inv-field${wide ? " inv-field--wide" : ""}`}><span>{label}</span>{children}</label>;
}

export function InvEmpty({ icon, title, action }: { icon: ClusterIconName; title: string; action?: ReactNode }) {
  return <div className="inv-empty"><ClusterIcon name={icon} /><strong>{title}</strong>{action}</div>;
}

export function PersonPicker({ people, value, onChange, exclude, label = "Person" }: { people: Person[]; value: string; onChange: (id: string) => void; exclude?: string; label?: string }) {
  return <ClusterNativeSelect aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
    <option value="">{people.length ? "Choose a person" : "Loading people…"}</option>
    {people.filter((person) => person.id !== exclude).map((person) => <option key={person.id} value={person.id}>{person.displayName || person.username}</option>)}
  </ClusterNativeSelect>;
}
