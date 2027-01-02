import { useCallback, useEffect, useState } from "react";
import { api } from "../../core/api";
import { compact } from "../../components/ClusterCharts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { TagsField } from "./YouTubeStudio";
import { problem, send, type BulkEdit, type Hub, type Playlist } from "./channel-data";

type Group = { key: string; label: string; why: string; videos: Array<{ videoId: string; title: string; thumbnailUrl: string | null; views: number; detail: string }> };
const FIX: Record<string, Change> = { playlist: "playlist", tags: "addTags", links: "append", description: "append" };

/** What's missing across the channel, most watched first, and fixing many at once. */
export function Checkup({ channelId, canWrite, refresh, onFix, onOpen }: { channelId: string; canWrite: boolean; refresh: number; onFix: (videoIds: string[], change: Change) => void; onOpen: (videoId: string) => void }) {
  const [data, setData] = useState<{ videos: number; groups: Group[] } | null>(null), [open, setOpen] = useState<string | null>(null);
  useEffect(() => { let live = true; api<{ videos: number; groups: Group[] }>(`/api/youtube/channels/${channelId}/checkup`).then((result) => { if (live) setData(result); }).catch(() => undefined); return () => { live = false; }; }, [channelId, refresh]);
  if (!data) return null;
  if (!data.groups.length) return <p className="yt__empty"><ClusterIcon name="check" />Nothing's missing on any video.</p>;
  return <ul className="ch-checkup">{data.groups.map((group) => <li key={group.key} data-open={open === group.key || undefined}>
    <div><button type="button" aria-expanded={open === group.key} onClick={() => setOpen(open === group.key ? null : group.key)}><b>{group.videos.length}</b><span><strong>{group.label}</strong><small>{group.why}</small></span><ClusterIcon name={open === group.key ? "chevron-up" : "chevron-down"} /></button>
      {canWrite && FIX[group.key] ? <ClusterButton size="compact" variant="secondary" onClick={() => onFix(group.videos.slice(0, 200).map((video) => video.videoId), FIX[group.key]!)}>Fix {group.videos.length > 1 ? "all" : "it"}</ClusterButton> : null}</div>
    {open === group.key ? <ul className="ch-rows">{group.videos.slice(0, 60).map((video) => <li key={video.videoId}><button type="button" onClick={() => onOpen(video.videoId)}>{video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}<span>{video.title}</span><small>{video.detail || `${compact(video.views)} views`}</small></button></li>)}</ul> : null}
  </li>)}</ul>;
}

export type Change = "replace" | "append" | "prepend" | "addTags" | "removeTags" | "playlist" | "visibility";
const CHANGES: Array<{ value: Change; label: string }> = [{ value: "replace", label: "Find and replace in descriptions" }, { value: "append", label: "Add to the end of descriptions" }, { value: "prepend", label: "Add to the start of descriptions" }, { value: "addTags", label: "Add tags" }, { value: "removeTags", label: "Remove tags" }, { value: "playlist", label: "Add to a playlist" }, { value: "visibility", label: "Change who can see them" }];
type Preview = Array<{ videoId: string; title: string; thumbnailUrl: string | null; problem: string | null; changes: Array<{ field: string; before: unknown; after: unknown }> }>;

/** The same change on many videos. It shows what would change before anything's sent. */
export function BulkDialog({ channelId, videoIds, start = "replace", hub, onClose, onStarted }: { channelId: string; videoIds: string[]; start?: Change; hub: Hub | null; onClose: () => void; onStarted: () => void }) {
  const [change, setChange] = useState<Change>(start), [find, setFind] = useState(""), [text, setText] = useState(""), [tags, setTags] = useState<string[]>([]), [playlistId, setPlaylist] = useState(""), [privacy, setPrivacy] = useState<"public" | "unlisted" | "private">("public"), [playlists, setPlaylists] = useState<Playlist[]>([]), [preview, setPreview] = useState<Preview | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  useEffect(() => { api<{ playlists: Playlist[] }>(`/api/youtube/channels/${channelId}/playlists`).then((result) => setPlaylists(result.playlists)).catch(() => undefined); }, [channelId]);
  const ops = change === "replace" ? find ? { replace: { find, with: text } } : null : change === "append" || change === "prepend" ? text.trim() ? { [change]: text.trim() } : null : change === "addTags" || change === "removeTags" ? tags.length ? { [change]: tags } : null : change === "playlist" ? playlistId ? { playlistId } : null : { privacyStatus: privacy };
  const label = change === "replace" ? "Replaced text" : change === "append" || change === "prepend" ? "Added to descriptions" : change === "addTags" ? `Added ${tags.slice(0, 3).join(", ")}` : change === "removeTags" ? `Removed ${tags.slice(0, 3).join(", ")}` : change === "playlist" ? `Added to ${playlists.find((entry) => entry.id === playlistId)?.title || "a playlist"}` : `Made ${privacy}`;
  const key = JSON.stringify(ops);
  useEffect(() => {
    setPreview(null); setError("");
    if (!ops) return;
    let live = true;
    const timer = window.setTimeout(() => { send<{ videos: Preview }>(`/api/youtube/channels/${channelId}/edits/preview`, "POST", { videoIds, ops }).then((result) => { if (live) setPreview(result.videos); }).catch((cause) => { if (live) setError(problem(cause)); }); }, 350);
    return () => { live = false; window.clearTimeout(timer); };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const going = (preview || []).filter((row) => row.changes.length && !row.problem), stuck = (preview || []).filter((row) => row.problem);
  async function run() { setBusy(true); setError(""); try { await send(`/api/youtube/channels/${channelId}/edits`, "POST", { videoIds: going.map((row) => row.videoId), ops, label }); onStarted(); } catch (cause) { setError(problem(cause)); setBusy(false); } }
  return <ClusterModal open onClose={onClose} busy={busy} closeOnBackdrop={false} className="yt-dialog" ariaLabel="Change many videos">
    <header><h2>Change {videoIds.length} video{videoIds.length === 1 ? "" : "s"}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <div className="yt__details"><ClusterSelect ariaLabel="What to change" value={change} onChange={(value) => { setChange(value as Change); setText(""); }} options={CHANGES} />
      {change === "replace" ? <><label><span>Find</span><ClusterTextArea rows={2} autoFocus value={find} onChange={(event) => setFind(event.target.value)} /></label><label><span>Put in its place</span><ClusterTextArea rows={2} value={text} placeholder="Nothing" onChange={(event) => setText(event.target.value)} /></label></> : null}
      {change === "append" || change === "prepend" ? <label><span>Text</span><ClusterTextArea rows={4} value={text} onChange={(event) => setText(event.target.value)} /></label> : null}
      {(change === "append" || change === "prepend") && hub?.blocks.length ? <div className="ch-chips">{hub.blocks.map((block) => <button key={block.id} type="button" onClick={() => setText(block.text)}>{block.name}</button>)}</div> : null}
      {change === "addTags" || change === "removeTags" ? <TagsField tags={tags} onChange={setTags} /> : null}
      {change === "playlist" ? <ClusterSelect ariaLabel="Playlist" placeholder="Pick a playlist" value={playlistId} onChange={setPlaylist} options={playlists.map((playlist) => ({ value: playlist.id, label: playlist.title }))} /> : null}
      {change === "visibility" ? <ClusterSegmentedControl label="Who can see them" value={privacy} onChange={setPrivacy} options={[{ value: "public", label: "Public" }, { value: "unlisted", label: "Unlisted" }, { value: "private", label: "Private" }]} /> : null}
    </div>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {preview ? going.length || stuck.length ? <ul className="ch-changes">{[...stuck, ...going].slice(0, 40).map((row) => <li key={row.videoId}><strong>{row.title}</strong>{row.problem ? <small className="yt__error">{row.problem}</small> : row.changes.map((entry) => <small key={entry.field}><Difference entry={entry} playlists={playlists} /></small>)}</li>)}</ul> : <p className="muted">That changes nothing on these videos.</p> : null}
    <footer>{going.length ? <small className="muted">{going.length} of {videoIds.length} change. You can undo it after.</small> : null}<ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!going.length} onClick={() => void run()}>Change {going.length || ""} on YouTube</ClusterButton></footer>
  </ClusterModal>;
}
/** Only the part that changes, with a little around it. */
function Difference({ entry, playlists }: { entry: Preview[number]["changes"][number]; playlists: Playlist[] }) {
  if (entry.field === "playlist") return <ins>{playlists.find((playlist) => playlist.id === entry.after)?.title}</ins>;
  if (Array.isArray(entry.after)) { const before = entry.before as string[], after = entry.after as string[]; return <>{before.filter((tag) => !after.includes(tag)).map((tag) => <del key={tag}>{tag}</del>)} {after.filter((tag) => !before.includes(tag)).map((tag) => <ins key={tag}>{tag}</ins>)}</>; }
  const before = String(entry.before ?? ""), after = String(entry.after ?? "");
  let from = 0; while (from < before.length && from < after.length && before[from] === after[from]) from += 1;
  let end = 0; while (end < before.length - from && end < after.length - from && before[before.length - 1 - end] === after[after.length - 1 - end]) end += 1;
  const cut = (value: string) => value.length > 160 ? `${value.slice(0, 160)}…` : value;
  return <>{before.slice(Math.max(0, from - 24), from)}{before.length - end > from ? <del>{cut(before.slice(from, before.length - end))}</del> : null}{after.length - end > from ? <ins>{cut(after.slice(from, after.length - end))}</ins> : null}{before.slice(before.length - end, before.length - end + 24)}</>;
}

/** Changes going through, and how the last ones ended. */
export function EditsStrip({ channelId, refresh, canManage, runningOnly, onFinished }: { channelId: string; refresh: number; canManage: boolean; /** Where it would be in the way, finished ones stay out. */ runningOnly: boolean; onFinished: () => void }) {
  const [edits, setEdits] = useState<BulkEdit[]>([]), [hidden, setHidden] = useState<string[]>([]), [tick, setTick] = useState(0), [error, setError] = useState("");
  useEffect(() => {
    let live = true, timer = 0, running = false;
    const poll = async () => {
      const rows = await api<{ edits: BulkEdit[] }>(`/api/youtube/channels/${channelId}/edits`).then((result) => result.edits).catch(() => null);
      if (!live) return;
      if (rows) { setEdits(rows); const now = rows.some((row) => row.status === "queued" || row.status === "running"); if (running && !now) onFinished(); running = now; }
      if (running) timer = window.setTimeout(() => void poll(), 2_000);
    };
    void poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [channelId, refresh, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const act = useCallback((edit: BulkEdit, action: "stop" | "resume" | "undo") => { setError(""); void send(`/api/youtube/edits/${edit.id}/${action}`, "POST").then(() => { if (action === "undo") setHidden((current) => [...current, edit.id]); setTick((value) => value + 1); }).catch((cause) => setError(problem(cause))); }, []);
  const shown = edits.filter((edit) => !hidden.includes(edit.id) && (edit.status === "queued" || edit.status === "running" || !runningOnly && (edit.waiting > 0 || Date.now() - Date.parse(edit.createdAt) < 12 * 3_600_000))).slice(0, 3);
  if (!shown.length) return null;
  return <ul className="yt__uploads">{shown.map((edit) => { const running = edit.status === "queued" || edit.status === "running", finished = edit.total - edit.waiting; return <li key={edit.id} data-state={edit.failed.length ? "failed" : edit.status}>
    <ClusterIcon name={running ? "upload" : edit.failed.length ? "warning" : edit.waiting ? "pause" : "check"} /><span><strong>{edit.label}</strong><small>{running ? `${finished} of ${edit.total}` : edit.waiting ? `Stopped with ${edit.waiting} to go` : edit.failed.length ? `${edit.failed.length} didn't change: ${edit.failed[0]!.error || edit.failed[0]!.title}` : `${edit.done} changed on YouTube`}</small></span>
    {running ? <span className="yt__meter"><i style={{ width: `${(finished / Math.max(1, edit.total)) * 100}%` }} /></span> : null}
    {canManage ? running ? <ClusterButton size="compact" variant="quiet" onClick={() => act(edit, "stop")}>Stop</ClusterButton> : <>{edit.waiting ? <ClusterButton size="compact" variant="secondary" onClick={() => act(edit, "resume")}>Do the rest</ClusterButton> : null}{edit.canUndo ? <ClusterButton size="compact" variant="quiet" onClick={() => act(edit, "undo")}>Undo</ClusterButton> : null}</> : null}
    {running ? null : <button type="button" className="yt__icon" aria-label="Dismiss" onClick={() => setHidden((current) => [...current, edit.id])}><ClusterIcon name="close" /></button>}
  </li>; })}{error ? <li className="yt__error" role="alert">{error}</li> : null}</ul>;
}
