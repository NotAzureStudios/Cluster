import { StackedArea } from "../../components/ClusterCharts";
import { useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterSelect } from "../../components/ClusterSelect";
import { InvBlock, shortDate, useInventory, type InventoryArea, type Tone } from "./inventory-ui";

export type AttentionItem = { section: Exclude<InventoryArea, "overview" | "mine">; kind: "asset" | "domain" | "pool" | "secret" | "approval"; id: string; title: string; reason: string; badge: string; tone: Tone; due: string | null };
export type Attention = { asOf: string; items: AttentionItem[]; attention: Record<string, number>; totals: Record<string, number> };
type Overview = { assets: Record<string, number>; retired: number; seats: { total: number; used: number }; equipmentOut: number; keys: Record<string, number>; holders: Array<{ userId: string; name: string; items: number }> };
type Spend = { months: Array<{ month: string; totalCents: number }>; monthlyRecurringCents: number; ownedCents: number; unpriced: { equipment: number; licenses: number; domains: number }; projects: Array<{ id: string; name: string; monthlyCents: number }> };
const dollars = (cents: number) => (cents / 100).toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: cents % 100 ? 2 : 0 });
const ICON: Record<AttentionItem["section"], ClusterIconName> = { equipment: "tools", licenses: "ticket", keys: "game", secrets: "lock", domains: "globe", approvals: "check" };

/** What the studio has, what's in use, and what needs someone to act. */
export function InventoryOverview({ attention }: { attention: Attention | null }) {
  const { open } = useInventory();
  const [data, setData] = useState<Overview | null>(null);
  const [spend, setSpend] = useState<Spend | null>(null);
  const [idleDays, setIdleDays] = useState<number | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<Overview>("/api/admin/inventory/overview").then(setData).catch((cause) => setError(apiErrorPresentation(cause).message));
    api<Spend>("/api/admin/inventory/spend").then(setSpend).catch(() => undefined);
    api<{ idleSeatDays: number }>("/api/admin/inventory/settings").then((result) => setIdleDays(result.idleSeatDays)).catch(() => undefined);
  }, []);
  async function changeIdleDays(value: string) {
    setIdleDays(Number(value));
    await api("/api/admin/inventory/settings", { method: "PUT", body: JSON.stringify({ idleSeatDays: Number(value) }) }).catch((cause) => setError(apiErrorPresentation(cause).message));
  }
  if (error) return <p role="alert" className="inv-note inv-note--error">{error}</p>;
  if (!data || !attention) return <div className="inv-ov"><div className="inv-ov__tiles">{[1, 2, 3, 4, 5].map((tile) => <span key={tile} className="inv-ov__tile inv-ov__tile--skeleton" />)}</div></div>;
  const totals = attention.totals || {};
  const flags = attention.attention || {};
  const urgent = attention.items.filter((item) => item.tone !== "info");
  const later = attention.items.filter((item) => item.tone === "info");
  const seatShare = data.seats.total ? Math.min(100, Math.round((data.seats.used / data.seats.total) * 100)) : 0;
  const tiles: Array<{ area: AttentionItem["section"]; label: string; value: React.ReactNode; detail: React.ReactNode }> = [
    { area: "equipment", label: "Equipment", value: totals.equipment ?? 0, detail: `${data.equipmentOut} checked out` },
    { area: "licenses", label: "Seats in use", value: <>{data.seats.used}<em>/{data.seats.total}</em></>, detail: <i className="inv-ov__bar"><i style={{ width: `${seatShare}%` }} /></i> },
    { area: "keys", label: "Keys available", value: data.keys.available || 0, detail: `${data.keys.assigned || 0} assigned` },
    { area: "secrets", label: "Secrets", value: totals.secrets ?? 0, detail: flags.secrets ? `${flags.secrets} expiring` : "All current" },
    { area: "domains", label: "Domains", value: totals.domains ?? 0, detail: flags.domains ? `${flags.domains} renewing` : "All current" },
  ];

  return <div className="inv-ov">
    <div className="inv-ov__tiles">{tiles.map((tile) => <button key={tile.area} type="button" className="inv-ov__tile" data-flag={flags[tile.area] ? "true" : undefined} onClick={() => open(tile.area)}>
      <small><ClusterIcon name={ICON[tile.area]} />{tile.label}</small><b>{tile.value}</b><span>{tile.detail}</span>
    </button>)}</div>

    <div className="inv-ov__cols">
      <InvBlock title="Needs attention" aside={<span className="inv-ov__head-aside">
        {urgent.length ? <span className="inv-pill" data-tone={urgent.some((item) => item.tone === "danger") ? "danger" : "warning"}>{urgent.length}</span> : <span className="inv-pill" data-tone="good">All clear</span>}
        {idleDays !== null ? <ClusterSelect className="inv-ov__idle" ariaLabel="Flag unused seats after" value={String(idleDays)} onChange={(value) => void changeIdleDays(value)} options={[{ value: "0", label: "Don't flag unused seats" }, ...[14, 30, 60, 90].map((days) => ({ value: String(days), label: `Flag seats unused ${days} days` }))]} /> : null}
      </span>}>
        {urgent.length ? <AttentionList items={urgent} /> : <p className="inv-muted">Nothing is overdue, expiring or waiting for approval.</p>}
        {later.length ? <><h4 className="inv-ov__sub">Coming up</h4><AttentionList items={later} /></> : null}
      </InvBlock>
      <div className="inv-ov__stack">
        <InvBlock title="Spend">
          {spend ? <div className="inv-ov__money">
            {spend.ownedCents ? <span><b>{dollars(spend.ownedCents)}</b><small>Bought outright</small></span> : null}
            {spend.monthlyRecurringCents ? <span><b>{dollars(spend.monthlyRecurringCents)}</b><small>A month, recurring</small></span> : null}
            {(["equipment", "licenses", "domains"] as const).filter((area) => spend.unpriced[area]).map((area) => <button key={area} type="button" onClick={() => open(area)}><b>{spend.unpriced[area]}</b><small>{area === "equipment" ? "Equipment" : area === "licenses" ? "Licenses" : "Domains"} without a price</small></button>)}
          </div> : null}
          {spend && spend.months.some((month) => month.totalCents) ? <>
            <div className="inv-ov__spend"><StackedArea days={spend.months.map((month) => `${month.month}-01`)} unit="month" label="Spend for the last 12 months" lines={[{ key: "spend", label: "Spend", color: "var(--cl-series-1)", values: spend.months.map((month) => month.totalCents) }]} format={dollars} size="small" /></div>
            <ul className="inv-ov__list">{spend.projects.filter((project) => project.monthlyCents).slice(0, 5).map((project) => <li key={project.id}><span className="inv-row__icon"><ClusterIcon name={project.id === "studio" ? "inventory" : "project"} /></span><span className="inv-row__copy"><strong>{project.name}</strong></span><span className="inv-ov__num">{dollars(project.monthlyCents)}<small> / mo</small></span></li>)}</ul>
          </> : <p className="inv-muted">Add prices to see spend by month.</p>}
        </InvBlock>
        <InvBlock title="Who holds the most">
          {data.holders.length ? <ul className="inv-ov__list">{data.holders.map((person) => <li key={person.userId}><span className="inv-avatar">{person.name.slice(0, 1)}</span><span className="inv-row__copy"><strong>{person.name}</strong></span><span className="inv-ov__num">{person.items}<small> item{person.items === 1 ? "" : "s"}</small></span></li>)}</ul> : <p className="inv-muted">Nothing is assigned yet.</p>}
        </InvBlock>
      </div>
    </div>
  </div>;
}

function AttentionList({ items }: { items: AttentionItem[] }) {
  const { open } = useInventory();
  return <ul className="inv-ov__list">{items.map((item) => <li key={`${item.section}:${item.id}:${item.reason}`}><button type="button" onClick={() => open(item.section, item.kind === "approval" ? undefined : item.id)}>
    <span className="inv-row__icon" data-tone={item.tone}><ClusterIcon name={ICON[item.section]} /></span>
    <span className="inv-row__copy"><strong>{item.title}</strong><small>{item.reason}</small></span>
    {item.due ? <span className="inv-ov__num">{shortDate(item.due)}</span> : null}
    <ClusterIcon name="chevron-right" />
  </button></li>)}</ul>;
}
