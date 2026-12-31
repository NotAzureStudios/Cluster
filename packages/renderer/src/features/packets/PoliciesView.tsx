import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../../core/api";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterIcon } from "../../components/ClusterIcon";
import { Policy } from "./PacketPartBody";
import type { StudioFormDocument } from "../studio-systems/StudioFormRunner";
import type { PolicyContent } from "./packet-types";

export type PolicyEntry = {
  policy: { id: string; title: string; requiredForAccess: boolean }; version: { id: string; versionLabel: string; bodyMarkdown: string; acceptanceMode: PolicyContent["mode"] };
  formDocument: StudioFormDocument | null; accepted: boolean; acceptance: { acceptedAt: string } | null;
};

/** The studio's policies, and the ones still waiting on you. */
export function PoliciesView({ policyId, onChanged }: { policyId: string | null; onChanged: () => void }) {
  const [policies, setPolicies] = useState<PolicyEntry[] | null>(null), [error, setError] = useState(""), [at, setAt] = useState(policyId);
  const load = useCallback(() => api<{ policies: PolicyEntry[] }>("/api/studio-policies/required").then((result) => { setPolicies(result.policies); setError(""); }).catch((reason) => setError(reason instanceof ApiError ? reason.userMessage : "Policies couldn't be loaded.")), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (policyId) setAt(policyId); }, [policyId]);
  if (!policies) return error ? <p className="pkt-error" role="alert">{error}</p> : null;
  if (!policies.length) return <ClusterEmptyState kind="first-use" icon="lock" title="No policies for you right now" />;
  const sorted = [...policies].sort((a, b) => Number(a.accepted) - Number(b.accepted)), entry = policies.find((row) => row.policy.id === at) || (policyId && at === policyId ? null : sorted[0]!);
  return <div className="pkt-open pkt-open--flat">
    <aside className="pkt-rail"><nav aria-label="Policies">{sorted.map((row) => <button key={row.policy.id} type="button" aria-current={row === entry ? "page" : undefined} data-done={row.accepted || undefined} onClick={() => setAt(row.policy.id)}><i className="pkt-tick" data-on={row.accepted || undefined}>{row.accepted ? <ClusterIcon name="check" /> : null}</i><span>{row.policy.title}</span></button>)}</nav></aside>
    <main className="pkt-page" tabIndex={-1}>{entry ? <>
      <header className="pkt-page__head"><small>{[/^\d/.test(entry.version.versionLabel) ? `Version ${entry.version.versionLabel}` : entry.version.versionLabel, !entry.accepted && entry.policy.requiredForAccess ? "Needed to keep using Cluster" : ""].filter(Boolean).join(" · ")}</small><h1>{entry.policy.title}</h1></header>
      <div className="pkt-body" key={entry.version.id}><Policy canAnswer policy={{ id: entry.policy.id, title: entry.policy.title, versionId: entry.version.id, versionLabel: entry.version.versionLabel, text: entry.version.bodyMarkdown, mode: entry.version.acceptanceMode, accepted: entry.accepted, acceptedAt: entry.acceptance?.acceptedAt || null, formDocument: entry.formDocument }}
        accept={(body) => api(`/api/studio-policies/${encodeURIComponent(entry.version.id)}/accept`, { method: "POST", body: JSON.stringify(body) })}
        submit={(body) => api(`/api/forms/${encodeURIComponent(entry.formDocument!.form.key)}/submissions`, { method: "POST", body: JSON.stringify(body) })} onDone={() => { void load(); onChanged(); }} /></div>
    </> : <div className="pkt-body__gone"><ClusterIcon name="lock" /><p>That policy isn't for you.</p></div>}</main>
  </div>;
}
