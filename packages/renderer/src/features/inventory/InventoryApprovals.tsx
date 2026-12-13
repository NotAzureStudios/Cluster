import { useEffect, useRef, useState } from "react";
import { api } from "../../core/api";
import { promptCluster } from "../../components/cluster-dialog-service";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { VaultRotationQueue } from "./VaultManager";
import { InvBlock, PersonPicker, errorText, shortDate, useInventory, usePeople } from "./inventory-ui";

type Request = { id: string; operation: string; targetId: string; userId: string; quantity: number;
  expiresAt: string; status: string; reason: string; subjectLabel?: string; targetLabel?: string; requestedById: string; reviewedById?: string;
  reviewReason?: string; resultId?: string; requestedAt: string };
type PersonAccess = {
  person: { displayName?: string; username: string }; eligible: boolean;
  allocations: Array<{ id: string; effectiveStatus: string; asset: { title: string; kind: string } }>;
  keys: Array<{ id: string; effectiveStatus: string; pool: { title: string } }>;
  packageEntitlements: Array<{ id: string; packageId: string }>;
  directProjectAllowRules: Array<{ id: string; targetId: string; level: string }>;
  truncated: Record<string, boolean>; note: string;
};
type Custody = { id: string; userId: string; assetId: string; quantity: number; asset: { title: string; kind: string } };
const OPERATION: Record<string, [string, ClusterIconName]> = { seat_issue: ["Issue seat", "ticket"], seat_extend: ["Extend seat", "clock"], key_issue: ["Issue key", "game"] };

/** Requests do not confer privileges; the transactionally reviewed Inventory authority does. */
export function InventoryApprovals() {
  const [requests, setRequests] = useState<Request[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [history, setHistory] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const { refreshCounts, open } = useInventory();
  async function reload() {
    const result = await api<{ requests: Request[]; truncated: boolean }>("/api/admin/inventory/access-requests");
    setRequests(result.requests || []); setTruncated(Boolean(result.truncated));
  }
  useEffect(() => { void reload().catch((failure) => { setRequests([]); setError(errorText(failure)); }); }, []);
  async function review(item: Request, decision: "approved" | "rejected") {
    if (inFlight.current || item.status !== "pending") return;
    const reason = await promptCluster({ title: `${decision === "approved" ? "Approve" : "Reject"} ${(OPERATION[item.operation]?.[0] || item.operation).toLowerCase()}`, label: "Reason (8+ characters)",
      message: `${item.subjectLabel || "Recipient"} · ${item.targetLabel || "item"} · until ${shortDate(item.expiresAt)}. You must be a different admin from the one who asked.`, confirmLabel: decision === "approved" ? "Approve" : "Reject", tone: decision === "rejected" ? "danger" : undefined });
    if (!reason || reason.trim().length < 8) return;
    inFlight.current = true; setBusy(true); setError(""); setMessage("");
    try {
      await api(`/api/admin/inventory/access-requests/${encodeURIComponent(item.id)}/review`, { method: "POST", body: JSON.stringify({ decision, reason: reason.trim() }) });
      await reload(); refreshCounts(); setMessage(decision === "approved" ? "Approved." : "Rejected.");
    } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); inFlight.current = false; }
  }
  const pending = (requests || []).filter((item) => item.status === "pending");
  const shown = history ? (requests || []).filter((item) => item.status !== "pending") : pending;

  return <div className="inv-approvals-page">
    <div className="inv-approvals-page__main">
      <InvBlock title={history ? "Decided" : "Access requests"} aside={<span className="inv-inline">
        {!history && pending.length ? <span className="inv-pill" data-tone="warning">{pending.length}</span> : null}
        <label className="inv-toggle"><input type="checkbox" checked={history} onChange={(event) => setHistory(event.target.checked)} />History</label>
      </span>}>
        {error ? <p className="inv-note inv-note--error" role="alert">{error}</p> : null}
        {message ? <p className="inv-note" role="status">{message}</p> : null}
        {requests && !shown.length ? <p className="inv-muted">{history ? "No decisions yet." : "No requests waiting."}</p> : null}
        <ul className="inv-approvals">{shown.map((item) => {
          const [label, icon] = OPERATION[item.operation] || [item.operation.replaceAll("_", " "), "check" as ClusterIconName];
          return <li key={item.id}>
            <span className="inv-row__icon"><ClusterIcon name={icon} /></span>
            <span className="inv-row__copy">
              <strong>{label} · {item.targetLabel || "Item"}{item.quantity > 1 ? ` × ${item.quantity}` : ""}</strong>
              <small>{item.subjectLabel || "Recipient"} · until {shortDate(item.expiresAt)} · {item.reason}</small>
              {item.status !== "pending" && item.reviewReason ? <small>{item.reviewReason}</small> : null}
            </span>
            {item.status === "pending" ? <>
              <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void review(item, "rejected")}>Reject</ClusterButton>
              <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void review(item, "approved")}>Approve</ClusterButton>
            </> : <span className="inv-pill" data-tone={item.status === "approved" ? "good" : undefined}>{item.status}</span>}
          </li>;
        })}</ul>
        {truncated ? <p className="inv-muted">Showing the latest 100.</p> : null}
      </InvBlock>
      <VaultRotationQueue />
    </div>
    <div className="inv-approvals-page__side">
      <PersonAccessAudit />
      <OutstandingCustody onOpen={(id) => open("equipment", id)} />
    </div>
  </div>;
}

/** Everything one person holds, across seats, keys, packages and project rules. */
function PersonAccessAudit() {
  const [personId, setPersonId] = useState("");
  const [access, setAccess] = useState<PersonAccess | null>(null);
  const [error, setError] = useState("");
  const people = usePeople();
  useEffect(() => {
    setAccess(null); setError("");
    if (!personId) return;
    let active = true;
    void api<PersonAccess>(`/api/admin/inventory/person-access/${encodeURIComponent(personId)}`)
      .then((result) => { if (active) setAccess(result); })
      .catch((failure) => { if (active) setError(errorText(failure)); });
    return () => { active = false; };
  }, [personId]);
  const rows = access ? [
    ...access.allocations.map((entry) => ({ id: entry.id, icon: (entry.asset.kind === "license" || entry.asset.kind === "digital" ? "ticket" : "tools") as ClusterIconName, title: entry.asset.title, state: entry.effectiveStatus })),
    ...access.keys.map((entry) => ({ id: entry.id, icon: "game" as ClusterIconName, title: entry.pool.title, state: entry.effectiveStatus })),
    ...access.packageEntitlements.map((entry) => ({ id: entry.id, icon: "packet" as ClusterIconName, title: `Package ${entry.packageId.slice(0, 8)}`, state: "entitled" })),
    ...access.directProjectAllowRules.map((entry) => ({ id: entry.id, icon: "project" as ClusterIconName, title: `Project ${entry.targetId.slice(0, 8)}`, state: entry.level })),
  ] : [];
  return <InvBlock title="Person access" aside={access ? <span className="inv-pill" data-tone={access.eligible ? "good" : "danger"}>{access.eligible ? "Active" : "Not eligible"}</span> : null}>
    <PersonPicker people={people} value={personId} onChange={setPersonId} />
    {error ? <p className="inv-note inv-note--error" role="alert">{error}</p> : null}
    {access ? rows.length ? <ul className="inv-ov__list">{rows.map((row) => <li key={row.id}><span className="inv-row__icon"><ClusterIcon name={row.icon} /></span><span className="inv-row__copy"><strong>{row.title}</strong></span><span className="inv-pill">{row.state}</span></li>)}</ul> : <p className="inv-muted">Holds nothing.</p> : null}
    {access && Object.values(access.truncated).some(Boolean) ? <p className="inv-muted">Some lists are cut off at their limit.</p> : null}
  </InvBlock>;
}

/** Every open equipment checkout across the studio, for offboarding and audits. */
function OutstandingCustody({ onOpen }: { onOpen: (assetId: string) => void }) {
  const [custody, setCustody] = useState<Custody[] | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState("");
  const people = usePeople(Boolean(custody?.length));
  async function load() {
    try {
      const result = await api<{ allocations: Custody[]; truncated: boolean }>("/api/admin/inventory/custody-outstanding");
      setCustody(result.allocations); setTruncated(result.truncated); setError("");
    } catch (failure) { setError(errorText(failure)); }
  }
  useEffect(() => { void load(); }, []);
  return <InvBlock title="Equipment out" aside={<ClusterButton size="compact" variant="quiet" onClick={() => void load()}><ClusterIcon name="refresh" />Refresh</ClusterButton>}>
    {error ? <p className="inv-note inv-note--error" role="alert">{error}</p> : null}
    {custody ? custody.length ? <ul className="inv-ov__list">{custody.map((entry) => <li key={entry.id}><button type="button" onClick={() => onOpen(entry.assetId)}>
      <span className="inv-row__icon"><ClusterIcon name="tools" /></span>
      <span className="inv-row__copy"><strong>{entry.asset.title}{entry.quantity > 1 ? ` × ${entry.quantity}` : ""}</strong><small>{people.find((person) => person.id === entry.userId)?.displayName || "Former member"}</small></span>
      <ClusterIcon name="chevron-right" />
    </button></li>)}</ul> : <p className="inv-muted">Nothing is checked out.</p> : null}
    {truncated ? <p className="inv-muted">Showing the first 100.</p> : null}
  </InvBlock>;
}
