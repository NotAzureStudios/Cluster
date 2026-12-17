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

  if (!keys?.length && !error) return null;
  const date = (value: string) => new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return <section className="settings-card-v092 pin-security-note-v267">
    <div className="settings-card-head-v092"><h3>Face ID</h3><span>iPhone</span></div>
    {keys?.length ? <ul className="pin-protection-list-v267">{keys.map((key) => <li key={key.id}>
        <span>{key.name} · {key.lastUsedAt ? `used ${date(key.lastUsedAt)}` : `added ${date(key.createdAt)}`}</span>
        <ClusterButton size="compact" variant="quiet" type="button" onClick={() => void remove(key.id)}>Turn off</ClusterButton>
      </li>)}</ul> : null}
    {error ? <p className="muted tight" role="alert">{error}</p> : null}
  </section>;
}
