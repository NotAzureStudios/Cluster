import { useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterIcon } from "../../components/ClusterIcon";
import { daysUntil, renewalLabel, renewalTone } from "../domains/DomainsManager";
import type { InventorySection } from "./InventoryWorkspacePage";

type Overview = {
  assets: Record<string, number>; retired: number;
  seats: { total: number; used: number }; equipmentOut: number;
  keys: Record<string, number>;
  upcoming: Array<{ kind: "asset" | "domain"; id: string; title: string; detail: string; due: string }>;
  holders: Array<{ userId: string; name: string; items: number }>;
};
type Attention = { digitalSeatsPastDue: number; keysPastDue: number; vaultPastDue: number; digitalSeatsExpiring: number; keysExpiring: number; vaultExpiring: number };

const KINDS: Array<[string, string]> = [["license", "Licenses"], ["digital", "Digital"], ["equipment", "Equipment"], ["physical", "Physical"]];

/** What the studio has, what's in use, and what needs renewing. */
export function InventoryOverview({ onOpen }: { onOpen: (section: InventorySection) => void }) {
  const [data, setData] = useState<Overview | null>(null);
  const [attention, setAttention] = useState<Attention | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Overview>("/api/admin/inventory/overview").then(setData).catch((cause) => setError(apiErrorPresentation(cause).message));
    api<Attention>("/api/admin/inventory/attention").then(setAttention).catch(() => undefined);
  }, []);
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
  </div>;
}
