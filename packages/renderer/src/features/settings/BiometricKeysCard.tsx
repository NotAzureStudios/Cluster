import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { api, formatApiError } from "../../core/api";

type BiometricKey = { id: string; name: string; createdAt: string; lastUsedAt: string | null };

/** Phones that use Face ID in place of the PIN. Turned on from the iOS app. */
export function BiometricKeysCard() {
  const [keys, setKeys] = useState<BiometricKey[] | null>(null);
  const [error, setError] = useState("");

  async function load() {
    try { setKeys((await api<{ keys: BiometricKey[] }>("/api/me/biometric-keys")).keys); }
    catch (cause) { setError(formatApiError(cause)); }
  }
  useEffect(() => { void load(); }, []);

  async function remove(id: string) {
    try { await api(`/api/me/biometric-keys/${encodeURIComponent(id)}`, { method: "DELETE" }); await load(); }
    catch (cause) { setError(formatApiError(cause)); }
  }

  const date = (value: string) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return <section className="settings-card-v092 pin-security-note-v267">
    <div className="settings-card-head-v092"><h3>Face ID</h3><span>iPhone</span></div>
    {!keys?.length
      ? <p className="muted tight">Turn on Face ID in the Cluster iOS app (Me) to use it instead of your PIN for clocking in and out, licence keys and closing projects. Server and studio settings always ask for the PIN.</p>
      : <ul className="pin-protection-list-v267">{keys.map((key) => <li key={key.id}>
        <span>{key.name} · {key.lastUsedAt ? `used ${date(key.lastUsedAt)}` : `added ${date(key.createdAt)}`}</span>
        <ClusterButton size="compact" variant="quiet" type="button" onClick={() => void remove(key.id)}>Turn off</ClusterButton>
      </li>)}</ul>}
    {error ? <p className="muted tight" role="alert">{error}</p> : null}
  </section>;
}
