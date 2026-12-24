import { useEffect, useMemo, useState } from "react";
import { api, formatApiError } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { DomainDetail, loadAllDomains, type Domain } from "../domains/DomainsManager";
import { priceLabel } from "./InventoryAssetExtras";
import { InvEmpty, InvField, InvFilter, InvForm, InvList, InvPanel, InvRow, InvToolbar, InvView, due, useInventory } from "./inventory-ui";
import "../domains/domains-manager.css";

/** Domains as Inventory items: same list, same panel. DNS proof and server binding come from the shared domain detail. */
export function InventoryDomains({ focusId = "" }: { focusId?: string }) {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [search, setSearch] = useState("");
  const [state, setState] = useState<"all" | "renewing" | "unverified">("all");
  const [selectedId, setSelectedId] = useState(focusId);
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  const { refreshCounts } = useInventory();
  async function load() {
    try { setDomains(await loadAllDomains()); setError(""); } catch (reason) { setDomains([]); setError(formatApiError(reason)); }
  }
  useEffect(() => { void load(); }, []);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (domains || []).filter((domain) => (!needle || domain.domain.includes(needle) || (domain.registrar || "").toLowerCase().includes(needle))
      && (state === "all" || (state === "unverified" ? domain.verificationState !== "verified" : Boolean(due(domain.expiresOn, "Renews", "Expired", 30)?.tone))))
      .sort((a, b) => (a.expiresOn ? new Date(a.expiresOn).getTime() : Infinity) - (b.expiresOn ? new Date(b.expiresOn).getTime() : Infinity) || a.domain.localeCompare(b.domain));
  }, [domains, search, state]);
  const selected = (domains || []).find((domain) => domain.id === selectedId) || null;
  const close = () => { setSelectedId(""); setAdding(false); setExpanded(false); };

  const list = <>
    <InvToolbar search={search} onSearch={setSearch} placeholder="Search domains" filter={<InvFilter label="Show" value={state} onChange={setState} options={[["all", "All domains"], ["renewing", "Renewing soon"], ["unverified", "Not verified"]]} />}>
      <ClusterButton size="compact" variant="primary" onClick={() => { setSelectedId(""); setAdding(true); }}><ClusterIcon name="plus" />Add domain</ClusterButton>
    </InvToolbar>
    {error ? <p className="inv-note inv-note--error" role="alert">{error}</p> : null}
    <InvList label="Domains" loading={domains === null}
      empty={<InvEmpty icon="globe" title={search || state !== "all" ? "No matching domains" : "No domains yet"} action={search || state !== "all" ? null : <ClusterButton size="compact" variant="primary" onClick={() => setAdding(true)}><ClusterIcon name="plus" />Add domain</ClusterButton>} />}>
      {shown.map((domain) => {
        const verified = domain.verificationState === "verified";
        return <InvRow key={domain.id} icon={verified ? "check" : "globe"} title={domain.domain} selected={domain.id === selectedId}
          subtitle={[domain.registrar, domain.bindingHostname ? `→ ${domain.bindingHostname}` : "", verified ? "" : "Not verified"].filter(Boolean).join(" · ") || "Verified"}
          trailing={<span className="inv-price" data-empty={domain.yearlyCostCents == null || undefined}>{domain.yearlyCostCents == null ? "No price" : priceLabel(domain.yearlyCostCents, "year")}</span>}
          status={due(domain.expiresOn, "Renews", "Expired", 30) || { label: "No renewal date" }} onClick={() => { setAdding(false); setSelectedId((id) => id === domain.id ? "" : domain.id); }} />;
      })}
    </InvList>
  </>;

  return <InvView open={Boolean(selected || adding)} expanded={expanded} list={list} panel={adding
    ? <DomainAdder expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close} onAdded={async (id) => { setAdding(false); await load(); refreshCounts(); setSelectedId(id); }} />
    : selected ? <InvPanel key={selected.id} icon={selected.verificationState === "verified" ? "check" : "globe"} title={selected.domain} subtitle={selected.verificationState === "verified" ? "Verified" : "Not verified"}
      status={due(selected.expiresOn, "Renews", "Expired", 30)} expanded={expanded} onExpand={() => setExpanded(!expanded)} onClose={close}
      actions={<a className="inv-linkbutton" href={`https://${selected.domain}`} target="_blank" rel="noreferrer"><ClusterIcon name="globe" />Visit</a>}>
      <DomainDetail domain={selected} onClose={close} onChanged={async () => { await load(); refreshCounts(); }} />
    </InvPanel> : null} />;
}

function DomainAdder({ expanded, onExpand, onClose, onAdded }: { expanded: boolean; onExpand: () => void; onClose: () => void; onAdded: (id: string) => Promise<void> }) {
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <InvPanel icon="globe" title="Add domain" expanded={expanded} onExpand={onExpand} onClose={onClose} notice={{ error, clear: () => setError("") }}>
    <InvForm title="Domain" submit="Add" busy={busy} disabled={!domain.trim()} onCancel={onClose} onSubmit={() => void (async () => {
      setBusy(true);
      try { const result = await api<{ domain: Domain }>("/api/admin/domains", { method: "POST", body: JSON.stringify({ domain: domain.trim() }) }); await onAdded(result.domain.id); }
      catch (reason) { setError(formatApiError(reason)); } finally { setBusy(false); }
    })()}>
      <InvField label="Name" wide><ClusterTextInput autoFocus value={domain} disabled={busy} onChange={(event) => setDomain(event.target.value)} placeholder="example.com" /></InvField>
    </InvForm>
  </InvPanel>;
}
