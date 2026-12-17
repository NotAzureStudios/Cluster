import { useState } from "react";
import { api } from "../../core/api";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { downloadJsonFile } from "../../core/storage";
import { compactDateTime } from "../../core/date-time";
import { ClusterButton } from "../../components/ClusterButton";

/** Server-side maintenance actions (search rebuild, backups, integrity checks,
 * retries, diagnostics). Lives on Server settings > Updates & maintenance, next
 * to update controls and the maintenance window; it used to be a separate
 * Admin > Health > Maintenance tab. */
export function ServerMaintenanceTools({ onOpenOperationsCenter }: { onOpenOperationsCenter?: () => void }) {
  const [status, setStatus] = useState("Maintenance actions are idle.");
  const [busy, setBusy] = useState("");
  const [lastOperationId, setLastOperationId] = useState("");

  async function queueSearchRebuild() {
    setBusy("search-rebuild-preview");
    setStatus("Preparing search rebuild preview...");
    try {
      const preview = await api<{ ok: true; dryRun: true; preview: { summary: string; currentRevision: number; totalIndexed: number; rebuilding: boolean; dirty: boolean } }>("/api/admin/operations/search/rebuild", { method: "POST", body: JSON.stringify({ dryRun: true, reason: "Admin Maintenance" }) });
      const confirmed = await confirmCluster({ title: "Queue search rebuild?", message: `${preview.preview.summary}\n\nCurrent index: ${preview.preview.totalIndexed.toLocaleString()} records · ${preview.preview.dirty ? "refresh pending" : "clean"}${preview.preview.rebuilding ? " · rebuild already active" : ""}.`, confirmLabel: "Queue rebuild" });
      if (!confirmed) { setStatus("Search rebuild cancelled after preview."); return; }
      setBusy("search-rebuild");
      const result = await api<{ ok: true; operation: { id: string; status: string } }>("/api/admin/operations/search/rebuild", { method: "POST", body: JSON.stringify({ dryRun: false, reason: "Admin Maintenance" }) });
      setLastOperationId(result.operation.id);
      setStatus(`Search rebuild queued as operation ${result.operation.id}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Search rebuild could not be queued."); }
    finally { setBusy(""); }
  }

  async function verifyStorageIntegrity() {
    setBusy("storage-verify"); setStatus("Verifying storage integrity...");
    try { const result = await api<{ ok: boolean; verifiedAt?: string; verification?: { ok?: boolean } }>("/api/admin/storage/verify", { method: "POST" }); setStatus(result.verification?.ok === false ? "Storage verification completed with findings that need review." : `Storage verification passed${result.verifiedAt ? ` at ${compactDateTime(result.verifiedAt)}` : ""}.`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Storage verification failed."); }
    finally { setBusy(""); }
  }

  async function refreshDataIntegrity() {
    setBusy("data-integrity"); setStatus("Refreshing data-integrity evidence...");
    try { const result = await api<{ ok: boolean; integrity?: { state?: string; checkedAt?: string; issues?: unknown[] } }>("/api/admin/operations/integrity/refresh", { method: "POST", body: JSON.stringify({ confirmation: "REFRESH INTEGRITY EVIDENCE" }) }); const findings = Array.isArray(result.integrity?.issues) ? result.integrity?.issues.length : 0; setStatus(`Data-integrity scan: ${result.integrity?.state || (result.ok ? "healthy" : "degraded")} · ${findings} finding${findings === 1 ? "" : "s"}.`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Data-integrity scan failed."); }
    finally { setBusy(""); }
  }

  async function runStorageLifecycle() {
    const confirmed = await confirmCluster({ title: "Run storage lifecycle check?", message: "This invokes the server-owned storage lifecycle process. It can update internal housekeeping state; hold modes reject it. No physical Library destruction is enabled by this action.", confirmLabel: "Run check" });
    if (!confirmed) return;
    setBusy("storage-lifecycle"); setStatus("Running storage lifecycle check...");
    try { const result = await api<{ ok: boolean; lifecycle?: { state?: string; lastRunAt?: string } }>("/api/admin/operations/storage-lifecycle/run", { method: "POST", body: JSON.stringify({ confirmation: "RUN STORAGE LIFECYCLE" }) }); setStatus(`Storage lifecycle check finished: ${result.lifecycle?.state || (result.ok ? "healthy" : "degraded")}.`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Storage lifecycle check failed."); }
    finally { setBusy(""); }
  }

  async function optimizeDatabase() {
    const confirmed = await confirmCluster({ title: "Run bounded database optimize?", message: "Cluster will run its bounded PostgreSQL ANALYZE maintenance pass. This updates planner statistics; it does not rewrite or delete workspace content.", confirmLabel: "Run optimize" });
    if (!confirmed) return;
    setBusy("database-optimize"); setStatus("Running bounded database optimize...");
    try { const result = await api<{ ok: boolean; optimizedAt?: string }>("/api/admin/database/optimize", { method: "POST" }); setStatus(`Database optimize completed${result.optimizedAt ? ` at ${compactDateTime(result.optimizedAt)}` : ""}.`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Database optimize failed."); }
    finally { setBusy(""); }
  }

  async function downloadDiagnosticsBundle() {
    setBusy("diagnostics"); setStatus("Preparing redacted diagnostic bundle...");
    try { const bundle = await api<Record<string, unknown>>("/api/admin/diagnostics/bundle"); downloadJsonFile(`cluster-diagnostics-${new Date().toISOString().slice(0, 10)}.json`, bundle); setStatus("Redacted diagnostic bundle downloaded."); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Diagnostic bundle could not be generated."); }
    finally { setBusy(""); }
  }

  async function createBackupNow() {
    setBusy("backup-create"); setStatus("Creating authoritative server backup...");
    try {
      const result = await api<{ ok: boolean; fileName?: string; manifestPath?: string; error?: string }>("/api/admin/backups/now", { method: "POST" });
      if (!result.ok) throw new Error(result.error || "Backup creation failed.");
      setStatus(`Backup created: ${result.fileName || result.manifestPath || "verified manifest"}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Backup creation failed."); }
    finally { setBusy(""); }
  }

  async function latestBackupFileName() {
    const result = await api<{ ok: true; backups: Array<{ fileName?: string; createdAt?: string }> }>("/api/admin/backups");
    const fileName = String(result.backups?.[0]?.fileName || "").trim();
    if (!fileName) throw new Error("No server backup exists yet. Create a backup in Server Configuration first.");
    return fileName;
  }

  async function verifyLatestBackup() {
    setBusy("backup-verify"); setStatus("Verifying latest server backup...");
    try { const fileName = await latestBackupFileName(); const result = await api<{ ok: boolean; mismatches?: unknown[] }>(`/api/admin/backups/${encodeURIComponent(fileName)}/verify`, { method: "POST" }); setStatus(result.ok ? `Latest backup ${fileName} passed integrity verification.` : `Latest backup ${fileName} has ${result.mismatches?.length || 0} verification finding(s).`); }
    catch (error) { setStatus(error instanceof Error ? error.message : "Backup verification failed."); }
    finally { setBusy(""); }
  }

  async function runLatestRestoreDrill() {
    setBusy("restore-drill-preview");
    try {
      const fileName = await latestBackupFileName();
      const typed = await promptCluster({ title: "Run isolated restore drill", message: `Validate ${fileName} by restoring it into Cluster's isolated drill location. Live workspace data is not replaced.`, label: "Required confirmation", expectedValue: "RUN RESTORE DRILL", confirmLabel: "Run drill", tone: "danger" }) || "";
      if (typed !== "RUN RESTORE DRILL") { setStatus("Restore drill cancelled."); return; }
      setBusy("restore-drill"); setStatus(`Running isolated restore drill for ${fileName}...`);
      const result = await api<{ ok: boolean; mismatchCount?: number }>(`/api/admin/backups/${encodeURIComponent(fileName)}/restore-drill`, { method: "POST", headers: { "X-Cluster-Confirmation": "RUN RESTORE DRILL" } });
      setStatus(result.ok ? `Restore drill passed for ${fileName}. Live workspace data was not changed.` : `Restore drill found ${result.mismatchCount || 0} recovery mismatch(es).`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Restore drill failed."); }
    finally { setBusy(""); }
  }

  async function retryFailedOperations() {
    setBusy("retry-failed-preview"); setStatus("Preparing failed-operation retry preview...");
    try {
      const preview = await api<{ ok: boolean; requested: number; changeSet?: { executable?: boolean } }>("/api/admin/operations/jobs/retry-failed", { method: "POST", body: JSON.stringify({ dryRun: true, limit: 25 }) });
      if (!preview.requested) { setStatus("No failed or dead-letter operations are eligible for retry."); return; }
      const confirmed = await confirmCluster({ title: "Retry failed operations?", message: `${preview.requested} failed/dead-letter operation${preview.requested === 1 ? " is" : "s are"} eligible. Cluster will reauthorize each operation through the canonical retry command.`, confirmLabel: "Retry operations" });
      if (!confirmed) { setStatus("Operation retry cancelled after preview."); return; }
      setBusy("retry-failed");
      const result = await api<{ ok: boolean; requested: number; retried: number; failed: number; operationIds?: string[] }>("/api/admin/operations/jobs/retry-failed", { method: "POST", body: JSON.stringify({ dryRun: false, limit: 25 }) });
      if (result.operationIds?.[0]) setLastOperationId(result.operationIds[0]);
      setStatus(`Retried ${result.retried}/${result.requested} operation${result.requested === 1 ? "" : "s"}${result.failed ? ` · ${result.failed} failed validation/execution` : ""}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Failed operations could not be retried."); }
    finally { setBusy(""); }
  }

  async function reprocessFailedMedia() {
    setBusy("media-reprocess-preview"); setStatus("Preparing failed media reprocessing preview...");
    try {
      const preview = await api<{ ok: boolean; requested: number; preview?: Array<{ id: string; queue: string; type: string; status: string }> }>("/api/admin/media-processing/reprocess", { method: "POST", body: JSON.stringify({ dryRun: true, limit: 25 }) });
      if (!preview.requested) { setStatus("No failed, dead-letter, or cancelled media operations are eligible for reprocessing."); return; }
      const confirmed = await confirmCluster({ title: "Reprocess failed media?", message: `${preview.requested} media operation${preview.requested === 1 ? " is" : "s are"} eligible. Cluster will requeue the existing durable jobs instead of creating duplicate media records.`, confirmLabel: "Reprocess media" });
      if (!confirmed) { setStatus("Media reprocessing cancelled after preview."); return; }
      setBusy("media-reprocess");
      const result = await api<{ ok: boolean; requested: number; retried: number; outcomes?: Array<{ id: string; retried: boolean }> }>("/api/admin/media-processing/reprocess", { method: "POST", body: JSON.stringify({ dryRun: false, limit: 25 }) });
      const first = result.outcomes?.find((outcome) => outcome.retried)?.id; if (first) setLastOperationId(first);
      setStatus(`Requeued ${result.retried}/${result.requested} failed media operation${result.requested === 1 ? "" : "s"}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Failed media operations could not be reprocessed."); }
    finally { setBusy(""); }
  }

  async function runIntegrationDiagnostics() {
    setBusy("integration-diagnostics"); setStatus("Running live checks for configured integration providers...");
    try {
      const catalog = await api<{ providers?: Array<{ id: string; label: string; implementation: string; configured: boolean; healthCheck?: string }> }>("/api/admin/integrations/providers");
      const targets = (catalog.providers || []).filter((provider) => provider.implementation === "active" && provider.configured && provider.healthCheck === "live").slice(0, 20);
      const results = await Promise.all(targets.map(async (provider) => { try { const result = await api<{ health?: { state?: string } }>(`/api/admin/integrations/providers/${encodeURIComponent(provider.id)}/health`); return { provider, state: result.health?.state || "unknown" }; } catch { return { provider, state: "failed" }; } }));
      const unhealthy = results.filter((result) => result.state !== "healthy");
      setStatus(`${results.length} live integration check${results.length === 1 ? "" : "s"} completed · ${unhealthy.length} need review${unhealthy.length ? ` (${unhealthy.map((item) => item.provider.label).join(", ")})` : ""}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Integration diagnostics failed."); }
    finally { setBusy(""); }
  }

  async function runCollaborationDiagnostics() {
    setBusy("collaboration-diagnostics"); setStatus("Reading collaboration runtime diagnostics...");
    try {
      const result = await api<Record<string, unknown> & { ok?: boolean; rooms?: number; sessions?: number; presences?: number }>("/api/collaboration/diagnostics");
      const numeric = Object.entries(result).filter(([, value]) => typeof value === "number").slice(0, 4).map(([key, value]) => `${key.replace(/([A-Z])/g, " $1").toLowerCase()} ${value}`).join(" · ");
      setStatus(`Collaboration diagnostics healthy${numeric ? ` · ${numeric}` : ""}.`);
    } catch (error) { setStatus(error instanceof Error ? error.message : "Collaboration diagnostics failed."); }
    finally { setBusy(""); }
  }

  const actions = [
    { key: "search-rebuild", label: "Rebuild search index", detail: "Preview the current index posture, then queue a cancellable durable rebuild in Operations Center.", run: queueSearchRebuild, queued: true },
    { key: "storage-verify", label: "Verify storage", detail: "Verify server storage and report integrity findings without deleting files.", run: verifyStorageIntegrity },
    { key: "data-integrity", label: "Scan data integrity", detail: "Refresh registered data-integrity evidence, including orphan/missing managed-data findings.", run: refreshDataIntegrity },
    { key: "storage-lifecycle", label: "Run storage lifecycle", detail: "Run the bounded storage lifecycle authority and refresh its health evidence.", run: runStorageLifecycle },
    { key: "backup-create", label: "Create backup", detail: "Create a server backup now, the same way Server Configuration does.", run: createBackupNow },
    { key: "backup-verify", label: "Verify latest backup", detail: "Verify the newest server backup, cryptographically and structurally.", run: verifyLatestBackup },
    { key: "restore-drill", label: "Validate restore", detail: "Run an isolated restore drill against the newest backup without replacing live workspace data.", run: runLatestRestoreDrill },
    { key: "retry-failed", label: "Retry failed operations", detail: "Preview and reauthorize a bounded batch of failed/dead-letter durable jobs through the operation retry command.", run: retryFailedOperations, queued: true },
    { key: "media-reprocess", label: "Reprocess failed media", detail: "Preview and requeue failed/dead-letter/cancelled media jobs through the existing durable media worker authority.", run: reprocessFailedMedia, queued: true },
    { key: "integration-diagnostics", label: "Integration diagnostics", detail: "Run bounded live health checks for configured providers without exposing their secrets.", run: runIntegrationDiagnostics },
    { key: "collaboration-diagnostics", label: "Collaboration diagnostics", detail: "Inspect the live collaboration room/session/presence runtime without exposing message content.", run: runCollaborationDiagnostics },
    { key: "database-optimize", label: "Optimize database", detail: "Run Cluster's bounded PostgreSQL ANALYZE maintenance pass after explicit confirmation.", run: optimizeDatabase },
    { key: "diagnostics", label: "Generate diagnostic bundle", detail: "Download a sanitized support bundle with secrets, identities, addresses, and local paths redacted.", run: downloadDiagnosticsBundle },
  ];

  return (
    <section className="panel server-config-operations-v238 maintenance-tools" aria-label="Maintenance tools">
      <div className="server-config-group-head-v238"><div><h2>Maintenance tools</h2><p className="muted tight">Run on the server. Anything that changes data asks first, and queued work shows in Jobs.</p></div>{onOpenOperationsCenter ? <ClusterButton type="button" variant="secondary" onClick={onOpenOperationsCenter}>Open Jobs</ClusterButton> : null}</div>
      <div className="maintenance-actions">
        {actions.map((action) => <article key={action.key}><div><strong>{action.label}</strong><span>{action.detail}</span></div><ClusterButton type="button" variant="secondary" disabled={Boolean(busy)} onClick={() => void action.run()}>{busy.startsWith(action.key) ? "Working…" : action.queued ? "Preview & run" : "Run"}</ClusterButton></article>)}
      </div>
      {lastOperationId ? <div className="status-box"><strong>Durable operation</strong><span>{lastOperationId}</span>{onOpenOperationsCenter ? <ClusterButton type="button" size="compact" variant="quiet" onClick={onOpenOperationsCenter}>Track progress</ClusterButton> : null}</div> : null}
      <div className="status-box" role="status">{status}</div>
    </section>
  );
}
