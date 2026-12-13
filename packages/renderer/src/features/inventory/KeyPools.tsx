import { useEffect, useRef, useState } from "react";
import { api } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterVisualComposition } from "../../components/ClusterVisualMetrics";
import { InventoryKeyCustodyReview } from "./InventoryKeyCustodyReview";
import { InvBlock, InvEmpty, InvField, InvFilter, InvForm, InvList, InvPanel, InvRow, InvToolbar, InvView, PersonPicker, due, errorText, personName, useInventory, useMutation, usePeople } from "./inventory-ui";

// Commercial keys are managed in Inventory while their ciphertext remains in Vault.
// No ordinary listing fetches an encrypted value or a Vault record ID.
type KeyPool = { id: string; title: string; kind: string; provider?: string | null; status: string; revision: number; _count?: { keys: number } };
type PoolKey = { id: string; status: string; revision: number; userId?: string | null; assignedAt?: string | null; expiresAt?: string | null; firstRevealedAt?: string | null; closedReason?: string | null };
const KIND: Record<string, string> = { game_key: "Game keys", license_key: "License keys" };
const STATE: Record<string, string> = { available: "Available", assigned: "Assigned", redeemed: "Redeemed", revoked: "Revoked" };
const keyExpired = (key: PoolKey) => key.status === "assigned" && Boolean(key.expiresAt && new Date(key.expiresAt) <= new Date());

export function KeyPools({ focusId = "" }: { focusId?: string }) {
  const [pools, setPools] = useState<KeyPool[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [state, setState] = useState<"active" | "closed" | "all">("all");
  const [selectedId, setSelectedId] = useState(focusId);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [listError, setListError] = useState("");
  const sequence = useRef(0);
  const { flag } = useInventory();
  async function load(next: string | null = null) {
    const seq = ++sequence.current;
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (next) query.set("cursor", next);
      if (search.trim()) query.set("q", search.trim());
      const response = await api<{ pools: KeyPool[]; nextCursor: string | null }>(`/api/admin/inventory/key-pools?${query}`);
      if (seq !== sequence.current) return;
      setPools((current) => next ? [...current.filter((old) => !(response.pools || []).some((pool) => pool.id === old.id)), ...(response.pools || [])] : response.pools || []);
      setCursor(response.nextCursor || null); setListError("");
    } catch (failure) { if (seq === sequence.current) setListError(errorText(failure)); }
    finally { if (seq === sequence.current) setLoading(false); }
  }
  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 200 : 0);
    return () => { clearTimeout(timer); sequence.current++; };
  }, [search]);
  const shown = pools.filter((pool) => state === "all" || pool.status === state);
  const selected = pools.find((pool) => pool.id === selectedId) || null;
  const close = () => { setSelectedId(""); setCreating(false); setExpanded(false); };

  const list = <>
    <InvToolbar search={search} onSearch={setSearch} placeholder="Search pools" filter={<InvFilter label="Show" value={state} onChange={setState} options={[["all", "All pools"], ["active", "Open"], ["closed", "Closed"]]} />}>
      <ClusterButton size="compact" variant="primary" onClick={() => { setSelectedId(""); setCreating(true); }}><ClusterIcon name="plus" />New pool</ClusterButton>
    </InvToolbar>
    {listError ? <p className="inv-note inv-note--error" role="alert">{listError}</p> : null}
    <InvList label="Key pools" loading={loading}
      empty={<InvEmpty icon="game" title={search ? "No matching pools" : "No key pools yet"} action={search ? null : <ClusterButton size="compact" variant="primary" onClick={() => setCreating(true)}><ClusterIcon name="plus" />New pool</ClusterButton>} />}
      more={cursor ? <ClusterButton size="compact" variant="quiet" disabled={loading} onClick={() => void load(cursor)}>Load more</ClusterButton> : null}>
      {shown.map((pool) => <InvRow key={pool.id} icon="game" title={pool.title} selected={pool.id === selectedId} subtitle={[pool.provider, KIND[pool.kind] || pool.kind].filter(Boolean).join(" · ")}
        trailing={<span className="inv-count">{pool._count?.keys ?? 0}<small> keys</small></span>} status={flag(pool.id) || (pool.status === "active" ? null : { label: "Closed" })}
        onClick={() => { setCreating(false); setSelectedId((id) => id === pool.id ? "" : pool.id); }} />)}
    </InvList>
  </>;

  return <InvView open={Boolean(selected || creating)} expanded={expanded} list={list} panel={creating
    ? <PoolCreator expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onCreated={async (pool) => { setCreating(false); await load(); setPools((current) => current.some((row) => row.id === pool.id) ? current : [pool, ...current]); setSelectedId(pool.id); }} />
    : selected ? <PoolPanel key={selected.id} pool={selected} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onPool={(pool) => setPools((current) => current.map((row) => row.id === pool.id ? pool : row))} onChanged={() => load()} /> : null} />;
}

function PoolCreator({ expanded, onExpand, onClose, onCreated }: { expanded: boolean; onExpand: () => void; onClose: () => void; onCreated: (pool: KeyPool) => Promise<void> }) {
  const [draft, setDraft] = useState({ title: "", kind: "game_key", provider: "" });
  const mutation = useMutation();
  return <InvPanel icon="game" title="New key pool" expanded={expanded} onExpand={onExpand} onClose={onClose} notice={{ error: mutation.error, clear: mutation.clear }}>
    <InvForm title="Pool" submit="Create key pool" busy={mutation.busy} disabled={!draft.title.trim()} onCancel={onClose} onSubmit={() => void mutation.run(async () => {
      const response = await api<{ pool: KeyPool }>("/api/admin/inventory/key-pools", { method: "POST", body: JSON.stringify({ ...draft, provider: draft.provider || null }) });
      await onCreated(response.pool);
    })}>
      <InvField label="Name" wide><ClusterInput autoFocus maxLength={160} value={draft.title} placeholder="Launch keys, press keys…" onChange={(event) => setDraft((old) => ({ ...old, title: event.target.value }))} /></InvField>
      <InvField label="Store"><ClusterInput maxLength={160} value={draft.provider} placeholder="Steam, Epic…" onChange={(event) => setDraft((old) => ({ ...old, provider: event.target.value }))} /></InvField>
      <InvField label="Type"><ClusterNativeSelect value={draft.kind} onChange={(event) => setDraft((old) => ({ ...old, kind: event.target.value }))}><option value="game_key">Game keys</option><option value="license_key">License keys</option></ClusterNativeSelect></InvField>
    </InvForm>
  </InvPanel>;
}

type KeyAction = { keyId: string; kind: "assign" | "redeemed" | "revoked"; userId: string; reason: string; expiresAt: string };

function PoolPanel({ pool, expanded, onExpand, onClose, onPool, onChanged }: { pool: KeyPool; expanded: boolean; onExpand: () => void; onClose: () => void; onPool: (pool: KeyPool) => void; onChanged: () => Promise<void> }) {
  const [keys, setKeys] = useState<PoolKey[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "available" | "assigned" | "closed">("all");
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState("");
  const [action, setAction] = useState<KeyAction | null>(null);
  const [shown, setShown] = useState<{ id: string; value: string } | null>(null);
  const people = usePeople();
  const sequence = useRef(0);
  async function loadKeys(next: string | null = null) {
    const seq = ++sequence.current;
    const response = await api<{ pool: KeyPool; keys: PoolKey[]; nextCursor: string | null }>(`/api/admin/inventory/key-pools/${encodeURIComponent(pool.id)}/keys${next ? `?cursor=${encodeURIComponent(next)}` : ""}`);
    if (seq !== sequence.current) return;
    onPool(response.pool);
    setKeys((current) => next ? [...current.filter((old) => !response.keys.some((row) => row.id === old.id)), ...(response.keys || [])] : response.keys || []);
    setCursor(response.nextCursor || null);
  }
  const mutation = useMutation(async () => { await Promise.all([loadKeys(), onChanged()]); });
  useEffect(() => { void loadKeys().catch((failure) => mutation.setError(errorText(failure))); return () => { sequence.current++; }; }, [pool.id]);
  // Plaintext never outlives 20 seconds or a hidden tab.
  useEffect(() => {
    const onHidden = () => { if (document.visibilityState === "hidden") { setShown(null); setImportText(""); } };
    document.addEventListener("visibilitychange", onHidden);
    return () => document.removeEventListener("visibilitychange", onHidden);
  }, []);
  useEffect(() => { if (!shown) return; const timer = setTimeout(() => setShown(null), 20_000); return () => clearTimeout(timer); }, [shown]);

  const values = importText.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  const safeInput = values.length > 0 && values.length <= 100 && values.every((value) => value.length <= 256);
  const counts = { available: keys.filter((key) => key.status === "available").length, assigned: keys.filter((key) => key.status === "assigned" && !keyExpired(key)).length, expired: keys.filter(keyExpired).length, closed: keys.filter((key) => !["available", "assigned"].includes(key.status)).length };
  const visible = keys.filter((key) => filter === "all" || (filter === "closed" ? !["available", "assigned"].includes(key.status) : key.status === filter));
  const open = pool.status === "active";

  async function reveal(key: PoolKey) {
    if (!await confirmCluster({ title: "Reveal key", message: "This is audited. The key shows for 20 seconds.", confirmLabel: "Reveal" })) return;
    await mutation.run(async () => {
      const seq = sequence.current;
      const response = await api<{ value: string }>(`/api/admin/inventory/key-pools/${encodeURIComponent(pool.id)}/keys/${encodeURIComponent(key.id)}/reveal`, { method: "POST", headers: { "X-Cluster-Confirmation": "REVEAL INVENTORY KEY" }, body: JSON.stringify({ expectedRevision: key.revision }) });
      if (seq !== sequence.current || document.visibilityState === "hidden") return;
      setShown({ id: key.id, value: response.value });
    });
  }

  return <InvPanel icon="game" title={pool.title} subtitle={[pool.provider, KIND[pool.kind] || pool.kind].filter(Boolean).join(" · ")} status={open ? { label: "Open", tone: "good" } : { label: "Closed" }}
    expanded={expanded} onExpand={onExpand} onClose={onClose} notice={{ error: mutation.error, message: mutation.message, clear: mutation.clear }}
    actions={<>
      {open ? <ClusterButton size="compact" variant="primary" selected={importing} onClick={() => setImporting(!importing)}><ClusterIcon name="upload" />Import keys</ClusterButton> : null}
      <span className="inv-panel__spacer" />
      <ClusterButton size="compact" variant="quiet" disabled={mutation.busy} onClick={() => void mutation.run(() => api(`/api/admin/inventory/key-pools/${encodeURIComponent(pool.id)}/lifecycle`, { method: "POST", headers: { "X-Cluster-Confirmation": "CHANGE KEY POOL STATUS" }, body: JSON.stringify({ expectedRevision: pool.revision, status: open ? "closed" : "active" }) }), open ? "Pool closed to new assignments." : "Pool reopened.")}>{open ? "Close pool" : "Reopen pool"}</ClusterButton>
    </>}>
    {importing && open ? <InvForm title="Import keys" submit={`Import ${values.length || ""} encrypted`.replace("  ", " ")} busy={mutation.busy} disabled={!safeInput} onCancel={() => { setImporting(false); setImportText(""); }}
      onSubmit={() => void mutation.run(async () => {
        await api(`/api/admin/inventory/key-pools/${encodeURIComponent(pool.id)}/import`, { method: "POST", headers: { "X-Cluster-Confirmation": "IMPORT KEY POOL" }, body: JSON.stringify({ expectedRevision: pool.revision, values }) });
        setImportText(""); setImporting(false);
      }, `${values.length} encrypted keys imported.`)}>
      <InvField label={`One per line · ${values.length}/100`} wide><textarea className="cluster-input inv-mono" rows={6} autoComplete="off" spellCheck={false} value={importText} onChange={(event) => setImportText(event.target.value)} /></InvField>
      {values.length > 100 ? <p className="inv-note inv-note--error">Up to 100 keys per import.</p> : null}
    </InvForm> : null}

    <div className="inv-panel__columns">
      <div className="inv-panel__main">
        <InvBlock title="Keys" aside={<InvFilter label="Show keys" value={filter} onChange={setFilter} options={[["all", `All · ${keys.length}${cursor ? "+" : ""}`], ["available", `Available · ${counts.available}`], ["assigned", `Assigned · ${counts.assigned + counts.expired}`], ["closed", `Redeemed or revoked · ${counts.closed}`]]} />}>
          {keys.length ? <ClusterVisualComposition label="Keys" total={keys.length} parts={[{ label: "Available", value: counts.available, tone: "good" }, { label: "Assigned", value: counts.assigned, tone: "accent" }, { label: "Expired", value: counts.expired, tone: "warning" }, { label: "Closed", value: counts.closed, tone: "neutral" }]} /> : null}
          {!keys.length ? <InvEmpty icon="lock" title="No keys yet" action={open ? <ClusterButton size="compact" variant="primary" onClick={() => setImporting(true)}><ClusterIcon name="upload" />Import keys</ClusterButton> : null} /> : null}
          <ul className="inv-keys">{visible.map((key) => {
            const lease = key.status === "assigned" ? due(key.expiresAt, "Ends", "Expired", 7) : null;
            return <li key={key.id}>
              <div className="inv-key">
                <code>{key.id.slice(0, 8)}</code>
                <span className="inv-key__holder">{key.userId ? personName(people, key.userId) : key.closedReason || "Unassigned"}{key.firstRevealedAt ? <small> · disclosed</small> : null}</span>
                <span className="inv-pill" data-tone={keyExpired(key) ? "danger" : key.status === "available" ? "good" : key.status === "assigned" ? lease?.tone || "info" : undefined}>{keyExpired(key) ? "Expired" : key.status === "assigned" && lease ? lease.label : STATE[key.status] || key.status}</span>
                {action?.keyId !== key.id ? <span className="inv-key__actions">
                  {key.status === "available" && open ? <ClusterButton size="compact" variant="quiet" onClick={() => setAction({ keyId: key.id, kind: "assign", userId: "", reason: "", expiresAt: "" })}>Assign…</ClusterButton> : null}
                  {key.status === "assigned" ? <>
                    <ClusterButton size="compact" variant="quiet" disabled={mutation.busy || !open || keyExpired(key)} title="Reveal assigned key (audited)" onClick={() => void reveal(key)}>Reveal</ClusterButton>
                    <ClusterButton size="compact" variant="quiet" onClick={() => setAction({ keyId: key.id, kind: "redeemed", userId: "", reason: "", expiresAt: "" })}>Redeemed…</ClusterButton>
                  </> : null}
                  {["available", "assigned"].includes(key.status) ? <ClusterButton size="compact" variant="quiet" className="inv-danger" onClick={() => { setShown(null); setAction({ keyId: key.id, kind: "revoked", userId: "", reason: "", expiresAt: "" }); }}>Revoke…</ClusterButton> : null}
                </span> : null}
              </div>
              {shown?.id === key.id ? <div className="inv-secret" role="status"><code>{shown.value}</code>
                <ClusterButton size="compact" variant="quiet" onClick={() => void copyClusterText(shown.value)}>Copy</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => setShown(null)}>Hide now</ClusterButton></div> : null}
              {action?.keyId === key.id ? <InvForm title={action.kind === "assign" ? "Assign key" : action.kind === "redeemed" ? "Mark redeemed" : "Revoke key"} tone={action.kind === "revoked" ? "danger" : "primary"}
                submit={action.kind === "assign" ? "Request key issuance" : `Confirm ${action.kind}`} busy={mutation.busy}
                disabled={action.kind === "assign" ? !action.userId || !action.expiresAt || action.reason.trim().length < 8 : action.reason.trim().length < 3}
                onCancel={() => setAction(null)} onSubmit={() => void mutation.run(async () => {
                  if (action.kind === "assign") {
                    const person = people.find((row) => row.id === action.userId);
                    if (!person) throw new Error("Recipient not in the active Inventory roster; refresh.");
                    await api("/api/admin/inventory/access-requests", { method: "POST", body: JSON.stringify({ operation: "key_issue", targetId: key.id, userId: action.userId, expectedRevision: key.revision, expectedProfileRevision: person.profileRevision, quantity: 1, expiresAt: new Date(action.expiresAt).toISOString(), reason: action.reason }) });
                  } else {
                    await api(`/api/admin/inventory/key-pools/${encodeURIComponent(pool.id)}/keys/${encodeURIComponent(key.id)}/decision`, { method: "POST", headers: { "X-Cluster-Confirmation": "CLOSE INVENTORY KEY" }, body: JSON.stringify({ expectedRevision: key.revision, decision: action.kind, reason: action.reason }) });
                  }
                  setAction(null); setShown(null);
                }, action.kind === "assign" ? "Key issuance requested. Another admin approves it." : `Key ${action.kind}.`)}>
                {action.kind === "assign" ? <>
                  <InvField label="Recipient"><PersonPicker people={people} value={action.userId} onChange={(userId) => setAction((old) => old && ({ ...old, userId }))} /></InvField>
                  <InvField label="Access ends (max 180 days)"><ClusterInput type="datetime-local" value={action.expiresAt} onChange={(event) => setAction((old) => old && ({ ...old, expiresAt: event.target.value }))} /></InvField>
                  <InvField label="Reason (8+ characters)" wide><ClusterInput maxLength={1000} value={action.reason} onChange={(event) => setAction((old) => old && ({ ...old, reason: event.target.value }))} /></InvField>
                </> : <InvField label="Reason" wide><ClusterInput maxLength={1000} value={action.reason} onChange={(event) => setAction((old) => old && ({ ...old, reason: event.target.value }))} /></InvField>}
              </InvForm> : null}
            </li>;
          })}</ul>
          {cursor ? <ClusterButton size="compact" variant="quiet" disabled={mutation.busy} onClick={() => void loadKeys(cursor)}>Load more keys</ClusterButton> : null}
        </InvBlock>
      </div>
      <div className="inv-panel__side"><InventoryKeyCustodyReview poolId={pool.id} /></div>
    </div>
  </InvPanel>;
}
