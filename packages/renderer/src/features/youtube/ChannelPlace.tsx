import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "../../core/api";
import { compact, Delta, Sparkline } from "../../components/ClusterCharts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { DashboardLoadingState } from "../../components/LoadingState";
import { BulkDialog, Checkup, EditsStrip, type Change } from "./ChannelEdits";
import { ChannelPlaylists } from "./ChannelPlaylists";
import { ChannelResearch } from "./ChannelResearch";
import { ChannelSetup } from "./ChannelSetup";
import { NextEpisodeDialog } from "./NextEpisode";
import { PublishDialog } from "./PublishDialog";
import { AudiencePanels, ContentPanels, DiscoveryPanels, RevenuePanels, type ChannelReport } from "./YouTubeAnalyticsTabs";
import { VideoAnalytics } from "./YouTubeInsights";
import { ChannelOverview } from "./YouTubeOverview";
import { YouTubeSetup } from "./YouTubeSetup";
import { SponsorsPanel } from "./YouTubeSponsors";
import { ReconnectToEdit, UploadsStrip } from "./YouTubeStudio";
import { VideoLibrary } from "./YouTubeVideos";
import { CommentsInbox, UploadPlanner } from "./YouTubeWorkTabs";
import { CHANNEL_TABS, problem, send, useChannelHub, type ChannelCard, type ChannelsOverview, type ChannelTab, type Idea, type Series } from "./channel-data";
import { YouTubeErrorText } from "./youtube-errors";
import { CHANNEL_VIDEO_OPEN_EVENT, takePendingChannelVideo } from "./youtube-navigation";
import { shortDate, type Analytics, type Live, type Video } from "./youtube-types";
import "./youtube.css";
import "./channel-hub.css";

const LABEL: Record<ChannelTab, string> = { projects: "Projects", analytics: "Analytics", videos: "Videos", playlists: "Playlists", comments: "Comments", research: "Research", sponsors: "Sponsors", setup: "Setup" };
type Range = "7" | "28" | "90" | "365" | "0";
const RANGES: Array<{ value: Range; label: string }> = [{ value: "7", label: "7D" }, { value: "28", label: "28D" }, { value: "90", label: "90D" }, { value: "365", label: "1Y" }, { value: "0", label: "All" }];

export async function connectChannel() { window.location.assign((await send<{ url: string }>("/api/youtube/connect", "POST")).url); }

/** Every channel side by side; open one to work on it. */
export function ChannelsPlace({ overview, onOpen, onReload }: { overview: ChannelsOverview | null; onOpen: (channelId: string, tab?: ChannelTab) => void; onReload: () => void }) {
  const [error, setError] = useState("");
  const connect = () => void connectChannel().catch((cause) => setError(problem(cause)));
  if (!overview) return <DashboardLoadingState label="Loading channels" />;
  if (!overview.configured) return <div className="yt__body">{overview.canManage ? <YouTubeSetup initial={overview.setup} onSaved={onReload} /> : <p className="yt__empty">YouTube isn't set up yet. An admin can connect the studio's channel.</p>}</div>;
  return <div className="yt__body">{error ? <p className="yt__error" role="alert">{error}</p> : null}
    <ul className="ch-channels">{overview.channels.map((channel) => { const { numbers } = channel; return <li key={channel.id}><button type="button" onClick={() => onOpen(channel.id)} aria-label={`Open ${channel.name}`} />
      <header>{channel.thumbnailUrl ? <img src={channel.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : <span className="yt__avatar"><ClusterIcon name="video" /></span>}<div><strong>{channel.name}{channel.isMain ? <i title="Main channel"><ClusterIcon name="star-filled" /></i> : null}</strong><small>{[channel.internalName ? channel.title : channel.handle, channel.subscriberCount != null ? `${compact(channel.subscriberCount)} subscribers` : null].filter(Boolean).join(" · ")}</small></div></header>
      <div className="ch-channels__views"><span><b>{compact(numbers.views)}</b><small>views, 28 days</small><Delta now={numbers.views} before={numbers.before ?? undefined} /></span><Sparkline values={numbers.daily} /></div>
      <div className="ch-facts"><span><b>{numbers.subscribers >= 0 ? "+" : ""}{compact(numbers.subscribers)}</b>subscribers</span><span><b>{numbers.working}</b>in the works</span><span data-tone={numbers.questions ? "warn" : undefined}><b>{numbers.questions}</b>question{numbers.questions === 1 ? "" : "s"}</span></div>
      <footer>{channel.status === "reauth" ? <span className="yt__bad">Needs reconnecting</span> : numbers.next ? <><ClusterIcon name="clock" /><span>{numbers.next.title}</span><small>{shortDate(numbers.next.publishAt)}</small></> : numbers.latest ? <>{numbers.latest.thumbnailUrl ? <img src={numbers.latest.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : null}<span>{numbers.latest.title}</span><small>{compact(numbers.latest.views)}</small></> : <small>No videos yet</small>}</footer></li>; })}
      {overview.canManage ? <li className="ch-channels__add"><button type="button" onClick={connect}><ClusterIcon name="plus" />{overview.channels.length ? "Connect another" : "Connect a channel"}</button></li> : null}</ul></div>;
}

/** One channel: its projects, and everything about it on YouTube. */
export function ChannelPlace({ channel, overview, tab, onTab, projects, currentUserId, children, onReload, onOpenProject, onProjectMade }: { channel: ChannelCard; overview: ChannelsOverview; tab: ChannelTab; onTab: (tab: ChannelTab) => void; projects: Array<{ id: string; name: string; channelId?: string | null }>; currentUserId: string; children: ReactNode; onReload: () => void; onOpenProject: (id: string) => void; onProjectMade: (id: string) => void }) {
  const { canEdit, canManage } = overview, canWrite = canManage && channel.canWrite;
  const [range, setRange] = useState<Range>("28"), [view, setView] = useState<"overview" | "audience" | "times" | "revenue">("overview"), [list, setList] = useState<"all" | "checkup">("all"), [analytics, setAnalytics] = useState<Analytics | null>(null), [report, setReport] = useState<{ key: string; data: ChannelReport | null; error: string } | null>(null), [live, setLive] = useState<{ channelId: string; data: Live } | null>(null);
  const [reload, setReload] = useState(0), [busy, setBusy] = useState(false), [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null), [openId, setOpenId] = useState<string | null>(null), [uploading, setUploading] = useState(false), [uploads, setUploads] = useState(0), [edits, setEdits] = useState(0), [bulk, setBulk] = useState<{ videoIds: string[]; change?: Change } | null>(null), [next, setNext] = useState<{ series: Series | null; idea?: Idea } | null>(null);
  const [wanted, setWanted] = useState<string | null>(() => takePendingChannelVideo()), { hub, reload: reloadHub } = useChannelHub(channel.id), needsVideos = tab !== "projects" || Boolean(wanted);
  useEffect(() => { const onOpen = () => setWanted(takePendingChannelVideo()); window.addEventListener(CHANNEL_VIDEO_OPEN_EVENT, onOpen); return () => window.removeEventListener(CHANNEL_VIDEO_OPEN_EVENT, onOpen); }, []);
  useEffect(() => { setOpenId(null); setAnalytics(null); setNotice(null); }, [channel.id]);
  useEffect(() => {
    if (!needsVideos) return;
    let current = true;
    api<Analytics>(`/api/youtube/channels/${channel.id}/analytics?days=${range}`).then((result) => { if (current) setAnalytics(result); }).catch((cause) => { if (current) setNotice({ tone: "error", text: problem(cause) }); });
    return () => { current = false; };
  }, [channel.id, range, reload, needsVideos]);
  const wantsReport = tab === "analytics" || tab === "videos";
  useEffect(() => {
    if (!wantsReport) return;
    let current = true; const key = `${channel.id}:${range}`;
    api<ChannelReport>(`/api/youtube/channels/${channel.id}/insights?days=${range}`).then((data) => { if (current) setReport({ key, data, error: "" }); }).catch((cause) => { if (current) setReport({ key, data: null, error: problem(cause) }); });
    return () => { current = false; };
  }, [channel.id, range, reload, wantsReport]);
  // Counted hourly on the server; a look every ten minutes keeps an open page current.
  useEffect(() => {
    if (!wantsReport) return;
    let current = true;
    const load = () => { if (document.visibilityState === "visible") void api<Live>(`/api/youtube/channels/${channel.id}/live`).then((data) => { if (current) setLive({ channelId: channel.id, data }); }).catch(() => undefined); };
    load(); const timer = window.setInterval(load, 10 * 60_000);
    return () => { current = false; window.clearInterval(timer); };
  }, [channel.id, reload, wantsReport]);
  const changed = useCallback(() => setReload((value) => value + 1), []);
  const show = useCallback((videoId: string) => { setOpenId(videoId); document.querySelector(".ch-place")?.scrollIntoView({ block: "start" }); }, []);
  useEffect(() => { if (wanted && analytics?.videos.some((video) => video.videoId === wanted)) { onTab("videos"); show(wanted); setWanted(null); } }, [wanted, analytics, show, onTab]);
  async function sync() {
    setBusy(true);
    try { const result = await send<{ videos: number }>(`/api/youtube/channels/${channel.id}/sync`, "POST"); setNotice({ tone: "ok", text: `Synced ${result.videos} videos.` }); changed(); void reloadHub(); } catch (cause) { setNotice({ tone: "error", text: problem(cause) }); }
    finally { setBusy(false); onReload(); }
  }
  async function linkProject(video: Video, projectId: string) {
    setAnalytics((current) => current ? { ...current, videos: current.videos.map((row) => row.videoId === video.videoId ? { ...row, projectId: projectId || null } : row) } : current);
    await send(`/api/youtube/videos/${video.videoId}`, "PATCH", { projectId: projectId || null }).catch((cause) => setNotice({ tone: "error", text: problem(cause) }));
  }
  const mine = analytics?.channel.id === channel.id ? analytics : null, data = report?.key === `${channel.id}:${range}` ? report.data : null, now = live?.channelId === channel.id ? live.data : null, open = openId ? mine?.videos.find((video) => video.videoId === openId) || null : null, waiting = !report ? <p className="muted">Loading…</p> : report.error ? <p className="muted">{report.error}</p> : null;
  const go = (value: ChannelTab) => { setOpenId(null); onTab(value); };
  const body = tab === "projects" ? children
    : tab === "setup" ? <ChannelSetup channel={channel} hub={hub} projects={projects} canEdit={canEdit} canManage={canManage} onHub={() => void reloadHub()} onChannels={onReload} onNext={(series) => setNext({ series })} onEdit={() => setEdits((value) => value + 1)} onOpenProject={onOpenProject} />
    : tab === "research" && !open ? <ChannelResearch channelId={channel.id} hub={hub} canEdit={canEdit} onHub={() => void reloadHub()} onProject={(idea) => setNext({ series: null, idea })} onOpenVideo={show} />
    : tab === "comments" ? <CommentsInbox channelId={channel.id} canEdit={canEdit} canReply={canWrite} projects={projects} onIdea={() => void reloadHub()} />
    : !mine ? <p className="muted">Loading…</p>
    : open ? <VideoAnalytics key={open.videoId} video={open} channel={channel} canEdit={canEdit} canManage={canManage} projects={projects} typicalFirstWeek={mine.typicalFirstWeek} onBack={() => setOpenId(null)} onChanged={changed} />
    : tab === "playlists" ? <ChannelPlaylists channelId={channel.id} videos={mine.videos} canWrite={canWrite} days={Number(range)} onOpenVideo={show} />
    : tab === "sponsors" ? <SponsorsPanel projects={projects} videos={mine.videos} />
    : tab === "videos" ? <>
      {canManage && !channel.canWrite ? <ReconnectToEdit what="Editing and uploading" /> : null}
      {list === "checkup" ? <><div className="yt__bar"><button type="button" className="ch-back" onClick={() => setList("all")}><ClusterIcon name="chevron-left" />Videos</button></div><Checkup channelId={channel.id} canWrite={canWrite} refresh={reload} onFix={(videoIds, change) => setBulk({ videoIds, change })} onOpen={show} /></>
        : <><VideoLibrary videos={mine.videos} live={now} projects={projects} onLinkProject={(video, projectId) => void linkProject(video, projectId)} onOpen={(video) => show(video.videoId)} onUpload={canWrite ? () => setUploading(true) : undefined} onCheckup={() => setList("checkup")} onChange={canWrite ? (videoIds) => setBulk({ videoIds }) : undefined} />{data ? <ContentPanels report={data} /> : waiting}</>}
    </>
    : <>
      <div className="yt__bar"><ClusterSegmentedControl label="Analytics" value={view === "revenue" && !data?.revenue ? "overview" : view} onChange={setView} options={[{ value: "overview", label: "Overview" }, { value: "audience", label: "Audience" }, { value: "times", label: "Best times" }, ...(data?.revenue ? [{ value: "revenue" as const, label: "Revenue" }] : [])]} /><span className="yt__barend"><ClusterSegmentedControl label="Range" value={range} onChange={setRange} options={RANGES} /></span></div>
      {view === "audience" ? data ? <AudiencePanels report={data} /> : waiting : view === "times" ? <UploadPlanner channelId={channel.id} canEdit={canEdit} canManage={canManage} videos={mine.videos} typicalFirstWeek={mine.typicalFirstWeek} /> : view === "revenue" && data?.revenue ? <RevenuePanels report={data} />
        : <ChannelOverview analytics={mine} report={data} live={now} onOpen={show} onTab={() => go("comments")}>{data ? <DiscoveryPanels report={data} /> : waiting}</ChannelOverview>}
    </>;
  return <div className="ch-place yt__body">
    <div className="ch-bar"><ClusterSegmentedControl label="Channel" value={tab} onChange={go} options={CHANNEL_TABS.map((value) => ({ value, label: value === "comments" && channel.numbers.questions ? `${LABEL[value]} ${compact(channel.numbers.questions)}` : LABEL[value] }))} />
      <span className="ch-bar__end"><small title={channel.lastError || undefined} data-bad={channel.status !== "active" || undefined}>{channel.status === "reauth" ? "Needs reconnecting" : channel.status === "error" ? channel.lastError ? <YouTubeErrorText text={channel.lastError} /> : "Last sync failed" : channel.lastSyncedAt ? `Synced ${new Date(channel.lastSyncedAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : "Syncing…"}</small>
        {channel.status === "reauth" && canManage ? <ClusterButton size="compact" variant="primary" onClick={() => void connectChannel().catch((cause) => setNotice({ tone: "error", text: problem(cause) }))}>Reconnect</ClusterButton> : null}
        <ClusterActionMenu label={channel.name} iconOnly items={[...(canManage ? [{ id: "sync", label: busy ? "Syncing…" : "Sync now", icon: "download" as const, disabled: busy, onSelect: () => void sync() }] : []), { id: "open", label: "Open on YouTube", icon: "play", onSelect: () => void window.open(`https://www.youtube.com/channel/${channel.channelId}`, "_blank", "noopener,noreferrer") }, { id: "studio", label: "Open YouTube Studio", icon: "pen", onSelect: () => void window.open(`https://studio.youtube.com/channel/${channel.channelId}`, "_blank", "noopener,noreferrer") }]} /></span></div>
    {notice ? <p className={`yt__notice yt__notice--${notice.tone}`} role="status"><span><YouTubeErrorText text={notice.text} /></span><button type="button" aria-label="Dismiss" onClick={() => setNotice(null)}><ClusterIcon name="close" /></button></p> : null}
    <UploadsStrip channelId={channel.id} refresh={uploads} canManage={canManage} onFinished={changed} /><EditsStrip channelId={channel.id} runningOnly={tab !== "videos" && tab !== "setup"} refresh={edits} canManage={canManage} onFinished={() => { changed(); void reloadHub(); }} />
    {body}
    {uploading ? <PublishDialog channel={{ id: channel.id, title: channel.title }} projects={projects.filter((project) => project.channelId === channel.id)} onClose={() => setUploading(false)} onStarted={() => { setUploading(false); setUploads((value) => value + 1); }} /> : null}
    {bulk ? <BulkDialog channelId={channel.id} videoIds={bulk.videoIds} start={bulk.change} hub={hub} onClose={() => setBulk(null)} onStarted={() => { setBulk(null); setEdits((value) => value + 1); }} /> : null}
    {next ? <NextEpisodeDialog channelId={channel.id} series={next.series} idea={next.idea} all={hub?.series || []} currentUserId={currentUserId} onClose={() => setNext(null)} onMade={(projectId) => { setNext(null); void reloadHub(); onProjectMade(projectId); }} /> : null}
  </div>;
}
