import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterCopyButton } from "../../components/ClusterCopyButton";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { promptCluster } from "../../components/cluster-dialog-service";
import { api, queryApi } from "../../core/api";
import { compactDateTime } from "../../core/date-time";
import "../application/admin-control-center.css";
import "../settings/settings-workspace.css";

/* Outbound webhooks, their delivery log, and the public API that machine
   clients call. The one place these are set up. API tokens themselves are
   security credentials and stay with the other credentials under Security. */

type WebhookEndpointRecord = { id: string; name: string; urlDisplay: string; eventTypes: string[]; projectId?: string | null; enabled: boolean; allowPrivateNetwork: boolean; allowHttpPrivateNetwork: boolean; timeoutMs: number; lastSuccessAt?: string | null; lastFailureAt?: string | null; consecutiveFailures: number; createdAt: string; updatedAt: string };
type WebhookDeliveryRecord = { id: string; endpointId: string; eventId: string; eventType: string; payloadHash: string; status: string; attempts: number; lastStatusCode?: number | null; lastError?: string | null; latencyMs?: number | null; deliveredAt?: string | null; createdAt: string; updatedAt: string };

export function IntegrationWebhooksPanel() {
  const [webhookEndpoints, setWebhookEndpoints] = useState<WebhookEndpointRecord[]>([]);
  const [webhookDeliveries, setWebhookDeliveries] = useState<WebhookDeliveryRecord[]>([]);
  const [webhookName, setWebhookName] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEventTypes, setWebhookEventTypes] = useState("activity.recorded");
  const [webhookProjectId, setWebhookProjectId] = useState("");
  const [webhookAllowPrivate, setWebhookAllowPrivate] = useState(false);
  const [webhookAllowHttpPrivate, setWebhookAllowHttpPrivate] = useState(false);
  const [webhookSecret, setWebhookSecret] = useState<{ name: string; value: string } | null>(null);
  const [status, setStatus] = useState("");

  async function refreshWebhooks(force = true) {
    const result = await queryApi<{ ok: boolean; endpoints: WebhookEndpointRecord[]; deliveries: WebhookDeliveryRecord[] }>("/api/admin/integrations/webhooks", { force, staleMs: 5_000, maxAgeMs: 2 * 60_000, tags: ["webhooks", "integrations"] }).catch(() => ({ ok: false, endpoints: [], deliveries: [] }));
    setWebhookEndpoints(result.endpoints || []);
    setWebhookDeliveries(result.deliveries || []);
  }
  useEffect(() => { void refreshWebhooks(false); }, []);

  async function confirmedRequest<T>(expected: string, path: string, options: RequestInit) {
    const typed = await promptCluster({ title: "Confirm sensitive action", message: "This action requires an exact confirmation phrase.", label: "Required confirmation", expectedValue: expected, confirmLabel: "Continue", tone: "danger" }) || "";
    if (typed !== expected) {
      setStatus("Sensitive action cancelled.");
      return null;
    }
    return api<T>(path, { ...options, headers: { ...(options.headers || {}), "X-Cluster-Confirmation": expected } });
  }
  async function createWebhookEndpoint() {
    if (!webhookName.trim() || !webhookUrl.trim()) { setStatus("Name the webhook and enter its destination URL."); return; }
    const eventTypes = [...new Set(webhookEventTypes.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean))];
    try {
      const result = await api<{ ok: boolean; endpoint: WebhookEndpointRecord; signingSecret: string }>("/api/admin/integrations/webhooks", { method: "POST", body: JSON.stringify({ name: webhookName.trim(), url: webhookUrl.trim(), eventTypes, projectId: webhookProjectId.trim() || null, allowPrivateNetwork: webhookAllowPrivate, allowHttpPrivateNetwork: webhookAllowPrivate && webhookAllowHttpPrivate }) });
      setWebhookSecret({ name: result.endpoint.name, value: result.signingSecret });
      setWebhookEndpoints((current) => [result.endpoint, ...current.filter((item) => item.id !== result.endpoint.id)]);
      setWebhookName(""); setWebhookUrl(""); setWebhookProjectId("");
      setStatus("Webhook created. Copy its signing secret now; receivers use it to verify X-Cluster-Signature.");
    } catch (error) { setStatus(error instanceof Error ? error.message : "Webhook could not be created."); }
  }
  async function testWebhookEndpoint(endpoint: WebhookEndpointRecord) {
    await api(`/api/admin/integrations/webhooks/${encodeURIComponent(endpoint.id)}/test`, { method: "POST" });
    setStatus(`Queued a signed test delivery for ${endpoint.name}.`); await refreshWebhooks();
  }
  async function rotateWebhookSecret(endpoint: WebhookEndpointRecord) {
    const result = await confirmedRequest<{ ok: boolean; signingSecret: string }>("ROTATE WEBHOOK SECRET", `/api/admin/integrations/webhooks/${encodeURIComponent(endpoint.id)}/rotate-secret`, { method: "POST" });
    if (!result) return; setWebhookSecret({ name: endpoint.name, value: result.signingSecret }); setStatus("Webhook signing secret rotated. Copy the replacement now.");
  }
  async function deleteWebhookEndpoint(endpoint: WebhookEndpointRecord) {
    const result = await confirmedRequest<{ ok: boolean }>("DELETE WEBHOOK", `/api/admin/integrations/webhooks/${encodeURIComponent(endpoint.id)}`, { method: "DELETE" });
    if (!result) return; setWebhookSecret(null); setWebhookEndpoints((current) => current.filter((item) => item.id !== endpoint.id)); setWebhookDeliveries((current) => current.filter((item) => item.endpointId !== endpoint.id)); setStatus("Webhook endpoint deleted and its signing credential revoked.");
  }
  async function retryWebhookDelivery(delivery: WebhookDeliveryRecord) {
    await api(`/api/admin/integrations/webhooks/deliveries/${encodeURIComponent(delivery.id)}/retry`, { method: "POST" });
    setStatus("Webhook delivery requeued."); await refreshWebhooks();
  }

  return (
    <div className="server-config-groups-v238 server-config-integrations-v241">
      <section className="panel server-config-operations-v238 integration-webhooks-v495">
        <div className="server-config-group-head-v238"><div><h2>Outbound webhooks</h2></div><span>{webhookEndpoints.filter((endpoint) => endpoint.enabled).length} active</span></div>
        <div className="server-config-form-grid-v238">
          <label className="field"><span>Name</span><ClusterInput value={webhookName} onChange={(event) => setWebhookName(event.target.value.slice(0, 120))} placeholder="Production automation" /></label>
          <label className="field span-2"><span>Destination URL</span><ClusterInput value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder="https://automation.example.com/cluster" /></label>
          <label className="field span-2"><span>Events</span><ClusterInput value={webhookEventTypes} onChange={(event) => setWebhookEventTypes(event.target.value)} placeholder="activity.recorded, project.*" /></label>
          <label className="field"><span>Project ID (optional)</span><ClusterInput value={webhookProjectId} onChange={(event) => setWebhookProjectId(event.target.value)} placeholder="All projects" /></label>
          <label className="field"><span>Private network</span><ClusterInput type="checkbox" checked={webhookAllowPrivate} onChange={(event) => { setWebhookAllowPrivate(event.target.checked); if (!event.target.checked) setWebhookAllowHttpPrivate(false); }} /></label>
          <label className="field"><span>Allow HTTP on private network</span><ClusterInput type="checkbox" checked={webhookAllowHttpPrivate} disabled={!webhookAllowPrivate} onChange={(event) => setWebhookAllowHttpPrivate(event.target.checked)} /></label>
        </div>
        <div className="button-row"><ClusterButton type="button" variant="primary" onClick={() => void createWebhookEndpoint()}>Create webhook</ClusterButton><span className="muted">Signature: HMAC-SHA256 over timestamp.event-id.raw-body</span>{status ? <span className="muted" role="status">{status}</span> : null}</div>
        {webhookSecret && <div className="hint-box security-copy-once-v495"><strong>Copy once · {webhookSecret.name}</strong><code>{webhookSecret.value}</code><span>Store this secret in the receiving service. Cluster will not reveal it again.</span><ClusterCopyButton text={webhookSecret.value} size="compact" copiedLabel="Signing secret copied">Copy</ClusterCopyButton></div>}
        <div className="server-session-list-v238">{webhookEndpoints.length ? webhookEndpoints.map((endpoint) => <article key={endpoint.id}><div><strong>{endpoint.name}{endpoint.enabled ? "" : " · disabled"}</strong><span>{endpoint.urlDisplay}</span><em>{endpoint.eventTypes.join(", ")} · {endpoint.projectId ? `project ${endpoint.projectId}` : "all projects"} · {endpoint.lastSuccessAt ? `last success ${compactDateTime(endpoint.lastSuccessAt)}` : "no successful delivery yet"}{endpoint.consecutiveFailures ? ` · ${endpoint.consecutiveFailures} consecutive failure${endpoint.consecutiveFailures === 1 ? "" : "s"}` : ""}</em></div><div className="button-row compact"><ClusterButton type="button" size="compact" onClick={() => void testWebhookEndpoint(endpoint)}>Test</ClusterButton><ClusterButton type="button" size="compact" onClick={() => void rotateWebhookSecret(endpoint)}>Rotate secret</ClusterButton><ClusterButton type="button" variant="danger" size="compact" onClick={() => void deleteWebhookEndpoint(endpoint)}>Delete</ClusterButton></div></article>) : <ClusterEmptyState compact kind="first-use" title="No outbound webhooks" description="Add a webhook when an external service needs Cluster event delivery." />}</div>
      </section>
      <section className="panel server-config-operations-v238 webhook-deliveries-v495">
        <div className="server-config-group-head-v238"><div><h2>Recent webhook deliveries</h2></div><span>{webhookDeliveries.length}</span></div>
        <div className="server-session-list-v238">{webhookDeliveries.length ? webhookDeliveries.slice(0, 40).map((delivery) => <article key={delivery.id}><div><strong>{delivery.eventType} · {delivery.status.toLowerCase().replace(/_/g, " ")}</strong><span>Event {delivery.eventId} · attempt {delivery.attempts}{delivery.lastStatusCode ? ` · HTTP ${delivery.lastStatusCode}` : ""}{delivery.latencyMs !== null && delivery.latencyMs !== undefined ? ` · ${delivery.latencyMs} ms` : ""}</span><em>{delivery.lastError || (delivery.deliveredAt ? `Delivered ${compactDateTime(delivery.deliveredAt)}` : `Queued ${compactDateTime(delivery.createdAt)}`)}</em></div>{["RETRYING", "DEAD_LETTER", "CANCELLED"].includes(delivery.status) && <ClusterButton type="button" size="compact" onClick={() => void retryWebhookDelivery(delivery)}>Retry</ClusterButton>}</article>) : <ClusterEmptyState compact kind="empty" title="No webhook deliveries" description="Delivery attempts will appear after a configured webhook receives an event." />}</div>
      </section>
      <section className="panel server-config-operations-v238 public-api-v495">
        <div className="server-config-group-head-v238"><div><h2>Public API</h2><p className="muted tight">Machine clients authenticate with copy-once <code>clu_…</code> bearer credentials. Scopes are enforced per endpoint; browser sessions are never synthesized for API tokens.</p></div><span>v1</span></div>
        <div className="hint-box"><strong>Base path</strong><code>/api/public/v1</code><span>Current scopes include projects.read, files.read, builds.read/builds.write, qa.read, tickets.read, and calendar.read. Create and rotate API tokens in Server settings → Security → Scoped credentials.</span></div>
      </section>
    </div>
  );
}
