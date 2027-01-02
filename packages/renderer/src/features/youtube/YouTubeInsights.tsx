import { HourBars, type Hour, compact } from "../../components/ClusterCharts";
import { SOURCE, sourceColor } from "./youtube-source-colors";
import { useCallback, useEffect, useState } from "react";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { AudiencePanels, Bars, duration, Tile, type ChannelReport } from "./YouTubeAnalyticsTabs";
import { CommentsInbox, PublishChecklist } from "./YouTubeWorkTabs";
import { VideoDetailsEditor } from "./YouTubeStudio";
import { VideoTimeline, type Timeline } from "./YouTubeTimeline";
import { dateTime, type Channel, type Video } from "./youtube-types";
import { VariantTests } from "./YouTubeChannelWork";
import { ScriptRetention } from "./ScriptRetention";
import { VideoWorkshop } from "./VideoWorkshop";
import { LibraryIcon } from "../../components/LibraryIcon";
import { api, apiErrorPresentation } from "../../core/api";

type Traffic = { source: string; views: number; watchMinutes: number };
type Search = { term: string; views: number };
type Retention = { at: number; watching: number; relative: number };
type VideoReport = Pick<ChannelReport, "demographics" | "countries" | "devices" | "os" | "playback" | "subscribed" | "sharing"> & {
  retention: Retention[]; traffic: Traffic[]; search: Search[]; totals: Record<string, number> | null;
};

/** A first week compared with the channel's usual first week. */
export function OutlierBadge({ score, settled }: { score: number | null; settled: boolean }) {
  if (score == null) return null;
  const tone = score >= 2 ? "hot" : score >= 1.2 ? "up" : score <= 0.6 ? "down" : "flat";
  return <span className="yt__outlier" data-tone={tone} title={`${settled ? "First week" : "So far"}: ${score}× your usual first week`}>{score}×</span>;
}

function Searches({ rows }: { rows: Search[] }) {
  if (!rows.length) return <p className="muted">No YouTube search views yet.</p>;
  return <ol className="yt__terms">{rows.slice(0, 12).map((row) => <li key={row.term}><span>{row.term}</span><b>{compact(row.views)}</b></li>)}</ol>;
}

function RetentionCurve({ points }: { points: Retention[] }) {
  if (points.length < 2) return <p className="muted">Not enough views for a retention curve yet.</p>;
  const width = 600, height = 160;
  const peak = Math.max(1, ...points.map((point) => point.watching));
  const path = points.map((point, index) => `${index ? "L" : "M"}${(point.at * width).toFixed(1)},${(height - (point.watching / peak) * height).toFixed(1)}`).join(" ");
  const half = points.reduce((best, point) => Math.abs(point.at - 0.5) < Math.abs(best.at - 0.5) ? point : best, points[0]);
  return <figure className="yt__retention">
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`Retention: ${Math.round(half.watching * 100)}% still watching halfway`}>
      <path d={`${path} L${width},${height} L0,${height} Z`} className="yt__retention-fill" />
      <path d={path} className="yt__retention-line" />
    </svg>
    <figcaption><span>Start</span><span>{Math.round(half.watching * 100)}% still watching halfway</span><span>End</span></figcaption>
  </figure>;
}

type VideoTab = "stats" | "details" | "workshop" | "comments";

/** One video, full page: where it is, how it's doing, its details on YouTube and its comments. */
export function VideoAnalytics({ video, channel, canEdit, canManage, projects, typicalFirstWeek, onBack, onChanged }: { video: Video; channel: Channel; canEdit: boolean; canManage: boolean; projects: Array<{ id: string; name: string }>; typicalFirstWeek: number | null; onBack: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<VideoTab>("stats");
  const [hours, setHours] = useState<{ since: string | null; hours: Hour[] } | null>(null);
  const [timeline, setTimeline] = useState<Timeline | null>(null);
  const loadTimeline = useCallback(() => { if (video.projectId) void api<{ plan: { timeline: Timeline } | null }>(`/api/projects/${encodeURIComponent(video.projectId)}/channel`).then((result) => setTimeline(result.plan?.timeline || null)).catch(() => setTimeline(null)); }, [video.projectId]);
  useEffect(loadTimeline, [loadTimeline]);
  useEffect(() => { let live = true; api<{ since: string | null; hours: Hour[] }>(`/api/youtube/videos/${video.videoId}/live`).then((result) => { if (live) setHours(result); }).catch(() => undefined); return () => { live = false; }; }, [video.videoId]);

  const [data, setData] = useState<VideoReport | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setData(null); setError("");
    api<VideoReport>(`/api/youtube/videos/${video.videoId}/insights`)
      .then((result) => { if (live) setData(result); })
      .catch((cause) => { if (live) setError(apiErrorPresentation(cause).message); });
    return () => { live = false; };
  }, [video.videoId]);
  useEffect(() => {
    // Capture phase: the shell's own Escape shortcut runs first otherwise. Dialogs, menus and fields keep their Escape.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (tab === "details" || target?.closest("input, textarea, select, [contenteditable='true']") || document.querySelector("[role='dialog'], [role='menu'], [role='listbox'], [aria-modal='true']")) return;
      onBack();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onBack, tab]);
  const totals = data?.totals;
  const net = totals ? totals.subscribersGained - totals.subscribersLost : 0;
  return <>
    <header className="yt__videohead">
      <button type="button" className="yt__back" onClick={onBack} aria-label="Back to channel"><LibraryIcon set="tabler" name="chevron-left" /></button>
      {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : <span className="yt__thumb" />}
      <div>
        <strong>{video.title}</strong>
        <span>{[video.publishAt && new Date(video.publishAt).getTime() > Date.now() ? `Goes public ${dateTime(video.publishAt)}` : video.publishedAt ? new Date(video.publishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null, video.privacyStatus && video.privacyStatus !== "public" && !video.publishAt ? video.privacyStatus.charAt(0).toUpperCase() + video.privacyStatus.slice(1) : null, video.durationSeconds ? duration(video.durationSeconds) : null, `${compact(video.views)} views`].filter(Boolean).join(" · ")}</span>
        <a href={`https://www.youtube.com/watch?v=${video.videoId}`} target="_blank" rel="noreferrer" className="yt__open">Open on YouTube <LibraryIcon set="tabler" name="external-link" /></a>
      </div>
      <ClusterSegmentedControl<VideoTab> label="Video" value={tab} onChange={setTab} options={[{ value: "stats", label: "Analytics" }, ...(canManage ? [{ value: "details" as VideoTab, label: "Details" }] : []), ...(video.projectId && canEdit ? [{ value: "workshop" as VideoTab, label: "Titles and thumbnails" }] : []), { value: "comments", label: "Comments" }]} />
    </header>
    {timeline ? <VideoTimeline timeline={timeline} /> : null}
    {tab === "details" ? <VideoDetailsEditor videoId={video.videoId} channelId={channel.id} thumbnailUrl={video.thumbnailUrl} canWrite={channel.canWrite} onChanged={onChanged} />
    : tab === "workshop" && video.projectId ? <VideoWorkshop projectId={video.projectId} channel={channel} canEdit={canEdit} video={{ videoId: video.videoId, title: video.title, canWrite: canManage && channel.canWrite }} onSaved={onChanged} />
    : tab === "comments" ? <CommentsInbox channelId={channel.id} videoId={video.videoId} canEdit={canEdit} canReply={canManage && channel.canWrite} projects={projects} />
    : <>
    <div className="yt__tiles yt__tiles--six">
      <Tile label="First 48 hours" value={video.views2d == null ? "—" : compact(video.views2d)} />
      <Tile label={video.earlyFinal ? "First week" : "First week so far"} value={video.views7d == null ? "—" : compact(video.views7d)} note={video.outlier != null ? `${video.outlier}× usual` : typicalFirstWeek ? `Usual ${compact(typicalFirstWeek)}` : undefined} />
      <Tile label="Impressions" value={video.impressions28d ? compact(video.impressions28d) : "—"} note="28 days" />
      <Tile label="Click-through" value={video.ctr28d ? `${video.ctr28d.toFixed(1)}%` : "—"} note="28 days" />
      <Tile label="Avg viewed" value={video.avgViewPercent28d ? `${Math.round(video.avgViewPercent28d)}%` : "—"} note="28 days" />
      <Tile label="Watch time" value={totals ? `${compact(Math.round(totals.estimatedMinutesWatched / 60))} h` : "—"} note="All time" />
    </div>
    {totals ? <div className="yt__tiles yt__tiles--six">
      <Tile label="Likes" value={compact(totals.likes)} note={totals.likes + totals.dislikes ? `${Math.round((totals.likes / (totals.likes + totals.dislikes)) * 100)}% liked` : undefined} />
      <Tile label="Comments" value={compact(totals.comments)} />
      <Tile label="Shares" value={compact(totals.shares)} />
      <Tile label="Saved to playlists" value={compact(totals.videosAddedToPlaylists - totals.videosRemovedFromPlaylists)} />
      <Tile label="Subscribers" value={`${net >= 0 ? "+" : ""}${compact(net)}`} note="All time" />
      <Tile label="Avg view" value={duration(totals.averageViewDuration)} />
    </div> : null}
    <div className="yt__grid">
      {hours?.since ? <section className="yt__panel"><header><strong>Last 48 hours</strong><small>{compact(hours.hours.reduce((sum, hour) => sum + hour.views, 0))} views</small></header><HourBars hours={hours.hours} /></section> : null}
      {data ? <section className="yt__panel"><header><strong>Retention</strong></header><RetentionCurve points={data.retention} /></section> : null}
      <PublishChecklist videoId={video.videoId} />
      <VariantTests videoId={video.videoId} />
    </div>
    {video.projectId ? <ScriptRetention videoId={video.videoId} canWrite={canManage && channel.canWrite} /> : null}
    {error ? <p className="muted">{error}</p> : !data ? <p className="muted">Loading…</p> : <>
      <div className="yt__grid">
        <section className="yt__panel"><header><strong>Traffic sources</strong></header><Bars rows={data.traffic.map((row) => ({ label: SOURCE(row.source), value: row.views, color: sourceColor(row.source) }))} /></section>
        <section className="yt__panel"><header><strong>YouTube searches</strong><small>28 days</small></header><Searches rows={data.search} /></section>
      </div>
      <AudiencePanels report={data} />
    </>}
    </>}
  </>;
}
