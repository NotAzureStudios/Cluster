import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../core/api";
import { compact } from "../../components/ClusterCharts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { duration } from "./YouTubeAnalyticsTabs";
import { problem, send, type Playlist } from "./channel-data";
import type { Video } from "./youtube-types";

type Entry = { id: string; videoId: string; position: number; title: string; thumbnailUrl: string | null; own: boolean; views?: number; durationSeconds?: number | null; privacyStatus?: string | null };
type Full = Omit<Playlist, "videoIds" | "series"> & { items: Entry[] };
type Numbers = { playlist: string; playlistViews: number; playlistEstimatedMinutesWatched: number; playlistStarts: number; viewsPerPlaylistStart: number; averageTimeInPlaylist: number; playlistSaves: number };
const PRIVACY: Record<string, string> = { public: "Public", unlisted: "Unlisted", private: "Private" };

/** Every playlist on the channel; open one to change what's in it. */
export function ChannelPlaylists({ channelId, videos, canWrite, days, onOpenVideo }: { channelId: string; videos: Video[]; canWrite: boolean; days: number; onOpenVideo: (videoId: string) => void }) {
  const [playlists, setPlaylists] = useState<Playlist[] | null>(null), [numbers, setNumbers] = useState<Map<string, Numbers>>(new Map()), [openId, setOpenId] = useState<string | null>(null), [editing, setEditing] = useState<Playlist | "new" | null>(null), [error, setError] = useState("");
  const load = useCallback(() => api<{ playlists: Playlist[] }>(`/api/youtube/channels/${channelId}/playlists`).then((result) => setPlaylists(result.playlists)).catch((cause) => setError(problem(cause))), [channelId]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { let live = true; api<{ numbers: Numbers[] }>(`/api/youtube/channels/${channelId}/playlists/numbers?days=${days}`).then((result) => { if (live) setNumbers(new Map(result.numbers.map((row) => [row.playlist, row]))); }).catch(() => undefined); return () => { live = false; }; }, [channelId, days]);
  const open = playlists?.find((playlist) => playlist.id === openId) || null, listed = useMemo(() => new Set((playlists || []).flatMap((playlist) => playlist.videoIds)), [playlists]), loose = videos.filter((video) => !listed.has(video.videoId)).length;
  async function remove(playlist: Playlist) {
    if (!(await confirmCluster({ title: `Delete ${playlist.title}?`, message: "It goes from YouTube for good. The videos in it stay.", confirmLabel: "Delete playlist", tone: "danger" }))) return;
    try { await send(`/api/youtube/playlists/${playlist.id}`, "DELETE"); setOpenId(null); await load(); } catch (cause) { setError(problem(cause)); }
  }
  const dialog = editing ? <PlaylistDialog channelId={channelId} playlist={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={(id) => { setEditing(null); void load(); if (id) setOpenId(id); }} /> : null;
  if (open) return <><PlaylistPage key={open.id} playlist={open} numbers={numbers.get(open.id)} videos={videos} canWrite={canWrite} onBack={() => setOpenId(null)} onEdit={() => setEditing(open)} onRemove={() => void remove(open)} onChanged={() => void load()} onOpenVideo={onOpenVideo} />{dialog}</>;
  return <>
    <div className="yt__bar"><span className="muted">{playlists ? `${playlists.length} playlist${playlists.length === 1 ? "" : "s"}${loose ? ` · ${loose} video${loose === 1 ? "" : "s"} in none` : ""}` : ""}</span>{canWrite ? <span className="yt__barend"><ClusterButton size="compact" variant="primary" onClick={() => setEditing("new")}><ClusterIcon name="plus" />New playlist</ClusterButton></span> : null}</div>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {!playlists ? <p className="muted">Loading…</p> : !playlists.length ? <p className="yt__empty">No playlists yet.</p> : <ul className="yt__cards">{playlists.map((playlist) => { const row = numbers.get(playlist.id); return <li key={playlist.id}>
      <button type="button" className="yt__card" onClick={() => setOpenId(playlist.id)}>
        <span className="yt__cardthumb ch-stack">{playlist.thumbnailUrl ? <img src={playlist.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : null}<em><ClusterIcon name="playlist" />{playlist.itemCount}</em>{playlist.privacyStatus !== "public" ? <span className="yt__state" data-state={playlist.privacyStatus}><ClusterIcon name={playlist.privacyStatus === "private" ? "lock" : "link"} />{PRIVACY[playlist.privacyStatus]}</span> : null}</span>
        <strong>{playlist.title}</strong><small>{playlist.series ? `Series: ${playlist.series.name}` : " "}</small>
        <span className="yt__cardstats"><span title="Views inside the playlist"><b>{row ? compact(row.playlistViews) : "—"}</b> views</span><span title="Videos watched each time it's started"><b>{row ? row.viewsPerPlaylistStart.toFixed(1) : "—"}</b> in a row</span></span>
      </button></li>; })}</ul>}
    {dialog}
  </>;
}

function PlaylistPage({ playlist, numbers, videos, canWrite, onBack, onEdit, onRemove, onChanged, onOpenVideo }: { playlist: Playlist; numbers?: Numbers; videos: Video[]; canWrite: boolean; onBack: () => void; onEdit: () => void; onRemove: () => void; onChanged: () => void; onOpenVideo: (videoId: string) => void }) {
  const [full, setFull] = useState<Full | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [adding, setAdding] = useState(false), drag = useRef<number | null>(null), [over, setOver] = useState<number | null>(null);
  useEffect(() => { let live = true; api<{ playlist: Full }>(`/api/youtube/playlists/${playlist.id}`).then((result) => { if (live) setFull(result.playlist); }).catch((cause) => { if (live) setError(problem(cause)); }); return () => { live = false; }; }, [playlist.id, playlist.title]);
  async function run(work: () => Promise<{ playlist: Full }>) { setBusy(true); setError(""); try { setFull((await work()).playlist); onChanged(); } catch (cause) { setError(problem(cause)); } finally { setBusy(false); } }
  const move = (from: number, to: number) => { if (!full || from === to || to < 0 || to >= full.items.length) return; const items = [...full.items], [item] = items.splice(from, 1); items.splice(to, 0, item!); setFull({ ...full, items }); void run(() => send(`/api/youtube/playlists/${playlist.id}/items/${item!.id}`, "PATCH", { position: to })); };
  return <section className="ch-playlist">
    <header className="ch-head"><button type="button" className="ch-back" onClick={onBack}><ClusterIcon name="chevron-left" />Playlists</button><div><strong>{playlist.title}</strong><small>{[`${full?.items.length ?? playlist.itemCount} videos`, PRIVACY[playlist.privacyStatus], playlist.series ? `Series: ${playlist.series.name}` : ""].filter(Boolean).join(" · ")}</small></div>
      <span>{canWrite ? <><ClusterButton size="compact" variant="secondary" onClick={() => setAdding(true)}><ClusterIcon name="plus" />Add videos</ClusterButton><ClusterActionMenu label="Playlist" iconOnly items={[{ id: "edit", label: "Name and description", icon: "pen", onSelect: onEdit }, { id: "open", label: "Open on YouTube", icon: "play", onSelect: () => void window.open(`https://www.youtube.com/playlist?list=${playlist.id}`, "_blank", "noopener,noreferrer") }, { id: "delete", label: "Delete", icon: "trash", danger: true, separatorBefore: true, onSelect: onRemove }]} /></> : null}</span></header>
    {numbers ? <div className="ch-facts"><span><b>{compact(numbers.playlistViews)}</b>views</span><span><b>{compact(Math.round(numbers.playlistEstimatedMinutesWatched / 60))} h</b>watched</span><span><b>{compact(numbers.playlistStarts)}</b>started</span><span><b>{numbers.viewsPerPlaylistStart.toFixed(1)}</b>videos in a row</span><span><b>{numbers.averageTimeInPlaylist.toFixed(1)} min</b>each time</span><span><b>{compact(numbers.playlistSaves)}</b>saves</span></div> : null}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {!full ? error ? null : <p className="muted">Loading…</p> : !full.items.length ? <p className="yt__empty">Nothing in it yet.</p> : <ol className="ch-items" aria-busy={busy}>{full.items.map((item, index) => <li key={item.id} draggable={canWrite} data-over={over === index || undefined}
      onDragStart={(event) => { drag.current = index; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", item.id); }} onDragOver={(event) => { if (drag.current === null) return; event.preventDefault(); setOver(index); }} onDragEnd={() => { drag.current = null; setOver(null); }} onDrop={(event) => { event.preventDefault(); const from = drag.current; drag.current = null; setOver(null); if (from !== null) move(from, index); }}>
      <b>{index + 1}</b>{item.thumbnailUrl ? <img src={item.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" draggable={false} /> : <i />}
      <button type="button" disabled={!item.own} onClick={() => onOpenVideo(item.videoId)}><strong>{item.title}</strong><small>{[item.views != null ? `${compact(item.views)} views` : null, item.durationSeconds ? duration(item.durationSeconds) : null, item.privacyStatus && item.privacyStatus !== "public" ? PRIVACY[item.privacyStatus] : null].filter(Boolean).join(" · ")}</small></button>
      {canWrite ? <span><button type="button" aria-label="Move up" title="Move up" disabled={!index || busy} onClick={() => move(index, index - 1)}><ClusterIcon name="chevron-up" /></button><button type="button" aria-label="Move down" title="Move down" disabled={index === full.items.length - 1 || busy} onClick={() => move(index, index + 1)}><ClusterIcon name="chevron-down" /></button><button type="button" aria-label={`Take out ${item.title}`} title="Take out" disabled={busy} onClick={() => void run(() => send(`/api/youtube/playlists/${playlist.id}/items/${item.id}`, "DELETE"))}><ClusterIcon name="close" /></button></span> : null}
    </li>)}</ol>}
    {adding ? <VideoPicker title={`Add to ${playlist.title}`} action="Add" videos={videos.filter((video) => !full?.items.some((item) => item.videoId === video.videoId))} onClose={() => setAdding(false)} onPick={(videoIds) => { setAdding(false); void run(() => send(`/api/youtube/playlists/${playlist.id}/items`, "POST", { videoIds })); }} /> : null}
  </section>;
}

/** Pick some of the channel's videos. */
export function VideoPicker({ title, action, videos, onPick, onClose }: { title: string; action: string; videos: Video[]; onPick: (videoIds: string[]) => void; onClose: () => void }) {
  const [query, setQuery] = useState(""), [picked, setPicked] = useState<string[]>([]), shown = videos.filter((video) => video.title.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 120);
  return <ClusterModal open onClose={onClose} className="yt-dialog" ariaLabel={title}>
    <header><h2>{title}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <ClusterSearchField aria-label="Find a video" placeholder="Search" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} onClear={() => setQuery("")} />
    <ul className="ch-pick">{shown.map((video) => <li key={video.videoId}><label><input type="checkbox" checked={picked.includes(video.videoId)} onChange={(event) => setPicked(event.target.checked ? [...picked, video.videoId].slice(0, 50) : picked.filter((id) => id !== video.videoId))} />{video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <i />}<span><strong>{video.title}</strong><small>{compact(video.views)} views</small></span></label></li>)}{!shown.length ? <li className="muted">Nothing matches.</li> : null}</ul>
    <footer><ClusterButton variant="quiet" onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" disabled={!picked.length} onClick={() => onPick(picked)}>{action}{picked.length ? ` ${picked.length}` : ""}</ClusterButton></footer>
  </ClusterModal>;
}

function PlaylistDialog({ channelId, playlist, onClose, onSaved }: { channelId: string; playlist: Playlist | null; onClose: () => void; onSaved: (id?: string) => void }) {
  const [title, setTitle] = useState(playlist?.title || ""), [description, setDescription] = useState(playlist?.description || ""), [privacyStatus, setPrivacy] = useState((playlist?.privacyStatus || "public") as "public" | "unlisted" | "private"), [busy, setBusy] = useState(false), [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try { const result = await send<{ playlist: { id: string } }>(playlist ? `/api/youtube/playlists/${playlist.id}` : `/api/youtube/channels/${channelId}/playlists`, playlist ? "PATCH" : "POST", { title: title.trim(), description, privacyStatus }); onSaved(playlist ? undefined : result.playlist.id); }
    catch (cause) { setError(problem(cause)); setBusy(false); }
  }
  return <ClusterModal open onClose={onClose} busy={busy} className="yt-dialog yt-dialog--small" ariaLabel="Playlist">
    <header><h2>{playlist ? "Playlist" : "New playlist"}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <div className="yt__details"><label><span>Name<em data-over={title.length > 150 || undefined}>{title.length}/150</em></span><ClusterTextInput autoFocus value={title} onChange={(event) => setTitle(event.target.value)} /></label><label><span>Description</span><ClusterTextArea rows={4} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      <div className="yt__field"><span>Who can see it</span><ClusterSegmentedControl label="Who can see it" value={privacyStatus} onChange={setPrivacy} options={[{ value: "public", label: "Public" }, { value: "unlisted", label: "Unlisted" }, { value: "private", label: "Private" }]} /></div></div>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <footer><ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!title.trim() || title.length > 150} onClick={() => void save()}>{playlist ? "Save to YouTube" : "Make playlist"}</ClusterButton></footer>
  </ClusterModal>;
}
