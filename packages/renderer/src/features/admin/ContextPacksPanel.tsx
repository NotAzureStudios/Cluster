import { useCallback, useEffect, useRef, useState, type ChangeEvent } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { useClusterActionFlight } from "../../components/useClusterActionFlight";
import { api, apiErrorPresentation, ApiError } from "../../core/api";
import { requestReauthentication } from "../../core/reauthentication";
import { compactDateTime } from "../../core/date-time";

type ContextPack = {
  id: string;
  name: string;
  description?: string | null;
  createdAt: string;
  createdBy?: { displayName?: string | null; username?: string } | null;
  summary: { includesSecrets: boolean; keys: string[] };
  payload?: unknown;
};

function download(name: string, value: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${name.replace(/[^\w.-]+/g, "-") || "setup"}.clusterpack`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads need step-up verification too; GETs aren't retried by the API layer. */
async function verifiedGet<T>(path: string): Promise<T> {
  try { return await api<T>(path); } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "AUTH_REAUTH_REQUIRED") throw error;
    const detail = (error.payload || {}) as Record<string, unknown>;
    const ok = await requestReauthentication({ title: "Confirm your identity", purpose: detail.reauthenticationPurpose as any, passkeyAvailable: detail.passkeyAvailable === true, passkeyRequired: detail.passkeyRequired === true });
    if (!ok) throw error;
    return api<T>(path);
  }
}

/** Saved snapshots of the studio's integration and appearance setup, to restore or move to another server. */
export function ContextPacksPanel() {
  const [packs, setPacks] = useState<ContextPack[] | null>(null);
  const [error, setError] = useState("");
  const { pending, begin, finish } = useClusterActionFlight();
  const fileInput = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setPacks(await api<ContextPack[]>("/api/context-packs")); setError(""); }
    catch (cause) { setError(apiErrorPresentation(cause).message); setPacks([]); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(id: string, action: () => Promise<unknown>) {
    if (!begin(id)) return;
    try { await action(); setError(""); await load(); }
    catch (cause) { const message = apiErrorPresentation(cause).message; if (message) setError(message); }
    finally { finish(id); }
  }

  async function save(withSecrets: boolean) {
    const name = await promptCluster({ title: withSecrets ? "Save with secrets" : "Save current setup", message: "Name this snapshot.", label: "Name", initialValue: `Setup ${new Date().toLocaleDateString()}`, confirmLabel: "Save" });
    if (!name?.trim()) return;
    let reason = "";
    if (withSecrets) {
      reason = (await promptCluster({ title: "Why include secrets?", message: "Bot tokens and webhooks are included. This is logged.", label: "Reason (12+ characters)", confirmLabel: "Continue" }))?.trim() || "";
      if (reason.length < 12) return;
    }
    await run("save", () => api(withSecrets ? "/api/context-packs/from-settings-with-secrets" : "/api/context-packs/from-settings", { method: "POST", body: JSON.stringify({ name: name.trim(), ...(withSecrets ? { reason } : {}) }) }));
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await run("import", async () => {
      let pack: unknown;
      try { pack = JSON.parse(await file.text()); } catch { throw new Error("That file isn't a setup snapshot."); }
      await api("/api/context-packs/import", { method: "POST", body: JSON.stringify({ name: file.name.replace(/\.(clusterpack|json)$/i, ""), pack }) });
    });
  }

  async function apply(pack: ContextPack) {
    if (!await confirmCluster({ title: `Apply ${pack.name}?`, message: `Replaces ${pack.summary.keys.length} settings on this server.`, confirmLabel: "Apply", tone: "danger" })) return;
    await run(pack.id, () => api(`/api/context-packs/${pack.id}/apply`, { method: "POST", body: "{}" }));
  }

  async function exportPack(pack: ContextPack, withSecrets: boolean) {
    if (withSecrets) {
      const reason = (await promptCluster({ title: "Download with secrets", message: "The file will hold bot tokens and webhooks. This is logged.", label: "Reason (12+ characters)", confirmLabel: "Download" }))?.trim() || "";
      if (reason.length < 12) return;
      await run(pack.id, async () => { const full = await api<ContextPack>(`/api/context-packs/${pack.id}/secret-export`, { method: "POST", body: JSON.stringify({ reason }) }); download(pack.name, full.payload); });
      return;
    }
    await run(pack.id, async () => { const full = await verifiedGet<ContextPack>(`/api/context-packs/${pack.id}/export`); download(pack.name, full.payload); });
  }

  async function remove(pack: ContextPack) {
    if (!await confirmCluster({ title: `Delete ${pack.name}?`, message: "The snapshot is removed. Current settings don't change.", confirmLabel: "Delete", tone: "danger" })) return;
    await run(pack.id, () => api(`/api/context-packs/${pack.id}`, { method: "DELETE" }));
  }

  return <section className="panel server-config-operations-v238">
    <div className="server-config-group-head-v238">
      <h2>Setup snapshots</h2>
      <span>{packs?.length ?? ""}</span>
    </div>
    <div className="button-row compact">
      <ClusterButton type="button" variant="primary" size="compact" disabled={pending !== null} onClick={() => void save(false)}>Save current setup</ClusterButton>
      <ClusterButton type="button" variant="secondary" size="compact" disabled={pending !== null} onClick={() => void save(true)}>Save with secrets</ClusterButton>
      <ClusterButton type="button" variant="secondary" size="compact" disabled={pending !== null} aria-busy={pending === "import"} onClick={() => fileInput.current?.click()}>Import</ClusterButton>
      <input ref={fileInput} type="file" accept=".clusterpack,.json,application/json" hidden onChange={(event) => void importFile(event)} />
    </div>
    {error ? <p role="alert" className="muted">{error}</p> : null}
    <div className="server-backup-list-v238">
      {packs === null ? null : packs.length ? packs.map((pack) => <article key={pack.id}>
        <div>
          <strong>{pack.name}</strong>
          <span>{pack.summary.keys.length} settings{pack.summary.includesSecrets ? " · includes secrets" : ""}</span>
          <em>{compactDateTime(pack.createdAt)}{pack.createdBy ? ` · ${pack.createdBy.displayName || pack.createdBy.username}` : ""}</em>
        </div>
        <div className="button-row compact">
          <ClusterButton type="button" size="compact" disabled={pending !== null} aria-busy={pending === pack.id} onClick={() => void apply(pack)}>Apply</ClusterButton>
          <ClusterButton type="button" size="compact" disabled={pending !== null} onClick={() => void exportPack(pack, false)}>Download</ClusterButton>
          {pack.summary.includesSecrets ? <ClusterButton type="button" size="compact" disabled={pending !== null} onClick={() => void exportPack(pack, true)}>With secrets</ClusterButton> : null}
          <ClusterButton type="button" variant="danger" size="compact" disabled={pending !== null} onClick={() => void remove(pack)}>Delete</ClusterButton>
        </div>
      </article>) : <ClusterEmptyState compact kind="empty" title="No snapshots" description="Save the Discord and appearance setup to restore it or copy it to another server." />}
    </div>
  </section>;
}
