import { ClusterToggle } from "../../components/ClusterToggle";
import "../admin/admin-ops.css";
import "../settings/settings-pages.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../core/api";
import { promptCluster } from "../../components/cluster-dialog-service";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterButton } from "../../components/ClusterButton";
import "./data-retention-admin.css";

export type RetentionPolicyRow = {
  key: string;
  label: string;
  description: string;
  enabled: boolean;
  retentionDays: number;
  defaultDays: number;
  minimumDays: number;
  maximumDays: number;
  cutoff?: string;
  totalCount?: number;
  eligibleCount?: number;
  wouldDelete?: number;
};

type InventoryResponse = {
  ok: true;
  inventory: {
    generatedAt: string;
    configurable: RetentionPolicyRow[];
    protected: Array<{ key: string; label: string; count: number; retention: string; reason: string }>;
    delegated: Array<{ key: string; label: string; retentionDays: number; retention: string; reason: string }>;
  };
};

type PreviewResponse = { ok: true; generatedAt: string; rows: RetentionPolicyRow[]; totalWouldDelete: number };
type RunsResponse = { ok: true; runs: Array<{ id: string; trigger: string; status: string; createdAt: string; completedAt?: string | null; result?: { totalDeleted?: number } }> };

function prettyDate(value?: string | null) {
  if (!value) return "Never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function DataRetentionAdminPanel() {
  const [inventory, setInventory] = useState<InventoryResponse["inventory"] | null>(null);
  const [policies, setPolicies] = useState<RetentionPolicyRow[]>([]);
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [runs, setRuns] = useState<RunsResponse["runs"]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const [inventoryResult, previewResult, runResult] = await Promise.all([
        api<InventoryResponse>("/api/admin/privacy/data-inventory"),
        api<PreviewResponse>("/api/admin/privacy/retention-preview"),
        api<RunsResponse>("/api/admin/privacy/retention-runs?limit=8"),
      ]);
      setInventory(inventoryResult.inventory);
      setPolicies(previewResult.rows);
      setPreview(previewResult);
      setRuns(runResult.runs || []);
      setStatus("");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Retention inventory could not be loaded.");
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const eligibleTotal = useMemo(() => policies.reduce((sum, row) => sum + Number(row.wouldDelete || 0), 0), [policies]);

  const changed = policies.some((row) => { const saved = preview?.rows.find((item) => item.key === row.key); return !saved || saved.enabled !== row.enabled || saved.retentionDays !== row.retentionDays; });

  function patchPolicy(key: string, patch: Partial<RetentionPolicyRow>) {
    setPolicies((current) => current.map((row) => row.key === key ? { ...row, ...patch } : row));
  }

  async function savePolicies() {
    const confirmation = await promptCluster({ title: "Update retention policy?", message: "Saving changes updates the studio retention policy but does not delete records.", label: "Required confirmation", expectedValue: "UPDATE RETENTION POLICY", confirmLabel: "Save policy" }) || "";
    if (confirmation !== "UPDATE RETENTION POLICY") { setStatus("Retention policy update cancelled."); return; }
    setBusy(true);
    try {
      await api("/api/admin/privacy/retention-policies", {
        method: "PUT",
        headers: { "X-Cluster-Confirmation": confirmation },
        body: JSON.stringify({ policies: policies.map((row) => ({ category: row.key, enabled: row.enabled, retentionDays: row.retentionDays })) }),
      });
      setStatus("Retention policy saved. No records were deleted.");
      await load();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Retention policy could not be saved.");
      setBusy(false);
    }
  }

  async function applyRetention() {
    const confirmation = await promptCluster({ title: "Apply data retention?", message: `The current dry run finds ${eligibleTotal} eligible record${eligibleTotal === 1 ? "" : "s"}. Only those records will be deleted.`, label: "Required confirmation", expectedValue: "APPLY DATA RETENTION", confirmLabel: "Apply retention", tone: "danger" }) || "";
    if (confirmation !== "APPLY DATA RETENTION") { setStatus("Retention run cancelled."); return; }
    setBusy(true);
    try {
      const result = await api<{ ok: true; totalDeleted: number }>("/api/admin/privacy/retention-apply", { method: "POST", headers: { "X-Cluster-Confirmation": confirmation } });
      setStatus(`Retention completed. ${result.totalDeleted} record${result.totalDeleted === 1 ? "" : "s"} deleted.`);
      await load();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Retention run failed.");
      setBusy(false);
    }
  }

  const kept = [...(inventory?.protected || []).map((row) => ({ key: row.key, label: row.label, reason: row.reason, detail: `${row.count} kept` })), ...(inventory?.delegated || []).map((row) => ({ key: row.key, label: row.label, reason: row.reason, detail: `${row.retentionDays} days` }))];
  return <>
    <section className="sp-card">
      <header><h2>Clear old records</h2><span className="sp-bar">{eligibleTotal > 0 ? <ClusterButton type="button" size="compact" variant="danger" onClick={() => void applyRetention()} disabled={busy}>Clear {eligibleTotal} now</ClusterButton> : null}
        <ClusterButton type="button" size="compact" onClick={() => void savePolicies()} disabled={busy || !changed} variant={changed ? "primary" : "secondary"}>Save</ClusterButton></span></header>
      {status ? <p className="sp-note" role="status">{status}</p> : null}
      <ul className="ao-rows">{policies.map((row) => <li key={row.key}><div className="ao-row ao-row--plain">
        <span className="ao-row__main"><b>{row.label}</b><small title={row.description}>{row.totalCount ?? 0} kept{row.wouldDelete ? ` · ${row.wouldDelete} old enough to clear` : ""}</small></span>
        <span className="ao-row__end">{row.enabled ? <><ClusterTextInput className="sp-days" type="number" aria-label={`${row.label}, days kept`} title={`${row.minimumDays} to ${row.maximumDays}`} min={row.minimumDays} max={row.maximumDays} value={row.retentionDays} onChange={(event) => patchPolicy(row.key, { retentionDays: Number(event.target.value) })} onBlur={() => patchPolicy(row.key, { retentionDays: Math.max(row.minimumDays, Math.min(row.maximumDays, row.retentionDays || row.defaultDays)) })} /><small>days</small></> : <small>Kept for good</small>}
          <ClusterToggle aria-label={`Clear old ${row.label.toLowerCase()}`} checked={row.enabled} onCheckedChange={(next) => patchPolicy(row.key, { enabled: next })} /></span>
      </div></li>)}</ul>
      {runs[0] ? <p className="sp-note">Last cleared {prettyDate(runs[0].completedAt || runs[0].createdAt)}, {Number(runs[0].result?.totalDeleted || 0)} removed.</p> : null}
    </section>
    {kept.length ? <section className="sp-card"><header><h2>Never cleared here</h2></header>
      <ul className="ao-rows">{kept.map((row) => <li key={row.key}><div className="ao-row ao-row--plain"><span className="ao-row__main"><b>{row.label}</b><small title={row.reason}>{row.reason}</small></span><span className="ao-row__end"><small>{row.detail}</small></span></div></li>)}</ul></section> : null}
  </>;
}
