import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClusterButton, ClusterLinkButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { api, formatApiError } from "../../core/api";

type PushStatus = { configured: boolean; teamId: string; keyId: string; bundleId: string; previews: "full" | "hidden"; hasKey: boolean; devices: number; fromPhone?: boolean };
type TestResult = { ok: boolean; results: Array<{ device: string; status: number; reason: string | null }> };

/** This server's own APNs key, so the iOS app gets notifications with no relay. */
export function PushNotificationsPanel() {
  const [status, setStatus] = useState<PushStatus | null>(null);
  const [teamId, setTeamId] = useState("");
  const [keyId, setKeyId] = useState("");
  const [bundleId, setBundleId] = useState("dev.azurestudios.cluster");
  const [previews, setPreviews] = useState<"full" | "hidden">("full");
  const [privateKey, setPrivateKey] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [test, setTest] = useState<TestResult | null>(null);
  const filePicker = useRef<HTMLInputElement>(null);

  async function load() {
    try {
      const next = await api<PushStatus>("/api/admin/push");
      setStatus(next);
      setTeamId(next.teamId); setKeyId(next.keyId); setBundleId(next.bundleId); setPreviews(next.previews);
      setEditing(!next.configured);
    } catch (cause) { setError(formatApiError(cause)); }
  }
  useEffect(() => { void load(); }, []);

  // Apple names the file AuthKey_<Key ID>.p8, and the iPhone app reports the
  // Team ID, so usually the file is all that's needed: save straight away.
  async function readKeyFile(file: File | undefined) {
    if (!file) return;
    const text = (await file.text()).trim();
    setPrivateKey(text);
    const match = /AuthKey_([A-Z0-9]{10})\.p8$/i.exec(file.name);
    const nextKeyId = match ? match[1].toUpperCase() : keyId;
    if (match) setKeyId(nextKeyId);
    if (/^[A-Z0-9]{10}$/i.test(teamId.trim()) && /^[A-Z0-9]{10}$/i.test(nextKeyId) && text.includes("PRIVATE KEY")) await save({ keyId: nextKeyId, privateKey: text });
  }

  async function save(fresh: { keyId?: string; privateKey?: string } = {}) {
    setBusy(true); setError("");
    const key = fresh.privateKey ?? privateKey;
    try {
      await api("/api/admin/push", { method: "PUT", body: JSON.stringify({ teamId: teamId.trim().toUpperCase(), keyId: (fresh.keyId ?? keyId).trim().toUpperCase(), bundleId: bundleId.trim(), previews, ...(key ? { privateKey: key } : {}) }) });
      setPrivateKey("");
      await load();
    } catch (cause) { setError(formatApiError(cause)); }
    finally { setBusy(false); }
  }

  async function sendTest() {
    setBusy(true); setError(""); setTest(null);
    try { setTest(await api<TestResult>("/api/admin/push/test", { method: "POST", body: "{}" })); }
    catch (cause) { setError(formatApiError(cause)); }
    finally { setBusy(false); }
  }

  async function remove() {
    if (!(await confirmCluster({ title: "Turn off push notifications?", message: "The iOS app stops getting notifications until a key is added again.", confirmLabel: "Turn off", tone: "danger" }))) return;
    setBusy(true);
    try { await api("/api/admin/push", { method: "DELETE" }); await load(); }
    catch (cause) { setError(formatApiError(cause)); }
    finally { setBusy(false); }
  }

  const step = (done: boolean, n: number, title: string, body: ReactNode, disabled = false) => <section className="dc-step" data-done={done || undefined} data-disabled={disabled || undefined}>
    <header><span className="dc-step__n">{done ? <ClusterIcon name="check" /> : n}</span><h3>{title}</h3></header>
    {!disabled ? <div className="dc-step__body">{body}</div> : null}
  </section>;
  const configured = Boolean(status?.configured);
  const teamKnown = /^[A-Z0-9]{10}$/i.test(teamId.trim());
  const fields = <div className="dc-fields">
    <label><span>Team ID</span><ClusterTextInput value={teamId} onChange={(event) => setTeamId(event.target.value.trim())} placeholder="ABCDE12345" /></label>
    <label><span>Key ID</span><ClusterTextInput value={keyId} onChange={(event) => setKeyId(event.target.value.trim())} placeholder="XYZ987WVUT" /></label>
    <label><span>App bundle ID</span><ClusterTextInput value={bundleId} onChange={(event) => setBundleId(event.target.value)} /></label>
    <label><span>Lock screen</span><ClusterSelect value={previews} onChange={(value) => setPreviews(value as "full" | "hidden")} ariaLabel="Lock screen previews" options={[{ value: "full", label: "Show titles and messages" }, { value: "hidden", label: "Hide what notifications say" }]} /></label>
  </div>;
  const valid = /^[A-Z0-9]{10}$/i.test(teamId.trim()) && /^[A-Z0-9]{10}$/i.test(keyId.trim()) && bundleId.trim().length > 2 && (status?.hasKey || privateKey.includes("PRIVATE KEY"));

  return <div className="dc">
    {step(configured && !editing, 1, configured && !editing ? `APNs key · ${status?.keyId}` : "Add your APNs key", configured && !editing
      ? <div className="dc-inline"><ClusterIcon name="lock" /><span>Team <b>{status?.teamId}</b> · {status?.bundleId} · {status?.previews === "hidden" ? "Previews hidden" : "Full previews"}</span><ClusterButton size="compact" variant="quiet" onClick={() => setEditing(true)}>Change</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => void remove()}>Turn off</ClusterButton></div>
      : <>
        <p className="dc-hint">In Apple <b>Keys</b>, add a key with <b>Apple Push Notifications service (APNs)</b>, download the .p8 and choose it here.{teamKnown ? "" : " Sign in to the Cluster iPhone app first and the Team ID fills itself in."} The key stays encrypted on this server.</p>
        <div className="dc-actions">
          <ClusterLinkButton variant="secondary" href="https://developer.apple.com/account/resources/authkeys/add" target="_blank" rel="noopener noreferrer">Open Apple Keys ↗</ClusterLinkButton>
          <input ref={filePicker} type="file" hidden accept=".p8,text/plain" onChange={(event) => { void readKeyFile(event.target.files?.[0]); event.target.value = ""; }} />
          <ClusterButton variant="primary" busy={busy} onClick={() => filePicker.current?.click()}>Choose .p8</ClusterButton>
        </div>
        {status?.fromPhone && !configured ? <details><summary className="dc-hint">Team {teamId} · {bundleId}, from your iPhone</summary>{fields}</details> : fields}
        {privateKey ? <p className="dc-hint">Key loaded. Save to replace the stored key.</p> : status?.hasKey ? <p className="dc-hint">A key is saved. Choose a file only to replace it.</p> : null}
        <div className="dc-actions"><ClusterButton variant={privateKey || configured ? "primary" : "secondary"} busy={busy} disabled={!valid} onClick={() => void save()}>Save</ClusterButton>{configured ? <ClusterButton variant="quiet" onClick={() => { setEditing(false); setPrivateKey(""); }}>Cancel</ClusterButton> : null}</div>
      </>)}
    {step(Boolean(test?.ok), 2, status?.devices ? `Devices · ${status.devices}` : "Sign in on an iPhone", <>
      <p className="dc-hint">Each person allows notifications when they sign in to the Cluster iOS app. Send a test to the phones signed in as you.</p>
      <div className="dc-actions"><ClusterButton variant="secondary" busy={busy} disabled={!configured} onClick={() => void sendTest()}>Send test</ClusterButton></div>
      {test ? <ul className="dc-servers">{test.results.map((entry, index) => <li key={index}><span className="dc-servers__name">{entry.device}<em>{entry.status === 200 ? "Delivered" : entry.reason || `Error ${entry.status}`}</em></span></li>)}</ul> : null}
    </>, !configured)}
    {error ? <p className="dc-error" role="alert">{error}</p> : null}
  </div>;
}
