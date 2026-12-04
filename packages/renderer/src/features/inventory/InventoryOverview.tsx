import { useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSelect } from "../../components/ClusterSelect";
import { daysUntil, renewalLabel, renewalTone } from "../domains/DomainsManager";
import type { InventorySection } from "./InventoryWorkspacePage";

type Overview = {
  assets: Record<string, number>; retired: number;
  seats: { total: number; used: number }; equipmentOut: number;
  keys: Record<string, number>;
  upcoming: Array<{ kind: "asset" | "domain"; id: string; title: string; detail: string; due: string }>;
  holders: Array<{ userId: string; name: string; items: number }>;
};
type Spend = { months: Array<{ month: string; totalCents: number }>; monthlyRecurringCents: number; projects: Array<{ id: string; name: string; monthlyCents: number }> };
type Reclaim = { items: Array<{ allocationId: string; assetId: string; assetTitle: string; userName: string; reason: "left" | "overdue" | "unused"; dueAt?: string | null; lastUsedAt?: string | null }> };
type LowStock = { items: Array<{ id: string; title: string; stockOnHand: number; lowStockAt: number }> };
const dollars = (cents: number) => (cents / 100).toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: cents % 100 ? 2 : 0 });
type Attention = { digitalSeatsPastDue: number; keysPastDue: number; vaultPastDue: number; digitalSeatsExpiring: number; keysExpiring: number; vaultExpiring: number };

const KINDS: Array<[string, string]> = [["license", "Licenses"], ["digital", "Digital"], ["equipment", "Equipment"], ["physical", "Physical"]];

/** What the studio has, what's in use, and what needs renewing. */
export function InventoryOverview({ onOpen, onOpenAsset }: { onOpen: (section: InventorySection) => void; onOpenAsset: (id: string) => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [attention, setAttention] = useState<Attention | null>(null);
  const [error, setError] = useState("");
  const [spend, setSpend] = useState<Spend | null>(null);
  const [reclaim, setReclaim] = useState<Reclaim["items"]>([]);
  const [lowStock, setLowStock] = useState<LowStock["items"]>([]);
  const [idleDays, setIdleDays] = useState<number | null>(null);
  useEffect(() => {
    api<{ idleSeatDays: number }>("/api/admin/inventory/settings").then((result) => setIdleDays(result.idleSeatDays)).catch(() => undefined);
    api<Spend>("/api/admin/inventory/spend").then(setSpend).catch(() => undefined);
    api<Reclaim>("/api/admin/inventory/reclaim").then((result) => setReclaim(result.items || [])).catch(() => undefined);
    api<LowStock>("/api/admin/inventory/low-stock").then((result) => setLowStock(result.items || [])).catch(() => undefined);
    api<Overview>("/api/admin/inventory/overview").then(setData).catch((cause) => setError(apiErrorPresentation(cause).message));
    api<Attention>("/api/admin/inventory/attention").then(setAttention).catch(() => undefined);
  }, []);
  async function changeIdleDays(value: string) {
    const days = Number(value);
    setIdleDays(days);
    await api("/api/admin/inventory/settings", { method: "PUT", body: JSON.stringify({ idleSeatDays: days }) }).catch((cause) => setError(apiErrorPresentation(cause).message));
  }
  if (error) return <p role="alert" className="muted">{error}</p>;
  if (!data) return null;
  const totalAssets = Object.values(data.assets).reduce((sum, value) => sum + value, 0);
  const seatShare = data.seats.total ? Math.min(100, Math.round((data.seats.used / data.seats.total) * 100)) : 0;
  const pastDue = attention ? attention.digitalSeatsPastDue + attention.keysPastDue + attention.vaultPastDue : 0;
  const expiring = attention ? attention.digitalSeatsExpiring + attention.keysExpiring + attention.vaultExpiring : 0;

  return <div className="inv-ov">
    <div className="inv-ov__tiles">
      <button type="button" onClick={() => onOpen("assets")}><small>Assets</small><b>{totalAssets}</b><span>{KINDS.filter(([kind]) => data.assets[kind]).map(([kind, label]) => `${data.assets[kind]} ${label.toLowerCase()}`).join(" · ") || "None yet"}</span></button>
      <button type="button" onClick={() => onOpen("assets")}><small>Seats in use</small><b>{data.seats.used}<em>/{data.seats.total}</em></b><i className="inv-ov__bar"><i style={{ width: `${seatShare}%` }} /></i></button>
      <button type="button" onClick={() => onOpen("assets")}><small>Equipment out</small><b>{data.equipmentOut}</b><span>checked out to people</span></button>
      <button type="button" onClick={() => onOpen("keys")}><small>Keys available</small><b>{data.keys.available || 0}</b><span>{data.keys.assigned || 0} assigned</span></button>
      <button type="button" data-tone={pastDue ? "danger" : expiring ? "warning" : undefined} onClick={() => onOpen("approvals")}><small>Needs attention</small><b>{pastDue + expiring}</b><span>{pastDue ? `${pastDue} past due` : expiring ? "expiring this week" : "All clear"}</span></button>
    </div>

    <div className="inv-ov__cols">
      <section>
        <h3>Coming up <small>90 days</small></h3>
        {data.upcoming.length ? <ul className="inv-ov__list">{data.upcoming.map((item) => {
          const days = daysUntil(item.due);
          return <li key={`${item.kind}-${item.id}`}><button type="button" onClick={() => onOpen(item.kind === "domain" ? "domains" : "assets")}>
            <span className="inv-ov__icon"><ClusterIcon name={item.kind === "domain" ? "globe" : "inventory"} /></span>
            <span className="inv-ov__copy"><strong>{item.title}</strong><small>{item.detail || (item.kind === "domain" ? "Domain" : "Asset")}</small></span>
            <span className="inv-ov__due" data-tone={renewalTone(days)}>{renewalLabel(days)}</span>
          </button></li>;
        })}</ul> : <p className="muted inv-ov__empty">Nothing renews in the next 90 days.</p>}
      </section>
      <section>
        <h3>Who has the most</h3>
        {data.holders.length ? <ul className="inv-ov__list">{data.holders.map((person) => <li key={person.userId}><div>
          <span className="inv-ov__icon"><ClusterIcon name="user" /></span>
          <span className="inv-ov__copy"><strong>{person.name}</strong></span>
          <span className="inv-ov__due">{person.items} item{person.items === 1 ? "" : "s"}</span>
        </div></li>)}</ul> : <p className="muted inv-ov__empty">Nothing is assigned yet.</p>}
      </section>
    </div>

    <div className="inv-ov__cols">
      <section>
        <h3>Spend <small>{spend ? `${dollars(spend.monthlyRecurringCents)} a month recurring` : ""}</small></h3>
        {spend && spend.months.some((month) => month.totalCents) ? <>
          <div className="inv-ov__spend" role="img" aria-label="Spend for the last 12 months">{spend.months.map((month) => <span key={month.month} title={`${month.month}: ${dollars(month.totalCents)}`}><i style={{ height: `${Math.round((month.totalCents / Math.max(1, ...spend.months.map((month) => month.totalCents))) * 100)}%` }} /><small>{new Date(`${month.month}-15`).toLocaleDateString(undefined, { month: "narrow" })}</small></span>)}</div>
          <ul className="inv-ov__list">{spend.projects.map((project) => <li key={project.id}><div><span className="inv-ov__icon"><ClusterIcon name={project.id === "studio" ? "inventory" : "project"} /></span><span className="inv-ov__copy"><strong>{project.name}</strong></span><span className="inv-ov__due">{dollars(project.monthlyCents)} / mo</span></div></li>)}</ul>
        </> : <p className="muted inv-ov__empty">Add a cost to assets to see spend.</p>}
      </section>
      <section>
        <h3>Take back{idleDays !== null ? <span className="inv-ov__setting"><ClusterSelect className="inv-ov__idle" ariaLabel="Flag unused seats after" value={String(idleDays)} onChange={(value) => void changeIdleDays(value)} options={[{ value: "0", label: "Don't flag unused seats" }, ...[14, 30, 60, 90].map((days) => ({ value: String(days), label: `Unused ${days} days` }))]} /></span> : null}</h3>
        {reclaim.length || lowStock.length ? <ul className="inv-ov__list">
          {reclaim.map((item) => <li key={item.allocationId}><button type="button" onClick={() => onOpenAsset(item.assetId)}>
            <span className="inv-ov__icon"><ClusterIcon name={item.reason === "left" ? "user" : "clock"} /></span>
            <span className="inv-ov__copy"><strong>{item.assetTitle}</strong><small>{item.userName}{item.reason === "unused" ? item.lastUsedAt ? ` · last used ${new Date(item.lastUsedAt).toLocaleDateString()}` : " · never used" : ""}</small></span>
            <span className="inv-ov__due" data-tone={item.reason === "overdue" ? "danger" : "warning"}>{item.reason === "left" ? "Person left" : item.reason === "overdue" ? "Overdue" : "Unused"}</span>
          </button></li>)}
          {lowStock.map((item) => <li key={item.id}><button type="button" onClick={() => onOpenAsset(item.id)}>
            <span className="inv-ov__icon"><ClusterIcon name="warning" /></span>
            <span className="inv-ov__copy"><strong>{item.title}</strong><small>Alert at {item.lowStockAt}</small></span>
            <span className="inv-ov__due" data-tone="warning">{item.stockOnHand} left</span>
          </button></li>)}
        </ul> : <p className="muted inv-ov__empty">Nothing to take back or restock.</p>}
      </section>
    </div>
  </div>;
}
