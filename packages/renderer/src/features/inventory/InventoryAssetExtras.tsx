import { useEffect, useState } from "react";
import qrcode from "qrcode-generator";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { InvBlock, PersonPicker, type Person } from "./inventory-ui";

type LibraryHit = { id: string; title: string; extension?: string | null; type: string };

export const priceLabel = (cents?: number | null, period?: string | null) => cents == null ? "" : `${(cents / 100).toLocaleString(undefined, { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0 })}${period === "month" ? " / mo" : period === "year" ? " / yr" : ""}`;
/** Typed dollars as cents: null when blank, undefined when it isn't a price. */
export const typedCents = (value: string) => { if (!value.trim()) return null; const cents = Math.round(Number(value) * 100); return Number.isFinite(cents) && cents >= 0 && cents <= 1_000_000_000 ? cents : undefined; };
export const receiptIds = (value?: string | null) => { try { const ids = JSON.parse(value || "[]"); return Array.isArray(ids) ? ids.map(String) : []; } catch { return []; } };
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

/** Downscale a photo before upload so labels and lists stay light. */
export async function shrinkPhoto(file: File) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const webp = canvas.toDataURL("image/webp", 0.85);
  return webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.85);
}

/** Receipts are Library files linked to the asset. */
export function AssetReceipts({ ids, busy, onChange }: { ids: string[]; busy: boolean; onChange: (ids: string[]) => void }) {
  const [receipts, setReceipts] = useState<LibraryHit[]>([]);
  const [search, setSearch] = useState("");
  const [hits, setHits] = useState<LibraryHit[]>([]);
  const key = ids.join(",");
  useEffect(() => {
    if (!ids.length) { setReceipts([]); return; }
    void Promise.all(ids.map((id) => api<LibraryHit>(`/api/library/${encodeURIComponent(id)}`).catch(() => ({ id, title: "Removed item", type: "file" })))).then(setReceipts);
  }, [key]);
  useEffect(() => {
    const term = search.trim();
    if (term.length < 2) { setHits([]); return; }
    const timer = window.setTimeout(() => {
      void api<{ items?: LibraryHit[] }>(`/api/library/workspace?parentId=root&scope=all&section=folder&type=file&limit=8&q=${encodeURIComponent(term)}`).then((result) => setHits((result.items || []).filter((item) => item.type !== "folder").slice(0, 8))).catch(() => setHits([]));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [search]);
  return <InvBlock title="Receipts" aside={receipts.length ? <small>{receipts.length}</small> : null}>
    {receipts.length ? <ul className="inv-files">{receipts.map((item) => <li key={item.id}>
      <button type="button" onClick={() => openClusterWorkNavigation({ screen: "library", inspectScope: "library-item", inspectId: item.id })}><ClusterIcon name="file" /><span>{item.title}</span>{item.extension ? <small>{item.extension.toUpperCase()}</small> : null}</button>
      <button type="button" disabled={busy} aria-label={`Remove ${item.title}`} onClick={() => onChange(ids.filter((id) => id !== item.id))}><ClusterIcon name="close" /></button>
    </li>)}</ul> : null}
    <ClusterSearchField value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Attach from Library" aria-label="Find a Library file to attach" />
    {hits.length ? <ul className="inv-files inv-files--hits">{hits.map((hit) => <li key={hit.id}><button type="button" disabled={busy} onClick={() => { setSearch(""); setHits([]); onChange([...new Set([...ids, hit.id])]); }}><ClusterIcon name="plus" /><span>{hit.title}</span>{hit.extension ? <small>{hit.extension.toUpperCase()}</small> : null}</button></li>)}</ul> : null}
  </InvBlock>;
}

/** A kit goes out as one: every member must be free. */
export function AssetKit({ asset, members, people, busy, blocked, onCheckout }: {
  asset: { id: string; title: string; status: string }; members: Array<{ id: string; title: string; available?: number }>; people: Person[]; busy: boolean; blocked: boolean;
  onCheckout: (userId: string, dueAt: string | null) => void;
}) {
  const [userId, setUserId] = useState("");
  const [dueAt, setDueAt] = useState("");
  return <InvBlock title="Kit" aside={<small>{members.length + 1} items</small>}>
    <ul className="inv-kit">{[asset, ...members].map((entry) => <li key={entry.id}><ClusterIcon name="tools" />{entry.title}</li>)}</ul>
    {asset.status === "active" && blocked ? <p className="inv-muted">Part of the kit is out. Return it to check the kit out.</p> : null}
    {asset.status === "active" && !blocked ? <div className="inv-inline">
      <PersonPicker people={people} value={userId} onChange={setUserId} label="Check the kit out to" />
      <ClusterInput type="date" value={dueAt} aria-label="Due back" onChange={(event) => setDueAt(event.target.value)} />
      <ClusterButton size="compact" variant="primary" disabled={busy || !userId} onClick={() => { onCheckout(userId, dueAt ? new Date(`${dueAt}T17:00:00`).toISOString() : null); setUserId(""); setDueAt(""); }}>Check out kit</ClusterButton>
    </div> : null}
  </InvBlock>;
}
