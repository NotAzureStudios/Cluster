import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterModal } from "../../components/ClusterModal";
import type { Timeline } from "../youtube/YouTubeTimeline";

const PublishDialog = lazy(() => import("../youtube/PublishDialog").then((module) => ({ default: module.PublishDialog })));
const VideoWorkshop = lazy(() => import("../youtube/VideoWorkshop").then((module) => ({ default: module.VideoWorkshop })));

type Video = { videoId: string; title: string; thumbnailUrl: string | null; publishedAt: string | null; privacyStatus: string | null; views: number; views28d: number; views7d: number | null; ctr28d: number; avgViewPercent28d: number };
type Clip = { id: string; title: string; startSeconds: number; endSeconds: number; status: "planned" | "cut" | "published"; videoId: string | null };
type ChannelData = {
  canEdit: boolean;
  canPublish: boolean;
  channelId: string | null;
  channels: Array<{ id: string; title: string; thumbnailUrl: string | null; isMain: boolean }>;
  /** The studio's videos about this project, newest first. */
  about: Video[];
  plan: { channelId: string; plannedAt: string | null; timeline: Timeline; checklist: { items: Array<{ key: string; label: string; done: boolean }>; done: number; total: number }; clips: Clip[] } | null;
  videos: Video[];
  unlinked: Array<{ videoId: string; title: string; publishedAt: string | null; privacyStatus: string | null; short: boolean }>;
  sponsors: Array<{ id: string; title: string; kind: string; status: string; dueAt: string | null; sponsor: string; deal: string }>;
};

const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
/** "1:05", "65" or "1:02:05" to seconds; null when it isn't a time. */
const seconds = (value: string) => {
  const parts = value.trim().split(":").map((part) => Number(part));
  if (!parts.length || parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
};
const dayValue = (value: string | null) => value ? new Date(new Date(value).getTime() - new Date(value).getTimezoneOffset() * 60_000).toISOString().slice(0, 10) : "";
const STATUS_LABEL: Record<string, string> = { planned: "Planned", drafting: "Drafting", review: "With sponsor", changes: "Changes asked", approved: "Approved", published: "Published" };

/**
 * The project's video on the studio's channel: when it goes out, what's left
 * before uploading, the upload and how it's doing, Shorts cut from it and the
 * sponsor reads in it.
 */
export function ProjectYouTubeCard({ projectId, offer }: { projectId: string; /** Whether this kind of project can go on a channel. */ offer: boolean }) {
  const [data, setData] = useState<ChannelData | null>(null);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<"publish" | "workshop" | null>(null), [sent, setSent] = useState(false);
  const [clip, setClip] = useState({ title: "", start: "", end: "" });
  const load = useCallback(() => api<ChannelData>(`/api/projects/${encodeURIComponent(projectId)}/channel`).then(setData).catch(() => setData(null)), [projectId]);
  useEffect(() => { void load(); }, [load]);
  const apply = useCallback(async (work: () => Promise<ChannelData | unknown>) => {
    setError("");
    try { const result = await work(); if (result && typeof result === "object" && "channels" in (result as object)) setData((current) => ({ ...(current as ChannelData), ...(result as ChannelData) })); else await load(); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
  }, [load]);
  if (!data || !data.channels.length) return null;
  const { plan, videos } = data;
  // A game is the subject, not the video: it shows what's been made about it.
  if (data.about.length && !plan && !videos.length) return <section className="pv-card pv-channel"><header><h3>Videos about it</h3><span className="pv-count">{compact(data.about.reduce((sum, video) => sum + video.views, 0))} views</span></header><VideoList videos={data.about} /></section>;
  if (!plan && !videos.length && (!data.canEdit || !offer)) return null;
  const put = (body: Record<string, unknown>) => apply(() => api<ChannelData>(`/api/projects/${encodeURIComponent(projectId)}/channel`, { method: "PUT", body: JSON.stringify(body) }));
  const channel = plan ? data.channels.find((entry) => entry.id === plan.channelId) : null;
  const total = videos.reduce((sum, video) => sum + video.views, 0);
  const uploads = data.unlinked.filter((video) => !video.short);
  const shorts = data.unlinked.filter((video) => video.short);

  if (!plan) return <section className="pv-card pv-channel">
    <header><h3>Channel</h3>{total ? <span className="pv-count">{compact(total)} views</span> : null}</header>
    {videos.length ? <VideoList videos={videos} /> : null}
    {data.canEdit ? <div className="pv-channel__start">
      <p className="pv-empty">Plan this video for {data.channels.length === 1 ? data.channels[0].title : "a channel"} to track its upload checklist, Shorts and sponsors.</p>
      {data.channels.length === 1 ? <ClusterButton size="compact" variant="secondary" onClick={() => void put({ channelId: data.channels[0].id })}>Add to {data.channels[0].title}</ClusterButton>
        : <ClusterSelect ariaLabel="Channel" placeholder="Add to a channel" value="" onChange={(channelId) => void put({ channelId })} options={data.channels.map((entry) => ({ value: entry.id, label: entry.title }))} />}
    </div> : null}
    {error ? <p className="pv-error">{error}</p> : null}
  </section>;

  const late = plan.plannedAt && !videos.length && new Date(plan.plannedAt).getTime() < Date.now();
  return <section className="pv-card pv-channel">
    <header><h3>{data.canEdit && data.channels.length > 1 ? <ClusterSelect ariaLabel="Channel" value={plan.channelId} onChange={(channelId) => void put({ channelId })} options={data.channels.map((entry) => ({ value: entry.id, label: entry.title }))} /> : channel?.title || "Channel"}</h3><span className="pv-count">{videos.length ? `${compact(total)} views` : `${plan.checklist.done}/${plan.checklist.total} ready`}</span></header>
    <div className="pv-channel__when">
      <label><span>Goes out</span>{data.canEdit ? <ClusterTextInput type="date" aria-label="Planned date" defaultValue={dayValue(plan.plannedAt)} onBlur={(event) => { if (event.target.value !== dayValue(plan.plannedAt)) void put({ channelId: plan.channelId, plannedAt: event.target.value ? new Date(`${event.target.value}T12:00:00`).toISOString() : null }); }} />
        : <b>{plan.plannedAt ? new Date(plan.plannedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "No date"}</b>}</label>
      {late ? <span className="pv-channel__late">Past its date</span> : null}
    </div>

    {data.canEdit && channel ? <div className="pv-channel__make"><ClusterButton size="compact" variant="secondary" onClick={() => setOpen("workshop")}><ClusterIcon name="image" />Titles and thumbnails</ClusterButton>{data.canPublish && !videos.length ? sent ? <small>Uploading. You'll hear when it's up.</small> : <ClusterButton size="compact" variant="primary" onClick={() => setOpen("publish")}><ClusterIcon name="upload" />Upload</ClusterButton> : null}</div> : null}
    {videos.length ? <VideoList videos={videos} /> : <>
      <ul className="pv-channel__checks">{plan.checklist.items.map((item) => <li key={item.key}>
        <label><input type="checkbox" checked={item.done} disabled={!data.canEdit} onChange={(event) => void put({ channelId: plan.channelId, checklist: { [item.key]: event.target.checked } })} /><span>{item.label}</span></label>
      </li>)}</ul>
      {data.canEdit && uploads.length ? <ClusterSelect ariaLabel="Link the upload" placeholder="It's up: link the upload" value="" onChange={(videoId) => void apply(() => api(`/api/youtube/videos/${videoId}`, { method: "PATCH", body: JSON.stringify({ projectId }) }))}
        options={uploads.map((video) => ({ value: video.videoId, label: `${video.title}${video.privacyStatus && video.privacyStatus !== "public" ? ` (${video.privacyStatus})` : ""}` }))} /> : null}
    </>}

    <div className="pv-channel__section">
      <h4>Shorts {plan.clips.length ? <small>{plan.clips.filter((entry) => entry.status === "published").length}/{plan.clips.length} out</small> : null}</h4>
      {plan.clips.length ? <ul className="pv-channel__clips">{plan.clips.map((entry) => <li key={entry.id} data-status={entry.status}>
        <span><strong>{entry.title}</strong><small>{clock(entry.startSeconds)}–{clock(entry.endSeconds)} · {clock(entry.endSeconds - entry.startSeconds)}</small></span>
        {data.canEdit ? entry.status === "published" && entry.videoId ? <a href={`https://www.youtube.com/shorts/${entry.videoId}`} target="_blank" rel="noreferrer">Out</a>
          : <ClusterSelect ariaLabel={`${entry.title} status`} value={entry.status} onChange={(status) => status === "published" && shorts.length ? undefined : void apply(() => api(`/api/channel-clips/${entry.id}`, { method: "PATCH", body: JSON.stringify({ status }) }))}
              options={[{ value: "planned", label: "Planned" }, { value: "cut", label: "Cut" }, ...(shorts.length ? [] : [{ value: "published", label: "Out" }])]} />
          : <i>{entry.status === "published" ? "Out" : entry.status === "cut" ? "Cut" : "Planned"}</i>}
        {data.canEdit && entry.status !== "published" && shorts.length ? <ClusterSelect className="pv-channel__link" ariaLabel={`Link the Short for ${entry.title}`} placeholder="Link Short" value="" onChange={(videoId) => void apply(() => api(`/api/channel-clips/${entry.id}`, { method: "PATCH", body: JSON.stringify({ videoId }) }))} options={shorts.map((video) => ({ value: video.videoId, label: video.title }))} /> : null}
        {data.canEdit ? <button type="button" className="pv-channel__x" aria-label={`Remove ${entry.title}`} onClick={() => void apply(() => api(`/api/channel-clips/${entry.id}`, { method: "DELETE" }))}><ClusterIcon name="close" /></button> : null}
      </li>)}</ul> : <p className="pv-empty">No Shorts planned.</p>}
      {data.canEdit ? <form className="pv-channel__addclip" onSubmit={(event) => {
        event.preventDefault();
        const start = seconds(clip.start), end = seconds(clip.end);
        if (!clip.title.trim() || start == null || end == null) { setError("Give the Short a title, a start and an end, like 1:05."); return; }
        void apply(() => api(`/api/projects/${encodeURIComponent(projectId)}/channel/clips`, { method: "POST", body: JSON.stringify({ title: clip.title.trim(), startSeconds: start, endSeconds: end }) })).then(() => setClip({ title: "", start: "", end: "" }));
      }}>
        <ClusterTextInput aria-label="Short title" placeholder="Short" value={clip.title} maxLength={120} onChange={(event) => setClip({ ...clip, title: event.target.value })} />
        <ClusterTextInput aria-label="Starts at" placeholder="0:00" value={clip.start} onChange={(event) => setClip({ ...clip, start: event.target.value })} />
        <ClusterTextInput aria-label="Ends at" placeholder="0:45" value={clip.end} onChange={(event) => setClip({ ...clip, end: event.target.value })} />
        <ClusterButton size="compact" variant="secondary" type="submit" disabled={!clip.title.trim()}>Add</ClusterButton>
      </form> : null}
    </div>

    {data.sponsors.length ? <div className="pv-channel__section">
      <h4>Sponsors</h4>
      <ul className="pv-channel__sponsors">{data.sponsors.map((row) => <li key={row.id}><span><strong>{row.sponsor}</strong><small>{row.title}</small></span><i data-status={row.status}>{STATUS_LABEL[row.status] || row.status}</i></li>)}</ul>
    </div> : null}

    {error ? <p className="pv-error">{error}</p> : null}
    {data.canEdit ? <ClusterButton size="compact" variant="quiet" className="pv-channel__remove" onClick={() => void put({ channelId: null })}>Take off the channel</ClusterButton> : null}
    {open === "publish" ? <Suspense fallback={null}><PublishDialog projectId={projectId} onClose={() => setOpen(null)} onStarted={() => { setOpen(null); setSent(true); }} /></Suspense> : null}
    {open === "workshop" && channel ? <ClusterModal open onClose={() => setOpen(null)} className="yt-dialog yt-dialog--wide" ariaLabel="Titles and thumbnails"><header><h2>Titles and thumbnails</h2><button type="button" className="yt__icon" aria-label="Close" onClick={() => setOpen(null)}><ClusterIcon name="close" /></button></header><Suspense fallback={<p className="muted">Loading…</p>}><VideoWorkshop projectId={projectId} channel={channel} canEdit={data.canEdit} video={videos[0] ? { videoId: videos[0].videoId, title: videos[0].title, canWrite: data.canPublish } : null} onSaved={() => void load()} /></Suspense></ClusterModal> : null}
  </section>;
}

function VideoList({ videos }: { videos: Video[] }) {
  return <ul className="pv-channel__videos">{videos.slice(0, 5).map((video) => <li key={video.videoId}>
    <a href={`https://www.youtube.com/watch?v=${video.videoId}`} target="_blank" rel="noreferrer">
      {video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="pv-youtube__thumb" />}
      <p><strong>{video.title}</strong><small>{[`${compact(video.views)} views`, video.views7d != null ? `${compact(video.views7d)} first week` : null, video.ctr28d ? `${video.ctr28d.toFixed(1)}% CTR` : null, video.avgViewPercent28d ? `${Math.round(video.avgViewPercent28d)}% watched` : null].filter(Boolean).join(" · ")}</small></p>
    </a>
  </li>)}</ul>;
}
