import { useEffect, useState } from "react";
import { AudiencePanels, Bars, SOURCE, type ChannelReport } from "./YouTubeAnalyticsTabs";
import { ClusterOverlayDrawer, ClusterPanelHeader } from "../../components/ClusterWorkspacePanel";
import { LibraryIcon } from "../../components/LibraryIcon";
import { api, apiErrorPresentation } from "../../core/api";

export type InsightVideo = {
  videoId: string; title: string; publishedAt: string | null; thumbnailUrl: string | null; durationSeconds: number | null;
  views: number; views28d: number; avgViewPercent28d: number; subscribersGained28d: number;
  impressions28d: number; ctr28d: number; views2d: number | null; views7d: number | null; earlyFinal: boolean; outlier: number | null;
};
type Traffic = { source: string; views: number; watchMinutes: number };
type Search = { term: string; views: number };
type Retention = { at: number; watching: number; relative: number };
type VideoReport = Pick<ChannelReport, "demographics" | "countries" | "devices" | "os" | "playback" | "subscribed" | "sharing"> & {
  retention: Retention[]; traffic: Traffic[]; search: Search[]; totals: Record<string, number> | null;
};

export const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);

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

/** One video: how its first week went, reach, retention and how people found it. */
export function VideoScorecard({ video, typicalFirstWeek, onClose }: { video: InsightVideo; typicalFirstWeek: number | null; onClose: () => void }) {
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
  const stat = (label: string, value: string, note?: string) => <div className="yt__stat"><small>{label}</small><b>{value}</b>{note ? <span>{note}</span> : null}</div>;
  return <ClusterOverlayDrawer open label="Video" onClose={onClose} className="yt__drawer" backdropClassName="yt__drawer-scrim" panelClassName="yt__scorecard">
    <ClusterPanelHeader title={video.title} onClose={onClose} detail={<a href={`https://www.youtube.com/watch?v=${video.videoId}`} target="_blank" rel="noreferrer" className="yt__open">Open on YouTube <LibraryIcon set="tabler" name="external-link" /></a>} />
    {video.thumbnailUrl ? <img className="yt__hero" src={video.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : null}
    <div className="yt__stats">
      {stat("First 48 hours", video.views2d == null ? "—" : compact(video.views2d))}
      {stat(video.earlyFinal ? "First week" : "First week so far", video.views7d == null ? "—" : compact(video.views7d), video.outlier != null ? `${video.outlier}× usual` : typicalFirstWeek ? `Usual ${compact(typicalFirstWeek)}` : undefined)}
      {stat("Impressions", video.impressions28d ? compact(video.impressions28d) : "—", "28 days")}
      {stat("Click-through", video.ctr28d ? `${video.ctr28d.toFixed(1)}%` : "—", "28 days")}
      {stat("Avg viewed", video.avgViewPercent28d ? `${Math.round(video.avgViewPercent28d)}%` : "—", "28 days")}
      {stat("Subscribers", video.subscribersGained28d ? `+${compact(video.subscribersGained28d)}` : "—", "28 days")}
    </div>
    {error ? <p className="muted">{error}</p> : !data ? <p className="muted">Loading…</p> : <>
      {data.totals ? <div className="yt__stats">
        {stat("Watch time", `${compact(Math.round(data.totals.estimatedMinutesWatched / 60))} h`, "All time")}
        {stat("Likes", compact(data.totals.likes), data.totals.likes + data.totals.dislikes ? `${Math.round((data.totals.likes / (data.totals.likes + data.totals.dislikes)) * 100)}% liked` : undefined)}
        {stat("Comments", compact(data.totals.comments))}
        {stat("Shares", compact(data.totals.shares))}
        {stat("Saved", compact(data.totals.videosAddedToPlaylists - data.totals.videosRemovedFromPlaylists), "Playlists")}
        {stat("Subscribers", `${data.totals.subscribersGained - data.totals.subscribersLost >= 0 ? "+" : ""}${compact(data.totals.subscribersGained - data.totals.subscribersLost)}`, "All time")}
      </div> : null}
      <section><h4>Retention</h4><RetentionCurve points={data.retention} /></section>
      <section><h4>Traffic sources</h4><Bars rows={data.traffic.map((row) => ({ label: SOURCE(row.source), value: row.views }))} /></section>
      <section><h4>Searches</h4><Searches rows={data.search} /></section>
      <AudiencePanels report={data} />
    </>}
  </ClusterOverlayDrawer>;
}
