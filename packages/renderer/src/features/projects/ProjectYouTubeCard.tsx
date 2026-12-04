import { useEffect, useState } from "react";
import { api } from "../../core/api";

type Video = { videoId: string; title: string; thumbnailUrl: string | null; views: number; views28d: number; avgViewPercent28d: number };
const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);

/** Published videos linked to this project in YouTube, and how they're doing. Hidden when there are none. */
export function ProjectYouTubeCard({ projectId }: { projectId: string }) {
  const [videos, setVideos] = useState<Video[]>([]);
  useEffect(() => {
    let live = true;
    api<{ videos: Video[] }>(`/api/projects/${encodeURIComponent(projectId)}/youtube`).then((result) => { if (live) setVideos(result.videos || []); }).catch(() => { if (live) setVideos([]); });
    return () => { live = false; };
  }, [projectId]);
  if (!videos.length) return null;
  const total = videos.reduce((sum, video) => sum + video.views, 0);
  return <section className="pv-card pv-youtube">
    <header><h3>YouTube</h3><span className="pv-count">{compact(total)} views</span></header>
    <ul>{videos.slice(0, 5).map((video) => <li key={video.videoId}>
      <a href={`https://www.youtube.com/watch?v=${video.videoId}`} target="_blank" rel="noreferrer">
        {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="pv-youtube__thumb" />}
        <p><strong>{video.title}</strong><small>{compact(video.views)} views · {compact(video.views28d)} in 28 days{video.avgViewPercent28d ? ` · ${Math.round(video.avgViewPercent28d)}% watched` : ""}</small></p>
      </a>
    </li>)}</ul>
  </section>;
}
