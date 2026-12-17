import { useEffect, useRef, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { RequestErrorState } from "../../components/RequestState";
import { SettingsStateChip } from "../../components/SettingsStateChip";
import { SettingsLoadingState } from "../../components/LoadingState";
import { useUnsavedChangesGuard } from "../../components/useUnsavedChangesGuard";
import { promptCluster } from "../../components/cluster-dialog-service";
import { SECRET_INPUT_PROPS } from "../../components/secret-input";
import { ApiError, api, queryApi } from "../../core/api";
import { requestSecurityPin, requestSecurityPinSetup } from "../../core/security-pin";
import type { Settings } from "../application/application-models";
import "../application/admin-control-center.css";
import "../settings/settings-workspace.css";

/* Outbound email (SMTP). This is the one place it is set up: the fields are
   server configuration, saved through the same protected server-config write
   (security PIN, compare-and-swap on the values this page loaded). */

type MailKey = "mailEnabled" | "mailHost" | "mailPort" | "mailUsername" | "mailPassword" | "mailFromAddress" | "mailFromName";
type MailField = { key: MailKey; label: string; type: "boolean" | "text" | "number" | "password"; placeholder?: string; wide?: boolean };

export const MAIL_FIELDS: readonly MailField[] = [
  { key: "mailEnabled", label: "Send outbound email", type: "boolean" },
  { key: "mailHost", label: "SMTP host", type: "text", placeholder: "smtp.gmail.com" },
  { key: "mailPort", label: "Port", type: "number", placeholder: "587" },
  { key: "mailUsername", label: "Username (full mailbox address)", type: "text", placeholder: "no-reply@example.com", wide: true },
  { key: "mailPassword", label: "Password or app password", type: "password", placeholder: "Google requires an app password", wide: true },
  { key: "mailFromAddress", label: "Send as (defaults to the username)", type: "text", placeholder: "no-reply@example.com", wide: true },
  { key: "mailFromName", label: "Sender name", type: "text", placeholder: "Cluster" },
];

type MailStatusRead = {
  ok: true;
  mail: { configured: boolean; reason?: string; host?: string; port?: number; secure?: boolean; username?: string; fromAddress?: string; fromName?: string };
  guidance: string;
};

type MailValues = Partial<Pick<Settings, MailKey>>;

function pickMail(source: Partial<Settings>): MailValues {
  return Object.fromEntries(MAIL_FIELDS.map((field) => [field.key, source[field.key]])) as MailValues;
}

export function IntegrationEmailPanel({ currentUser }: { currentUser: { pinConfigured?: boolean | null } }) {
  const [loaded, setLoaded] = useState<MailValues | null>(null);
  const [draft, setDraft] = useState<MailValues>({});
  const [loadError, setLoadError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [status, setStatus] = useState("");
  const [mailStatus, setMailStatus] = useState<MailStatusRead | null>(null);
  const [mailTestTo, setMailTestTo] = useState("");
  const [mailBusy, setMailBusy] = useState<"verify" | "test" | null>(null);
  const [mailOutcome, setMailOutcome] = useState<{ ok: boolean; message: string; retryable?: boolean } | null>(null);
  // Raw values as the server returned them, for the compare-and-swap.
  const rawRef = useRef<Record<string, unknown>>({});

  const changedKeys = loaded ? MAIL_FIELDS.map((field) => field.key).filter((key) => JSON.stringify(draft[key]) !== JSON.stringify(loaded[key])) : [];
  useUnsavedChangesGuard({ dirty: changedKeys.length > 0, title: "Discard unsaved email settings?", message: "You have unsaved email settings. Leave and discard them?" });

  async function loadConfig() {
    try {
      const config = await api<Settings>("/api/server-config");
      rawRef.current = config as Record<string, unknown>;
      const values = pickMail(config);
      setLoaded(values);
      setDraft(values);
      setLoadError(null);
    } catch (error) { setLoadError(error); }
  }
  async function refreshMailStatus(force = true) {
    setMailStatus(await queryApi<MailStatusRead>("/api/admin/mail/status", { force, staleMs: 5_000, maxAgeMs: 2 * 60_000, tags: ["mail", "integrations"] }).catch(() => null));
  }
  useEffect(() => { void loadConfig(); void refreshMailStatus(false); }, []);

  function patch(key: MailKey, value: unknown) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function save(confirmation?: string, pinOverride?: string): Promise<void> {
    if (saving && !pinOverride) return;
    if (!changedKeys.length) { setStatus("No email changes to save."); return; }
    const pin = pinOverride || (currentUser.pinConfigured
      ? await requestSecurityPin({ title: "Apply email settings", description: "Enter your security PIN to apply these changes.", purpose: "apply_server_configuration", confirmLabel: "Apply settings" })
      : await requestSecurityPinSetup({ title: "Create security PIN", description: "Create a PIN before applying email settings.", purpose: "setup_for_apply_server_configuration" }));
    if (!pin) return;
    const changes = Object.fromEntries(changedKeys.map((key) => [key, draft[key]]));
    const expectedSettings = Object.fromEntries(changedKeys.map((key) => [key,
      Object.prototype.hasOwnProperty.call(rawRef.current, key) ? { exists: true, value: rawRef.current[key] } : { exists: false },
    ]));
    setSaving(true);
    setSaveError(null);
    setStatus("Saving email settings…");
    try {
      await api("/api/server-config", {
        method: "PUT",
        headers: confirmation ? { "X-Cluster-Confirmation": confirmation } : undefined,
        body: JSON.stringify({ ...changes, expectedSettings, securityPin: pin }),
      });
      await loadConfig();
      await refreshMailStatus();
      setMailOutcome(null);
      setStatus("Email settings saved. Verify them below.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 412) {
        const expected = String((error.payload as { confirmation?: string } | undefined)?.confirmation || "APPLY INSECURE CONFIG");
        const typed = await promptCluster({ title: "Confirm security-sensitive change", message: "This change weakens a security control.", label: "Required confirmation", expectedValue: expected, confirmLabel: "Apply change", tone: "danger" }) || "";
        if (typed === expected) return save(expected, pin);
        setStatus("Change cancelled.");
        return;
      }
      setStatus(error instanceof ApiError && error.status === 409 ? "Email settings changed somewhere else since this page loaded. Reload them, then make your change again." : "");
      setSaveError(error);
    } finally {
      setSaving(false);
    }
  }

  /**
   * Mail failures are reported in the mail server's own words. An app password
   * that does not work has to say so here, at setup time, rather than silently
   * swallowing verification links later.
   */
  async function runMailAction(action: "verify" | "test") {
    setMailBusy(action);
    setMailOutcome(null);
    try {
      if (action === "verify") {
        const result = await api<{ ok: true; host: string; port: number; secure: boolean; fromAddress: string }>("/api/admin/mail/verify", { method: "POST" });
        setMailOutcome({ ok: true, message: `Authenticated with ${result.host}:${result.port} over ${result.secure ? "TLS" : "STARTTLS"}, sending as ${result.fromAddress}.` });
      } else {
        const to = mailTestTo.trim();
        const result = await api<{ ok: true; to: string }>("/api/admin/mail/test", { method: "POST", body: JSON.stringify(to ? { to } : {}) });
        setMailOutcome({ ok: true, message: `Test message accepted for ${result.to}. Check that it arrives — a mail server accepting a message is not the same as it being delivered.` });
      }
      await refreshMailStatus();
    } catch (error) {
      // The route answers 422 for a fault the administrator must fix and 502
      // for an upstream blip, which is what ApiError.retryable reflects.
      const detail = error instanceof ApiError
        ? { message: error.userMessage || error.message, retryable: error.retryable }
        : { message: error instanceof Error ? error.message : "Mail could not be sent.", retryable: undefined };
      setMailOutcome({ ok: false, ...detail });
    } finally {
      setMailBusy(null);
    }
  }

  if (loadError) return <RequestErrorState error={loadError} title="Email settings unavailable" retryLabel="Retry" onRetry={() => void loadConfig()} />;
  if (!loaded) return <SettingsLoadingState label="Loading email settings" />;

  function renderField(field: MailField) {
    const value = draft[field.key];
    const changed = JSON.stringify(value) !== JSON.stringify(loaded?.[field.key]);
    const inputId = `integration-mail-${field.key}`;
    const className = "server-config-field-v238 server-config-compact-field-v11" + (field.wide ? " span-2" : "") + (changed ? " is-dirty" : "");
    const header = <span className="server-config-field-header-v11">
      <label htmlFor={inputId}><strong>{field.label}</strong></label>
      <span className="server-config-field-actions-v11">{changed ? <SettingsStateChip tone="warning" icon="note">Unsaved</SettingsStateChip> : null}</span>
    </span>;
    if (field.type === "boolean") {
      return <div className={className + " server-config-toggle-v238"} key={field.key}>{header}<ClusterInput id={inputId} type="checkbox" checked={Boolean(value)} onChange={(event) => patch(field.key, event.target.checked)} /></div>;
    }
    return <div className={className} key={field.key}>{header}<ClusterInput id={inputId} {...(field.type === "password" ? SECRET_INPUT_PROPS : { type: field.type })}
      value={value === undefined || value === null ? "" : String(value)} placeholder={field.placeholder}
      min={field.type === "number" ? 1 : undefined} max={field.type === "number" ? 65535 : undefined} step={field.type === "number" ? 1 : undefined}
      onChange={(event) => patch(field.key, field.type === "number" ? (event.target.value === "" ? undefined : Number(event.target.value)) : event.target.value)} /></div>;
  }

  return (
    <div className="server-config-groups-v238 integration-mail-v512">
      <section className="panel server-config-group-v238">
        <div className="server-config-group-head-v238">
          <h2>Email (SMTP)</h2>
          <span>{mailStatus?.mail.configured ? "configured" : "not configured"}</span>
        </div>
        <div className="server-config-fields-v238">{MAIL_FIELDS.map(renderField)}</div>
        <div className="button-row">
          <ClusterButton type="button" variant="primary" busy={saving} busyLabel="Saving…" disabled={saving || !changedKeys.length} onClick={() => void save()}>Save</ClusterButton>
          {changedKeys.length ? <ClusterButton type="button" variant="quiet" disabled={saving} onClick={() => setDraft(loaded)}>Discard</ClusterButton> : null}
          {status ? <span className="muted" role="status">{status}</span> : null}
        </div>
        {saveError ? <RequestErrorState error={saveError} title="Email settings were not saved" retryLabel="Reload" onRetry={() => { setSaveError(null); setStatus(""); void loadConfig(); }} /> : null}
      </section>
      <section className="panel server-config-operations-v238">
        <div className="server-config-group-head-v238">
          <div><h2>Check delivery</h2><p className="muted tight">Sends verification links, password resets and digests. Save, then verify.</p></div>
        </div>
        {mailStatus?.mail.configured
          ? <div className="hint-box"><strong>{mailStatus.mail.host}:{mailStatus.mail.port} · {mailStatus.mail.secure ? "TLS" : "STARTTLS"}</strong><span>Sending as {mailStatus.mail.fromName} &lt;{mailStatus.mail.fromAddress}&gt;, authenticating as {mailStatus.mail.username}.</span></div>
          : <ClusterEmptyState compact kind="first-use" title="Outbound mail is not configured" description={mailStatus?.mail.reason || "Fill in the fields above and save."} />}
        <div className="hint-box"><strong>Google Workspace</strong><span>{mailStatus?.guidance || "Use smtp.gmail.com on port 587, the full mailbox address as the username, and an app password from an account with 2-step verification turned on. The account password will not authenticate."}</span></div>
        <div className="server-config-form-grid-v238">
          <label className="field span-2"><span>Send the test to (defaults to your own address)</span><ClusterInput type="email" autoComplete="off" value={mailTestTo} onChange={(event) => setMailTestTo(event.target.value.slice(0, 320))} placeholder="you@example.com" /></label>
        </div>
        <div className="button-row">
          <ClusterButton type="button" variant="secondary" disabled={mailBusy !== null || !mailStatus?.mail.configured} busy={mailBusy === "verify"} busyLabel="Connecting" onClick={() => void runMailAction("verify")}>Verify credentials</ClusterButton>
          <ClusterButton type="button" variant="primary" disabled={mailBusy !== null || !mailStatus?.mail.configured} busy={mailBusy === "test"} busyLabel="Sending" onClick={() => void runMailAction("test")}>Send test email</ClusterButton>
          <span className="muted">Signs in without sending mail.</span>
        </div>
        {mailOutcome && (mailOutcome.ok
          ? <div className="hint-box" role="status"><strong>Mail is working</strong><span>{mailOutcome.message}</span></div>
          : <div className="error-box" role="alert">{mailOutcome.message}{mailOutcome.retryable === false ? " This will not succeed on a retry — correct the settings above." : ""}</div>)}
      </section>
    </div>
  );
}
