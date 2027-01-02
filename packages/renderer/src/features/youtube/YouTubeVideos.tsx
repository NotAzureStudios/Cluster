import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { copyClusterText } from "../../core/clipboard";
import { LineChart, seriesColor, Sparkline, compact } from "../../components/ClusterCharts";
import { useEffect, useMemo, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { duration } from "./YouTubeAnalyticsTabs";
import { OutlierBadge } from "./YouTubeInsights";
import { isShort, shortDate, type Live, type Video } from "./youtube-types";

type Show = "all" | "videos" | "shorts" | "scheduled" | "hidden";
type Sort = "recent" | "top" | "outliers";
const MAX_COMPARE = 5;

const scheduled = (video: Video) => Boolean(video.publishAt && new Date(video.publishAt).getTime() > Date.now());
function VideoState({ video }: { video: Video }) {
  if (scheduled(video)) return <span className="yt__state" data-state="scheduled"><ClusterIcon name="clock" />{new Date(video.publishAt!).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>;
  if (!video.privacyStatus || video.privacyStatus === "public") return null;
  return <span className="yt__state" data-state={video.privacyStatus}><ClusterIcon name={video.privacyStatus === "private" ? "lock" : "link"} />{video.privacyStatus === "private" ? "Private" : "Unlisted"}</span>;
}

/** Every video as a card or a row, and picking some to compare. */
export function VideoLibrary({ videos, live, projects, onLinkProject, onOpen, onUpload, onCheckup, onChange }: { videos: Video[]; live: Live | null; projects: Array<{ id: string; name: string }>; onLinkProject: (video: Video, projectId: string) => void; onOpen: (video: Video) => void; onUpload?: () => void; onCheckup?: () => void; onChange?: (videoIds: string[]) => void }) {
  const [view, setView] = useState<"cards" | "table">(() => { try { return window.localStorage.getItem("cluster.channels.view") === "table" ? "table" : "cards"; } catch { return "cards"; } });
  const [show, setShow] = useState<Show>("all");
  const [sort, setSort] = useState<Sort>("recent");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [limit, setLimit] = useState(48);
  const list = useMemo(() => {
    const shown = videos.filter((video) => show === "all" || (show === "videos" ? !isShort(video) : show === "shorts" ? isShort(video) : show === "scheduled" ? scheduled(video) : video.privacyStatus !== "public" && !scheduled(video)));
    return sort === "top" ? [...shown].sort((a, b) => b.views28d - a.views28d) : sort === "outliers" ? shown.filter((video) => video.outlier != null).sort((a, b) => b.outlier! - a.outlier!) : shown;
  }, [videos, show, sort]);
  const projectOptions = useMemo(() => [{ value: "", label: "No project" }, ...projects.map((project) => ({ value: project.id, label: project.name }))], [projects]);
  const changeView = (next: "cards" | "table") => { setView(next); try { window.localStorage.setItem("cluster.channels.view", next); } catch { /* This visit only. */ } };
  const press = (video: Video) => {
    if (!picked) { onOpen(video); return; }
    setPicked(picked.includes(video.videoId) ? picked.filter((id) => id !== video.videoId) : [...picked, video.videoId]);
  };
  const videoMenu = (video: Video): ClusterActionMenuItem[] => {
    const url = `https://www.youtube.com/watch?v=${video.videoId}`;
    return [
      { id: "open", label: "Open", icon: "chart", onSelect: () => onOpen(video) },
      { id: "youtube", label: "Watch on YouTube", icon: "play", onSelect: () => void window.open(url, "_blank", "noopener,noreferrer") },
      { id: "studio", label: "Edit in YouTube Studio", icon: "pen", onSelect: () => void window.open(`https://studio.youtube.com/video/${video.videoId}/edit`, "_blank", "noopener,noreferrer") },
      { id: "copy", label: "Copy link", icon: "link", onSelect: () => copyClusterText(url).then(() => undefined) },
      { id: "compare", label: picked?.includes(video.videoId) ? "Take out" : "Select", icon: "check", separatorBefore: true, onSelect: () => setPicked(picked?.includes(video.videoId) ? picked.filter((id) => id !== video.videoId) : [...(picked || []), video.videoId]) },
      { id: "project", label: "Project", icon: "project", items: projectOptions.map((option) => ({ id: option.value || "none", label: option.label, checked: (video.projectId || "") === option.value, onSelect: () => onLinkProject(video, option.value) })) },
    ];
  };
  const meta = (video: Video) => [video.publishedAt && !scheduled(video) ? new Date(video.publishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null, isShort(video) ? "Short" : null].filter(Boolean).join(" · ");
  const mark = (video: Video) => picked ? <span className="yt__pick" data-on={picked.includes(video.videoId) || undefined}>{picked.includes(video.videoId) ? <ClusterIcon name="check" /> : null}</span> : null;

  return <>
    <div className="yt__bar">
      <ClusterSegmentedControl label="Sort videos" value={sort} onChange={setSort} options={[{ value: "recent", label: "Recent" }, { value: "top", label: "Top 28 days" }, { value: "outliers", label: "Outliers" }]} />
      <ClusterSelect ariaLabel="Show" value={show} onChange={(value) => setShow(value as Show)} options={[{ value: "all", label: "Everything" }, { value: "videos", label: "Videos" }, { value: "shorts", label: "Shorts" }, { value: "scheduled", label: "Scheduled" }, { value: "hidden", label: "Unlisted and private" }]} />
      <span className="yt__barend">
        <ClusterButton size="compact" variant={picked ? "secondary" : "quiet"} aria-pressed={Boolean(picked)} onClick={() => setPicked(picked ? null : [])}>{picked ? "Done" : "Select"}</ClusterButton>
        {onCheckup ? <ClusterButton size="compact" variant="quiet" onClick={onCheckup}>Checkup</ClusterButton> : null}
        <ClusterSegmentedControl label="View" value={view} onChange={changeView} options={[{ value: "cards", label: <ClusterIcon name="grid" />, title: "Cards" }, { value: "table", label: <ClusterIcon name="list" />, title: "Table" }]} />
        {onUpload ? <ClusterButton size="compact" variant="primary" onClick={onUpload}><ClusterIcon name="upload" />Upload</ClusterButton> : null}
      </span>
    </div>
    {picked ? <div className="ch-selected"><span>{picked.length ? `${picked.length} selected` : "Pick 2 to 5 to compare, or any number to change"}</span><ClusterButton size="compact" variant="quiet" onClick={() => setPicked(list.map((video) => video.videoId).slice(0, 200))}>All {Math.min(200, list.length)}</ClusterButton>{picked.length && onChange ? <ClusterButton size="compact" variant="secondary" onClick={() => onChange(picked)}>Change {picked.length}</ClusterButton> : null}</div> : null}
    {picked && picked.length >= 2 && picked.length <= MAX_COMPARE ? <Compare ids={picked} videos={videos} /> : null}
    {!list.length ? <p className="yt__empty">{videos.length ? "Nothing matches." : "No videos yet."}</p>
      : view === "cards" ? <ul className="yt__cards">{list.slice(0, limit).map((video) => <li key={video.videoId} onContextMenu={(event) => openClusterMenu(event, video.title, videoMenu(video))}>
        <button type="button" className="yt__card" onClick={() => press(video)} aria-pressed={picked ? picked.includes(video.videoId) : undefined}>
          <span className="yt__cardthumb">{video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}{mark(video)}<VideoState video={video} />{video.durationSeconds ? <em>{duration(video.durationSeconds)}</em> : null}</span>
          <strong>{video.title}</strong>
          <small>{meta(video) || "Not out yet"}</small>
          <span className="yt__cardviews"><b>{compact(video.views)}</b><small>views</small><OutlierBadge score={video.outlier} settled={video.earlyFinal} /><Sparkline values={live?.byVideo[video.videoId] || []} /></span>
          <span className="yt__cardstats"><span title="Thumbnail click-through, 28 days"><b>{video.ctr28d ? `${video.ctr28d.toFixed(1)}%` : "—"}</b> CTR</span><span title="Average share watched, 28 days"><b>{video.avgViewPercent28d ? `${Math.round(video.avgViewPercent28d)}%` : "—"}</b> watched</span><span><b>{compact(video.comments)}</b> comment{video.comments === 1 ? "" : "s"}</span></span>
        </button>
      </li>)}</ul>
      : <section className="yt__panel"><div className="yt__table" role="table" aria-label="Videos">
        <div role="row" className="yt__row yt__row--head"><span role="columnheader">Video</span><span role="columnheader">Views</span><span role="columnheader" title="Views in the first 7 days, against your usual first week">First week</span><span role="columnheader" title="Thumbnail click-through rate, 28 days">CTR</span><span role="columnheader">Avg viewed</span><span role="columnheader">Project</span></div>
        {list.slice(0, limit).map((video) => <div role="row" className="yt__row" key={video.videoId} onContextMenu={(event) => openClusterMenu(event, video.title, videoMenu(video))}>
          <button type="button" role="cell" className="yt__video" onClick={() => press(video)}>
            {mark(video)}{video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="yt__thumb" />}
            <span><strong>{video.title}</strong><small>{[scheduled(video) ? `Scheduled ${shortDate(video.publishAt!)}` : meta(video), video.durationSeconds ? duration(video.durationSeconds) : null, video.privacyStatus && video.privacyStatus !== "public" && !scheduled(video) ? video.privacyStatus : null].filter(Boolean).join(" · ")}</small></span>
          </button>
          <span role="cell">{compact(video.views)}</span>
          <span role="cell" className="yt__first">{video.views7d == null ? "—" : compact(video.views7d)}<OutlierBadge score={video.outlier} settled={video.earlyFinal} /></span>
          <span role="cell">{video.ctr28d ? `${video.ctr28d.toFixed(1)}%` : "—"}</span>
          <span role="cell">{video.avgViewPercent28d ? `${Math.round(video.avgViewPercent28d)}%` : "—"}</span>
          <span role="cell"><ClusterSelect ariaLabel={`Project for ${video.title}`} value={video.projectId || ""} onChange={(value) => onLinkProject(video, value)} options={projectOptions} /></span>
        </div>)}
      </div></section>}
    {list.length > limit ? <ClusterButton size="compact" variant="secondary" onClick={() => setLimit(limit + 48)}>Show more</ClusterButton> : null}
  </>;
}

type Compared = { videoId: string; title: string; days: number[]; views: number; views7d: number | null; ctr28d: number; avgViewPercent28d: number; subscribersGained28d: number; likes: number };

/** Up to five videos from the day each went up. */
function Compare({ ids, videos }: { ids: string[]; videos: Video[] }) {
  const [days, setDays] = useState<"7" | "28" | "90">("28");
  const [rows, setRows] = useState<Compared[]>([]);
  const [error, setError] = useState("");
  const key = ids.join(",");
  useEffect(() => {
    if (ids.length < 2) { setRows([]); return; }
    let live = true; setError("");
    api<{ videos: Compared[] }>(`/api/youtube/compare?ids=${key}&days=${days}`).then((result) => { if (live) setRows(result.videos); }).catch((cause) => { if (live) setError(apiErrorPresentation(cause).message); });
    return () => { live = false; };
  }, [key, days]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = rows.filter((row) => ids.includes(row.videoId));
  const color = (videoId: string) => seriesColor(ids.indexOf(videoId));
  return <section className="yt__panel yt__compare">
    <header><strong>Compare</strong>{ids.length >= 2 ? <ClusterSegmentedControl label="Days since publishing" value={days} onChange={setDays} options={[{ value: "7", label: "7 days" }, { value: "28", label: "28 days" }, { value: "90", label: "90 days" }]} /> : <small>{ids.length ? `${videos.find((video) => video.videoId === ids[0])?.title} picked. Pick another.` : `Pick 2 to ${MAX_COMPARE} videos.`}</small>}</header>
    {error ? <p className="yt__error">{error}</p> : null}
    {shown.length >= 2 ? <>
      <LineChart labels={Array.from({ length: Math.min(Number(days), Math.max(1, ...shown.map((row) => row.days.length))) }, (_, index) => `Day ${index + 1}`)} label="Views since publishing" lines={shown.map((row) => ({ key: row.videoId, label: row.title, color: color(row.videoId), values: row.days }))} />
      <div className="yt__scroll"><table className="yt__testtable"><thead><tr><th>Video</th><th className="num">Views</th><th className="num">First week</th><th className="num">CTR</th><th className="num">Avg viewed</th><th className="num">Subscribers</th><th className="num">Likes</th></tr></thead>
        <tbody>{shown.map((row) => <tr key={row.videoId}><td><span className="yt__swatch"><i style={{ background: color(row.videoId) }} />{row.title}</span></td><td className="num">{compact(row.views)}</td><td className="num">{row.views7d == null ? "—" : compact(row.views7d)}</td><td className="num">{row.ctr28d ? `${row.ctr28d.toFixed(1)}%` : "—"}</td><td className="num">{row.avgViewPercent28d ? `${Math.round(row.avgViewPercent28d)}%` : "—"}</td><td className="num">+{compact(row.subscribersGained28d)}</td><td className="num">{compact(row.likes)}</td></tr>)}</tbody></table></div>
    </> : ids.length >= 2 && !error ? <p className="muted">Loading…</p> : null}
  </section>;
}
