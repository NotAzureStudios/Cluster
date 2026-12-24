import { useEffect, useRef, useState } from "react";
import { API_URL, api, queryApi } from "../../core/api";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterVisualComposition, ClusterVisualMeter } from "../../components/ClusterVisualMetrics";
import { AssetKit, AssetReceipts, priceLabel, printInventoryLabels, receiptIds, shrinkPhoto, typedCents } from "./InventoryAssetExtras";
import { InvBlock, InvEmpty, InvFacts, InvField, InvFilter, InvForm, InvList, InvPanel, InvRow, InvToolbar, InvView, PersonPicker, assetIcon, due, errorText, personName, shortDate, useInventory, useMutation, usePeople, type Tone } from "./inventory-ui";

// Inventory is the authority for asset lifecycle and allocation tracking.
// Vault remains a separate security projection and is never mixed into these rows.
export type Asset = {
  id: string; title: string; kind: string; provider?: string | null; reference?: string | null; capacity: number; location?: string | null; url?: string | null;
  cost?: string | null; purchasedOn?: string | null; renewsOn?: string | null; notes?: string | null; allocated?: number; available?: number; status: string; revision: number;
  warrantyUntil?: string | null; photoExt?: string | null; receiptItemIds?: string | null; projectId?: string | null; kitId?: string | null;
  costCents?: number | null; costPeriod?: string | null; stockOnHand?: number | null; lowStockAt?: number | null;
};
type Allocation = { id: string; userId: string; quantity: number; reason: string; status: string; revision: number; expiresAt?: string | null; dueAt?: string | null; assignedAt: string; revokedAt?: string | null; closedReason?: string | null };
type Group = "equipment" | "licenses";

const GROUPS: Record<Group, { noun: string; plural: string; add: string; give: string; unit: string; kinds: Array<[string, string]> }> = {
  equipment: { noun: "equipment", plural: "equipment", add: "Add equipment", give: "Check out", unit: "units", kinds: [["equipment", "Equipment"], ["physical", "Supplies"]] },
  licenses: { noun: "license", plural: "licenses", add: "Add license", give: "Issue seat", unit: "seats", kinds: [["license", "License seats"], ["digital", "Digital"]] },
};
const isSeat = (kind: string) => kind === "license" || kind === "digital";
export const photoUrl = (asset: Pick<Asset, "id" | "photoExt" | "revision">) => asset.photoExt ? `${API_URL}/api/inventory/assets/${encodeURIComponent(asset.id)}/photo?v=${asset.revision}` : null;

/** Retired first, then a renewal that is due, then how much is free. */
function assetStatus(asset: Asset): { label: string; tone?: Tone } | null {
  if (asset.status !== "active") return { label: "Retired" };
  const renewal = due(asset.renewsOn);
  if (renewal?.tone) return renewal;
  if (asset.stockOnHand != null && asset.lowStockAt != null && asset.stockOnHand <= asset.lowStockAt) return { label: asset.stockOnHand ? `${asset.stockOnHand} left` : "Out of stock", tone: asset.stockOnHand ? "warning" : "danger" };
  return null;
}
/** Allocations past capacity are shown as they are, not clamped to zero. */
function Availability({ asset, compact = true }: { asset: Asset; compact?: boolean }) {
  const out = asset.allocated ?? 0;
  if (out > asset.capacity) return <span className="inv-pill" data-tone="danger" title={`${out} out, ${asset.capacity} owned`}>{out} out of {asset.capacity}</span>;
  return <ClusterVisualMeter label="Available" value={asset.status === "active" ? asset.available ?? null : 0} total={asset.capacity} tone={asset.available === 0 ? "warning" : "good"} compact={compact} />;
}

type Draft = { title: string; kind: string; provider: string; reference: string; capacity: string; location: string; url: string; purchasedOn: string; renewsOn: string; notes: string; warrantyUntil: string; projectId: string; kitId: string; cost: string; costPeriod: string; costBasis: "all" | "each"; stockOnHand: string; lowStockAt: string };
const day = (value?: string | null) => value ? value.slice(0, 10) : "";
const draftOf = (asset?: Asset, kind = "equipment"): Draft => ({
  title: asset?.title || "", kind: asset?.kind || kind, provider: asset?.provider || "", reference: asset?.reference || "", capacity: String(asset?.capacity ?? 1),
  location: asset?.location || "", url: asset?.url || "", purchasedOn: day(asset?.purchasedOn), renewsOn: day(asset?.renewsOn), notes: asset?.notes || "",
  warrantyUntil: day(asset?.warrantyUntil), projectId: asset?.projectId || "", kitId: asset?.kitId || "",
  cost: asset?.costCents == null ? "" : String(asset.costCents / 100), costPeriod: asset?.costPeriod || (isSeat(asset?.kind || kind) ? "year" : "once"), costBasis: "all",
  stockOnHand: asset?.stockOnHand == null ? "" : String(asset.stockOnHand), lowStockAt: asset?.lowStockAt == null ? "" : String(asset.lowStockAt),
});
const blank = (value: string) => value.trim() || null;
/** The stored price covers every unit, so a price each is multiplied out. */
const draftCents = (draft: Pick<Draft, "cost" | "costBasis" | "capacity">) => { const cents = typedCents(draft.cost); return cents && draft.costBasis === "each" ? cents * Math.max(1, Number(draft.capacity) || 1) : cents; };
const priceValid = (draft: Pick<Draft, "cost" | "costBasis" | "capacity">) => { const cents = draftCents(draft); return cents !== undefined && (cents ?? 0) <= 1_000_000_000; };
const count = (value: string) => value.trim() ? Number(value) : null;
function payload(draft: Draft) {
  return {
    title: draft.title.trim(), kind: draft.kind, capacity: Number(draft.capacity), provider: blank(draft.provider), reference: blank(draft.reference), location: blank(draft.location),
    url: blank(draft.url), purchasedOn: draft.purchasedOn || null, renewsOn: draft.renewsOn || null, notes: blank(draft.notes), warrantyUntil: draft.warrantyUntil || null,
    projectId: draft.projectId || null, kitId: draft.kitId || null, costCents: draftCents(draft) ?? null, costPeriod: draft.costPeriod,
    stockOnHand: count(draft.stockOnHand), lowStockAt: count(draft.lowStockAt),
  };
}

let projectCache: Promise<Array<{ id: string; name: string }>> | null = null;
function useProjects() {
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => {
    projectCache ||= queryApi<Array<{ id: string; name: string; archived?: boolean }>>("/api/projects", { staleMs: 60_000, tags: ["projects"] }).then((value) => (Array.isArray(value) ? value : []).filter((project) => !project.archived)).catch(() => []);
    void projectCache.then(setProjects);
  }, []);
  return projects;
}

/** Equipment people check out, or licenses whose seats people are issued. */
export function AssetCatalog({ group, focusId = "" }: { group: Group; focusId?: string }) {
  const copy = GROUPS[group];
  const { flag } = useInventory();
  const [assets, setAssets] = useState<Asset[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [state, setState] = useState<"active" | "unpriced" | "retired" | "all">("active");
  const [view, setView] = useState<"list" | "grid">(() => { try { return localStorage.getItem(`cluster:inventory-view:${group}`) === "grid" ? "grid" : "list"; } catch { return "list"; } });
  const [selectedId, setSelectedId] = useState(focusId);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [listError, setListError] = useState("");
  const sequence = useRef(0);

  async function load(next: string | null = null) {
    const seq = ++sequence.current;
    setLoading(true);
    try {
      const params = new URLSearchParams({ group });
      if (search.trim()) params.set("q", search.trim());
      if (state === "unpriced") { params.set("status", "active"); params.set("unpriced", "true"); }
      else if (state !== "all") params.set("status", state);
      if (next) params.set("cursor", next);
      const result = await api<{ assets: Asset[]; nextCursor: string | null }>(`/api/admin/inventory/assets?${params}`);
      if (seq !== sequence.current) return;
      const rows = result.assets || [];
      setAssets((current) => next ? [...current.filter((item) => !rows.some((row) => row.id === item.id)), ...rows] : rows);
      setCursor(result.nextCursor || null);
      setListError("");
    } catch (failure) { if (seq === sequence.current) setListError(errorText(failure)); }
    finally { if (seq === sequence.current) setLoading(false); }
  }
  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 200 : 0);
    return () => { clearTimeout(timer); sequence.current++; };
  }, [search, state, group]);
  // A label scan or an attention link can point at a retired item the list doesn't show.
  const [focused, setFocused] = useState<Asset | null>(null);
  useEffect(() => {
    if (!selectedId || assets.some((asset) => asset.id === selectedId)) { setFocused(null); return; }
    let active = true;
    void api<{ assets: Asset[] }>(`/api/admin/inventory/assets?id=${encodeURIComponent(selectedId)}`).then((result) => { if (active) setFocused(result.assets?.[0] || null); }).catch(() => undefined);
    return () => { active = false; };
  }, [selectedId, assets]);
  const selected = assets.find((asset) => asset.id === selectedId) || (focused?.id === selectedId ? focused : null);
  const close = () => { setSelectedId(""); setCreating(false); setExpanded(false); };
  const changeView = (next: "list" | "grid") => { setView(next); try { localStorage.setItem(`cluster:inventory-view:${group}`, next); } catch { /* private mode */ } };

  const list = <>
    <InvToolbar search={search} onSearch={setSearch} placeholder={group === "equipment" ? "Search name, serial, location" : "Search name or provider"} view={view} onView={changeView}
      filter={<InvFilter label="Show" value={state} onChange={setState} options={[["active", "Active"], ["unpriced", "No price"], ["retired", "Retired"], ["all", "All"]]} />}>
      {group === "equipment" ? <ClusterButton size="compact" variant="quiet" title="Print QR labels for the equipment listed" disabled={!assets.length} onClick={() => printInventoryLabels(assets)}><ClusterIcon name="print" />Labels</ClusterButton> : null}
      <ClusterButton size="compact" variant="primary" onClick={() => { setSelectedId(""); setCreating(true); }}><ClusterIcon name="plus" />{copy.add}</ClusterButton>
    </InvToolbar>
    {listError ? <p className="inv-note inv-note--error" role="alert">{listError}</p> : null}
    <InvList mode={view} label={`${copy.plural} catalog`} loading={loading}
      empty={<InvEmpty icon={group === "equipment" ? "tools" : "ticket"} title={search || state !== "active" ? `No matching ${copy.plural}` : `No ${copy.plural} yet`}
        action={search || state !== "active" ? <ClusterButton size="compact" variant="quiet" onClick={() => { setSearch(""); setState("active"); }}>Clear filters</ClusterButton> : <ClusterButton size="compact" variant="primary" onClick={() => setCreating(true)}><ClusterIcon name="plus" />{copy.add}</ClusterButton>} />}
      more={cursor ? <ClusterButton size="compact" variant="quiet" disabled={loading} onClick={() => void load(cursor)}>Load more</ClusterButton> : null}>
      {assets.map((asset) => <InvRow key={asset.id} icon={assetIcon(asset.kind)} photo={photoUrl(asset)} title={asset.title} selected={asset.id === selectedId}
        subtitle={[asset.provider, asset.reference, isSeat(asset.kind) ? null : asset.location].filter(Boolean).join(" · ") || GROUPS[group].kinds.find(([kind]) => kind === asset.kind)?.[1]}
        status={flag(asset.id) || assetStatus(asset)} trailing={<><span className="inv-price" data-empty={asset.costCents == null || undefined}>{asset.costCents == null ? "No price" : priceLabel(asset.costCents, asset.costPeriod)}</span><Availability asset={asset} /></>} onClick={() => { setCreating(false); setSelectedId((id) => id === asset.id ? "" : asset.id); }} />)}
    </InvList>
  </>;

  return <InvView open={Boolean(selected || creating)} expanded={expanded} list={list} panel={creating
    ? <AssetCreator group={group} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onCreated={async (asset) => { setCreating(false); setState("active"); setSearch(""); await load(); setSelectedId(asset.id); }} />
    : selected ? <AssetPanel key={selected.id} asset={selected} group={group} catalog={assets} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onChanged={() => load()} /> : null} />;
}

function AssetCreator({ group, expanded, onExpand, onClose, onCreated }: { group: Group; expanded: boolean; onExpand: () => void; onClose: () => void; onCreated: (asset: Asset) => Promise<void> }) {
  const copy = GROUPS[group];
  const [draft, setDraft] = useState<Draft>(() => draftOf(undefined, copy.kinds[0][0]));
  const mutation = useMutation();
  const valid = draft.title.trim() && priceValid(draft) && Number.isInteger(Number(draft.capacity)) && Number(draft.capacity) >= 1;
  return <InvPanel icon={assetIcon(draft.kind)} title={`New ${copy.noun}`} expanded={expanded} onExpand={onExpand} onClose={onClose} notice={{ error: mutation.error, clear: mutation.clear }}>
    <InvForm title="Details" submit={`Create ${copy.noun}`} busy={mutation.busy} disabled={!valid} onCancel={onClose} onSubmit={() => void mutation.run(async () => {
      const response = await api<{ asset: Asset }>("/api/admin/inventory/assets", { method: "POST", body: JSON.stringify(payload(draft)) });
      await onCreated(response.asset);
    })}>
      <AssetFields draft={draft} setDraft={setDraft} group={group} />
    </InvForm>
  </InvPanel>;
}

function AssetFields({ draft, setDraft, group, catalog = [], asset, allocated = 0 }: { draft: Draft; setDraft: (update: (old: Draft) => Draft) => void; group: Group; catalog?: Asset[]; asset?: Asset; allocated?: number }) {
  const projects = useProjects();
  const set = (field: keyof Draft) => (event: { target: { value: string } }) => setDraft((old) => ({ ...old, [field]: event.target.value }));
  const seat = isSeat(draft.kind);
  const kitMembers = asset ? catalog.filter((entry) => entry.kitId === asset.id) : [];
  return <>
    <InvField label="Name" wide><ClusterInput maxLength={160} value={draft.title} onChange={set("title")} autoFocus={!asset} /></InvField>
    <InvField label="Type"><ClusterNativeSelect value={draft.kind} disabled={allocated > 0} onChange={set("kind")}>{GROUPS[group].kinds.map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</ClusterNativeSelect></InvField>
    <InvField label={seat ? "Seats" : "Quantity"}><ClusterInput type="number" min={Math.max(1, allocated)} max={1000000} value={draft.capacity} onChange={set("capacity")} /></InvField>
    <PriceFields draft={draft} setDraft={setDraft} />
    <InvField label={seat ? "Vendor" : "Make"}><ClusterInput maxLength={160} value={draft.provider} onChange={set("provider")} /></InvField>
    <InvField label={seat ? "License ID" : "Serial"}><ClusterInput maxLength={160} value={draft.reference} onChange={set("reference")} /></InvField>
    {!seat ? <InvField label="Location"><ClusterInput maxLength={160} value={draft.location} placeholder="Shelf, room…" onChange={set("location")} /></InvField> : null}
    <InvField label="Project"><ClusterNativeSelect value={draft.projectId} onChange={set("projectId")}><option value="">Studio-wide</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</ClusterNativeSelect></InvField>
    <InvField label="Purchased"><ClusterInput type="date" value={draft.purchasedOn} onChange={set("purchasedOn")} /></InvField>
    <InvField label="Renews"><ClusterInput type="date" value={draft.renewsOn} onChange={set("renewsOn")} /></InvField>
    {!seat ? <>
      <InvField label="Warranty until"><ClusterInput type="date" value={draft.warrantyUntil} onChange={set("warrantyUntil")} /></InvField>
      {asset ? <InvField label="Part of kit"><ClusterNativeSelect value={draft.kitId} disabled={kitMembers.length > 0} onChange={set("kitId")}><option value="">Not in a kit</option>{catalog.filter((entry) => entry.id !== asset.id && !entry.kitId && !isSeat(entry.kind)).map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</ClusterNativeSelect></InvField> : null}
      <InvField label="In stock"><ClusterInput type="number" min={0} value={draft.stockOnHand} placeholder="Not counted" onChange={set("stockOnHand")} /></InvField>
      <InvField label="Alert at"><ClusterInput type="number" min={0} value={draft.lowStockAt} placeholder="—" onChange={set("lowStockAt")} /></InvField>
    </> : null}
    <InvField label="Link" wide><ClusterInput type="url" maxLength={2048} value={draft.url} placeholder="https://" onChange={set("url")} /></InvField>
    <InvField label="Notes" wide><textarea className="cluster-input" rows={3} maxLength={4000} value={draft.notes} onChange={set("notes")} /></InvField>
  </>;
}

function PriceFields({ draft, setDraft, autoFocus = false }: { draft: Draft; setDraft: (update: (old: Draft) => Draft) => void; autoFocus?: boolean }) {
  const set = (field: "cost" | "costPeriod" | "costBasis") => (event: { target: { value: string } }) => setDraft((old) => ({ ...old, [field]: event.target.value }));
  const units = Math.max(1, Number(draft.capacity) || 1), cents = draftCents(draft);
  return <InvField label="Price" wide><span className="inv-inline"><span className="inv-dollar"><ClusterInput type="number" inputMode="decimal" min={0} step="0.01" aria-label="Price in dollars" value={draft.cost} placeholder="0.00" autoFocus={autoFocus} onChange={set("cost")} /></span>
    {units > 1 ? <ClusterNativeSelect aria-label="Price covers" value={draft.costBasis} onChange={set("costBasis")}><option value="all">for all {units}</option><option value="each">each</option></ClusterNativeSelect> : null}
    <ClusterNativeSelect aria-label="Billed" value={draft.costPeriod} onChange={set("costPeriod")}><option value="once">once</option><option value="month">a month</option><option value="year">a year</option></ClusterNativeSelect></span>
    {units > 1 && cents ? <small className="inv-muted">{draft.costBasis === "each" ? `${priceLabel(cents, draft.costPeriod)} for all ${units}` : `${priceLabel(Math.round(cents / units), draft.costPeriod)} each`}</small> : null}</InvField>;
}

/** The price up front, and one click to add or change it. */
function AssetPrice({ asset, busy, onSave }: { asset: Asset; busy: boolean; onSave: (patch: { costCents: number | null; costPeriod: string }) => Promise<boolean> }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  if (draft) return <InvForm title={asset.costCents == null ? "Add price" : "Change price"} submit="Save price" busy={busy} disabled={!priceValid(draft)} onCancel={() => setDraft(null)}
    onSubmit={() => void onSave({ costCents: draftCents(draft) ?? null, costPeriod: draft.costPeriod }).then((saved) => { if (saved) setDraft(null); })}>
    <PriceFields draft={draft} setDraft={(update) => setDraft((old) => old && update(old))} autoFocus />
  </InvForm>;
  return <InvBlock title="Price" aside={<ClusterButton size="compact" variant="quiet" onClick={() => setDraft(draftOf(asset))}>{asset.costCents == null ? "Add price" : "Change"}</ClusterButton>}>
    {asset.costCents == null ? <p className="inv-muted">{asset.cost || "Not set"}</p> : <p className="inv-pricetag"><b>{priceLabel(asset.costCents, asset.costPeriod)}</b>{asset.capacity > 1 ? <small>{priceLabel(Math.round(asset.costCents / asset.capacity), asset.costPeriod)} each</small> : null}</p>}
  </InvBlock>;
}

type RowAction = { id: string; kind: "return" | "extend" | "revoke" | "transfer" };

function AssetPanel({ asset, group, catalog, expanded, onExpand, onClose, onChanged }: { asset: Asset; group: Group; catalog: Asset[]; expanded: boolean; onExpand: () => void; onClose: () => void; onChanged: () => Promise<void> }) {
  const copy = GROUPS[group];
  const seat = isSeat(asset.kind);
  const [allocations, setAllocations] = useState<Allocation[]>([]);
  const [allocated, setAllocated] = useState(0);
  const [ready, setReady] = useState(false);
  const [history, setHistory] = useState(false);
  const [mode, setMode] = useState<"" | "edit" | "give">("");
  const [draft, setDraft] = useState<Draft>(() => draftOf(asset));
  const [give, setGive] = useState({ userId: "", quantity: "1", reason: "", expiresAt: "", dueAt: "" });
  const [row, setRow] = useState<RowAction | null>(null);
  const [rowDraft, setRowDraft] = useState({ disposition: "returned", reason: "", expiresAt: "", toUserId: "" });
  const people = usePeople();
  const photoInput = useRef<HTMLInputElement | null>(null);
  const sequence = useRef(0);
  async function loadAllocations() {
    const seq = ++sequence.current;
    setReady(false);
    const response = await api<{ allocations: Allocation[]; allocated: number }>(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/allocations?history=${history}`);
    // A response for another asset or view can never make this asset look available.
    if (seq !== sequence.current) return;
    setAllocations(response.allocations || []); setAllocated(response.allocated || 0); setReady(true);
  }
  const mutation = useMutation(async () => { await Promise.all([onChanged(), loadAllocations()]); });
  useEffect(() => { void loadAllocations().catch((failure) => mutation.setError(errorText(failure))); return () => { sequence.current++; }; }, [asset.id, history]);
  useEffect(() => { setDraft(draftOf(asset)); }, [asset.revision]);
  const free = asset.status === "active" && ready ? Math.max(0, asset.capacity - allocated) : 0;
  const members = catalog.filter((entry) => entry.kitId === asset.id);
  const kit = asset.kitId ? catalog.find((entry) => entry.id === asset.kitId) : null;
  const { flag } = useInventory();
  const overdue = allocations.some((entry) => entry.status === "active" && entry.dueAt && new Date(entry.dueAt) <= new Date());
  const status = flag(asset.id) || (overdue ? { label: "Overdue", tone: "danger" as Tone } : null) || (ready && allocated > asset.capacity ? { label: "Over-allocated", tone: "danger" as Tone } : null) || assetStatus(asset) || { label: "Active", tone: "good" as Tone };
  const recipient = (id: string) => { const person = people.find((entry) => entry.id === id); if (!person) throw new Error("Recipient not in the active Inventory roster; refresh."); return person; };
  const save = (patch: Record<string, unknown>, done: string) => mutation.run(() => api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}`, { method: "PATCH", body: JSON.stringify({ ...payload(draftOf(asset)), ...patch, expectedRevision: asset.revision }) }), done);
  async function setPhoto(file: File | null) {
    await mutation.run(async () => {
      const dataUrl = file ? await shrinkPhoto(file) : null;
      await api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/photo`, { method: "PUT", body: JSON.stringify({ dataUrl, expectedRevision: asset.revision }) });
    }, file ? "Photo saved." : "Photo removed.");
    if (photoInput.current) photoInput.current.value = "";
  }
  async function lifecycle() {
    const retiring = asset.status === "active";
    if (!await confirmCluster({ title: `${retiring ? "Retire" : "Reactivate"} ${asset.title}?`, message: retiring ? "Retired items can't be assigned. Return or revoke assignments first." : "It can be assigned again.", confirmLabel: retiring ? "Retire" : "Reactivate", tone: retiring ? "danger" : undefined })) return;
    await mutation.run(() => api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/lifecycle`, { method: "POST", headers: { "X-Cluster-Confirmation": "CHANGE INVENTORY LIFECYCLE" }, body: JSON.stringify({ expectedRevision: asset.revision, status: retiring ? "retired" : "active" }) }), retiring ? "Retired." : "Reactivated.");
  }
  const renewal = due(asset.renewsOn);
  const facts: Array<[string, React.ReactNode]> = [
    [seat ? "Vendor" : "Make", asset.provider], [seat ? "License ID" : "Serial", asset.reference], ["Location", seat ? null : asset.location],
    ["Project", asset.projectId ? <ProjectName id={asset.projectId} /> : null],
    ["Purchased", shortDate(asset.purchasedOn)],
    ["Renews", asset.renewsOn ? <span data-tone={renewal?.tone}>{shortDate(asset.renewsOn)} · {renewal?.label}</span> : null],
    ["Warranty", asset.warrantyUntil ? <span data-tone={due(asset.warrantyUntil, "Ends", "Ended", 0)?.tone === "danger" ? "danger" : undefined}>{shortDate(asset.warrantyUntil)}</span> : null],
    ["In stock", asset.stockOnHand != null ? `${asset.stockOnHand}${asset.lowStockAt != null ? ` · alert at ${asset.lowStockAt}` : ""}` : null],
    ["Kit", kit ? kit.title : null],
    ["Link", asset.url ? <a href={asset.url} target="_blank" rel="noreferrer">{asset.url.replace(/^https?:\/\//, "").slice(0, 48)}</a> : null],
  ];
  const holders = allocations.filter((entry) => history || entry.status === "active");

  return <InvPanel icon={assetIcon(asset.kind)} photo={photoUrl(asset)} title={asset.title} subtitle={GROUPS[group].kinds.find(([kind]) => kind === asset.kind)?.[1]} status={status}
    expanded={expanded} onExpand={onExpand} onClose={onClose} notice={{ error: mutation.error, message: mutation.message, clear: mutation.clear }}
    actions={<>
      {asset.status === "active" ? <ClusterButton size="compact" variant="primary" disabled={!ready || free < 1} onClick={() => setMode(mode === "give" ? "" : "give")}><ClusterIcon name={seat ? "user" : "forward"} />{copy.give}</ClusterButton> : null}
      <ClusterButton size="compact" variant="quiet" selected={mode === "edit"} onClick={() => { setDraft(draftOf(asset)); setMode(mode === "edit" ? "" : "edit"); }}><ClusterIcon name="pen" />Edit</ClusterButton>
      {!seat ? <ClusterButton size="compact" variant="quiet" onClick={() => printInventoryLabels([asset])}><ClusterIcon name="print" />Label</ClusterButton> : null}
      <ClusterButton size="compact" variant="quiet" onClick={() => photoInput.current?.click()}><ClusterIcon name="image" />{asset.photoExt ? "Photo" : "Add photo"}</ClusterButton>
      {asset.photoExt ? <ClusterButton size="compact" variant="quiet" aria-label="Remove photo" title="Remove photo" onClick={() => void setPhoto(null)}><ClusterIcon name="trash" /></ClusterButton> : null}
      <span className="inv-panel__spacer" />
      <ClusterButton size="compact" variant="quiet" disabled={!ready || (asset.status === "active" && allocated > 0)} title={asset.status === "active" && allocated > 0 ? "Return or revoke assignments first" : undefined} onClick={() => void lifecycle()}>{asset.status === "active" ? "Retire" : "Reactivate"}</ClusterButton>
      <input ref={photoInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(event) => void setPhoto(event.target.files?.[0] || null)} />
    </>}>
    {mode === "give" ? <InvForm title={seat ? `Issue seats · ${free} free` : `Check out · ${free} free`} submit={seat ? "Request seat issuance" : "Assign equipment"} busy={mutation.busy}
      disabled={!give.userId || !Number.isInteger(Number(give.quantity)) || Number(give.quantity) < 1 || Number(give.quantity) > free || (seat && (!give.expiresAt || give.reason.trim().length < 8))}
      onCancel={() => setMode("")} onSubmit={() => void mutation.run(async () => {
        if (seat) {
          const person = recipient(give.userId);
          await api("/api/admin/inventory/access-requests", { method: "POST", body: JSON.stringify({ operation: "seat_issue", targetId: asset.id, userId: give.userId, expectedRevision: asset.revision, expectedProfileRevision: person.profileRevision, quantity: Number(give.quantity), expiresAt: new Date(give.expiresAt).toISOString(), reason: give.reason }) });
        } else {
          await api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/allocations`, { method: "POST", body: JSON.stringify({ userId: give.userId, quantity: Number(give.quantity), reason: give.reason, expiresAt: null, dueAt: give.dueAt ? new Date(`${give.dueAt}T17:00:00`).toISOString() : null }) });
        }
        setGive({ userId: "", quantity: "1", reason: "", expiresAt: "", dueAt: "" }); setMode("");
      }, seat ? "Seat issuance requested. Another admin approves it." : "Checked out.")}>
      <InvField label="Person"><PersonPicker people={people} value={give.userId} onChange={(userId) => setGive((old) => ({ ...old, userId }))} /></InvField>
      <InvField label={seat ? "Seats" : "Quantity"}><ClusterInput type="number" min={1} max={free} value={give.quantity} onChange={(event) => setGive((old) => ({ ...old, quantity: event.target.value }))} /></InvField>
      {seat ? <InvField label="Lease ends (max 180 days)"><ClusterInput type="datetime-local" value={give.expiresAt} onChange={(event) => setGive((old) => ({ ...old, expiresAt: event.target.value }))} /></InvField>
        : <InvField label="Due back"><ClusterInput type="date" value={give.dueAt} onChange={(event) => setGive((old) => ({ ...old, dueAt: event.target.value }))} /></InvField>}
      <InvField label={seat ? "Reason (8+ characters)" : "Reason"} wide><ClusterInput maxLength={1000} value={give.reason} onChange={(event) => setGive((old) => ({ ...old, reason: event.target.value }))} /></InvField>
    </InvForm> : null}

    {mode === "edit" ? <InvForm title="Edit details" submit="Save changes" busy={mutation.busy}
      disabled={!draft.title.trim() || !priceValid(draft) || JSON.stringify(draft) === JSON.stringify(draftOf(asset)) || !Number.isInteger(Number(draft.capacity)) || Number(draft.capacity) < Math.max(1, allocated)}
      onCancel={() => { setDraft(draftOf(asset)); setMode(""); }} onSubmit={() => void mutation.run(async () => {
        await api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}`, { method: "PATCH", body: JSON.stringify({ ...payload(draft), expectedRevision: asset.revision }) });
        setMode("");
      }, "Saved.")}>
      <AssetFields draft={draft} setDraft={setDraft} group={group} catalog={catalog} asset={asset} allocated={allocated} />
    </InvForm> : null}

    <div className="inv-panel__columns">
      <div className="inv-panel__main">
        <AssetPrice asset={asset} busy={mutation.busy} onSave={(patch) => save(patch, "Price saved.")} />
        <InvBlock title={seat ? "Seats" : "Stock"}>
          {ready ? <ClusterVisualComposition label="Stock" total={Math.max(asset.capacity, allocated)} parts={[{ label: "Available", value: free, tone: "good" }, { label: seat ? "Issued" : "Out", value: Math.min(allocated, asset.capacity), tone: "accent" }, ...(allocated > asset.capacity ? [{ label: "Over", value: allocated - asset.capacity, tone: "danger" as const }] : [])]} /> : <div className="inv-row inv-row--skeleton" aria-hidden="true"><span /><span /></div>}
          {allocated > asset.capacity ? <p className="inv-note inv-note--error">{allocated} {copy.unit} are out but only {asset.capacity} {asset.capacity === 1 ? "is" : "are"} owned. Raise the count or take one back.</p> : null}
        </InvBlock>
        <InvBlock title="Details"><InvFacts rows={facts} />{asset.notes ? <p className="inv-notes">{asset.notes}</p> : null}{!facts.some(([, value]) => value) && !asset.notes ? <p className="inv-muted">No details yet.</p> : null}</InvBlock>
        {!seat && members.length ? <AssetKit asset={asset} members={members} people={people} busy={mutation.busy} blocked={free < 1 || members.some((member) => (member.available ?? 1) < 1)} onCheckout={(userId, dueAt) => void mutation.run(() => api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/checkout-kit`, { method: "POST", body: JSON.stringify({ userId, dueAt }) }), "Kit checked out.")} /> : null}
        <AssetReceipts ids={receiptIds(asset.receiptItemIds)} busy={mutation.busy} onChange={(ids) => void save({ receiptItemIds: ids }, "Receipts updated.")} />
      </div>
      <div className="inv-panel__side">
        <InvBlock title={seat ? "Holders" : "Checked out"} aside={<label className="inv-toggle"><input type="checkbox" checked={history} onChange={(event) => setHistory(event.target.checked)} />History</label>}>
          {ready && !holders.length ? <p className="inv-muted">{history ? "Nothing recorded yet." : seat ? "No seats issued." : "Nothing checked out."}</p> : null}
          <ul className="inv-holders">{holders.map((entry) => {
            const lease = entry.status === "active" ? seat ? due(entry.expiresAt, "Ends", "Expired", 7) : due(entry.dueAt, "Due", "Overdue", 2) : null;
            const open = row?.id === entry.id ? row.kind : null;
            return <li key={entry.id} data-closed={entry.status !== "active" || undefined}>
              <div className="inv-holder">
                <span className="inv-avatar">{personName(people, entry.userId).slice(0, 1)}</span>
                <span className="inv-holder__copy"><strong>{personName(people, entry.userId)}{entry.quantity > 1 ? ` · ${entry.quantity}` : ""}</strong>
                  <small>{entry.status === "active" ? `Since ${shortDate(entry.assignedAt)}` : `${entry.closedReason || entry.status} · ${shortDate(entry.revokedAt || entry.assignedAt)}`}{entry.reason ? ` · ${entry.reason}` : ""}</small></span>
                {lease ? <span className="inv-pill" data-tone={lease.tone}>{lease.label}</span> : entry.status !== "active" ? <span className="inv-pill">{entry.status}</span> : null}
              </div>
              {entry.status === "active" && !open ? <div className="inv-holder__actions">
                {!seat ? <ClusterButton size="compact" variant="quiet" onClick={() => { setRow({ id: entry.id, kind: "return" }); setRowDraft({ disposition: "returned", reason: "", expiresAt: "", toUserId: "" }); }}>Return / write off…</ClusterButton> : null}
                {seat && entry.expiresAt && new Date(entry.expiresAt) > new Date() ? <ClusterButton size="compact" variant="quiet" onClick={() => { setRow({ id: entry.id, kind: "extend" }); setRowDraft({ disposition: "returned", reason: "", expiresAt: "", toUserId: "" }); }}>Extend seat lease…</ClusterButton> : null}
                <ClusterButton size="compact" variant="quiet" onClick={() => { setRow({ id: entry.id, kind: "transfer" }); setRowDraft({ disposition: "returned", reason: "", expiresAt: "", toUserId: "" }); }}>Transfer…</ClusterButton>
                {seat ? <ClusterButton size="compact" variant="quiet" className="inv-danger" onClick={() => setRow({ id: entry.id, kind: "revoke" })}>Revoke…</ClusterButton> : null}
              </div> : null}
              {open === "return" ? <InvForm title="Return or write off" submit="Confirm disposition" busy={mutation.busy} disabled={rowDraft.reason.trim().length < 3} onCancel={() => setRow(null)}
                onSubmit={() => void mutation.run(async () => { await api(`/api/admin/inventory/allocations/${encodeURIComponent(entry.id)}/disposition`, { method: "POST", headers: { "X-Cluster-Confirmation": "RECORD EQUIPMENT DISPOSITION" }, body: JSON.stringify({ disposition: rowDraft.disposition, reason: rowDraft.reason }) }); setRow(null); }, "Equipment disposition recorded.")}>
                <InvField label="Outcome"><ClusterNativeSelect value={rowDraft.disposition} onChange={(event) => setRowDraft((old) => ({ ...old, disposition: event.target.value }))}><option value="returned">Returned</option><option value="written_off">Written off (reduces stock)</option></ClusterNativeSelect></InvField>
                <InvField label="Condition"><ClusterInput maxLength={1000} value={rowDraft.reason} onChange={(event) => setRowDraft((old) => ({ ...old, reason: event.target.value }))} /></InvField>
              </InvForm> : null}
              {open === "extend" ? <InvForm title="Extend lease (up to 180 days)" submit="Request extension" busy={mutation.busy} disabled={!rowDraft.expiresAt || rowDraft.reason.trim().length < 8} onCancel={() => setRow(null)}
                onSubmit={() => void mutation.run(async () => {
                  const person = recipient(entry.userId);
                  await api("/api/admin/inventory/access-requests", { method: "POST", body: JSON.stringify({ operation: "seat_extend", targetId: entry.id, userId: entry.userId, expectedRevision: entry.revision, expectedProfileRevision: person.profileRevision, quantity: entry.quantity, expiresAt: new Date(rowDraft.expiresAt).toISOString(), reason: rowDraft.reason }) });
                  setRow(null);
                }, "Seat extension requested. Another admin approves it.")}>
                <InvField label="New end"><ClusterInput type="datetime-local" value={rowDraft.expiresAt} onChange={(event) => setRowDraft((old) => ({ ...old, expiresAt: event.target.value }))} /></InvField>
                <InvField label="Reason (8+ characters)"><ClusterInput maxLength={1000} value={rowDraft.reason} onChange={(event) => setRowDraft((old) => ({ ...old, reason: event.target.value }))} /></InvField>
              </InvForm> : null}
              {open === "transfer" ? <InvForm title="Transfer" submit="Confirm transfer" busy={mutation.busy} disabled={!rowDraft.toUserId} onCancel={() => setRow(null)}
                onSubmit={() => void mutation.run(async () => { await api(`/api/admin/inventory/allocations/${encodeURIComponent(entry.id)}/transfer`, { method: "POST", headers: { "X-Cluster-Confirmation": "TRANSFER ALLOCATION" }, body: JSON.stringify({ toUserId: rowDraft.toUserId, reason: rowDraft.reason }) }); setRow(null); }, "Transferred.")}>
                <InvField label="To"><PersonPicker people={people} value={rowDraft.toUserId} exclude={entry.userId} onChange={(toUserId) => setRowDraft((old) => ({ ...old, toUserId }))} /></InvField>
                <InvField label="Reason"><ClusterInput maxLength={1000} value={rowDraft.reason} onChange={(event) => setRowDraft((old) => ({ ...old, reason: event.target.value }))} /></InvField>
              </InvForm> : null}
              {open === "revoke" ? <InvForm title={`Revoke ${personName(people, entry.userId)}'s seat?`} submit="Confirm revoke" tone="danger" busy={mutation.busy} onCancel={() => setRow(null)}
                onSubmit={() => void mutation.run(async () => { await api(`/api/admin/inventory/allocations/${encodeURIComponent(entry.id)}/revoke`, { method: "POST", headers: { "X-Cluster-Confirmation": "REVOKE ALLOCATION" } }); setRow(null); }, "Seat revoked.")}><span /></InvForm> : null}
            </li>;
          })}</ul>
        </InvBlock>
      </div>
    </div>
  </InvPanel>;
}

function ProjectName({ id }: { id: string }) {
  const projects = useProjects();
  return <>{projects.find((project) => project.id === id)?.name || "Project"}</>;
}
