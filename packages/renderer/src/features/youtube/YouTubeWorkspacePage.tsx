import { useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { DashboardLoadingState } from "../../components/LoadingState";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { VideoAnalytics } from "./YouTubeInsights";
import { ChannelOverview } from "./YouTubeOverview";
import { UploadDialog, UploadsStrip, ReconnectToEdit } from "./YouTubeStudio";
import { VideoLibrary } from "./YouTubeVideos";
import { ProductionPlans } from "./YouTubeChannelWork";
import type { Analytics, Channel, Live, Tab, Video } from "./youtube-types";
import { CommentsInbox, UploadPlanner } from "./YouTubeWorkTabs";
import { SponsorsPanel } from "./YouTubeSponsors";
import { CHANNEL_VIDEO_OPEN_EVENT, takePendingChannelVideo } from "./youtube-navigation";
import { AudiencePanels, ContentPanels, DiscoveryPanels, RevenuePanels, type ChannelReport } from "./YouTubeAnalyticsTabs";
import { YouTubeErrorText } from "./youtube-errors";
import { YouTubeSetup } from "./YouTubeSetup";
import "./youtube.css";

type Overview = { configured: boolean; canManage: boolean; canEdit: boolean; setup: { clientId: string; redirectUri: string } | null; channels: Channel[] };
type Range = "7" | "28" | "90" | "365" | "0";
const RANGES: Array<{ value: Range; label: string }> = [{ value: "7", label: "7D" }, { value: "28", label: "28D" }, { value: "90", label: "90D" }, { value: "365", label: "1Y" }, { value: "0", label: "All" }];

const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);

/** Connected channels, how they're doing, and which project each video came from. */
export function YouTubeWorkspacePage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [channelId, setChannelId] = useState("");
  const [range, setRange] = useState<Range>("28");
  const [analytics, setAnalytics] = useState<Analytics | null>(null);
  const [report, setReport] = useState<{ key: string; data: ChannelReport | null; error: string } | null>(null);
  const [live, setLive] = useState<{ channelId: string; data: Live } | null>(null);
  const [reload, setReload] = useState(0);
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
  }, [channelId, range, overview, reload]);

  // Counted hourly on the server; a look every ten minutes keeps an open page current.
  useEffect(() => {
    if (!channelId) return;
    let current = true;
    const load = () => { if (document.visibilityState === "visible") void api<Live>(`/api/youtube/channels/${channelId}/live`).then((data) => { if (current) setLive({ channelId, data }); }).catch(() => undefined); };
    load();
    const timer = window.setInterval(load, 10 * 60_000);
    return () => { current = false; window.clearInterval(timer); };
  }, [channelId, reload, overview]);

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

  async function linkProject(video: Video, projectId: string) {
    setAnalytics((current) => current ? { ...current, videos: current.videos.map((row) => row.videoId === video.videoId ? { ...row, projectId: projectId || null } : row) } : current);
    await api(`/api/youtube/videos/${video.videoId}`, { method: "PATCH", body: JSON.stringify({ projectId: projectId || null }) }).catch((cause) => setNotice({ tone: "error", text: apiErrorPresentation(cause).message }));
  }

  const channel = overview?.channels.find((entry) => entry.id === channelId) || null;

  return <main className="yt" aria-label="Channels">
    <ToolPageHeader title="Channels" actions={overview?.configured && overview.channels.length ? <div className="yt__actions">
      {overview.channels.length > 1 ? <ClusterSelect ariaLabel="Channel" value={channelId} onChange={setChannelId} options={overview.channels.map((entry) => ({ value: entry.id, label: entry.title }))} /> : null}
      <ClusterSegmentedControl label="Range" value={range} onChange={setRange} options={RANGES} />
      {overview.canManage ? <>
        <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void sync()}>Refresh</ClusterButton>
        <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void connect()}>Add channel</ClusterButton>
      </> : null}
    </div> : null} />
    <section className="yt__body">
      {notice ? <p className={`yt__notice yt__notice--${notice.tone}`} role="status"><span><YouTubeErrorText text={notice.text} /></span><button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><ClusterIcon name="close" /></button></p> : null}
      {!overview ? notice ? null : <DashboardLoadingState label="Loading channels" />
        : !overview.configured ? overview.canManage ? <YouTubeSetup initial={overview.setup} onSaved={() => void loadOverview()} /> : <p className="yt__empty">YouTube isn't set up yet. An admin can connect the studio's channel.</p>
        : !overview.channels.length ? <div className="yt__empty">
          <p>No channels connected.</p>
          {overview.canManage ? <ClusterButton variant="primary" disabled={busy} onClick={() => void connect()}>Connect a channel</ClusterButton> : null}
        </div>
        : channel ? <>
          <ChannelHeader channel={channel} canManage={overview.canManage} onReconnect={() => void connect()} />
          {analytics && analytics.channel.id === channel.id ? <ChannelAnalytics analytics={analytics} canEdit={overview.canEdit} canManage={overview.canManage} live={live?.channelId === channel.id ? live.data : null} onChanged={() => setReload((value) => value + 1)} report={report?.key === `${channel.id}:${range}` ? report : null} projects={projects} onLinkProject={linkProject} /> : null}
        </> : null}
    </section>
  </main>;
}

function ChannelHeader({ channel, canManage, onReconnect }: { channel: Channel; canManage: boolean; onReconnect: () => void }) {
  return <div className="yt__channel">
    {channel.thumbnailUrl ? <img src={channel.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : <span className="yt__avatar"><ClusterIcon name="video" /></span>}
    <div>
      <strong>{channel.title}</strong>
      <span>{[channel.handle, channel.subscriberCount != null ? `${compact(channel.subscriberCount)} subscribers` : null, channel.videoCount != null ? `${compact(channel.videoCount)} videos` : null].filter(Boolean).join(" · ")}</span>
    </div>
    <span className="yt__sync">{channel.status === "reauth" ? <><span className="yt__bad">Needs reconnecting</span>{canManage ? <ClusterButton size="compact" variant="primary" onClick={onReconnect}>Reconnect</ClusterButton> : null}</>
      : channel.status === "error" ? <span className="yt__bad" title={channel.lastError || ""}>{channel.lastError ? <YouTubeErrorText text={channel.lastError} /> : "Last sync failed"}</span>
      : channel.lastSyncedAt ? `Synced ${new Date(channel.lastSyncedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "Syncing…"}</span>
  </div>;
}

function ChannelAnalytics({ analytics, canEdit, canManage, live, report, projects, onLinkProject, onChanged }: { analytics: Analytics; canEdit: boolean; canManage: boolean; live: Live | null; report: { data: ChannelReport | null; error: string } | null; projects: Array<{ id: string; name: string }>; onLinkProject: (video: Video, projectId: string) => void; onChanged: () => void }) {
  const [tab, setTab] = useState<Tab>("overview");
  const [openId, setOpenId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploads, setUploads] = useState(0);
  // An Inbox alert can ask for one video's page.
  const [wanted, setWanted] = useState<string | null>(() => takePendingChannelVideo());
  useEffect(() => {
    const onOpen = () => setWanted(takePendingChannelVideo());
    window.addEventListener(CHANNEL_VIDEO_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(CHANNEL_VIDEO_OPEN_EVENT, onOpen);
  }, []);
  const show = useCallback((videoId: string) => { setOpenId(videoId); document.querySelector(".yt__body")?.scrollIntoView({ block: "start" }); }, []);
  useEffect(() => {
    if (wanted && analytics.videos.some((candidate) => candidate.videoId === wanted)) { show(wanted); setWanted(null); }
  }, [wanted, analytics.videos, show]);
  const channel = analytics.channel;
  const open = openId ? analytics.videos.find((video) => video.videoId === openId) || null : null;
  const back = useCallback(() => setOpenId(null), []);
  const data = report?.data || null;
  const tabs: Array<{ value: Tab; label: string }> = [{ value: "overview", label: "Overview" }, { value: "content", label: "Videos" }, { value: "audience", label: "Audience" }, { value: "comments", label: "Comments" }, { value: "planner", label: "Planner" }, { value: "sponsors", label: "Sponsors" }, ...(data?.revenue ? [{ value: "revenue" as Tab, label: "Revenue" }] : [])];
  const shown = tab === "revenue" && !data?.revenue ? "overview" : tab;
  const waiting = !report ? <p className="muted">Loading…</p> : report.error ? <p className="muted">{report.error}</p> : null;

  if (open) return <VideoAnalytics key={open.videoId} video={open} channel={channel} canEdit={canEdit} canManage={canManage} projects={projects} typicalFirstWeek={analytics.typicalFirstWeek} onBack={back} onChanged={onChanged} />;

  return <>
    <ClusterSegmentedControl label="Section" value={shown} onChange={setTab} options={tabs} />
    <UploadsStrip channelId={channel.id} refresh={uploads} canManage={canManage} onFinished={onChanged} />
    {shown === "overview" ? <ChannelOverview analytics={analytics} report={data} live={live} onOpen={show} onTab={setTab}>{data ? <DiscoveryPanels report={data} /> : waiting}</ChannelOverview>
    : shown === "content" ? <>
      {canManage && !channel.canWrite ? <ReconnectToEdit what="Editing and uploading" /> : null}
      <ProductionPlans channelId={channel.id} canEdit={canEdit} canManage={canManage} quiet />
      <VideoLibrary videos={analytics.videos} live={live} projects={projects} onLinkProject={onLinkProject} onOpen={(video) => show(video.videoId)} onUpload={canManage && channel.canWrite ? () => setUploading(true) : undefined} />
      {data ? <ContentPanels report={data} /> : waiting}
    </>
    : shown === "audience" ? data ? <AudiencePanels report={data} /> : waiting
    : shown === "comments" ? <CommentsInbox channelId={channel.id} canEdit={canEdit} canReply={canManage && channel.canWrite} projects={projects} />
    : shown === "sponsors" ? <SponsorsPanel projects={projects} videos={analytics.videos} />
    : shown === "planner" ? <UploadPlanner channelId={channel.id} canEdit={canEdit} canManage={canManage} videos={analytics.videos} typicalFirstWeek={analytics.typicalFirstWeek} />
    : data?.revenue ? <RevenuePanels report={data} /> : null}
    {uploading ? <UploadDialog channelId={channel.id} channelTitle={channel.title} projects={projects} onClose={() => setUploading(false)} onStarted={() => { setUploading(false); setUploads((value) => value + 1); }} /> : null}
  </>;
}
