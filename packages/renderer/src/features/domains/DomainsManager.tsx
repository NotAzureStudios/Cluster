import { useEffect, useState } from "react";
import { api, formatApiError } from "../../core/api";
import { createNavigationState, navigationHash } from "../../core/navigation";
import { copyClusterText } from "../../core/clipboard";
import { DomainConnect } from "./DomainConnect";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { typedCents } from "../inventory/InventoryAssetExtras";
import "./domains-manager.css";

export type Domain = {
  id: string; domain: string; note: string | null; revision: number;
  registrar: string | null; expiresOn: string | null; yearlyCostCents: number | null;
  verificationState: string; verifiedAt: string | null;
  bindingHostname: string | null; bindingServerLabel: string | null;
  bindingDnsType: "A" | "AAAA" | "CNAME" | null; bindingDnsTarget: string | null;
};
type Challenge = { host: string; type: "TXT"; value: string };

/** Every registered domain, following the cursor up to 500. */
export async function loadAllDomains() {
  const all: Domain[] = [];
  let after = "";
  do {
    const page = await api<{ domains: Domain[]; nextCursor: string | null }>(`/api/admin/domains${after ? `?after=${encodeURIComponent(after)}` : ""}`);
    all.push(...page.domains);
    after = page.nextCursor || "";
  } while (after && all.length < 500);
  return all;
}

/** Inventory › Domains is the one place domains are added and edited.
 * Everything else links there, to the list or to one domain. */
export function openInventoryDomains(id?: string) {
  window.location.hash = navigationHash(createNavigationState("inventory", { section: "domains", subsection: id || null }));
}

/** One domain's renewal, ownership proof and server address. Inventory's item panel draws the header. */
export function DomainDetail({ domain, onClose, onChanged }: { domain: Domain; onClose: () => void; onChanged: () => Promise<void> }) {
  const [registrar, setRegistrar] = useState(domain.registrar || "");
  const [expiresOn, setExpiresOn] = useState(domain.expiresOn?.slice(0, 10) || "");
  const [price, setPrice] = useState(domain.yearlyCostCents == null ? "" : String(domain.yearlyCostCents / 100));
  const [note, setNote] = useState(domain.note || "");
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const cents = typedCents(price);
  const dirty = cents !== domain.yearlyCostCents || registrar !== (domain.registrar || "") || expiresOn !== (domain.expiresOn?.slice(0, 10) || "") || note !== (domain.note || "");
  const verified = domain.verificationState === "verified";

  useEffect(() => {
    if (verified) return;
    void api<{ dnsChallenge: Challenge }>(`/api/admin/domains/${encodeURIComponent(domain.id)}/challenge`).then((result) => setChallenge(result.dnsChallenge)).catch(() => undefined);
  }, [domain.id, verified]);

  async function run(label: string, action: () => Promise<unknown>) {
    setBusy(true); setStatus("");
    try { await action(); await onChanged(); setStatus(label); } catch (reason) { setStatus(formatApiError(reason)); } finally { setBusy(false); }
  }

  return <article className="dm__detail" aria-label={domain.domain}>
    {status ? <p className="dm__status" role="status">{status}</p> : null}

    <h4>Renewal</h4>
    <div className="dm__group">
      <label className="dm__row"><span>Registrar</span><ClusterTextInput value={registrar} onChange={(event) => setRegistrar(event.target.value)} placeholder="Cloudflare, Namecheap…" /></label>
      <label className="dm__row"><span>Renews on</span><input className="dm__date" type="date" value={expiresOn} onChange={(event) => setExpiresOn(event.target.value)} /></label>
      <label className="dm__row"><span>Price a year</span><input className="dm__date" type="number" inputMode="decimal" min={0} step="0.01" value={price} placeholder="$0.00" onChange={(event) => setPrice(event.target.value)} /></label>
      <label className="dm__row"><span>Notes</span><ClusterTextInput value={note} onChange={(event) => setNote(event.target.value)} placeholder="Who pays, auto-renew…" /></label>
      {dirty ? <div className="dm__actions"><ClusterButton size="compact" variant="quiet" onClick={() => { setRegistrar(domain.registrar || ""); setExpiresOn(domain.expiresOn?.slice(0, 10) || ""); setNote(domain.note || ""); setPrice(domain.yearlyCostCents == null ? "" : String(domain.yearlyCostCents / 100)); }}>Revert</ClusterButton>
        <ClusterButton size="compact" variant="primary" disabled={busy || cents === undefined} onClick={() => void run("Saved.", () => api(`/api/admin/domains/${encodeURIComponent(domain.id)}`, { method: "PATCH", body: JSON.stringify({ expectedRevision: domain.revision, registrar: registrar.trim() || null, expiresOn: expiresOn || null, yearlyCostCents: cents, note: note.trim() || null }) }))}>Save</ClusterButton></div> : null}
    </div>

    <h4>Ownership</h4>
    <div className="dm__group">
      {verified ? <p className="dm__ok"><ClusterIcon name="check" />Verified{domain.verifiedAt ? ` ${new Date(domain.verifiedAt).toLocaleDateString()}` : ""}</p> : <>
        <p className="dm__hint">Add this TXT record at your DNS provider, then verify.</p>
        {challenge ? <>
          <div className="dm__record"><span>Host</span><code>{challenge.host}</code><ClusterIconButton size="compact" label="Copy host" onClick={() => copyClusterText(challenge.host)}><ClusterIcon name="file" /></ClusterIconButton></div>
          <div className="dm__record"><span>Value</span><code>{challenge.value}</code><ClusterIconButton size="compact" label="Copy value" onClick={() => copyClusterText(challenge.value)}><ClusterIcon name="file" /></ClusterIconButton></div>
        </> : null}
        <div className="dm__actions"><ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void run("Ownership verified.", () => api(`/api/admin/domains/${encodeURIComponent(domain.id)}/verify`, { method: "POST", body: JSON.stringify({ expectedRevision: domain.revision }) }))}>Verify</ClusterButton></div>
      </>}
    </div>

    <DomainConnect domain={domain} onChanged={onChanged} />

    <div className="dm__footer">
      {verified ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={async () => {
        if (!await confirmCluster({ title: "Reset ownership proof?", message: "This issues a new TXT record and removes the server address. Update DNS afterwards.", confirmLabel: "Reset", tone: "danger" })) return;
        await run("New TXT record issued.", () => api(`/api/admin/domains/${encodeURIComponent(domain.id)}/rotate-challenge`, { method: "POST", body: JSON.stringify({ expectedRevision: domain.revision }) }));
      }}>Reset proof</ClusterButton> : null}
      <ClusterButton size="compact" variant="quiet" className="dm__remove" disabled={busy || Boolean(domain.bindingHostname)} title={domain.bindingHostname ? "Remove its server address first" : undefined} onClick={async () => {
        if (!await confirmCluster({ title: `Remove ${domain.domain}?`, message: "It leaves the studio registry. Your DNS and registrar are not changed.", confirmLabel: "Remove", tone: "danger" })) return;
        setBusy(true);
        try { await api(`/api/admin/domains/${encodeURIComponent(domain.id)}`, { method: "DELETE" }); onClose(); await onChanged(); } catch (reason) { setStatus(formatApiError(reason)); } finally { setBusy(false); }
      }}>Remove domain</ClusterButton>
    </div>
  </article>;
}
