import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { requestSecurityPin, requestSecurityPinSetup } from "../../core/security-pin";
import { compactDateTime } from "../../core/date-time";
import { downloadTextFile } from "../../core/storage";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { ClusterIcon } from "../../components/ClusterIcon";
import { SettingsStateChip } from "../../components/SettingsStateChip";
import { formatBytes } from "../../components/SpaceMeter";
import { SECRET_INPUT_PROPS } from "../../components/secret-input";
import "./storage-locations.css";

type Safety = {
  copy: { path: string | null; username: string; hasPassword: boolean; network: boolean; running: boolean; lastAt: string | null; backups: number; error: string | null; freeBytes: number | null; recoveryKeySaved: boolean };
  alerts: { configured: boolean };
  watch: { host: string | null; lastAt: string | null; error: string | null };
};

type Place = "copy" | "alerts" | "watch";

const BASE = "/api/admin/server-safety";

/** What keeps the studio's work when this PC doesn't: a copy somewhere else,
 *  the key that opens it, and a message when Cluster goes down. */
export function ServerSafetyPanel({ owner, pinConfigured }: { owner: boolean; pinConfigured: boolean }) {
  const [safety, setSafety] = useState<Safety | null>(null);
  const [editing, setEditing] = useState<Place | null>(null);
  const [folder, setFolder] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [webhook, setWebhook] = useState("");
  const [watchUrl, setWatchUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState<{ on: Place; text: string } | null>(null);
  const [sent, setSent] = useState(false);

  useEffect(() => { void api<Safety>(BASE).then(setSafety).catch((cause) => setError({ on: "copy", text: cause instanceof Error ? cause.message : "Unavailable." })); }, []);
  useEffect(() => {
    if (!safety?.copy.running) return;
    const timer = window.setInterval(() => void api<Safety>(BASE).then(setSafety).catch(() => undefined), 2_000);
    return () => window.clearInterval(timer);
  }, [safety?.copy.running]);

  async function act(on: Place, name: string, work: () => Promise<Safety | void>) {
    setBusy(name); setError(null); setSent(false);
    try {
      const next = await work();
      if (next) { setSafety(next); setEditing(null); setPassword(""); setWebhook(""); }
      return true;
    } catch (cause) { setError({ on, text: cause instanceof Error ? cause.message : "That didn't work." }); return false; }
    finally { setBusy(""); }
  }
  const send = (method: string, path: string, body: unknown = {}) => api<Safety>(`${BASE}/${path}`, { method, body: JSON.stringify(body) });

  async function saveKey() {
    const pin = pinConfigured
      ? await requestSecurityPin({ title: "Save recovery key", description: "This key opens every backup.", purpose: "apply_server_configuration", confirmLabel: "Save" })
      : await requestSecurityPinSetup({ title: "Create security PIN", description: "The recovery key needs a security PIN.", purpose: "setup_for_apply_server_configuration" });
    if (!pin) return;
    await act("copy", "key", async () => {
      const key = await api<{ fileName: string; text: string }>(`${BASE}/recovery-key`, { method: "POST", body: JSON.stringify({ securityPin: pin }) });
      downloadTextFile(key.fileName, key.text);
      return api<Safety>(BASE);
    });
  }

  async function saveWatcher() {
    await act("watch", "file", async () => {
      const file = await api<{ fileName: string; text: string }>(`${BASE}/watch/file`, { method: "POST", body: "{}" });
      downloadTextFile(file.fileName, file.text);
    });
  }

  if (!safety) return error ? <section className="panel server-config-group-v238 sl"><p className="sl-error" role="alert">{error.text}</p></section> : null;
  const { copy, alerts, watch } = safety;
  const share = /^[\\/]{2}/.test(folder.trim());
  const facts = [copy.lastAt ? `Copied ${compactDateTime(copy.lastAt)}` : "", copy.backups ? `${copy.backups} backup${copy.backups === 1 ? "" : "s"}` : "", copy.freeBytes != null ? `${formatBytes(copy.freeBytes)} free` : ""].filter(Boolean).join(" · ");

  return <div className="sl-stack sl-pair">
    <section className="panel server-config-group-v238 sl" aria-label="Second copy">
      <div className="server-config-group-head-v238">
        <h2>Second copy</h2>
        {copy.running ? <SettingsStateChip tone="info" icon="refresh">Copying</SettingsStateChip>
          : copy.error ? <SettingsStateChip tone="warning">Failed</SettingsStateChip>
          : copy.path ? <SettingsStateChip tone="success" icon="check">On</SettingsStateChip> : <SettingsStateChip tone="warning">Off</SettingsStateChip>}
      </div>
      {copy.path && editing !== "copy" ? <>
        <div className="sl-row-head"><strong className="sl-path-strong">{copy.path}</strong></div>
        {facts ? <p className="sl-muted">{facts}</p> : null}
      </> : null}
      {editing === "copy" ? <form className="sl-form" onSubmit={(event) => { event.preventDefault(); void act("copy", "copy", () => send("PUT", "copy", { path: folder, username, password: password || undefined })); }}>
        <label><span>Folder on another drive or a NAS</span><ClusterInput autoFocus value={folder} placeholder="E:\Backups or \\nas\backups" onChange={(event) => setFolder(event.target.value)} /></label>
        {share ? <div className="sl-form-pair">
          <label><span>NAS user</span><ClusterInput value={username} autoComplete="off" onChange={(event) => setUsername(event.target.value)} /></label>
          <label><span>NAS password</span><ClusterInput {...SECRET_INPUT_PROPS} value={password} placeholder={copy.hasPassword && username === copy.username ? "Unchanged" : ""} onChange={(event) => setPassword(event.target.value)} /></label>
        </div> : null}
        <div className="button-row compact"><ClusterButton type="submit" size="compact" variant="primary" busy={busy === "copy"} busyLabel="Checking…" disabled={!folder.trim() || Boolean(busy)}>Save</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => { setEditing(null); setError(null); }}>Cancel</ClusterButton></div>
      </form> : null}
      {(error?.on === "copy" ? error.text : editing !== "copy" && copy.error) ? <p className="sl-error" role="alert">{error?.on === "copy" ? error.text : copy.error}</p> : null}
      {editing !== "copy" ? <div className="button-row compact">
        <ClusterButton size="compact" variant={copy.path ? "secondary" : "primary"} disabled={copy.running || Boolean(busy)} onClick={() => { setFolder(copy.path || ""); setUsername(copy.username); setPassword(""); setError(null); setEditing("copy"); }}>{copy.path ? "Change" : "Set up"}</ClusterButton>
        {copy.path ? <ClusterButton size="compact" variant="secondary" disabled={copy.running || Boolean(busy)} onClick={() => void act("copy", "run", () => send("POST", "copy/run"))}>Copy now</ClusterButton> : null}
        {copy.path ? <ClusterButton size="compact" variant="quiet" disabled={copy.running || Boolean(busy)} onClick={() => void act("copy", "off", () => send("PUT", "copy", { path: "" }))}>Turn off</ClusterButton> : null}
      </div> : null}
      {owner ? <div className="sl-row-head sl-key">
        <ClusterIcon name="lock" aria-hidden="true" /><strong>Recovery key</strong>
        {copy.recoveryKeySaved ? <SettingsStateChip tone="success" icon="check">Saved</SettingsStateChip> : <span>Needed to open backups on another PC</span>}
        <ClusterButton size="compact" variant={copy.recoveryKeySaved ? "quiet" : "secondary"} disabled={Boolean(busy)} onClick={() => void saveKey()}>{copy.recoveryKeySaved ? "Save again" : "Save key"}</ClusterButton>
      </div> : null}
    </section>

    <section className="panel server-config-group-v238 sl" aria-label="Alerts when Cluster is down">
      <div className="server-config-group-head-v238">
        <h2>Alerts when it's down</h2>
        {alerts.configured ? <SettingsStateChip tone="success" icon="check">On</SettingsStateChip> : <SettingsStateChip tone="warning">Off</SettingsStateChip>}
      </div>
      {editing === "alerts" ? <form className="sl-form" onSubmit={(event) => { event.preventDefault(); void act("alerts", "alerts", () => send("PUT", "alerts", { webhook })); }}>
        <label><span>Discord webhook</span><ClusterInput autoFocus {...SECRET_INPUT_PROPS} value={webhook} placeholder="https://discord.com/api/webhooks/…" onChange={(event) => setWebhook(event.target.value)} /></label>
        <p className="sl-muted">In Discord: channel settings › Integrations › Webhooks › New.</p>
        <div className="button-row compact"><ClusterButton type="submit" size="compact" variant="primary" busy={busy === "alerts"} busyLabel="Saving…" disabled={!webhook.trim() || Boolean(busy)}>Save</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => { setEditing(null); setError(null); }}>Cancel</ClusterButton></div>
      </form> : <>
        <p className="sl-muted">{sent ? "Sent. Check the channel." : "A Discord message when Cluster stops, and when it's back."}</p>
        <div className="button-row compact">
          <ClusterButton size="compact" variant={alerts.configured ? "secondary" : "primary"} disabled={Boolean(busy)} onClick={() => { setWebhook(""); setError(null); setEditing("alerts"); }}>{alerts.configured ? "Change" : "Set up"}</ClusterButton>
          {alerts.configured ? <ClusterButton size="compact" variant="secondary" busy={busy === "test"} busyLabel="Sending…" disabled={Boolean(busy)} onClick={() => void act("alerts", "test", () => send("POST", "alerts/test")).then((ok) => setSent(ok))}>Send test</ClusterButton> : null}
          {alerts.configured ? <ClusterButton size="compact" variant="quiet" disabled={Boolean(busy)} onClick={() => void act("alerts", "off", () => send("PUT", "alerts", { webhook: "" }))}>Turn off</ClusterButton> : null}
        </div>
      </>}
      {error?.on === "alerts" ? <p className="sl-error" role="alert">{error.text}</p> : null}
    </section>

    <section className="panel server-config-group-v238 sl" aria-label="Watched from outside">
      <div className="server-config-group-head-v238">
        <h2>Watched from outside</h2>
        {watch.error ? <SettingsStateChip tone="warning">Not getting through</SettingsStateChip> : watch.host ? <SettingsStateChip tone="success">On</SettingsStateChip> : <SettingsStateChip>Off</SettingsStateChip>}
      </div>
      <p className="sl-muted">{watch.host ? [`Calls ${watch.host} every minute`, watch.lastAt ? `last ${compactDateTime(watch.lastAt)}` : ""].filter(Boolean).join(" · ") : "Notices when this PC loses power or internet."}</p>
      {editing === "watch" ? <form className="sl-form" onSubmit={(event) => { event.preventDefault(); void act("watch", "watch", () => send("PUT", "watch", { url: watchUrl })); }}>
        <label><span>Address from Uptime Kuma, healthchecks.io or similar</span><ClusterInput autoFocus {...SECRET_INPUT_PROPS} value={watchUrl} placeholder="https://hc-ping.com/…" onChange={(event) => setWatchUrl(event.target.value)} /></label>
        <div className="button-row compact"><ClusterButton type="submit" size="compact" variant="primary" busy={busy === "watch"} busyLabel="Trying it…" disabled={!watchUrl.trim() || Boolean(busy)}>Save</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => { setEditing(null); setError(null); }}>Cancel</ClusterButton></div>
      </form> : <div className="button-row compact">
        <ClusterButton size="compact" variant="secondary" busy={busy === "file"} busyLabel="Saving…" disabled={Boolean(busy) || !alerts.configured} title={alerts.configured ? undefined : "Set up the alerts first"} onClick={() => void saveWatcher()}>Get a watcher for your NAS</ClusterButton>
        <ClusterButton size="compact" variant="quiet" disabled={Boolean(busy)} onClick={() => { setWatchUrl(""); setError(null); setEditing("watch"); }}>{watch.host ? "Change address" : "Use a service"}</ClusterButton>
        {watch.host ? <ClusterButton size="compact" variant="quiet" disabled={Boolean(busy)} onClick={() => void act("watch", "off", () => send("PUT", "watch", { url: "" }))}>Turn off</ClusterButton> : null}
      </div>}
      {(error?.on === "watch" ? error.text : watch.error) ? <p className="sl-error" role="alert">{error?.on === "watch" ? error.text : watch.error}</p> : null}
    </section>
  </div>;
}
