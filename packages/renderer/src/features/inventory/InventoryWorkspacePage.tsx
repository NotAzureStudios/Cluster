import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { MyInventoryLicensesPanel } from "../settings/MyInventoryLicensesPanel";
import { ASSET_CATEGORIES, StudioInventoryKeyPools, StudioInventoryPanel, type InventoryCategory } from "../settings/StudioInventoryVaultPanel";
import { StudioInventoryApprovalPanel } from "../settings/StudioInventoryApprovalPanel";
import { VaultManager } from "./VaultManager";
import { InventoryOverview } from "./InventoryOverview";
import { DomainsManager } from "../domains/DomainsManager";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { parseNavigationRoute } from "../../core/navigation";
import "./inventory-workspace.css";

/** "keys" and "vault" are categories of the catalog, kept as section ids so links still land. */
export type InventorySection = "overview" | "mine" | "assets" | "domains" | "keys" | "vault" | "approvals";
type Person = { id: string; displayName: string; username: string; profileRevision: number };
const SECURE_CATEGORIES: InventoryCategory[] = [{ id: "keys", label: "Keys", icon: "lock" }, { id: "vault", label: "Secrets", icon: "lock" }];

/** Everything the studio owns in one place: equipment, licenses, keys and secrets, plus domains. */
export function InventoryWorkspacePage({ isAdmin, pinConfigured, initialSection }: { isAdmin: boolean; pinConfigured: boolean; initialSection?: InventorySection }) {
  // A label's QR code opens #inventory/assets/<id>.
  const routed = typeof window !== "undefined" ? parseNavigationRoute(window.location.hash) : null;
  const [focusAsset, setFocusAsset] = useState(routed?.route === "inventory" && routed.section === "assets" && routed.subsection ? String(routed.subsection) : "");
  const [section, setSection] = useState<InventorySection>(focusAsset && isAdmin ? "assets" : initialSection && (isAdmin || initialSection === "mine") ? initialSection : isAdmin ? "overview" : "mine");
  const [assetKind, setAssetKind] = useState("all");
  const [people, setPeople] = useState<Person[]>([]);
  const [peopleError, setPeopleError] = useState("");
  useEffect(() => {
    if (!isAdmin || section !== "keys") return;
    let active = true;
    void api<{ people: Person[] }>("/api/admin/inventory/access-requests/options")
      .then((result) => { if (active) { setPeople(result.people || []); setPeopleError(""); } })
      .catch((error) => { if (active) setPeopleError(error instanceof Error ? error.message : "People directory unavailable"); });
    return () => { active = false; };
  }, [isAdmin, section]);
  const catalog = section === "assets" || section === "keys" || section === "vault";

  return <main className="cluster-resource-workspace inventory-tool-workspace" aria-label="Inventory workspace">
    <ToolPageHeader title="Inventory" icon="inventory" actions={
      <nav className="cluster-resource-workspace__tabs" aria-label="Inventory sections">
        <ClusterSegmentedControl value={catalog ? "assets" : section} onChange={(value) => { setAssetKind("all"); setSection(value as InventorySection); }} label="Inventory sections" size="compact" options={[
          ...(isAdmin ? [{ value: "overview", label: "Overview" }] : []),
          { value: "mine", label: "My items" },
          ...(isAdmin ? [{ value: "assets", label: "Catalog" }, { value: "domains", label: "Domains" }, { value: "approvals", label: "Approvals" }] : []),
        ]} />
      </nav>
    } />
    <section className="cluster-resource-workspace__body" aria-live="off">
      {section === "overview" && isAdmin && <InventoryOverview onOpen={setSection} onOpenAsset={(id) => { setAssetKind("all"); setFocusAsset(id); setSection("assets"); }} />}
      {section === "mine" && <MyInventoryLicensesPanel pinConfigured={pinConfigured} />}
      {section === "assets" && isAdmin && <StudioInventoryPanel key={`${assetKind}:${focusAsset}`} initialAssetId={focusAsset} includeKeyPools={false} initialKind={assetKind} extraCategories={SECURE_CATEGORIES} onExtraCategory={(id) => setSection(id as InventorySection)} />}
      {(section === "keys" || section === "vault") && isAdmin && <>
        <div className="cluster-inventory-toolbar">
          <nav className="cluster-inventory-category-nav" aria-label="Inventory categories">
            {ASSET_CATEGORIES.map(({ id, label, icon }) => <ClusterButton key={id} size="compact" variant="quiet" aria-pressed={false} onClick={() => { setAssetKind(id); setSection("assets"); }}><ClusterIcon name={icon} /> {label}</ClusterButton>)}
            {SECURE_CATEGORIES.map(({ id, label, icon }) => <ClusterButton key={id} size="compact" variant="quiet" selected={section === id} aria-pressed={section === id} onClick={() => setSection(id as InventorySection)}><ClusterIcon name={icon} /> {label}</ClusterButton>)}
          </nav>
        </div>
        {section === "keys" ? <>
          {peopleError && <p role="alert">{peopleError}</p>}
          <StudioInventoryKeyPools people={people} />
        </> : <VaultManager />}
      </>}
      {section === "domains" && isAdmin && <DomainsManager />}
      {section === "approvals" && isAdmin && <StudioInventoryApprovalPanel />}
    </section>
  </main>;
}
