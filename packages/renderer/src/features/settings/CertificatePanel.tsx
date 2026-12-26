import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterInput } from "../../components/ClusterNativeControls";
import { SettingsStateChip } from "../../components/SettingsStateChip";
import "./storage-locations.css";

type Certificate = { automatic: boolean; email: string; domain: string; working: boolean; expiresAt: string | null; error: string | null; inUse: boolean; certificateFile: string; keyFile: string };
const BASE = "/api/admin/server-safety";

/** A free Let's Encrypt certificate that renews itself, for a server people
 *  reach directly. Behind a proxy or tunnel, that one keeps the certificate. */
export function CertificatePanel({ onUse }: { onUse: (certificateFile: string, keyFile: string) => void }) {
  const [certificate, setCertificate] = useState<Certificate | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = () => api<{ certificate: Certificate }>(BASE).then((value) => setCertificate(value.certificate));

  useEffect(() => { void load().then(() => undefined).catch(() => undefined); }, []);
  useEffect(() => { if (certificate) setEmail((now) => now || certificate.email); }, [certificate]);
  useEffect(() => {
    if (!certificate?.working) return;
    const timer = window.setInterval(() => void load().catch(() => undefined), 4_000);
    return () => window.clearInterval(timer);
  }, [certificate?.working]);

  async function set(automatic: boolean) {
    setBusy(true); setError("");
    try { setCertificate((await api<{ certificate: Certificate }>(`${BASE}/certificate`, { method: "PUT", body: JSON.stringify({ automatic, email }) })).certificate); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "That didn't work."); }
    finally { setBusy(false); }
  }

  if (!certificate) return null;
  const { automatic, domain, working, expiresAt, inUse } = certificate;
  const until = expiresAt ? new Date(expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
  const problem = error || (automatic && !working ? certificate.error : "");
  return <section className="panel server-config-group-v238 sl sl-one" aria-label="Automatic certificate">
    <div className="server-config-group-head-v238">
      <h2>Automatic certificate</h2>
      {working ? <SettingsStateChip tone="info" icon="refresh">Getting it</SettingsStateChip> : problem ? <SettingsStateChip tone="warning">Failed</SettingsStateChip> : automatic && expiresAt ? <SettingsStateChip tone="success">{inUse ? "In use" : "Ready"}</SettingsStateChip> : <SettingsStateChip>Off</SettingsStateChip>}
    </div>
    <p className="sl-muted">{automatic && expiresAt ? `${domain}, valid until ${until}. Renews by itself.` : "Free from Let's Encrypt. Port 80 must reach this PC. Not needed behind a proxy or tunnel."}</p>
    {!automatic ? <div className="sl-form"><label><span>Email for expiry warnings (optional)</span><ClusterInput type="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label></div> : null}
    <div className="button-row compact">
      {automatic && expiresAt && !inUse ? <ClusterButton size="compact" variant="primary" onClick={() => onUse(certificate.certificateFile, certificate.keyFile)}>Use it</ClusterButton> : null}
      <ClusterButton size="compact" variant={automatic ? "secondary" : "primary"} busy={busy} busyLabel="Starting…" disabled={busy || working || !domain} onClick={() => void set(true)}>{automatic ? "Try now" : domain ? `Get one for ${domain}` : "Set the web address first"}</ClusterButton>
      {automatic ? <ClusterButton size="compact" variant="quiet" disabled={busy || working} onClick={() => void set(false)}>Turn off</ClusterButton> : null}
    </div>
    {problem ? <p className="sl-error" role="alert">{problem}</p> : null}
  </section>;
}
