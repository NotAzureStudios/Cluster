import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterCopyButton } from "../../components/ClusterCopyButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { promptCluster } from "../../components/cluster-dialog-service";
import { api, queryApi } from "../../core/api";
import { compactDateTime } from "../../core/date-time";
import "./admin-ops.css";
import "../settings/settings-pages.css";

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
  const [adding, setAdding] = useState(false);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  useEffect(() => { void queryApi<Array<{ id: string; name: string }>>("/api/projects", { staleMs: 30_000, tags: ["projects"] }).then((list) => setProjects(Array.isArray(list) ? list : [])).catch(() => undefined); }, []);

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
      setWebhookName(""); setWebhookUrl(""); setWebhookProjectId(""); setAdding(false);
      setStatus("");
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

  const names = new Map(projects.map((project) => [project.id, project.name]));
  const failed = webhookDeliveries.filter((delivery) => ["RETRYING", "DEAD_LETTER", "CANCELLED"].includes(delivery.status)).length;
  return <div className="in-body">
    {webhookSecret ? <div className="in-secret" role="status"><span>Signing secret for <b>{webhookSecret.name}</b>. It's shown once.</span><code>{webhookSecret.value}</code><ClusterCopyButton text={webhookSecret.value} size="compact" copiedLabel="Signing secret copied">Copy</ClusterCopyButton></div> : null}
    {webhookEndpoints.length ? <ul className="ao-rows">{webhookEndpoints.map((endpoint) => <li key={endpoint.id}><div className="ao-row ao-row--plain">
      <span className="ao-row__main"><b>{endpoint.name}{endpoint.enabled ? "" : " · off"}</b><small>{endpoint.urlDisplay} · {endpoint.eventTypes.join(", ")} · {endpoint.projectId ? names.get(endpoint.projectId) || "one project" : "all projects"}{endpoint.consecutiveFailures ? ` · failed ${endpoint.consecutiveFailures} in a row` : endpoint.lastSuccessAt ? ` · last sent ${compactDateTime(endpoint.lastSuccessAt)}` : ""}</small></span>
      <span className="ao-row__end"><ClusterButton type="button" size="compact" variant="secondary" onClick={() => void testWebhookEndpoint(endpoint)}>Test</ClusterButton><ClusterActionMenu label={`${endpoint.name} actions`} iconOnly items={[{ id: "rotate", label: "New signing secret", icon: "refresh", onSelect: () => void rotateWebhookSecret(endpoint) }, { id: "delete", label: "Delete", icon: "trash", danger: true, onSelect: () => void deleteWebhookEndpoint(endpoint) }]} /></span>
    </div></li>)}</ul> : null}
    {adding ? <><div className="in-fields">
      <label><span>Name</span><ClusterInput value={webhookName} onChange={(event) => setWebhookName(event.target.value.slice(0, 120))} placeholder="Build alerts" /></label>
      <label className="is-wide"><span>Address</span><ClusterInput value={webhookUrl} onChange={(event) => setWebhookUrl(event.target.value)} placeholder="https://example.com/cluster" /></label>
      <label><span>Project</span><ClusterNativeSelect value={webhookProjectId} onChange={(event) => setWebhookProjectId(event.target.value)}><option value="">All projects</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</ClusterNativeSelect></label>
      <label><span>Events</span><ClusterInput value={webhookEventTypes} onChange={(event) => setWebhookEventTypes(event.target.value)} placeholder="activity.recorded, project.*" /></label>
    </div>
    <div className="sp-bar">
      <label className="in-check"><ClusterInput type="checkbox" checked={webhookAllowPrivate} onChange={(event) => { setWebhookAllowPrivate(event.target.checked); if (!event.target.checked) setWebhookAllowHttpPrivate(false); }} /> It's on my own network</label>
      {webhookAllowPrivate ? <label className="in-check"><ClusterInput type="checkbox" checked={webhookAllowHttpPrivate} onChange={(event) => setWebhookAllowHttpPrivate(event.target.checked)} /> Without HTTPS</label> : null}
      <span className="sp-bar"><ClusterButton type="button" variant="quiet" onClick={() => setAdding(false)}>Cancel</ClusterButton><ClusterButton type="button" variant="primary" disabled={!webhookName.trim() || !webhookUrl.trim()} onClick={() => void createWebhookEndpoint()}>Add webhook</ClusterButton></span>
    </div></> : <div><ClusterButton type="button" size="compact" variant={webhookEndpoints.length ? "secondary" : "primary"} onClick={() => setAdding(true)}><ClusterIcon name="plus" />New webhook</ClusterButton></div>}
    {status ? <p className="sp-note" role="status">{status}</p> : null}
    {webhookDeliveries.length ? <details className="in-more"><summary>Recent deliveries{failed ? ` · ${failed} failed` : ""}</summary><ul className="ao-rows">{webhookDeliveries.slice(0, 40).map((delivery) => <li key={delivery.id}><div className="ao-row ao-row--plain">
      <span className="ao-row__main"><b>{delivery.eventType}</b><small>{delivery.lastError || (delivery.deliveredAt ? `Delivered ${compactDateTime(delivery.deliveredAt)}` : `Waiting since ${compactDateTime(delivery.createdAt)}`)}{delivery.lastStatusCode ? ` · HTTP ${delivery.lastStatusCode}` : ""}</small></span>
      <span className="ao-row__end">{["RETRYING", "DEAD_LETTER", "CANCELLED"].includes(delivery.status) ? <ClusterButton type="button" size="compact" variant="secondary" onClick={() => void retryWebhookDelivery(delivery)}>Retry</ClusterButton> : <small>{delivery.status.toLowerCase().replace(/_/g, " ")}</small>}</span>
    </div></li>)}</ul></details> : null}
    <p className="sp-note">Reading Cluster from your own code: <code>/api/public/v1</code>, with a token from <a href="#serverConfig/security">Security</a>. Each webhook is signed: HMAC-SHA256 over <code>timestamp.event-id.body</code>.</p>
  </div>;
}
