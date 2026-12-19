import { useState } from "react";
import { api, API_URL, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { YOUTUBE_APIS, enableApiUrl, googleProjectNumber } from "./youtube-errors";

/* The studio's Google OAuth client, and the two APIs to turn on in its project. */
export function YouTubeSetup({ initial, onSaved }: { initial: { clientId: string; redirectUri: string } | null; onSaved: () => void }) {
  const defaultRedirect = `${(API_URL || window.location.origin).replace(/\/$/, "")}/api/youtube/oauth/callback`;
  const [clientId, setClientId] = useState(initial?.clientId || "");
  const [clientSecret, setClientSecret] = useState("");
  const [redirectUri, setRedirectUri] = useState(initial?.redirectUri || defaultRedirect);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true); setError("");
    try { await api("/api/youtube/config", { method: "PUT", body: JSON.stringify({ clientId: clientId.trim(), clientSecret: clientSecret.trim() || null, redirectUri: redirectUri.trim() }) }); onSaved(); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
    finally { setSaving(false); }
  }

  return <section className="yt__setup">
    <h2>Connect YouTube</h2>
    <ol>
      <li>In the Google Cloud project that holds the OAuth client, turn on {YOUTUBE_APIS.map((item, index) => <span key={item.service}>{index ? " and " : ""}<a href={enableApiUrl(item.service, googleProjectNumber(clientId))} target="_blank" rel="noreferrer">{item.label}</a></span>)}{googleProjectNumber(clientId) ? <> (project {googleProjectNumber(clientId)})</> : null}.</li>
      <li>Create an OAuth client of type <b>Web application</b> and add this redirect URI:</li>
    </ol>
    <label><span>Redirect URI</span><div className="yt__copy"><ClusterTextInput value={redirectUri} onChange={(event) => setRedirectUri(event.target.value)} /><ClusterButton size="compact" variant="quiet" onClick={() => void navigator.clipboard.writeText(redirectUri)}>Copy</ClusterButton></div></label>
    <label><span>Client ID</span><ClusterTextInput value={clientId} onChange={(event) => setClientId(event.target.value)} placeholder="…apps.googleusercontent.com" /></label>
    <label><span>Client secret</span><ClusterTextInput type="password" value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} placeholder={initial?.clientId ? "Saved" : ""} autoComplete="off" /></label>
    {error ? <p className="yt__bad" role="alert">{error}</p> : null}
    <ClusterButton variant="primary" disabled={saving || !clientId.trim() || (!clientSecret.trim() && !initial?.clientId)} onClick={() => void save()}>Save</ClusterButton>
  </section>;
}
