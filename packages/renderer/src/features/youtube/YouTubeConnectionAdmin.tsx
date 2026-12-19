import { useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { YouTubeSetup } from "./YouTubeSetup";
import { YOUTUBE_APIS, YouTubeErrorText, enableApiUrl } from "./youtube-errors";

type Channel = { id: string; title: string; handle: string | null; thumbnailUrl: string | null; status: string; lastError: string | null; lastSyncedAt: string | null };
type Overview = { configured: boolean; canDisconnect?: boolean; setup: { clientId: string; redirectUri: string; googleProject?: string | null } | null; channels: Channel[] };

/* Admin → Tools → YouTube: the Google sign-in Cluster uses, its Google Cloud project's
   APIs, and the connected channels. Disconnecting lives here, not on the Channels page. */
export function YouTubeConnectionAdmin() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => api<Overview>("/api/youtube/overview").then(setOverview).catch((cause) => setError(apiErrorPresentation(cause).message)), []);
  useEffect(() => { void load(); }, [load]);

  async function connect() {
    try { window.location.assign((await api<{ url: string }>("/api/youtube/connect", { method: "POST", body: "{}" })).url); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
  }

  async function disconnect(channel: Channel) {
    if (!(await confirmCluster({ title: `Disconnect ${channel.title}?`, message: "Its videos and analytics are removed from Cluster. Nothing changes on YouTube.", confirmLabel: "Disconnect", tone: "danger" }))) return;
    await api(`/api/youtube/channels/${channel.id}`, { method: "DELETE" }).catch((cause) => setError(apiErrorPresentation(cause).message));
    await load();
  }

  if (!overview) return error ? <p className="yt__bad" role="alert">{error}</p> : null;
  if (!overview.configured || editing) return <YouTubeSetup initial={overview.setup} onSaved={() => { setEditing(false); void load(); }} />;
  const project = overview.setup?.googleProject || null;
  return <section className="yt-admin" aria-label="YouTube connection">
    <div className="yt-admin__project">
      <span>Google Cloud project <b>{project || "unknown"}</b></span>
      {YOUTUBE_APIS.map((item) => <a key={item.service} href={enableApiUrl(item.service, project)} target="_blank" rel="noreferrer">{item.label}</a>)}
      <ClusterButton size="compact" variant="quiet" onClick={() => setEditing(true)}>Change sign-in</ClusterButton>
    </div>
    <ul className="yt-admin__channels">
      {overview.channels.map((channel) => <li key={channel.id}>
        {channel.thumbnailUrl ? <img src={channel.thumbnailUrl} alt="" /> : <span className="yt-admin__mark" aria-hidden="true" />}
        <div>
          <strong>{channel.title}</strong>
          <span className={channel.status === "active" ? undefined : "yt__bad"}>{channel.status === "reauth" ? "Needs reconnecting"
            : channel.status === "error" ? (channel.lastError ? <YouTubeErrorText text={channel.lastError} /> : "Last sync failed")
            : channel.lastSyncedAt ? `Synced ${new Date(channel.lastSyncedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "Syncing…"}</span>
        </div>
        {channel.status !== "active" ? <ClusterButton size="compact" variant="secondary" onClick={() => void connect()}>Reconnect</ClusterButton> : null}
        {overview.canDisconnect ? <ClusterButton size="compact" variant="quiet" onClick={() => void disconnect(channel)}>Disconnect</ClusterButton> : null}
      </li>)}
    </ul>
    <ClusterButton size="compact" variant="secondary" onClick={() => void connect()}>Connect a channel</ClusterButton>
    {error ? <p className="yt__bad" role="alert">{error}</p> : null}
  </section>;
}
