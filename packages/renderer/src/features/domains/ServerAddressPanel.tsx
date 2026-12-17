import { useEffect, useState } from "react";
import { formatApiError } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { loadAllDomains, openInventoryDomains, type Domain } from "./DomainsManager";
import "./domains-manager.css";

/** Server › Address & portal: which addresses reach this server. Read only:
 *  the same domain list Inventory edits, filtered to the ones pointed here. */
export function ServerAddressPanel() {
  const [domains, setDomains] = useState<Domain[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void loadAllDomains().then(setDomains).catch((reason) => { setDomains([]); setError(formatApiError(reason)); });
  }, []);
  const bound = (domains || []).filter((domain) => domain.bindingHostname);
  return <section className="sap" aria-label="Server address">
    <header className="sap__head">
      <div><h2>Server address</h2><p>Domains are added, verified and pointed at this server in Inventory.</p></div>
      <ClusterButton variant="secondary" onClick={() => openInventoryDomains()}><ClusterIcon name="globe" />Manage domains</ClusterButton>
    </header>
    {error ? <p className="sap__muted" role="alert">{error}</p> : null}
    {domains === null ? <p className="sap__muted">Loading…</p> : bound.length ? <ul className="sap__rows">{bound.map((domain) => <li key={domain.id}>
      <ClusterIcon name={domain.verificationState === "verified" ? "check" : "globe"} />
      <span className="sap__copy"><code>{`https://${domain.bindingHostname}`}</code><small>{[domain.domain, domain.bindingServerLabel, domain.verificationState === "verified" ? "" : "Not verified"].filter(Boolean).join(" · ")}</small></span>
      <ClusterButton size="compact" variant="quiet" onClick={() => openInventoryDomains(domain.id)}>Open</ClusterButton>
    </li>)}</ul> : <p className="sap__muted">No domain points at this server yet, so it's reached by its network address.</p>}
  </section>;
}
