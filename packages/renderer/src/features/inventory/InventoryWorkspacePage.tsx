import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../core/api";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { parseNavigationRoute } from "../../core/navigation";
import { MyInventoryLicensesPanel } from "../settings/MyInventoryLicensesPanel";
import { AssetCatalog } from "./AssetCatalog";
import { InventoryApprovals } from "./InventoryApprovals";
import { InventoryDomains } from "./InventoryDomains";
import { InventoryOverview, type Attention } from "./InventoryOverview";
import { KeyPools } from "./KeyPools";
import { VaultManager } from "./VaultManager";
import { InventoryContext, type Flag, type InventoryArea } from "./inventory-ui";

/** "assets" and "vault" are the old section ids, kept so saved links still land. */
export type InventorySection = InventoryArea | "assets" | "vault";
const AREAS: Array<{ id: InventoryArea; label: string; icon: ClusterIconName; group?: string }> = [
  { id: "overview", label: "Overview", icon: "home" },
  { id: "mine", label: "My items", icon: "user" },
  { id: "equipment", label: "Equipment", icon: "tools", group: "Catalog" },
  { id: "licenses", label: "Licenses", icon: "ticket" },
  { id: "keys", label: "Keys", icon: "game" },
  { id: "secrets", label: "Secrets", icon: "lock" },
  { id: "domains", label: "Domains", icon: "globe" },
  { id: "approvals", label: "Approvals", icon: "check", group: "Review" },
];
const areaOf = (section?: InventorySection): InventoryArea | undefined => section === "assets" ? "equipment" : section === "vault" ? "secrets" : section;

/** Everything the studio owns in one place: equipment, licenses, keys, secrets and domains. */
export function InventoryWorkspacePage({ isAdmin, pinConfigured, initialSection }: { isAdmin: boolean; pinConfigured: boolean; initialSection?: InventorySection }) {
  // A label's QR code opens #inventory/assets/<id>.
  const routed = typeof window !== "undefined" ? parseNavigationRoute(window.location.hash) : null;
  const qrAsset = isAdmin && routed?.route === "inventory" && routed.section === "assets" && routed.subsection ? String(routed.subsection) : "";
  // Links like #inventory/domains/<id> open that area with the item selected.
  const linked = !initialSection && routed?.route === "inventory" && AREAS.some((entry) => entry.id === areaOf(routed.section as InventorySection)) ? routed : null;
  const wanted = areaOf(initialSection || (linked?.section as InventorySection | undefined));
  const [area, setArea] = useState<InventoryArea>(wanted && (isAdmin || wanted === "mine") ? wanted : isAdmin ? "overview" : "mine");
  const [focus, setFocus] = useState({ id: linked && !qrAsset ? String(linked.subsection || "") : "", nonce: 0 });
  const [attention, setAttention] = useState<Attention | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadAttention = useCallback(() => {
    if (!isAdmin) return;
    void api<Attention>("/api/admin/inventory/attention").then(setAttention).catch(() => undefined);
  }, [isAdmin]);
  const refreshCounts = useCallback(() => {
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = setTimeout(loadAttention, 300);
  }, [loadAttention]);
  useEffect(() => { loadAttention(); return () => { if (refreshTimer.current) clearTimeout(refreshTimer.current); }; }, [loadAttention]);
  const open = useCallback((next: InventoryArea, id = "") => { setArea(next); setFocus((old) => ({ id, nonce: old.nonce + 1 })); }, []);
  // The label doesn't say whether it's gear or a license; ask once, then open the right catalog.
  useEffect(() => {
    if (!qrAsset) return;
    void api<{ assets: Array<{ kind: string }> }>(`/api/admin/inventory/assets?id=${encodeURIComponent(qrAsset)}`)
      .then((result) => open(["license", "digital"].includes(result.assets?.[0]?.kind || "") ? "licenses" : "equipment", qrAsset)).catch(() => open("equipment", qrAsset));
  }, [qrAsset, open]);
  // Items arrive most severe first, so the first entry per id is its verdict.
  const flags = useMemo(() => {
    const map = new Map<string, Flag>();
    for (const item of attention?.items || []) if (!map.has(item.id)) map.set(item.id, { label: item.badge, tone: item.tone });
    return map;
  }, [attention]);
  const context = useMemo(() => ({ open, refreshCounts, flag: (id: string) => flags.get(id) || null }), [open, refreshCounts, flags]);
  const toneOf = (id: InventoryArea) => attention?.items.some((item) => item.section === id && item.tone === "danger") ? "danger" : "warning";
  const key = `${area}:${focus.nonce}`;

  return <InventoryContext.Provider value={context}>
    <main className="inv" aria-label="Inventory workspace" data-admin={isAdmin || undefined}>
      <ToolPageHeader title="Inventory" />
      <div className="inv__body">
        {isAdmin ? <nav className="inv-side" aria-label="Inventory sections">
          {AREAS.map((entry) => {
            const flagged = entry.id === "overview" ? 0 : attention?.attention?.[entry.id] || 0;
            const total = attention?.totals?.[entry.id];
            return <div key={entry.id} className="inv-side__entry">
              {entry.group ? <span className="inv-side__group">{entry.group}</span> : null}
              <button type="button" className="inv-side__item" aria-current={area === entry.id ? "page" : undefined} onClick={() => open(entry.id)}>
                <ClusterIcon name={entry.icon} /><span>{entry.label}</span>
                {flagged ? <b className="inv-side__badge" data-tone={toneOf(entry.id)} title={`${flagged} need${flagged === 1 ? "s" : ""} attention`}>{flagged}</b> : total ? <small>{total}</small> : null}
              </button>
            </div>;
          })}
        </nav> : null}
        <section className="inv__main" aria-label={AREAS.find((entry) => entry.id === area)?.label}>
          {area === "overview" && isAdmin && <InventoryOverview key={key} attention={attention} />}
          {area === "mine" && <MyInventoryLicensesPanel key={key} embedded pinConfigured={pinConfigured} />}
          {area === "equipment" && isAdmin && <AssetCatalog key={key} group="equipment" focusId={focus.id} />}
          {area === "licenses" && isAdmin && <AssetCatalog key={key} group="licenses" focusId={focus.id} />}
          {area === "keys" && isAdmin && <KeyPools key={key} focusId={focus.id} />}
          {area === "secrets" && isAdmin && <VaultManager key={key} focusId={focus.id} />}
          {area === "domains" && isAdmin && <InventoryDomains key={key} focusId={focus.id} />}
          {area === "approvals" && isAdmin && <InventoryApprovals key={key} />}
        </section>
      </div>
    </main>
  </InventoryContext.Provider>;
}
