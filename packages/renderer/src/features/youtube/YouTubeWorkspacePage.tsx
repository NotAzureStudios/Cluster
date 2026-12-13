import { useCallback, useEffect, useMemo, useState } from "react";
import { api, API_URL, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { OutlierBadge, VideoAnalytics } from "./YouTubeInsights";
import { CommentsInbox, UploadPlanner } from "./YouTubeWorkTabs";
import { CHANNEL_VIDEO_OPEN_EVENT, takePendingChannelVideo } from "./youtube-navigation";
import { AudiencePanels, Columns, ContentPanels, DiscoveryPanels, duration, RevenuePanels, Tile, type ChannelReport } from "./YouTubeAnalyticsTabs";
import "./youtube.css";

type Channel = { id: string; channelId: string; title: string; handle: string | null; thumbnailUrl: string | null; subscriberCount: number | null; videoCount: number | null; viewCount: number | null; status: string; lastError: string | null; lastSyncedAt: string | null };
type Overview = { configured: boolean; canManage: boolean; canEdit: boolean; setup: { clientId: string; redirectUri: string } | null; channels: Channel[] };
type Totals = { views: number; watchHours: number; subscribers: number; avgViewSeconds: number; likes: number };
type Video = { videoId: string; title: string; publishedAt: string | null; publishAt?: string | null; thumbnailUrl: string | null; durationSeconds: number | null; privacyStatus: string | null; views: number; likes: number; comments: number; views28d: number; watchMinutes28d: number; avgViewSeconds28d: number; avgViewPercent28d: number; subscribersGained28d: number;
  impressions28d: number; ctr28d: number; views2d: number | null; views7d: number | null; earlyFinal: boolean; outlier: number | null; projectId: string | null };
type Analytics = { channel: Channel; days: number; lastDay: string; totals: { current: Totals; previous: Totals | null }; series: Array<{ day: string; views: number; watchMinutes: number; subscribers: number; unit: "day" | "week" | "month" }>; videos: Video[]; typicalFirstWeek: number | null };
type Range = "7" | "28" | "90" | "365" | "0";
type Metric = "views" | "watchMinutes" | "subscribers";
type Tab = "overview" | "content" | "audience" | "comments" | "planner" | "revenue";
const RANGES: Array<{ value: Range; label: string }> = [{ value: "7", label: "7D" }, { value: "28", label: "28D" }, { value: "90", label: "90D" }, { value: "365", label: "1Y" }, { value: "0", label: "All" }];

const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);

/** Connected channels, how they're doing, and which project each video came from. */
export function YouTubeWorkspacePage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [channelId, setChannelId] = useState("");
  const [range, setRange] = useState<Range>("28");
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [report, setReport] = useState<{ key: string; data: ChannelReport | null; error: string } | null>(null);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const loadOverview = useCallback(async () => {
    const result = await api<Overview>("/api/youtube/overview");
    setOverview(result);
    setChannelId((current) => result.channels.some((channel) => channel.id === current) ? current : result.channels[0]?.id || "");
  }, []);

  useEffect(() => {
    // Google sends people back here after the consent screen.
    const params = new URLSearchParams(window.location.search);
    const connected = params.get("youtube_connected"), failed = params.get("youtube_error");
    if (connected || failed) {
      setNotice(connected ? { tone: "ok", text: `Connected ${connected}. First sync is running.` } : { tone: "error", text: failed || "Couldn't connect." });
      params.delete("youtube_connected"); params.delete("youtube_error");
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`);
    }
    loadOverview().catch((cause) => setNotice({ tone: "error", text: apiErrorPresentation(cause).message }));
    api<Array<{ id: string; name: string }>>("/api/projects").then((list) => setProjects(list.map(({ id, name }) => ({ id, name })))).catch(() => undefined);
  }, [loadOverview]);

  useEffect(() => {
    if (!channelId) { setAnalytics(null); return; }
    let live = true;
    const key = `${channelId}:${range}`;
    api<Analytics>(`/api/youtube/channels/${channelId}/analytics?days=${range}`).then((result) => { if (live) setAnalytics(result); }).catch(() => undefined);
    api<ChannelReport>(`/api/youtube/channels/${channelId}/insights?days=${range}`)
      .then((data) => { if (live) setReport({ key, data, error: "" }); })
      .catch((cause) => { if (live) setReport({ key, data: null, error: apiErrorPresentation(cause).message }); });
    return () => { live = false; };
  }, [channelId, range, overview]);

  async function connect() {
    setBusy(true);
    try { window.location.assign((await api<{ url: string }>("/api/youtube/connect", { method: "POST", body: "{}" })).url); }
    catch (cause) { setNotice({ tone: "error", text: apiErrorPresentation(cause).message }); setBusy(false); }
  }

  async function sync() {
    if (!channelId) return;
    setBusy(true);
    try { const result = await api<{ videos: number }>(`/api/youtube/channels/${channelId}/sync`, { method: "POST", body: "{}" }); setNotice({ tone: "ok", text: `Synced ${result.videos} videos.` }); await loadOverview(); }
    catch (cause) { setNotice({ tone: "error", text: apiErrorPresentation(cause).message }); await loadOverview().catch(() => undefined); }
    finally { setBusy(false); }
  }

  async function disconnect(channel: Channel) {
    if (!(await confirmCluster({ title: `Disconnect ${channel.title}?`, message: "Its videos and analytics are removed from Cluster. Nothing changes on YouTube.", confirmLabel: "Disconnect", tone: "danger" }))) return;
    await api(`/api/youtube/channels/${channel.id}`, { method: "DELETE" }).catch((cause) => setNotice({ tone: "error", text: apiErrorPresentation(cause).message }));
    await loadOverview();
  }

  async function linkProject(video: Video, projectId: string) {
    setAnalytics((current) => current ? { ...current, videos: current.videos.map((row) => row.videoId === video.videoId ? { ...row, projectId: projectId || null } : row) } : current);
    await api(`/api/youtube/videos/${video.videoId}`, { method: "PATCH", body: JSON.stringify({ projectId: projectId || null }) }).catch((cause) => setNotice({ tone: "error", text: apiErrorPresentation(cause).message }));
  }

  const channel = overview?.channels.find((entry) => entry.id === channelId) || null;

  return <main className="cluster-resource-workspace yt" aria-label="Channels">
    <ToolPageHeader title="Channels" icon="video" actions={overview?.configured && overview.channels.length ? <div className="yt__actions">
      {overview.channels.length > 1 ? <ClusterSelect ariaLabel="Channel" value={channelId} onChange={setChannelId} options={overview.channels.map((entry) => ({ value: entry.id, label: entry.title }))} /> : null}
      <ClusterSegmentedControl label="Range" value={range} onChange={setRange} options={RANGES} />
      {overview.canManage ? <>
        <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void sync()}>Refresh</ClusterButton>
        <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void connect()}>Add channel</ClusterButton>
      </> : null}
    </div> : null} />
    <section className="cluster-resource-workspace__body yt__body">
      {notice ? <p className={`yt__notice yt__notice--${notice.tone}`} role="status">{notice.text}<button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><ClusterIcon name="close" /></button></p> : null}
      {!overview ? null
        : !overview.configured ? overview.canManage ? <YouTubeSetup initial={overview.setup} onSaved={() => void loadOverview()} /> : <p className="yt__empty">YouTube isn't set up yet. An admin can connect the studio's channel.</p>
        : !overview.channels.length ? <div className="yt__empty">
          <p>No channels connected.</p>
          {overview.canManage ? <ClusterButton variant="primary" disabled={busy} onClick={() => void connect()}>Connect a channel</ClusterButton> : null}
        </div>
        : channel ? <>
          <ChannelHeader channel={channel} canManage={overview.canManage} onReconnect={() => void connect()} onDisconnect={() => void disconnect(channel)} />
          {analytics && analytics.channel.id === channel.id ? <ChannelAnalytics analytics={analytics} canEdit={overview.canEdit} report={report?.key === `${channel.id}:${range}` ? report : null} projects={projects} onLinkProject={linkProject} /> : null}
        </> : null}
    </section>
  </main>;
}

function ChannelHeader({ channel, canManage, onReconnect, onDisconnect }: { channel: Channel; canManage: boolean; onReconnect: () => void; onDisconnect: () => void }) {
  return <div className="yt__channel">
    {channel.thumbnailUrl ? <img src={channel.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : <span className="yt__avatar"><ClusterIcon name="video" /></span>}
    <div>
      <strong>{channel.title}</strong>
      <span>{[channel.handle, channel.subscriberCount != null ? `${compact(channel.subscriberCount)} subscribers` : null, channel.videoCount != null ? `${compact(channel.videoCount)} videos` : null].filter(Boolean).join(" · ")}</span>
    </div>
    <span className="yt__sync">{channel.status === "reauth" ? <><span className="yt__bad">Needs reconnecting</span>{canManage ? <ClusterButton size="compact" variant="primary" onClick={onReconnect}>Reconnect</ClusterButton> : null}</>
      : channel.status === "error" ? <span className="yt__bad" title={channel.lastError || ""}>{channel.lastError || "Last sync failed"}</span>
      : channel.lastSyncedAt ? `Synced ${new Date(channel.lastSyncedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "Syncing…"}</span>
    {canManage ? <ClusterButton size="compact" variant="quiet" onClick={onDisconnect}>Disconnect</ClusterButton> : null}
  </div>;
}

function ChannelAnalytics({ analytics, canEdit, report, projects, onLinkProject }: { analytics: Analytics; canEdit: boolean; report: { data: ChannelReport | null; error: string } | null; projects: Array<{ id: string; name: string }>; onLinkProject: (video: Video, projectId: string) => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [metric, setMetric] = useState<Metric>("views");
  const [sort, setSort] = useState<"recent" | "top" | "outliers">("recent");
  const [open, setOpen] = useState<Video | null>(null);
  // An Inbox alert can ask for one video's page.
  const [wanted, setWanted] = useState<string | null>(() => takePendingChannelVideo());
  useEffect(() => {
    const onOpen = () => setWanted(takePendingChannelVideo());
    window.addEventListener(CHANNEL_VIDEO_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(CHANNEL_VIDEO_OPEN_EVENT, onOpen);
  }, []);
  useEffect(() => {
    const video = wanted ? analytics.videos.find((candidate) => candidate.videoId === wanted) : null;
    if (video) { setOpen(video); setWanted(null); }
  }, [wanted, analytics.videos]);
  const { current, previous } = analytics.totals;
  const data = report?.data || null;
  const videos = useMemo(() => sort === "top" ? [...analytics.videos].sort((a, b) => b.views28d - a.views28d)
    : sort === "outliers" ? [...analytics.videos].filter((video) => video.outlier != null).sort((a, b) => (b.outlier || 0) - (a.outlier || 0))
    : analytics.videos, [analytics.videos, sort]);
  const projectOptions = useMemo(() => [{ value: "", label: "No project" }, ...projects.map((project) => ({ value: project.id, label: project.name }))], [projects]);
  const tabs: Array<{ value: Tab; label: string }> = [{ value: "overview", label: "Overview" }, { value: "content", label: "Content" }, { value: "audience", label: "Audience" }, { value: "comments", label: "Comments" }, { value: "planner", label: "Planner" }, ...(data?.revenue ? [{ value: "revenue" as Tab, label: "Revenue" }] : [])];
  const shown = tab === "revenue" && !data?.revenue ? "overview" : tab;
  const unit = analytics.series[0]?.unit || "day";
  const waiting = !report ? <p className="muted">Loading…</p> : report.error ? <p className="muted">{report.error}</p> : null;

  const table = <section className="yt__panel">
      <header>
        <strong>Videos <span className="muted">{analytics.videos.length}</span></strong>
        <ClusterSegmentedControl label="Sort videos" value={sort} onChange={setSort} options={[{ value: "recent", label: "Recent" }, { value: "top", label: "Top 28 days" }, { value: "outliers", label: "Outliers" }]} />
      </header>
      <div className="yt__table" role="table" aria-label="Videos">
        <div role="row" className="yt__row yt__row--head"><span role="columnheader">Video</span><span role="columnheader">Views</span><span role="columnheader" title="Views in the first 7 days, against your usual first week">First week</span><span role="columnheader" title="Thumbnail click-through rate, 28 days">CTR</span><span role="columnheader">Avg viewed</span><span role="columnheader">Project</span></div>
        {videos.map((video) => <div role="row" className="yt__row" key={video.videoId}>
          <button type="button" role="cell" className="yt__video" onClick={() => { setOpen(video); document.querySelector(".yt__body")?.scrollTo({ top: 0 }); }}>
            {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="yt__thumb" />}
            <span><strong>{video.title}</strong><small>{[video.publishedAt ? new Date(video.publishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null, video.durationSeconds ? duration(video.durationSeconds) : null, video.privacyStatus && video.privacyStatus !== "public" ? video.privacyStatus : null].filter(Boolean).join(" · ")}</small></span>
          </button>
          <span role="cell">{compact(video.views)}</span>
          <span role="cell" className="yt__first">{video.views7d == null ? "—" : compact(video.views7d)}<OutlierBadge score={video.outlier} settled={video.earlyFinal} /></span>
          <span role="cell">{video.ctr28d ? `${video.ctr28d.toFixed(1)}%` : "—"}</span>
          <span role="cell">{video.avgViewPercent28d ? `${Math.round(video.avgViewPercent28d)}%` : "—"}</span>
          <span role="cell"><ClusterSelect ariaLabel={`Project for ${video.title}`} value={video.projectId || ""} onChange={(value) => onLinkProject(video, value)} options={projectOptions} /></span>
        </div>)}
      </div>
    </section>;

  if (open) return <VideoAnalytics video={open} typicalFirstWeek={analytics.typicalFirstWeek} onBack={() => setOpen(null)} />;

  return <>
    <ClusterSegmentedControl label="Section" value={shown} onChange={setTab} options={tabs} />
    {shown === "overview" ? <>
      <div className="yt__tiles">
        <Tile label="Views" value={compact(current.views)} current={current.views} previous={previous ? previous.views : undefined} />
        <Tile label="Watch hours" value={compact(current.watchHours)} current={current.watchHours} previous={previous ? previous.watchHours : undefined} />
        <Tile label="Subscribers" value={`${current.subscribers >= 0 ? "+" : ""}${compact(current.subscribers)}`} current={current.subscribers} previous={previous ? previous.subscribers : undefined} />
        <Tile label="Avg view" value={duration(current.avgViewSeconds)} current={current.avgViewSeconds} previous={previous ? previous.avgViewSeconds : undefined} />
      </div>
      <section className="yt__panel">
        <header>
          <ClusterSegmentedControl label="Chart" value={metric} onChange={setMetric} options={[{ value: "views", label: "Views" }, { value: "watchMinutes", label: "Watch time" }, { value: "subscribers", label: "Subscribers" }]} />
          <small>{unit === "day" ? "" : unit === "week" ? "By week · " : "By month · "}Through {new Date(`${analytics.lastDay}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })}</small>
        </header>
        <Columns rows={analytics.series.map((row) => ({ day: row.day, value: row[metric] }))} unit={unit} format={(value) => metric === "watchMinutes" ? `${compact(Math.round(value / 60))} h` : compact(value)} />
      </section>
      {data ? <DiscoveryPanels report={data} /> : waiting}
    </> : shown === "content" ? data ? <ContentPanels report={data}>{table}</ContentPanels> : <>{waiting}{table}</>
    : shown === "audience" ? data ? <AudiencePanels report={data} /> : waiting
    : shown === "comments" ? <CommentsInbox channelId={analytics.channel.id} canEdit={canEdit} />
    : shown === "planner" ? <UploadPlanner videos={analytics.videos} typicalFirstWeek={analytics.typicalFirstWeek} />
    : data?.revenue ? <RevenuePanels report={data} /> : null}
  </>;
}

function YouTubeSetup({ initial, onSaved }: { initial: { clientId: string; redirectUri: string } | null; onSaved: () => void }) {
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
      <li>In Google Cloud, turn on the <b>YouTube Data API v3</b> and <b>YouTube Analytics API</b>.</li>
      <li>Create an OAuth client of type <b>Web application</b> and add this redirect URI:</li>
    </ol>
    <label><span>Redirect URI</span><div className="yt__copy"><ClusterTextInput value={redirectUri} onChange={(event) => setRedirectUri(event.target.value)} /><ClusterButton size="compact" variant="quiet" onClick={() => void navigator.clipboard.writeText(redirectUri)}>Copy</ClusterButton></div></label>
    <label><span>Client ID</span><ClusterTextInput value={clientId} onChange={(event) => setClientId(event.target.value)} placeholder="…apps.googleusercontent.com" /></label>
    <label><span>Client secret</span><ClusterTextInput type="password" value={clientSecret} onChange={(event) => setClientSecret(event.target.value)} placeholder={initial?.clientId ? "Saved" : ""} autoComplete="off" /></label>
    {error ? <p className="yt__bad" role="alert">{error}</p> : null}
    <ClusterButton variant="primary" disabled={saving || !clientId.trim() || (!clientSecret.trim() && !initial?.clientId)} onClick={() => void save()}>Save</ClusterButton>
  </section>;
}
