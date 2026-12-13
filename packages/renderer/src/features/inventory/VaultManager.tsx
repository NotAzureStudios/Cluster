import { useEffect, useRef, useState } from "react";
import { api, formatApiError } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterVisualComposition } from "../../components/ClusterVisualMetrics";
import { SECRET_INPUT_PROPS } from "../../components/secret-input";
import { InvBlock, InvEmpty, InvFacts, InvField, InvFilter, InvForm, InvList, InvPanel, InvRow, InvToolbar, InvView, due, shortDate, useInventory, type Tone } from "./inventory-ui";

type VaultRecord = {
  id: string; name: string; kind: string; fingerprint: string;
  revision: number; createdAt: string; updatedAt: string;
  expiresAt?: string | null; revokedAt?: string | null;
};
type VaultPage = { secrets: VaultRecord[]; nextCursor: string | null };
export type VaultRotationReview = { id: string; secretId: string; expectedRevision: number; requestedById: string;
  reviewedById: string | null; status: string; reason: string; reviewReason: string | null;
  requestedAt: string; expiresAt: string; externalStatus: string | null; externalNote: string | null };

const KINDS: Array<[string, string, ClusterIconName]> = [["integration", "Integration", "link"], ["password", "Password", "lock"], ["license_key", "License key", "ticket"], ["game_key", "Game key", "game"], ["other", "Other", "file"]];
const kindLabel = (kind: string) => KINDS.find(([id]) => id === kind)?.[1] || kind;
const kindIcon = (kind: string): ClusterIconName => KINDS.find(([id]) => id === kind)?.[2] || "lock";
function secretState(item: VaultRecord) {
  return item.revokedAt ? "Revoked" : item.expiresAt && new Date(item.expiresAt).getTime() <= Date.now() ? "Expired" : "Active";
}
function secretStatus(item: VaultRecord): { label: string; tone?: Tone } {
  const state = secretState(item);
  if (state === "Revoked") return { label: "Revoked" };
  if (state === "Expired") return { label: "Expired", tone: "danger" };
  const soon = due(item.expiresAt, "Expires", "Expired", 7);
  return soon?.tone ? soon : { label: "Active", tone: "good" };
}

/** Raw values stay in component memory only. The list projection never requests ciphertext. */
export function VaultManager({ focusId = "" }: { focusId?: string }) {
  const [records, setRecords] = useState<VaultRecord[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState(focusId);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "expired" | "revoked">(focusId ? "all" : "active");
  const [kindFilter, setKindFilter] = useState("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const requestId = useRef(0);
  const mounted = useRef(true);
  const selected = records.find((item) => item.id === selectedId) || null;

  async function load(next: string | null = null, q = search) {
    const sequence = ++requestId.current;
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set("q", q.trim());
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (kindFilter !== "all") params.set("kind", kindFilter);
      if (next) params.set("cursor", next);
      const result = await api<VaultPage>(`/api/admin/vault/secrets?${params}`);
      if (!mounted.current || sequence !== requestId.current) return;
      const rows = result.secrets || [];
      setRecords((current) => next ? [...current.filter((item) => !rows.some((row) => row.id === item.id)), ...rows] : rows);
      setCursor(result.nextCursor || null);
      setError("");
    } catch (failure) {
      if (mounted.current && sequence === requestId.current) setError(formatApiError(failure));
    } finally {
      if (mounted.current && sequence === requestId.current) setLoading(false);
    }
  }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; requestId.current++; }; }, []);
  useEffect(() => {
    const timeout = setTimeout(() => void load(null, search), search ? 250 : 0);
    return () => { clearTimeout(timeout); requestId.current++; };
  }, [search, statusFilter, kindFilter]);
  const close = () => { setSelectedId(""); setCreateOpen(false); setExpanded(false); };
  const counts = { active: records.filter((record) => secretState(record) === "Active").length, expired: records.filter((record) => secretState(record) === "Expired").length, revoked: records.filter((record) => secretState(record) === "Revoked").length };

  const list = <>
    <InvToolbar search={search} onSearch={setSearch} placeholder="Search secrets"
      filter={<>
        <InvFilter label="Show" value={statusFilter} onChange={setStatusFilter} options={[["active", "Active"], ["expired", "Expired"], ["revoked", "Revoked"], ["all", "All"]]} />
        <InvFilter label="Type" value={kindFilter} onChange={setKindFilter} options={[["all", "All types"], ...KINDS.map(([id, label]) => [id, label] as [string, string])]} />
      </>}>
      <ClusterButton variant="primary" size="compact" onClick={() => { setSelectedId(""); setCreateOpen(true); }}><ClusterIcon name="plus" />New secret</ClusterButton>
    </InvToolbar>
    {records.length && statusFilter === "all" ? <ClusterVisualComposition label={cursor ? "Loaded credentials · more available" : "Credential states"} total={records.length} parts={[
      { label: "Active", value: counts.active, tone: "good" }, { label: "Expired", value: counts.expired, tone: "warning" }, { label: "Revoked", value: counts.revoked, tone: "neutral" },
    ]} /> : null}
    {error ? <p className="inv-note inv-note--error" role="alert">{error}</p> : null}
    <InvList label="Stored secret metadata" loading={loading}
      empty={<InvEmpty icon="lock" title={search || statusFilter !== "active" || kindFilter !== "all" ? "No matching secrets" : "No secrets yet"}
        action={search || statusFilter !== "active" || kindFilter !== "all" ? <ClusterButton size="compact" variant="quiet" onClick={() => { setSearch(""); setStatusFilter("active"); setKindFilter("all"); }}>Clear filters</ClusterButton> : <ClusterButton size="compact" variant="primary" onClick={() => setCreateOpen(true)}><ClusterIcon name="plus" />New secret</ClusterButton>} />}
      more={cursor ? <ClusterButton size="compact" variant="quiet" disabled={loading} onClick={() => void load(cursor)}>Load more</ClusterButton> : null}>
      {records.map((item) => <InvRow key={item.id} icon={kindIcon(item.kind)} title={item.name} subtitle={kindLabel(item.kind)} status={secretStatus(item)} selected={item.id === selectedId}
        onClick={() => { setCreateOpen(false); setSelectedId((id) => id === item.id ? "" : item.id); }} />)}
    </InvList>
    <p className="inv-footnote"><ClusterIcon name="lock" />Admins only · every reveal is audited</p>
  </>;

  return <InvView open={Boolean(selected || createOpen)} expanded={expanded} list={list} panel={createOpen
    ? <SecretCreator expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onCreated={async () => { setCreateOpen(false); await load(); }} />
    : selected ? <SecretPanel key={selected.id} item={selected} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onChanged={() => load(null, search)} /> : null} />;
}

function SecretCreator({ expanded, onExpand, onClose, onCreated }: { expanded: boolean; onExpand: () => void; onClose: () => void; onCreated: () => Promise<void> }) {
  const [createDraft, setCreateDraft] = useState({ name: "", kind: "integration", value: "", expiresAt: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { refreshCounts } = useInventory();
  // A half-typed secret never survives the tab being hidden.
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === "hidden") setCreateDraft((draft) => ({ ...draft, value: "" })); };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, []);
  async function create() {
    if (!createDraft.name.trim() || !createDraft.value || busy) return;
    setBusy(true); setError("");
    try {
      await api("/api/admin/vault/secrets", { method: "POST", body: JSON.stringify({ ...createDraft, name: createDraft.name.trim(), expiresAt: createDraft.expiresAt ? new Date(createDraft.expiresAt).toISOString() : null }) });
      setCreateDraft({ name: "", kind: "integration", value: "", expiresAt: "" });
      refreshCounts(); await onCreated();
    } catch (failure) { setError(formatApiError(failure)); } finally { setBusy(false); }
  }
  return <InvPanel icon={kindIcon(createDraft.kind)} title="New secret" expanded={expanded} onExpand={onExpand} onClose={onClose} notice={{ error, clear: () => setError("") }}>
    {createDraft.kind === "game_key" || createDraft.kind === "license_key" ? <p className="inv-note">Keys you hand out to people belong in a key pool under Keys. Store one here only if the studio itself uses it.</p> : null}
    <InvForm title="Secret" submit="Store secret" busy={busy} disabled={!createDraft.name.trim() || !createDraft.value} onCancel={onClose} onSubmit={() => void create()}>
      <InvField label="Name" wide><ClusterInput autoFocus maxLength={160} value={createDraft.name} onChange={(event) => setCreateDraft((draft) => ({ ...draft, name: event.target.value }))} /></InvField>
      <InvField label="Type"><ClusterNativeSelect value={createDraft.kind} onChange={(event) => setCreateDraft((draft) => ({ ...draft, kind: event.target.value }))}>{KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</ClusterNativeSelect></InvField>
      <InvField label="Expires (optional)"><ClusterInput type="datetime-local" value={createDraft.expiresAt} onChange={(event) => setCreateDraft((draft) => ({ ...draft, expiresAt: event.target.value }))} /></InvField>
      <InvField label="Value" wide><ClusterInput {...SECRET_INPUT_PROPS} maxLength={16384} value={createDraft.value} onChange={(event) => setCreateDraft((draft) => ({ ...draft, value: event.target.value }))} /></InvField>
    </InvForm>
  </InvPanel>;
}

function SecretPanel({ item, expanded, onExpand, onClose, onChanged }: { item: VaultRecord; expanded: boolean; onExpand: () => void; onClose: () => void; onChanged: () => Promise<void> }) {
  const [metadataOpen, setMetadataOpen] = useState(false);
  const [rotationOpen, setRotationOpen] = useState(false);
  const [metadata, setMetadata] = useState({ name: item.name, kind: item.kind, expiresAt: item.expiresAt ? item.expiresAt.slice(0, 16) : "" });
  const [replacement, setReplacement] = useState("");
  const [rotationReason, setRotationReason] = useState("");
  const [externalStatus, setExternalStatus] = useState("pending_external_update");
  const [externalNote, setExternalNote] = useState("");
  const [rotationReviews, setRotationReviews] = useState<VaultRotationReview[]>([]);
  const [revealed, setRevealed] = useState<{ id: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { refreshCounts } = useInventory();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const revealRequestId = useRef(0);
  const selectedSecretRef = useRef(item.id);
  selectedSecretRef.current = item.id;
  const mutationLock = useRef(false);
  const mounted = useRef(true);
  const active = secretState(item) === "Active";
  const reviews = rotationReviews.filter((review) => review.secretId === item.id && ["pending", "approved"].includes(review.status));

  function conceal() {
    revealRequestId.current++; // Late reveal responses must never reopen a concealed credential.
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setRevealed(null);
  }
  async function loadReviews() {
    try {
      const result = await api<{ reviews: VaultRotationReview[] }>("/api/admin/vault/rotation-reviews");
      if (mounted.current) setRotationReviews(result.reviews || []);
    } catch (failure) { if (mounted.current) setError(formatApiError(failure)); }
  }
  useEffect(() => {
    mounted.current = true;
    void loadReviews();
    const onHidden = () => { if (document.visibilityState === "hidden") { conceal(); setReplacement(""); } };
    document.addEventListener("visibilitychange", onHidden);
    return () => { mounted.current = false; conceal(); document.removeEventListener("visibilitychange", onHidden); };
  }, []);
  useEffect(() => { conceal(); setMetadata({ name: item.name, kind: item.kind, expiresAt: item.expiresAt ? item.expiresAt.slice(0, 16) : "" }); }, [item.revision]);

  async function mutate(task: () => Promise<void>) {
    if (mutationLock.current) return;
    mutationLock.current = true;
    setBusy(true); setError(""); setNotice(""); conceal();
    try { await task(); if (mounted.current) await Promise.all([onChanged(), loadReviews()]); refreshCounts(); }
    catch (failure) { if (mounted.current) setError(`${formatApiError(failure)} Reload before retrying.`); }
    finally { mutationLock.current = false; if (mounted.current) setBusy(false); }
  }

  async function updateMetadata() {
    if (mutationLock.current || !metadata.name.trim() || !active) return;
    const confirmed = await confirmCluster({ title: "Update secret details", message: `Change the name, type or expiry of ${item.name}? Its value is not read or changed.`, confirmLabel: "Save changes" });
    if (!confirmed) return;
    await mutate(async () => {
      await api(`/api/admin/vault/secrets/${encodeURIComponent(item.id)}`, {
        method: "PATCH", headers: { "X-Cluster-Confirmation": "UPDATE VAULT SECRET METADATA" },
        body: JSON.stringify({ name: metadata.name.trim(), kind: metadata.kind, expiresAt: metadata.expiresAt ? new Date(metadata.expiresAt).toISOString() : null, expectedRevision: item.revision }),
      });
      setMetadataOpen(false); setNotice("Details saved.");
    });
  }

  async function reveal() {
    if (mutationLock.current || !active) return;
    const confirmed = await confirmCluster({ title: "Reveal secret", message: `Reveal ${item.name}? This is audited and shows for 20 seconds.`, confirmLabel: "Reveal" });
    if (!confirmed || mutationLock.current || selectedSecretRef.current !== item.id) return;
    mutationLock.current = true; setBusy(true); setError(""); conceal();
    const revealSequence = revealRequestId.current;
    try {
      const result = await api<{ value: string }>(`/api/admin/vault/secrets/${encodeURIComponent(item.id)}/reveal`, { method: "POST", headers: { "X-Cluster-Confirmation": "REVEAL VAULT SECRET" } });
      if (!mounted.current || revealSequence !== revealRequestId.current || selectedSecretRef.current !== item.id || document.visibilityState === "hidden") return;
      setRevealed({ id: item.id, value: result.value });
      timer.current = setTimeout(() => { if (mounted.current) setRevealed(null); timer.current = null; }, 20_000);
    } catch (failure) { if (mounted.current) setError(formatApiError(failure)); }
    finally { mutationLock.current = false; if (mounted.current) setBusy(false); }
  }

  async function requestRotation() {
    if (mutationLock.current || !active || rotationReason.trim().length < 12) return;
    const confirmed = await confirmCluster({ title: "Request rotation", message: `Ask another admin to approve replacing ${item.name}? Enter the new value only after approval.`, confirmLabel: "Request review" });
    if (!confirmed) return;
    await mutate(async () => {
      await api(`/api/admin/vault/secrets/${encodeURIComponent(item.id)}/rotation-requests`, {
        method: "POST", headers: { "X-Cluster-Confirmation": "REQUEST VAULT ROTATION" },
        body: JSON.stringify({ expectedRevision: item.revision, reason: rotationReason.trim() }),
      });
      setRotationReason(""); setReplacement("");
      setNotice("Rotation requested. Another admin reviews it within 24 hours.");
    });
  }

  async function commitRotation(review: VaultRotationReview) {
    if (mutationLock.current || !replacement || externalNote.trim().length < 12) return;
    const confirmed = await confirmCluster({ title: "Replace secret", message: `Replace ${item.name} with the new value? Update the provider yourself; Cluster only changes its own copy.`, confirmLabel: "Replace", tone: "danger" });
    if (!confirmed || mutationLock.current) return;
    const value = replacement;
    await mutate(async () => {
      await api(`/api/admin/vault/rotation-reviews/${encodeURIComponent(review.id)}/commit`, {
        method: "POST", headers: { "X-Cluster-Confirmation": "ROTATE VAULT SECRET" },
        body: JSON.stringify({ value, expectedRevision: item.revision, externalStatus, externalNote: externalNote.trim() }),
      });
      setReplacement(""); setExternalNote(""); setRotationOpen(false);
      setNotice("Replaced. Check the services that use it, then revoke the old credential at the provider.");
    });
  }

  async function revoke() {
    if (mutationLock.current || !active) return;
    const proof = await promptCluster({ title: "Revoke secret", message: `Revoking ${item.name} stops any further reveal or rotation. This can't be undone.`, label: "Type REVOKE", expectedValue: "REVOKE", confirmLabel: "Revoke permanently", tone: "danger" });
    if (proof !== "REVOKE") return;
    await mutate(async () => {
      await api(`/api/admin/vault/secrets/${encodeURIComponent(item.id)}/revoke`, { method: "POST", headers: { "X-Cluster-Confirmation": "REVOKE VAULT SECRET" }, body: JSON.stringify({ expectedRevision: item.revision }) });
      setNotice("Revoked.");
    });
  }

  const expiry = due(item.expiresAt, "Expires", "Expired", 7);
  return <InvPanel icon={kindIcon(item.kind)} title={item.name} subtitle={kindLabel(item.kind)} status={secretStatus(item)} expanded={expanded} onExpand={onExpand} onClose={() => { conceal(); onClose(); }}
    notice={{ error, message: notice, clear: () => { setError(""); setNotice(""); } }}
    actions={active ? <>
      <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void reveal()}><ClusterIcon name="lock" />Reveal</ClusterButton>
      <ClusterButton size="compact" variant="quiet" selected={rotationOpen} onClick={() => setRotationOpen((open) => !open)}><ClusterIcon name="sync" />Rotate{reviews.length ? ` · ${reviews.length}` : ""}</ClusterButton>
      <ClusterButton size="compact" variant="quiet" selected={metadataOpen} onClick={() => setMetadataOpen((open) => !open)}><ClusterIcon name="pen" />Edit</ClusterButton>
      <span className="inv-panel__spacer" />
      <ClusterButton size="compact" variant="quiet" className="inv-danger" disabled={busy} onClick={() => void revoke()}>Revoke…</ClusterButton>
    </> : null}>
    {revealed?.id === item.id && <div className="inv-secret" role="group" aria-label="Revealed secret">
      <code>{revealed.value}</code>
      <ClusterButton size="compact" variant="quiet" onClick={() => void copyClusterText(revealed.value).then((ok) => { if (mounted.current) setNotice(ok ? "Copied. Your clipboard may keep it." : "Couldn't copy."); })}>Copy</ClusterButton>
      <ClusterButton size="compact" variant="quiet" onClick={conceal}>Hide now</ClusterButton>
      <i className="inv-secret__timer" aria-hidden="true" />
    </div>}
    {metadataOpen && <div className="inv-slot"><InvForm title="Edit details" submit="Save" busy={busy} disabled={!metadata.name.trim()} onCancel={() => setMetadataOpen(false)} onSubmit={() => void updateMetadata()}>
      <InvField label="Name" wide><ClusterInput maxLength={160} value={metadata.name} onChange={(event) => setMetadata((draft) => ({ ...draft, name: event.target.value }))} /></InvField>
      <InvField label="Type"><ClusterNativeSelect value={metadata.kind} onChange={(event) => setMetadata((draft) => ({ ...draft, kind: event.target.value }))}>{KINDS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</ClusterNativeSelect></InvField>
      <InvField label="Expires"><ClusterInput type="datetime-local" value={metadata.expiresAt} onChange={(event) => setMetadata((draft) => ({ ...draft, expiresAt: event.target.value }))} /></InvField>
    </InvForm></div>}
    {rotationOpen && <div className="inv-slot">
      {!reviews.length ? <InvForm title="Request rotation" submit="Request approval" busy={busy} disabled={rotationReason.trim().length < 12} onCancel={() => setRotationOpen(false)} onSubmit={() => void requestRotation()}>
        <InvField label="Why (12+ characters)" wide><ClusterInput maxLength={1000} value={rotationReason} onChange={(event) => setRotationReason(event.target.value)} /></InvField>
      </InvForm> : null}
      {reviews.map((review) => review.status === "approved" ? <InvForm key={review.id} title="Approved · enter the new value" submit="Replace secret" tone="danger" busy={busy} disabled={!replacement || externalNote.trim().length < 12} onCancel={() => setRotationOpen(false)} onSubmit={() => void commitRotation(review)}>
        <InvField label="New value" wide><ClusterInput {...SECRET_INPUT_PROPS} maxLength={16384} value={replacement} onChange={(event) => setReplacement(event.target.value)} /></InvField>
        <InvField label="Provider"><ClusterNativeSelect value={externalStatus} onChange={(event) => setExternalStatus(event.target.value)}><option value="pending_external_update">Not updated yet</option><option value="updated_by_operator">Updated</option><option value="not_applicable">Not applicable</option></ClusterNativeSelect></InvField>
        <InvField label="Note (12+ characters, no secrets)"><ClusterInput maxLength={1000} value={externalNote} onChange={(event) => setExternalNote(event.target.value)} /></InvField>
      </InvForm> : <p key={review.id} className="inv-note"><ClusterIcon name="clock" />Waiting for another admin · {review.reason}<span className="inv-note__aside">expires {shortDate(review.expiresAt)}</span></p>)}
    </div>}
    <InvBlock title="Details">
      <InvFacts rows={[
        ["Expires", item.expiresAt ? <span data-tone={expiry?.tone}>{shortDate(item.expiresAt)} · {expiry?.label}</span> : "Never"],
        ["Created", shortDate(item.createdAt)],
        ["Changed", shortDate(item.updatedAt)],
        ["Revoked", item.revokedAt ? shortDate(item.revokedAt) : null],
        ["Fingerprint", <code key="fp">{item.fingerprint.slice(0, 16)}</code>],
        ["Revision", item.revision],
      ]} />
    </InvBlock>
  </InvPanel>;
}

/** Pending rotation requests for Approvals. Replacement values are never part of this queue. */
export function VaultRotationQueue({ onCount }: { onCount?: (count: number) => void }) {
  const [rotationReviews, setRotationReviews] = useState<VaultRotationReview[] | null>(null);
  const [names, setNames] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { refreshCounts, open } = useInventory();
  async function loadReviews() {
    try {
      const result = await api<{ reviews: VaultRotationReview[]; truncated: boolean }>("/api/admin/vault/rotation-reviews");
      const pending = (result.reviews || []).filter((review) => review.status === "pending");
      setRotationReviews(pending); onCount?.(pending.length);
      const page = await api<VaultPage>("/api/admin/vault/secrets?status=active").catch(() => ({ secrets: [] as VaultRecord[] }));
      setNames(Object.fromEntries((page.secrets || []).map((secret) => [secret.id, secret.name])));
    } catch (failure) { setError(formatApiError(failure)); setRotationReviews([]); }
  }
  useEffect(() => { void loadReviews(); }, []);
  async function decideRotation(review: VaultRotationReview, decision: "approve" | "reject") {
    if (busy) return;
    const reason = await promptCluster({ title: `${decision === "approve" ? "Approve" : "Reject"} rotation`, label: "Reason (8+ characters)",
      message: "You must be a different admin from the one who asked. No secret is shown.", confirmLabel: decision === "approve" ? "Approve" : "Reject" });
    if (!reason || reason.trim().length < 8) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await api(`/api/admin/vault/rotation-reviews/${encodeURIComponent(review.id)}/decision`, { method: "POST", headers: { "X-Cluster-Confirmation": "REVIEW VAULT ROTATION" }, body: JSON.stringify({ decision, reason: reason.trim() }) });
      setNotice(decision === "approve" ? "Approved. The requester enters the new value." : "Rejected.");
      await loadReviews(); refreshCounts();
    } catch (failure) { setError(formatApiError(failure)); } finally { setBusy(false); }
  }
  if (!rotationReviews) return null;
  return <InvBlock title="Secret rotations" aside={<small>{rotationReviews.length}</small>}>
    {error ? <p className="inv-note inv-note--error" role="alert">{error}</p> : null}
    {notice ? <p className="inv-note" role="status">{notice}</p> : null}
    {rotationReviews.length ? <ul className="inv-approvals">{rotationReviews.map((review) => <li key={review.id}>
      <span className="inv-row__icon"><ClusterIcon name="sync" /></span>
      <span className="inv-row__copy"><button type="button" className="inv-link" onClick={() => open("secrets", review.secretId)}>{names[review.secretId] || "Secret"}</button><small>{review.reason} · expires {shortDate(review.expiresAt)}</small></span>
      <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void decideRotation(review, "reject")}>Reject</ClusterButton>
      <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void decideRotation(review, "approve")}>Approve</ClusterButton>
    </li>)}</ul> : <p className="inv-muted">No rotations waiting.</p>}
  </InvBlock>;
}
