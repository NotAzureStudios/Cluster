import { useEffect, useMemo, useRef, useState } from "react";
import { api, queryApi } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect, ClusterTextarea } from "../../components/ClusterNativeControls";
import { DangerConfirmDialog } from "../../components/DangerConfirmDialog";
import { RequestErrorState } from "../../components/RequestState";
import { InvBlock, InvEmpty, InvFacts, InvField, InvFilter, InvForm, InvList, InvPanel, InvRow, InvToolbar, InvView, shortDate, type Tone } from "../inventory/inventory-ui";
import { takeOffboardingRequest } from "./offboarding-intent";
import "./people-lifecycle.css";

type PersonOption = { id: string; username: string; displayName: string; employeeNumber?: string | null };
type OffboardingImpact = {
  handoffRequired: boolean;
  projectMemberships: Array<{ projectId: string; projectName: string; isLead: boolean; roleLabel?: string | null }>;
  leadProjects: Array<{ projectId: string; projectName: string }>;
  ownedLibraryItemCount: number;
  reviewLibraryItemCount: number;
  folderPermissionCount: number;
  custodialRecordCount: number;
  teamLeaderships: Array<{ id: string; name: string }>;
  departmentLeaderships: Array<{ id: string; name: string }>;
  sourceWorkingCopyCount: number;
  teamMembershipCount: number;
  equipmentReservationCount: number;
  inventoryAllocationCount: number;
  activePackagePinCount: number;
  assignedKeyCount: number;
  exposedAssignedKeyCount: number;
  activePackageGrantCount: number;
  pendingInventoryRequestCount: number;
  pendingPackageRequestCount: number;
  inventoryPhysicalAllocationCount: number;
  inventoryAllocations: Array<{ id: string; assetId: string; assetTitle: string; kind: string; quantity: number }>;
  equipmentReservations: Array<{ blockId: string; blockTitle: string; resourceName: string; resourceType: string; quantity: number; startsAt: string; endsAt: string }>;
};
type OffboardingCase = {
  id: string;
  subjectUserId: string;
  subject?: PersonOption | null;
  handoffUserId?: string | null;
  handoff?: PersonOption | null;
  status: "planned" | "active" | "completed" | "cancelled";
  scheduledFor?: string | null;
  reason?: string;
  notes?: string;
  equipmentStatus: "pending" | "returned" | "waived";
  equipmentEvidenceNote?: string;
  personnelRecordId?: string | null;
  snapshot?: Partial<OffboardingImpact> | null;
  result?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  revision: number;
  returnedAt?: string | null;
  returnReason?: string | null;
  returnPersonnelRecordId?: string | null;
};
type CredentialClosure = {
  remaining: { digitalSeats: number; assignedKeys: number; packageEntitlements: number; pendingInventoryRequests: number;
    pendingPackageRequests: number; devicePins: number };
  residualAccessDetected: boolean; exposedPreviouslyRevealedKeys: number;
  legacySettlementEvidenceMissing: boolean; providerSideKeyRotationVerified: boolean;
  operatorReviewRequired: boolean; note: string;
};
type ReturnPreview = {
  expectedRevision: number;
  subject: PersonOption;
  currentAccountType: string;
  willPreserve: string[];
  willRevoke: string[];
  willNotRestore: string[];
};

function countSummary(impact: OffboardingImpact | null) {
  if (!impact) return [];
  return [
    ["Project memberships", impact.projectMemberships.length],
    ["Lead projects", impact.leadProjects.length],
    ["Library items owned", impact.ownedLibraryItemCount],
    ["Library reviews", impact.reviewLibraryItemCount],
    ["Personnel records held", impact.custodialRecordCount],
    ["Team leadership", impact.teamLeaderships.length],
    ["Department leadership", impact.departmentLeaderships.length],
    ["Working copies", impact.sourceWorkingCopyCount],
    ["Folder permissions", impact.folderPermissionCount],
    ["Equipment reservations", impact.equipmentReservationCount],
    ["Inventory items", impact.inventoryAllocationCount || 0],
    ["Package device pins", impact.activePackagePinCount || 0],
    ["Keys to revoke", impact.assignedKeyCount || 0],
    ["Revealed keys to rotate", impact.exposedAssignedKeyCount || 0],
    ["Package access", impact.activePackageGrantCount || 0],
    ["Pending Inventory requests", impact.pendingInventoryRequestCount || 0],
    ["Pending Package requests", impact.pendingPackageRequestCount || 0],
    ["Equipment to return", impact.inventoryPhysicalAllocationCount || 0],
  ] as const;
}

export function StudioOffboardingPanel() {
  const [users, setUsers] = useState<PersonOption[]>([]);
  const [cases, setCases] = useState<OffboardingCase[]>([]);
  const [requested] = useState(takeOffboardingRequest);
  const [subjectUserId, setSubjectUserId] = useState(requested);
  const [handoffUserId, setHandoffUserId] = useState("");
  const [scheduledFor, setScheduledFor] = useState("");
  const [reason, setReason] = useState("");
  const [notes, setNotes] = useState("");
  const [equipmentNotes, setEquipmentNotes] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<OffboardingImpact | null>(null);
  const [previewSelection, setPreviewSelection] = useState<{ userId: string; handoffUserId: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [actionError, setActionError] = useState<unknown>(null);
  const retryActionRef = useRef<null | (() => void)>(null);
  const actionInFlightRef = useRef(false);
  const [confirmCase, setConfirmCase] = useState<OffboardingCase | null>(null);
  const [credentialReviews, setCredentialReviews] = useState<Record<string, CredentialClosure>>({});
  const [reviewingCredentials, setReviewingCredentials] = useState<string | null>(null);
  const [cancelCase, setCancelCase] = useState<OffboardingCase | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [returnCase, setReturnCase] = useState<OffboardingCase | null>(null);
  const [returnPreview, setReturnPreview] = useState<ReturnPreview | null>(null);
  const [returnReason, setReturnReason] = useState("");
  const [returnAccountType, setReturnAccountType] = useState("employee");
  const [returnExpires, setReturnExpires] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"open" | "closed" | "all">("open");
  const [selectedId, setSelectedId] = useState("");
  const [creating, setCreating] = useState(Boolean(requested));
  const [expanded, setExpanded] = useState(false);

  async function load(force = false) {
    setLoading(true); setLoadError(null);
    try {
      const [options, caseResponse] = await Promise.all([
        queryApi<{ users: PersonOption[] }>("/api/studio-systems/offboarding/options", { staleMs: 20_000, force, tags: ["people", "offboarding"] }),
        queryApi<{ cases: OffboardingCase[] }>("/api/studio-systems/offboarding", { staleMs: 10_000, force, tags: ["people", "offboarding"] }),
      ]);
      setUsers(options.users || []);
      setCases(caseResponse.cases || []);

    } catch (error) {
      setLoadError(error);
      throw error;
    } finally { setLoading(false); }
  }

  useEffect(() => { void load().catch(() => undefined); }, []);
  useEffect(() => { setPreview(null); setPreviewSelection(null); }, [subjectUserId, handoffUserId]);
  const currentPreview = preview && previewSelection?.userId === subjectUserId && previewSelection.handoffUserId === handoffUserId ? preview : null;
  const subject = useMemo(() => users.find((user) => user.id === subjectUserId) || null, [users, subjectUserId]);
  const availableHandoffs = useMemo(() => users.filter((user) => user.id !== subjectUserId), [users, subjectUserId]);

  async function retryCommittedRefresh() {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setBusy(true);
    setActionError(null);
    setStatus("Refreshing…");
    retryActionRef.current = () => { void retryCommittedRefresh(); };
    try {
      await load(true);
      retryActionRef.current = null;
      setStatus("Refreshed. The last action wasn't repeated.");
    } catch (error) {
      setStatus("");
      setActionError(error);
    } finally {
      actionInFlightRef.current = false;
      setBusy(false);
    }
  }

  async function runAction<T>(workingMessage: string, action: () => Promise<T>, onSuccess: (result: T) => Promise<void> | void, readOnly = false) {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = true;
    setBusy(true);
    setActionError(null);
    setStatus(workingMessage);
    // Mutations with an ambiguous network outcome are never blindly replayed.
    // Preview is safe to retry; all writes reconcile the server first.
    retryActionRef.current = readOnly
      ? () => { void runAction(workingMessage, action, onSuccess, true); }
      : () => { void retryCommittedRefresh(); };
    let result: T;
    try {
      result = await action();
    } catch (error) {
      setStatus("");
      setActionError(error);
      actionInFlightRef.current = false;
      setBusy(false);
      return;
    }

    // The write is committed at this point. A failed refresh must never repeat offboarding mutations.
    retryActionRef.current = null;
    try {
      await onSuccess(result);
    } catch (error) {
      setStatus("");
      setActionError(error);
      retryActionRef.current = () => { void retryCommittedRefresh(); };
    } finally {
      actionInFlightRef.current = false;
      setBusy(false);
    }
  }

  async function previewImpact() {
    if (!subjectUserId) return;
    const requestedUserId = subjectUserId;
    const requestedHandoffId = handoffUserId || null;
    await runAction("Checking what they hold…",
      () => api<{ impact: OffboardingImpact }>("/api/studio-systems/offboarding/preview", { method: "POST", body: JSON.stringify({ userId: requestedUserId, handoffUserId: requestedHandoffId }) }),
      (response) => {
        setPreview(response.impact);
        setPreviewSelection({ userId: requestedUserId, handoffUserId: requestedHandoffId || "" });
        setStatus("");
      }, true);
  }

  async function createCase() {
    if (!subjectUserId || !currentPreview || (currentPreview.handoffRequired && !handoffUserId)) return;
    const payload = { userId: subjectUserId, handoffUserId: handoffUserId || null, scheduledFor: scheduledFor ? new Date(`${scheduledFor}T12:00:00`).toISOString() : null, reason, notes };
    await runAction("Starting offboarding…",
      () => api("/api/studio-systems/offboarding", { method: "POST", body: JSON.stringify(payload) }),
      async () => {
        setStatus("Offboarding started. A confidential personnel record was created.");
        setCreating(false);
        setPreview(null);
        setPreviewSelection(null);
        setReason("");
        setNotes("");
        setScheduledFor("");
        await load(true);
      });
  }

  async function recordEquipment(item: OffboardingCase, equipmentStatus: "returned" | "waived") {
    const evidenceNote = equipmentNotes[item.id] || "";
    await runAction(equipmentStatus === "returned" ? "Recording equipment return…" : "Recording equipment waiver…",
      () => api(`/api/studio-systems/offboarding/${encodeURIComponent(item.id)}/equipment`, { method: "PATCH", body: JSON.stringify({ status: equipmentStatus, note: evidenceNote, libraryItemIds: [], expectedRevision: item.revision }) }),
      async () => {
        setEquipmentNotes((current) => { const next = { ...current }; delete next[item.id]; return next; });
        setStatus(equipmentStatus === "returned" ? "Equipment marked returned. Close each item in Inventory too." : "Equipment waived. Items stay checked out in Inventory until returned or written off.");
        await load(true);
      });
  }

  async function executeCase() {
    const item = confirmCase;
    if (!item) return;
    await runAction("Revoking access and handing off…",
      () => api(`/api/studio-systems/offboarding/${encodeURIComponent(item.id)}/execute`, { method: "POST", body: JSON.stringify({ handoffUserId: item.handoffUserId || null, confirmation: "OFFBOARD", expectedRevision: item.revision }) }),
      async () => {
        setConfirmCase(null);
        setStatus("Offboarding complete. They can no longer sign in.");
        await load(true);
      });
  }


  async function reviewCredentialClosure(item: OffboardingCase) {
    if (reviewingCredentials || busy) return;
    setReviewingCredentials(item.id);
    setActionError(null);
    try {
      const response = await api<{ review: CredentialClosure }>(`/api/studio-systems/offboarding/${encodeURIComponent(item.id)}/credential-review`, { method: "GET" });
      setCredentialReviews((previous) => ({ ...previous, [item.id]: response.review }));
    } catch (error) { setActionError(error); }
    finally { setReviewingCredentials(null); }
  }

  async function inspectReturn(item: OffboardingCase) {
    setReturnPreview(null);
    setReturnCase(item);
    setReturnReason("");
    setReturnExpires("");
    await runAction("Checking their history…",
      () => api<ReturnPreview>(`/api/studio-systems/offboarding/${encodeURIComponent(item.id)}/return-preview`),
      (result) => {
        setReturnPreview(result);
        setReturnAccountType((["employee", "contractor", "client", "guest"].includes(result.currentAccountType) ? result.currentAccountType : "employee"));
        setStatus("");
      }, true);
  }

  async function performReturn() {
    const item = returnCase;
    const preview = returnPreview;
    if (!item || !preview || preview.expectedRevision !== item.revision) return;
    const expiration = returnExpires ? new Date(`${returnExpires}T23:59:59`).toISOString() : null;
    await runAction("Recording the return…",
      () => api(`/api/studio-systems/offboarding/${encodeURIComponent(item.id)}/return`, { method: "POST", body: JSON.stringify({
        expectedRevision: preview.expectedRevision, confirmation: "RETURN", reason: returnReason.trim(),
        accountType: returnAccountType, accessExpiresAt: expiration,
      }) }),
      async () => {
        setReturnCase(null);
        setReturnPreview(null);
        setReturnReason("");
        setReturnExpires("");
        setStatus("Return recorded. The account stays disabled until you give them new access.");
        await load(true);
      });
  }

  async function cancelPendingCase() {
    const item = cancelCase;
    const explanation = cancelReason.trim();
    if (!item || !explanation) return;
    await runAction("Cancelling…",
      () => api(`/api/studio-systems/offboarding/${encodeURIComponent(item.id)}/cancel`, { method: "POST", body: JSON.stringify({ reason: explanation, expectedRevision: item.revision }) }),
      async () => {
        setCancelCase(null);
        setCancelReason("");
        setStatus("Cancelled. No access was revoked.");
        await load(true);
      });
  }

  // The impact preview is a read: run it as soon as the person or handoff changes.
  useEffect(() => { if (creating && subjectUserId) void previewImpact(); }, [creating, subjectUserId, handoffUserId]);
  const selected = cases.find((item) => item.id === selectedId) || null;
  const close = () => { setSelectedId(""); setCreating(false); setExpanded(false); setCancelCase(null); setReturnCase(null); setReturnPreview(null); };
  const open = (item: OffboardingCase) => item.status === "planned" || item.status === "active";
  const needle = search.trim().toLowerCase();
  const shown = cases.filter((item) => (filter === "all" || (filter === "open") === open(item)) && (!needle || `${item.subject?.displayName || ""} ${item.subject?.username || ""} ${item.reason || ""}`.toLowerCase().includes(needle)));
  const caseStatus = (item: OffboardingCase): { label: string; tone?: Tone } => item.returnedAt ? { label: "Returned", tone: "info" } : item.status === "completed" ? { label: "Completed", tone: "good" } : item.status === "cancelled" ? { label: "Cancelled" } : item.status === "active" ? { label: "In progress", tone: "warning" } : { label: "Planned", tone: "warning" };
  const holds = (impact: Partial<OffboardingImpact> | null | undefined) => impact ? countSummary({ projectMemberships: [], leadProjects: [], teamLeaderships: [], departmentLeaderships: [], inventoryAllocations: [], equipmentReservations: [], ...impact } as OffboardingImpact).filter(([, count]) => count) : [];
  const notice = { message: actionError ? "" : status, clear: () => setStatus("") };
  const errorBox = actionError ? <RequestErrorState compact error={actionError} title="That didn't go through" onRetry={() => retryActionRef.current?.()} /> : null;
  const holdGrid = (rows: ReturnType<typeof holds>) => rows.length ? <div className="off-holds">{rows.map(([label, count]) => <div key={label}><b>{count}</b><span>{label}</span></div>)}</div> : <p className="inv-muted">Nothing to hand off.</p>;

  if (loading && !cases.length && !users.length) return <div className="inv-view"><InvList label="Loading offboarding" loading>{[]}</InvList></div>;
  if (loadError && !cases.length) return <RequestErrorState error={loadError} title="Offboarding could not be loaded" onRetry={() => void load(true).catch(() => undefined)} />;

  const list = <>
    <InvToolbar search={search} onSearch={setSearch} placeholder="Search people" filter={<InvFilter label="Show" value={filter} onChange={setFilter} options={[["open", "Open"], ["closed", "Closed"], ["all", "All"]]} />}>
      <ClusterButton size="compact" variant="primary" onClick={() => { setSelectedId(""); setCreating(true); }}><ClusterIcon name="plus" />Start offboarding</ClusterButton>
    </InvToolbar>
    <InvList label="Offboarding cases" empty={<InvEmpty icon="user" title={needle || filter !== "open" ? "No matching cases" : "Nobody is being offboarded"} action={needle || filter !== "open" ? <ClusterButton size="compact" variant="quiet" onClick={() => { setSearch(""); setFilter("all"); }}>Show all</ClusterButton> : null} />}>
      {shown.map((item) => <InvRow key={item.id} icon="user" title={item.subject?.displayName || "Former member"} selected={item.id === selectedId}
        subtitle={[item.scheduledFor ? `Last day ${shortDate(item.scheduledFor)}` : "", item.handoff ? `to ${item.handoff.displayName}` : ""].filter(Boolean).join(" · ") || `Started ${shortDate(item.createdAt)}`}
        status={caseStatus(item)} onClick={() => { setCreating(false); setCancelCase(null); setReturnCase(null); setSelectedId((id) => id === item.id ? "" : item.id); }} />)}
    </InvList>
  </>;

  const creator = <InvPanel icon="user" title="Start offboarding" subtitle={subject ? `@${subject.username}` : undefined} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} notice={notice}>
    {errorBox}
    <div className="inv-form">
      <div className="inv-form__fields">
        <InvField label="Person"><ClusterNativeSelect value={subjectUserId} disabled={busy} onChange={(event) => setSubjectUserId(event.target.value)}><option value="">Choose a person…</option>{users.map((user) => <option key={user.id} value={user.id}>{user.displayName} · {user.username}</option>)}</ClusterNativeSelect></InvField>
        <InvField label="Hand off to"><ClusterNativeSelect value={handoffUserId} disabled={busy} onChange={(event) => setHandoffUserId(event.target.value)}><option value="">Nobody yet</option>{availableHandoffs.map((user) => <option key={user.id} value={user.id}>{user.displayName} · {user.username}</option>)}</ClusterNativeSelect></InvField>
        <InvField label="Last day"><ClusterInput type="date" value={scheduledFor} disabled={busy} onChange={(event) => setScheduledFor(event.target.value)} /></InvField>
        <InvField label="Reason" wide><ClusterTextarea rows={2} aria-label="Offboarding reason or lifecycle context" value={reason} disabled={busy} onChange={(event) => setReason(event.target.value)} /></InvField>
        <InvField label="Internal notes" wide><ClusterTextarea rows={2} aria-label="Offboarding internal notes" value={notes} disabled={busy} onChange={(event) => setNotes(event.target.value)} /></InvField>
      </div>
    </div>
    {subjectUserId ? <InvBlock title={`What ${subject?.displayName || "they"} hold${subject ? "s" : ""}`}>
      {currentPreview ? <>
        {holdGrid(holds(currentPreview))}
        {currentPreview.handoffRequired && !handoffUserId ? <p className="inv-note inv-note--error"><ClusterIcon name="warning" />They own or lead things that need a new owner. Choose who to hand off to.</p> : null}
        {(currentPreview.equipmentReservations.length > 0 || (currentPreview.inventoryPhysicalAllocationCount || 0) > 0) ? <p className="inv-note"><ClusterIcon name="tools" />Equipment to collect: {[...currentPreview.equipmentReservations.map((entry) => entry.resourceName), ...(currentPreview.inventoryAllocations || []).filter((entry) => ["physical", "equipment"].includes(entry.kind)).map((entry) => `${entry.assetTitle}${entry.quantity > 1 ? ` ×${entry.quantity}` : ""}`)].join(", ")}</p> : null}
      </> : <InvList label="Checking" loading>{[]}</InvList>}
    </InvBlock> : null}
    <div className="inv-form__actions">
      <ClusterButton type="button" size="compact" variant="quiet" onClick={close}>Cancel</ClusterButton>
      <ClusterButton type="button" size="compact" variant="primary" busy={busy} disabled={busy || !subjectUserId || !currentPreview || (currentPreview.handoffRequired === true && !handoffUserId)} onClick={() => void createCase()}>Start offboarding</ClusterButton>
    </div>
  </InvPanel>;

  const review = selected ? credentialReviews[selected.id] : null;
  const result = selected?.result || null;
  const resultRows: Array<[string, React.ReactNode]> = result ? ([
    ["Projects left", result.projectMembershipsEnded], ["Library items handed off", result.libraryItemsTransferred], ["Sessions signed out", result.sessionsRevoked],
    ["Seats revoked", result.inventoryAllocationsRevoked], ["Keys revoked", result.assignedKeysRevoked], ["Package access removed", result.packageEntitlementsRevoked],
    ["Package pins revoked", result.packagePinsRevoked], ["Requests cancelled", Number(result.pendingInventoryRequestsCancelled || 0) + Number(result.pendingPackageRequestsCancelled || 0)],
    ["Equipment still out", result.physicalCustodyOutstanding],
  ] as Array<[string, unknown]>).filter(([, value]) => Number(value) > 0).map(([label, value]) => [label, String(value)]) : [];
  const equipmentNeeded = Boolean(selected?.snapshot?.equipmentReservationCount || selected?.snapshot?.inventoryPhysicalAllocationCount);

  const panel = selected ? <InvPanel key={selected.id} icon="user" title={selected.subject?.displayName || "Former member"} subtitle={selected.subject ? `@${selected.subject.username}` : undefined}
    status={caseStatus(selected)} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} notice={notice}
    actions={open(selected) ? <>
      <ClusterButton size="compact" variant="danger" disabled={busy || (selected.equipmentStatus === "pending" && equipmentNeeded)} title={selected.equipmentStatus === "pending" && equipmentNeeded ? "Record the equipment first" : undefined} onClick={() => setConfirmCase(selected)}>Complete offboarding…</ClusterButton>
      <span className="inv-panel__spacer" />
      <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => { setCancelCase(selected); setCancelReason(""); }}>Cancel case…</ClusterButton>
    </> : selected.status === "completed" ? <>
      <ClusterButton size="compact" variant="quiet" busy={reviewingCredentials === selected.id} disabled={busy || Boolean(reviewingCredentials)} onClick={() => void reviewCredentialClosure(selected)}><ClusterIcon name="lock" />Check credentials</ClusterButton>
      {!selected.returnedAt ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void inspectReturn(selected)}><ClusterIcon name="refresh" />Return to studio…</ClusterButton> : null}
    </> : null}>
    {errorBox}
    {cancelCase?.id === selected.id ? <div className="inv-form" role="group" aria-label="Cancel offboarding case">
      <h3>Cancel this offboarding?</h3>
      <p className="inv-muted">The case is kept for the record. No access is revoked.</p>
      <ClusterTextarea rows={2} aria-label="Offboarding cancellation reason" value={cancelReason} disabled={busy} placeholder="Reason" onChange={(event) => setCancelReason(event.target.value)} />
      <div className="inv-form__actions"><ClusterButton type="button" size="compact" variant="quiet" disabled={busy} onClick={() => { setCancelCase(null); setCancelReason(""); }}>Keep case</ClusterButton><ClusterButton type="button" size="compact" variant="danger" busy={busy} disabled={busy || !cancelReason.trim()} onClick={() => void cancelPendingCase()}>Cancel case</ClusterButton></div>
    </div> : null}
    {returnCase?.id === selected.id ? <div className="inv-form" role="group" aria-label="Return to studio review">
      <h3>Return to studio</h3>
      <p className="inv-muted">Keeps who they are and their history. Old projects, roles, seats, keys, sign-ins and PIN are not restored; the account stays disabled until you set up new access.</p>
      {returnPreview ? <>
        <div className="inv-form__fields">
          <InvField label="Account type"><ClusterNativeSelect value={returnAccountType} disabled={busy} onChange={(event) => setReturnAccountType(event.target.value)}><option value="employee">Employee</option><option value="contractor">Contractor</option><option value="client">Client</option><option value="guest">Guest</option></ClusterNativeSelect></InvField>
          <InvField label={returnAccountType === "employee" ? "Access ends (optional)" : "Access ends"}><ClusterInput type="date" value={returnExpires} disabled={busy} onChange={(event) => setReturnExpires(event.target.value)} /></InvField>
          <InvField label="Reason (10+ characters)" wide><ClusterTextarea rows={2} aria-label="Reason for return to studio" value={returnReason} disabled={busy} onChange={(event) => setReturnReason(event.target.value)} /></InvField>
        </div>
        <div className="inv-form__actions"><ClusterButton type="button" size="compact" variant="quiet" disabled={busy} onClick={() => { setReturnCase(null); setReturnPreview(null); }}>Cancel</ClusterButton>
          <ClusterButton type="button" size="compact" variant="primary" busy={busy} disabled={busy || returnReason.trim().length < 10 || (returnAccountType !== "employee" && !returnExpires) || (returnExpires ? new Date(`${returnExpires}T23:59:59`) <= new Date() : false)} onClick={() => void performReturn()}>Record return</ClusterButton></div>
      </> : <InvList label="Checking" loading>{[]}</InvList>}
    </div> : null}
    {review ? <p className={`inv-note${review.operatorReviewRequired ? " inv-note--error" : ""}`} role="status"><ClusterIcon name="lock" />
      {review.operatorReviewRequired ? `Needs review: ${Object.entries(review.remaining).filter(([, value]) => value).map(([kind, value]) => `${value} ${kind.replace(/([A-Z])/g, " $1").toLowerCase()}`).join(", ") || review.note}` : "Nothing left: no Cluster access remains."}
      {review.exposedPreviouslyRevealedKeys ? ` ${review.exposedPreviouslyRevealedKeys} revealed keys still need rotating with their store.` : ""}
    </p> : null}
    <div className="inv-panel__columns">
      <div className="inv-panel__main">
        <InvBlock title="Details"><InvFacts rows={[
          ["Last day", shortDate(selected.scheduledFor)], ["Hand off to", selected.handoff?.displayName], ["Started", shortDate(selected.createdAt)],
          ["Returned", selected.returnedAt ? shortDate(selected.returnedAt) : null], ["Record", selected.personnelRecordId ? <code key="r">{selected.personnelRecordId.slice(0, 8)}</code> : null],
        ]} />{selected.reason ? <p className="inv-notes">{selected.reason}</p> : null}{selected.notes ? <p className="inv-muted">{selected.notes}</p> : null}</InvBlock>
        {selected.status === "completed" ? <InvBlock title="Done">
          {resultRows.length ? <InvFacts rows={resultRows} /> : <p className="inv-muted">Nothing needed handing off.</p>}
          {Number(result?.exposedKeysRequireExternalReview || 0) > 0 ? <p className="inv-note inv-note--error" role="alert"><ClusterIcon name="warning" />{String(result?.exposedKeysRequireExternalReview)} keys they had seen must be revoked or rotated with the store. Removing access here can't un-reveal them.</p> : null}
        </InvBlock> : <InvBlock title="What they hold">{holdGrid(holds(selected.snapshot))}</InvBlock>}
      </div>
      <div className="inv-panel__side">
        <InvBlock title="Equipment" aside={<span className="inv-pill" data-tone={selected.equipmentStatus === "pending" ? equipmentNeeded ? "warning" : undefined : "good"}>{selected.equipmentStatus === "pending" ? equipmentNeeded ? "To collect" : "None out" : selected.equipmentStatus === "returned" ? "Returned" : "Waived"}</span>}>
          {selected.equipmentEvidenceNote ? <p className="inv-notes">{selected.equipmentEvidenceNote}</p> : null}
          {open(selected) && selected.equipmentStatus === "pending" ? <>
            <ClusterTextarea rows={2} aria-label={`Equipment evidence note for ${selected.subject?.displayName || selected.subjectUserId}`} value={equipmentNotes[selected.id] || ""} disabled={busy} placeholder="Note (needed to waive)" onChange={(event) => setEquipmentNotes((current) => ({ ...current, [selected.id]: event.target.value }))} />
            <div className="inv-inline"><ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void recordEquipment(selected, "returned")}>Mark returned</ClusterButton><ClusterButton size="compact" variant="quiet" disabled={busy || !(equipmentNotes[selected.id] || "").trim()} onClick={() => void recordEquipment(selected, "waived")}>Waive</ClusterButton></div>
          </> : null}
        </InvBlock>
      </div>
    </div>
  </InvPanel> : null;

  return <>
    <InvView open={Boolean(panel || creating)} expanded={expanded} list={list} panel={creating ? creator : panel} />
    <DangerConfirmDialog open={Boolean(confirmCase)} title="Complete offboarding?" description="Disables the account, signs them out everywhere, revokes keys, seats and Package access, cancels pending requests, and hands their work to the new owner. Keys they already saw need rotating with the store." resource={confirmCase?.subject?.displayName || confirmCase?.subjectUserId || "Person"} consequence="They will no longer be able to sign in. Their history is kept." confirmLabel="Complete offboarding" busy={busy} onCancel={() => !busy && setConfirmCase(null)} onConfirm={() => void executeCase()} />
  </>;
}
