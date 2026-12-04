import { useEffect, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { API_URL, api, queryApi } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { openClusterWorkNavigation } from "../workflow/work-navigation";

export type InventoryAssetDetail = {
  id: string; title: string; kind: string; reference?: string | null; status: string; revision: number;
  warrantyUntil?: string | null; photoExt?: string | null; receiptItemIds?: string | null; projectId?: string | null; kitId?: string | null;
  costCents?: number | null; costPeriod?: string | null; stockOnHand?: number | null; lowStockAt?: string | number | null;
};
type Person = { id: string; displayName: string; username: string };
type LibraryHit = { id: string; title: string; extension?: string | null; type: string };
export type InventoryExtrasPatch = Partial<{ warrantyUntil: string | null; receiptItemIds: string[]; projectId: string | null; kitId: string | null; costCents: number | null; costPeriod: string; stockOnHand: number | null; lowStockAt: number | null }>;

const money = (cents?: number | null) => cents == null ? "" : (cents / 100).toLocaleString(undefined, { style: "currency", currency: "USD" });
const receiptIds = (asset: InventoryAssetDetail) => { try { const ids = JSON.parse(asset.receiptItemIds || "[]"); return Array.isArray(ids) ? ids.map(String) : []; } catch { return []; } };
export const assetLink = (id: string) => `${window.location.origin}${window.location.pathname}#inventory/assets/${encodeURIComponent(id)}`;

/** A QR code as SVG markup; scanning it opens the asset in Cluster. */
export function qrSvg(text: string, size = 120) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: Math.max(1, Math.floor(size / (code.getModuleCount() + 8))), margin: 4, scalable: true });
}

/** Print labels (QR, name, reference) for one or more assets. */
export function printInventoryLabels(assets: Array<{ id: string; title: string; reference?: string | null }>) {
  const popup = window.open("", "_blank", "width=720,height=900");
  if (!popup) return;
  const escape = (value: string) => value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char] || char);
  popup.document.write(`<!doctype html><title>Inventory labels</title><style>
    body{margin:0;font-family:system-ui,sans-serif}.sheet{display:grid;grid-template-columns:repeat(3,2.4in);gap:.15in;padding:.3in}
    .label{display:grid;grid-template-columns:1in 1fr;gap:.08in;align-items:center;height:1.1in;padding:.08in;border:1px dashed #bbb;border-radius:6px;break-inside:avoid}
    .label svg{width:1in;height:1in}.label b{display:block;font-size:11pt;line-height:1.15}.label small{display:block;margin-top:3px;color:#555;font-size:8pt}
    @media print{.label{border-color:#eee}}</style><div class="sheet">${assets.map((asset) => `<div class="label">${qrSvg(assetLink(asset.id))}<div><b>${escape(asset.title)}</b>${asset.reference ? `<small>${escape(asset.reference)}</small>` : ""}<small>Scan to open in Cluster</small></div></div>`).join("")}</div>`);
  popup.document.close();
  popup.focus();
  window.setTimeout(() => popup.print(), 250);
}

async function shrinkPhoto(file: File) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const webp = canvas.toDataURL("image/webp", 0.85);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.85);
}

/** Photo, warranty, receipts, project, kit, cost and stock for one asset. */
export function InventoryAssetExtras({ asset, assets, people, busy, onSave, onChanged, onMessage }: {
  asset: InventoryAssetDetail; assets: InventoryAssetDetail[]; people: Person[]; busy: boolean;
  onSave: (patch: InventoryExtrasPatch) => Promise<void>; onChanged: () => Promise<void>; onMessage: (text: string, error?: boolean) => void;
}) {
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [receipts, setReceipts] = useState<LibraryHit[]>([]);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<LibraryHit[]>([]);
  const [draft, setDraft] = useState(() => fieldsFrom(asset));
  const [kitOut, setKitOut] = useState({ userId: "", dueAt: "" });
  const photoInput = useRef<HTMLInputElement | null>(null);
  const physical = asset.kind === "physical" || asset.kind === "equipment";
  const members = assets.filter((entry) => entry.kitId === asset.id);
  const kit = asset.kitId ? assets.find((entry) => entry.id === asset.kitId) : null;

  useEffect(() => { setDraft(fieldsFrom(asset)); }, [asset.id, asset.revision]);
  useEffect(() => { void queryApi<Array<{ id: string; name: string; archived?: boolean }>>("/api/projects", { staleMs: 60_000, tags: ["projects"] }).then((value) => setProjects((Array.isArray(value) ? value : []).filter((project) => !project.archived))).catch(() => undefined); }, []);
  useEffect(() => {
    const ids = receiptIds(asset);
    if (!ids.length) { setReceipts([]); return; }
    void Promise.all(ids.map((id) => api<LibraryHit>(`/api/library/${encodeURIComponent(id)}`).catch(() => ({ id, title: "Removed item", type: "file" })))).then(setReceipts);
  }, [asset.id, asset.receiptItemIds]);
  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) { setHits([]); return; }
    const timer = window.setTimeout(() => {
      void api<{ items?: LibraryHit[] }>(`/api/library/workspace?parentId=root&scope=all&section=folder&type=file&limit=8&q=${encodeURIComponent(term)}`).then((result) => setHits((result.items || []).filter((item) => item.type !== "folder").slice(0, 8))).catch(() => setHits([]));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  const dirty = JSON.stringify(draft) !== JSON.stringify(fieldsFrom(asset));
  const saveFields = () => onSave({
    warrantyUntil: draft.warrantyUntil || null, projectId: draft.projectId || null, kitId: draft.kitId || null, costPeriod: draft.costPeriod,
    costCents: draft.cost.trim() ? Math.round(Number(draft.cost) * 100) : null,
    stockOnHand: draft.stockOnHand.trim() ? Number(draft.stockOnHand) : null, lowStockAt: draft.lowStockAt.trim() ? Number(draft.lowStockAt) : null,
  });
  async function setPhoto(file: File | null) {
    try {
      const dataUrl = file ? await shrinkPhoto(file) : null;
      await api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/photo`, { method: "PUT", body: JSON.stringify({ dataUrl, expectedRevision: asset.revision }) });
      await onChanged();
    } catch (reason) { onMessage(reason instanceof Error ? reason.message : "The photo wasn't saved.", true); }
    if (photoInput.current) photoInput.current.value = "";
  }
  const lowStock = draft.stockOnHand.trim() && draft.lowStockAt.trim() && Number(draft.stockOnHand) <= Number(draft.lowStockAt);

  return <div className="inv-extras">
    <div className="inv-extras__photo">
      {asset.photoExt ? <img src={`${API_URL}/api/inventory/assets/${encodeURIComponent(asset.id)}/photo?v=${asset.revision}`} alt="" /> : <span className="inv-extras__nophoto"><ClusterIcon name="image" /></span>}
      <span className="inv-extras__photo-actions">
        <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => photoInput.current?.click()}>{asset.photoExt ? "Replace photo" : "Add photo"}</ClusterButton>
        {asset.photoExt ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void setPhoto(null)}>Remove</ClusterButton> : null}
        <ClusterButton size="compact" variant="quiet" onClick={() => printInventoryLabels([asset])}><ClusterIcon name="print" />Label</ClusterButton>
      </span>
      <input ref={photoInput} type="file" hidden accept="image/png,image/jpeg,image/webp" onChange={(event) => void setPhoto(event.target.files?.[0] || null)} />
    </div>

    <div className="inv-extras__grid">
      <label><span>Project</span><ClusterNativeSelect value={draft.projectId} onChange={(event) => setDraft((old) => ({ ...old, projectId: event.target.value }))}><option value="">Studio-wide</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</ClusterNativeSelect></label>
      <label><span>Cost</span><span className="inv-extras__cost"><ClusterInput type="number" min={0} step="0.01" value={draft.cost} placeholder="0.00" onChange={(event) => setDraft((old) => ({ ...old, cost: event.target.value }))} />
        <ClusterNativeSelect value={draft.costPeriod} onChange={(event) => setDraft((old) => ({ ...old, costPeriod: event.target.value }))}><option value="once">once</option><option value="month">/ month</option><option value="year">/ year</option></ClusterNativeSelect></span></label>
      {physical ? <>
        <label><span>Warranty until</span><ClusterInput type="date" value={draft.warrantyUntil} onChange={(event) => setDraft((old) => ({ ...old, warrantyUntil: event.target.value }))} /></label>
        <label><span>Part of kit</span><ClusterNativeSelect value={draft.kitId} disabled={members.length > 0} onChange={(event) => setDraft((old) => ({ ...old, kitId: event.target.value }))}><option value="">Not in a kit</option>{assets.filter((entry) => entry.id !== asset.id && !entry.kitId && (entry.kind === "physical" || entry.kind === "equipment")).map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</ClusterNativeSelect></label>
        <label><span>In stock</span><ClusterInput type="number" min={0} value={draft.stockOnHand} placeholder="Not counted" onChange={(event) => setDraft((old) => ({ ...old, stockOnHand: event.target.value }))} /></label>
        <label><span>Alert at</span><ClusterInput type="number" min={0} value={draft.lowStockAt} placeholder="—" onChange={(event) => setDraft((old) => ({ ...old, lowStockAt: event.target.value }))} /></label>
      </> : null}
    </div>
    {lowStock ? <p className="inv-extras__warn"><ClusterIcon name="warning" />Low stock</p> : null}
    {dirty ? <div className="inv-extras__save"><ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void saveFields()}>Save</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => setDraft(fieldsFrom(asset))}>Discard</ClusterButton></div> : null}

    <section className="inv-extras__section"><b>Receipts</b>
      {receipts.map((item) => <span key={item.id} className="inv-extras__receipt">
        <button type="button" onClick={() => openClusterWorkNavigation({ screen: "library", inspectScope: "library-item", inspectId: item.id })}><ClusterIcon name="file" />{item.title}{item.extension ? <small>{item.extension.toUpperCase()}</small> : null}</button>
        <button type="button" aria-label={`Remove ${item.title}`} onClick={() => void onSave({ receiptItemIds: receipts.map((entry) => entry.id).filter((id) => id !== item.id) })}><ClusterIcon name="close" /></button>
      </span>)}
      <ClusterSearchField value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Attach from Library" aria-label="Find a Library file to attach" />
      {hits.length ? <span className="inv-extras__hits">{hits.map((hit) => <button key={hit.id} type="button" onClick={() => { setSearch(""); setHits([]); void onSave({ receiptItemIds: [...new Set([...receipts.map((entry) => entry.id), hit.id])] }); }}><ClusterIcon name="file" />{hit.title}{hit.extension ? <small>{hit.extension.toUpperCase()}</small> : null}</button>)}</span> : null}
    </section>

    {kit ? <p className="inv-extras__kitnote">Part of <b>{kit.title}</b>; it goes out with the kit.</p> : null}
    {members.length ? <section className="inv-extras__section"><b>Kit · {members.length + 1} items</b>
      <ul className="inv-extras__kit">{[asset, ...members].map((entry) => <li key={entry.id}>{entry.title}</li>)}</ul>
      {asset.status === "active" ? <div className="inv-extras__kitout">
        <ClusterNativeSelect value={kitOut.userId} onChange={(event) => setKitOut((old) => ({ ...old, userId: event.target.value }))}><option value="">Check out to…</option>{people.map((person) => <option key={person.id} value={person.id}>{person.displayName || person.username}</option>)}</ClusterNativeSelect>
        <ClusterInput type="date" value={kitOut.dueAt} aria-label="Due back" onChange={(event) => setKitOut((old) => ({ ...old, dueAt: event.target.value }))} />
        <ClusterButton size="compact" variant="primary" disabled={busy || !kitOut.userId} onClick={() => void (async () => {
          try {
            await api(`/api/admin/inventory/assets/${encodeURIComponent(asset.id)}/checkout-kit`, { method: "POST", body: JSON.stringify({ userId: kitOut.userId, dueAt: kitOut.dueAt ? new Date(`${kitOut.dueAt}T17:00:00`).toISOString() : null }) });
            setKitOut({ userId: "", dueAt: "" }); await onChanged(); onMessage("Kit checked out.");
          } catch (reason) { onMessage(reason instanceof Error ? reason.message : "The kit wasn't checked out; every item must be available.", true); }
        })()}>Check out kit</ClusterButton>
      </div> : null}
    </section> : null}
  </div>;
}

function fieldsFrom(asset: InventoryAssetDetail) {
  return {
    warrantyUntil: asset.warrantyUntil ? asset.warrantyUntil.slice(0, 10) : "", projectId: asset.projectId || "", kitId: asset.kitId || "",
    cost: asset.costCents == null ? "" : String(asset.costCents / 100), costPeriod: asset.costPeriod || "once",
    stockOnHand: asset.stockOnHand == null ? "" : String(asset.stockOnHand), lowStockAt: asset.lowStockAt == null ? "" : String(asset.lowStockAt),
  };
}
export { money };
