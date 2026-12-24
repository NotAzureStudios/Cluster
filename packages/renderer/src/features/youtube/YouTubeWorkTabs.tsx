import { compact } from "../../components/ClusterCharts";
import { useEffect, useMemo, useState } from "react";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { LibraryIcon } from "../../components/LibraryIcon";
import { api, apiErrorPresentation } from "../../core/api";
import { Tile } from "./YouTubeAnalyticsTabs";
import { CommentCard, ProductionPlans } from "./YouTubeChannelWork";
import { CommentThread } from "./YouTubeStudio";
import { confirmCluster } from "../../components/cluster-dialog-service";

type Comment = { id: string; videoId: string; videoTitle: string | null; authorName: string; authorAvatarUrl: string | null; text: string; likeCount: number; replyCount: number; publishedAt: string; flags: string[]; status: "new" | "done"; card: { id: string; title: string; boardId: string; projectId: string } | null };
type View = "new" | "questions" | "requests" | "done";
type Inbox = { counts: Record<View, number>; phrases: Array<{ phrase: string; people: number }>; comments: Comment[] };

const ago = (value: string) => {
  const minutes = Math.max(1, Math.round((Date.now() - new Date(value).getTime()) / 60_000));
  return minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.round(minutes / 60)}h` : minutes < 43_200 ? `${Math.round(minutes / 1440)}d` : new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

/** Comments to read and clear, flagged by rule: questions and video requests. */
export function CommentsInbox({ channelId, videoId, canEdit, canReply, projects }: { channelId: string; videoId?: string; canEdit: boolean; canReply: boolean; projects: Array<{ id: string; name: string }> }) {
  const [view, setView] = useState<View>("new");
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [error, setError] = useState("");
  const [phrase, setPhrase] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const [gone, setGone] = useState<Comment | null>(null);
  useEffect(() => {
    let live = true;
    setError("");
    api<Inbox>(`/api/youtube/channels/${channelId}/comments?view=${view}${videoId ? `&video=${videoId}` : ""}`)
      .then((result) => { if (live) setInbox(result); })
      .catch((cause) => { if (live) setError(apiErrorPresentation(cause).message); });
    return () => { live = false; };
  }, [channelId, videoId, view, reload]);

  async function setStatus(comment: Comment, status: "new" | "done") {
    setInbox((current) => current && {
      ...current, comments: current.comments.filter((entry) => entry.id !== comment.id),
      counts: { ...current.counts, done: current.counts.done + (status === "done" ? 1 : -1), new: current.counts.new + (status === "done" ? -1 : 1),
        questions: current.counts.questions + (comment.flags.includes("question") ? (status === "done" ? -1 : 1) : 0),
        requests: current.counts.requests + (comment.flags.includes("request") ? (status === "done" ? -1 : 1) : 0) },
    });
    try { await api(`/api/youtube/comments/${encodeURIComponent(comment.id)}`, { method: "PATCH", body: JSON.stringify({ status }) }); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
  }

  async function setHidden(comment: Comment, hidden: boolean, ban = false) {
    if (ban && !(await confirmCluster({ title: `Block ${comment.authorName}?`, message: "This comment is hidden, and so is anything they write on the channel from now on. Unblock them in YouTube Studio.", confirmLabel: "Block", tone: "danger" }))) return;
    setError("");
    try { await api(`/api/youtube/comments/${encodeURIComponent(comment.id)}/visibility`, { method: "POST", body: JSON.stringify({ hidden, ban }) }); setGone(hidden && !ban ? comment : null); setReload((value) => value + 1); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
  }

  const shown = useMemo(() => (inbox?.comments || []).filter((comment) => !phrase || comment.text.toLowerCase().includes(phrase)), [inbox, phrase]);
  const counts = inbox?.counts;
  return <>
    <div className="yt__inboxbar">
      <ClusterSegmentedControl label="Comments" value={view} onChange={(next) => { setView(next); setPhrase(null); }} options={[
        { value: "new", label: `New${counts ? ` ${compact(counts.new)}` : ""}` },
        { value: "questions", label: `Questions${counts ? ` ${compact(counts.questions)}` : ""}` },
        { value: "requests", label: `Requests${counts ? ` ${compact(counts.requests)}` : ""}` },
        { value: "done", label: `Done${counts ? ` ${compact(counts.done)}` : ""}` },
      ]} />
      {inbox?.phrases.length ? <div className="yt__phrases" aria-label="Repeated in comments">
        {inbox.phrases.map((entry) => <button type="button" key={entry.phrase} aria-pressed={phrase === entry.phrase} onClick={() => setPhrase(phrase === entry.phrase ? null : entry.phrase)} title={`${entry.people} people, last 28 days`}>{entry.phrase}<b>{entry.people}</b></button>)}
      </div> : null}
    </div>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {gone ? <p className="yt__notice" role="status"><span>Hid {gone.authorName}'s comment on YouTube.</span><button type="button" className="yt__cardlink" onClick={() => void setHidden(gone, false)}>Undo</button></p> : null}
    {!inbox ? <p className="muted">Loading…</p> : !shown.length ? <p className="yt__empty">{view === "done" ? "Nothing cleared yet." : "All caught up."}</p>
      : <ul className="yt__comments">{shown.map((comment) => <li key={comment.id}>
        {comment.authorAvatarUrl ? <img src={comment.authorAvatarUrl} alt="" referrerPolicy="no-referrer" /> : <span className="yt__initial" aria-hidden="true">{comment.authorName.trim().charAt(0).toUpperCase() || "?"}</span>}
        <div>
          <header><strong>{comment.authorName}</strong><span>{ago(comment.publishedAt)}{comment.videoTitle && !videoId ? ` · ${comment.videoTitle}` : ""}</span>
            {comment.flags.map((flag) => <i key={flag} data-flag={flag}>{flag === "question" ? "Question" : "Request"}</i>)}</header>
          <p>{comment.text}</p>
          <footer>
            {comment.likeCount ? <span title="Likes"><LibraryIcon set="tabler" name="thumb-up" />{compact(comment.likeCount)}</span> : null}
            {comment.replyCount ? <span title="Replies"><LibraryIcon set="tabler" name="message-circle" />{compact(comment.replyCount)}</span> : null}
            {canReply || comment.replyCount ? <button type="button" className="yt__cardlink" aria-expanded={open === comment.id} onClick={() => setOpen(open === comment.id ? null : comment.id)}>{canReply ? "Reply" : "Replies"}</button> : null}
            <a href={`https://www.youtube.com/watch?v=${comment.videoId}&lc=${comment.id}`} target="_blank" rel="noreferrer">{canReply ? "Open on YouTube" : "Reply on YouTube"}</a>
            {canReply ? <><button type="button" onClick={() => void setHidden(comment, true)}>Hide</button><button type="button" onClick={() => void setHidden(comment, true, true)}>Block</button></> : null}
            {canEdit || comment.card ? <CommentCard commentId={comment.id} card={comment.card} projects={projects} onMade={() => setReload((value) => value + 1)} /> : null}
          </footer>
          {open === comment.id ? <CommentThread commentId={comment.id} replyCount={comment.replyCount} canReply={canReply} onReplied={() => { if (comment.status === "new") void setStatus(comment, "done"); }} /> : null}
        </div>
        {canEdit ? <button type="button" className="yt__done" aria-label={comment.status === "done" ? "Move back to new" : "Done"} title={comment.status === "done" ? "Move back to new" : "Done"} onClick={() => void setStatus(comment, comment.status === "done" ? "new" : "done")}>
          <LibraryIcon set="tabler" name={comment.status === "done" ? "arrow-back-up" : "check"} />
        </button> : null}
      </li>)}</ul>}
  </>;
}

type PlannerVideo = { videoId: string; title: string; publishedAt: string | null; publishAt?: string | null; privacyStatus: string | null; views7d: number | null; earlyFinal: boolean; thumbnailUrl: string | null };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const BLOCKS = [{ label: "Morning", from: 6, to: 12 }, { label: "Afternoon", from: 12, to: 17 }, { label: "Evening", from: 17, to: 22 }, { label: "Night", from: 22, to: 30 }];
/** Fewer videos than this with a full first week and the pattern is noise. */
const ENOUGH = 8;

function medianOf(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** When your videos have done best, how often you upload, and what's scheduled. */
export function UploadPlanner({ channelId, canEdit, canManage, videos, typicalFirstWeek }: { channelId: string; canEdit: boolean; canManage: boolean; videos: PlannerVideo[]; typicalFirstWeek: number | null }) {
  const now = Date.now();
  const scheduled = videos.filter((video) => video.publishAt && new Date(video.publishAt).getTime() > now).sort((a, b) => new Date(a.publishAt!).getTime() - new Date(b.publishAt!).getTime());
  const published = videos.filter((video) => video.publishedAt && video.privacyStatus !== "private" && new Date(video.publishedAt).getTime() <= now)
    .sort((a, b) => new Date(b.publishedAt!).getTime() - new Date(a.publishedAt!).getTime());
  const last = published[0]?.publishedAt ? Math.floor((now - new Date(published[0].publishedAt).getTime()) / 86_400_000) : null;
  const recent = published.filter((video) => now - new Date(video.publishedAt!).getTime() <= 90 * 86_400_000).length;
  const gaps = published.slice(0, 11).map((video, index, all) => index ? (new Date(all[index - 1].publishedAt!).getTime() - new Date(video.publishedAt!).getTime()) / 86_400_000 : null).filter((gap): gap is number => gap != null);
  const settled = published.filter((video) => video.earlyFinal && video.views7d != null);
  const typical = settled.length ? medianOf(settled.map((video) => video.views7d!)) : 0;
  const group = (key: (date: Date) => number, size: number) => Array.from({ length: size }, (_, index) => {
    const ratios = settled.filter((video) => key(new Date(video.publishedAt!)) === index).map((video) => typical ? video.views7d! / typical : 0);
    return { count: ratios.length, ratio: ratios.length ? medianOf(ratios) : null };
  });
  const byDay = group((date) => (date.getDay() + 6) % 7, 7);
  const byTime = group((date) => { const hour = date.getHours() < 6 ? date.getHours() + 24 : date.getHours(); return BLOCKS.findIndex((block) => hour >= block.from && hour < block.to); }, BLOCKS.length);
  const enough = settled.length >= ENOUGH;
  return <>
    <div className="yt__tiles">
      <Tile label="Since last upload" value={last == null ? "—" : last === 0 ? "Today" : `${last} day${last === 1 ? "" : "s"}`} />
      <Tile label="Uploads" value={String(recent)} note="Last 90 days" />
      <Tile label="Usual gap" value={gaps.length ? `${Math.round(medianOf(gaps))} days` : "—"} note="Last 10" />
      <Tile label="Usual first week" value={typicalFirstWeek ? compact(typicalFirstWeek) : "—"} />
    </div>
    <ProductionPlans channelId={channelId} canEdit={canEdit} canManage={canManage} />
    <div className="yt__grid">
      <section className="yt__panel"><header><strong>First week by publish day</strong>{enough ? <small>{settled.length} videos</small> : null}</header>
        {enough ? <Pattern rows={byDay.map((entry, index) => ({ label: DAYS[index], ...entry }))} /> : <p className="muted">Needs {ENOUGH} videos with a full first week; {settled.length} so far.</p>}</section>
      <section className="yt__panel"><header><strong>First week by publish time</strong>{enough ? <small>Your local time</small> : null}</header>
        {enough ? <Pattern rows={byTime.map((entry, index) => ({ label: BLOCKS[index].label, ...entry }))} /> : <p className="muted">Needs {ENOUGH} videos with a full first week; {settled.length} so far.</p>}</section>
      <section className="yt__panel"><header><strong>Scheduled</strong></header>
        {scheduled.length ? <ol className="yt__terms">{scheduled.map((video) => <li key={video.videoId}><span>{video.title}</span><b>{new Date(video.publishAt!).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</b></li>)}</ol>
          : <p className="muted">Nothing scheduled on YouTube.</p>}</section>
    </div>
  </>;
}

/** Median first week against the channel's usual, per bucket; 1× is a normal video. */
function Pattern({ rows }: { rows: Array<{ label: string; count: number; ratio: number | null }> }) {
  const peak = Math.max(1.5, ...rows.map((row) => row.ratio || 0));
  const best = rows.filter((row) => row.count >= 2 && row.ratio != null).sort((a, b) => b.ratio! - a.ratio!)[0];
  return <div className="yt__pattern">
    {rows.map((row) => <div key={row.label} data-best={row === best || undefined} title={row.count ? `${row.count} video${row.count === 1 ? "" : "s"}` : "No videos"}>
      <b>{row.ratio == null ? "—" : `${row.ratio.toFixed(1)}×`}</b>
      <span><i style={{ height: `${row.ratio == null ? 0 : Math.max(4, (row.ratio / peak) * 100)}%` }} /></span>
      <small>{row.label}</small>
      <em>{row.count}</em>
    </div>)}
  </div>;
}

type Check = { key: string; label: string; state: "pass" | "warn" | "fail" | "info"; detail: string };
const STATE_ICON: Record<Check["state"], string> = { pass: "circle-check", warn: "alert-triangle", fail: "circle-x", info: "point" };

/** What YouTube would cut off, ignore or reject. Rules only. */
export function PublishChecklist({ videoId }: { videoId: string }) {
  const [data, setData] = useState<{ checks: Check[]; publishAt: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ checks: Check[]; publishAt: string | null }>(`/api/youtube/videos/${videoId}/checklist`).then((result) => { if (live) setData(result); }).catch(() => undefined);
    return () => { live = false; };
  }, [videoId]);
  if (!data) return null;
  const problems = data.checks.filter((check) => check.state === "fail" || check.state === "warn").length;
  return <section className="yt__panel"><header><strong>Checklist</strong><small>{problems ? `${problems} to look at` : "All clear"}</small></header>
    <ul className="yt__checklist">{data.checks.map((check) => <li key={check.key} data-state={check.state}>
      <LibraryIcon set="tabler" name={STATE_ICON[check.state]} />
      <span>{check.label}</span>
      <small>{check.key === "visibility" && data.publishAt ? `Scheduled ${new Date(data.publishAt).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : check.detail}</small>
    </li>)}</ul>
  </section>;
}

