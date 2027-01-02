import { useCallback, useEffect, useRef, useState } from "react";
import { normalizeVideoOptions, type ClusterVideoOptions } from "@cluster/shared";
import { api } from "../../core/api";
import { compact } from "../../components/ClusterCharts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ItemPicker } from "../picker";
import { LibraryPicture } from "./PublishDialog";
import { since, type Keyword, type SearchResult } from "./ChannelResearch";
import { problem, send } from "./channel-data";
import "./youtube.css";
import "./channel-hub.css";

type Place = "search" | "home" | "next" | "phone";
/** Where YouTube cuts a title off, roughly, by where it's shown. */
const CUT: Record<Place, number> = { search: 100, home: 68, next: 56, phone: 62 };

/** Titles and thumbnails side by side with what people would really see around them. */
export function VideoWorkshop({ projectId, channel, canEdit, video, onSaved }: { projectId: string; channel: { id: string; title: string; thumbnailUrl: string | null }; canEdit: boolean; video?: { videoId: string; title: string; canWrite: boolean } | null; onSaved?: () => void }) {
  const [options, setOptions] = useState<ClusterVideoOptions | null>(null), [name, setName] = useState(""), [draft, setDraft] = useState(""), [term, setTerm] = useState(""), [keyword, setKeyword] = useState<Keyword | null>(null), [place, setPlace] = useState<Place>("search"), [picking, setPicking] = useState(false), [busy, setBusy] = useState<"look" | "use" | "">(""), [error, setError] = useState(""), [done, setDone] = useState("");
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const save = useCallback((next: ClusterVideoOptions) => { const clean = normalizeVideoOptions(next); setOptions(clean); setDone(""); saving.current = saving.current.then(() => send(`/api/projects/${projectId}/video-options`, "PUT", clean)).catch((cause) => setError(problem(cause))); }, [projectId]);
  async function look(words: string) { if (words.trim().length < 2) return; setBusy("look"); setError(""); try { setKeyword((await send<{ keyword: Keyword }>(`/api/youtube/channels/${channel.id}/keywords`, "POST", { term: words })).keyword); if (options && options.term !== words) save({ ...options, term: words }); } catch (cause) { setError(problem(cause)); } finally { setBusy(""); } }
  useEffect(() => { let live = true; api<{ options: ClusterVideoOptions; name: string }>(`/api/projects/${projectId}/video-options`).then((result) => { if (live) { setOptions(result.options); setName(result.name); setTerm(result.options.term); } }).catch((cause) => { if (live) setError(problem(cause)); }); return () => { live = false; }; }, [projectId]);
  if (!options) return <p className="muted">{error || "Loading…"}</p>;
  const title = options.title || options.titles[0] || video?.title || name, thumbnail = options.thumbnail || options.thumbnails[0] || "", add = () => { const text = draft.trim(); if (!text) return; save({ ...options, titles: [...options.titles, text], title: options.title || text }); setDraft(""); };
  const around = (keyword?.results || []).filter((row) => row.channelTitle !== channel.title), others = around.slice(0, place === "search" ? 6 : place === "phone" ? 3 : 7), at = place === "search" ? 1 : 2;
  async function use() {
    if (!video) return;
    setBusy("use"); setError("");
    try { if (title !== video.title) await send(`/api/youtube/videos/${video.videoId}/details`, "PATCH", { title }); if (options!.thumbnail) await send(`/api/youtube/videos/${video.videoId}/thumbnail`, "POST", { libraryItemId: options!.thumbnail }); setDone("On YouTube now"); onSaved?.(); }
    catch (cause) { setError(problem(cause)); } finally { setBusy(""); }
  }
  return <div className="ch-workshop">
    <div className="ch-workshop__own">
      <section className="yt__panel"><header><strong>Titles</strong><small>{options.titles.length ? "Pick the one to use" : ""}</small></header>
        {options.titles.length ? <ul className="ch-titles" role="radiogroup" aria-label="Titles">{options.titles.map((entry) => <li key={entry} data-on={title === entry || undefined}><button type="button" role="radio" aria-checked={title === entry} disabled={!canEdit} onClick={() => save({ ...options, title: entry })}><i /><span>{entry}</span><small data-over={entry.length > 100 || undefined} title={entry.length > 100 ? "YouTube takes 100" : undefined}>{entry.length}</small></button>{canEdit ? <button type="button" aria-label={`Remove ${entry}`} onClick={() => save({ ...options, titles: options.titles.filter((other) => other !== entry) })}><ClusterIcon name="close" /></button> : null}</li>)}</ul> : null}
        {canEdit && options.titles.length < 12 ? <form className="yt__inline" onSubmit={(event) => { event.preventDefault(); add(); }}><input className="ch-input" aria-label="Another title" placeholder={options.titles.length ? "Another title" : name} value={draft} maxLength={120} onChange={(event) => setDraft(event.target.value)} /><ClusterButton size="compact" variant="secondary" type="submit" disabled={!draft.trim()}>Add</ClusterButton></form> : null}</section>
      <section className="yt__panel"><header><strong>Thumbnails</strong>{canEdit && options.thumbnails.length < 8 ? <ClusterButton size="compact" variant="quiet" onClick={() => setPicking(true)}><ClusterIcon name="plus" />Add</ClusterButton> : null}</header>
        {options.thumbnails.length ? <ul className="ch-thumbs" role="radiogroup" aria-label="Thumbnails">{options.thumbnails.map((id, index) => <li key={id} data-on={thumbnail === id || undefined}><button type="button" role="radio" aria-checked={thumbnail === id} aria-label={`Thumbnail ${index + 1}`} disabled={!canEdit} onClick={() => save({ ...options, thumbnail: id })}><LibraryPicture itemId={id} /></button>{canEdit ? <button type="button" aria-label={`Remove thumbnail ${index + 1}`} onClick={() => save({ ...options, thumbnails: options.thumbnails.filter((other) => other !== id) })}><ClusterIcon name="close" /></button> : null}</li>)}</ul> : <p className="muted">Add pictures from the Library, or make one on a whiteboard: More › Use as a thumbnail.</p>}</section>
      {video?.canWrite ? <div className="ch-use"><ClusterButton variant="primary" size="compact" busy={busy === "use"} disabled={title.length > 100 || (title === video.title && !options.thumbnail)} onClick={() => void use()}>Use on YouTube</ClusterButton><small className="muted">{done}</small></div> : null}
      {keyword?.facts?.tags.length ? <section className="yt__panel"><header><strong>Tags they share</strong></header><div className="ch-chips">{keyword.facts.tags.slice(0, 18).map((entry) => <span key={entry.tag}>{entry.tag}<b>{entry.used}</b></span>)}</div></section> : null}
    </div>
    <section className="yt__panel ch-workshop__view"><header><form className="ch-search" onSubmit={(event) => { event.preventDefault(); void look(term); }}><ClusterSearchField aria-label="Next to the results for" placeholder="Next to the results for…" value={term} onChange={(event) => setTerm(event.target.value)} onClear={() => { setTerm(""); setKeyword(null); }} /><ClusterButton size="compact" type="submit" variant="secondary" busy={busy === "look"} disabled={!canEdit || term.trim().length < 2}>Compare</ClusterButton></form>
      <ClusterSegmentedControl label="Where" value={place} onChange={setPlace} options={[{ value: "search", label: "Search" }, { value: "home", label: "Home" }, { value: "next", label: "Up next" }, { value: "phone", label: "Phone" }]} /></header>
      {error ? <p className="yt__error" role="alert">{error}</p> : null}
      <ol className="ch-around" data-place={place}>{[...others.slice(0, at), null, ...others.slice(at)].map((row, index) => <ResultCard key={row?.videoId || "own"} row={row} place={place} own={{ title, thumbnail, channel }} index={index} />)}</ol>
      {title.length > CUT[place] ? <p className="muted">Cut off here after about {CUT[place]} characters.</p> : null}
    </section>
    {picking ? <ItemPicker filesOnly accept="image/*" title="Thumbnail" action="Add" onClose={() => setPicking(false)} onChoose={(items) => { setPicking(false); const ids = items.flatMap((item) => item.library ? [item.library.id] : []); if (ids.length) save({ ...options, thumbnails: [...options.thumbnails, ...ids], thumbnail: options.thumbnail || ids[0]! }); }} /> : null}
  </div>;
}

function ResultCard({ row, place, own, index }: { row: SearchResult | null; place: Place; own: { title: string; thumbnail: string; channel: { title: string; thumbnailUrl: string | null } }; index: number }) {
  const title = row?.title || own.title, cut = title.length > CUT[place] ? `${title.slice(0, CUT[place]).trimEnd()}…` : title, seconds = row ? row.durationSeconds || 0 : 720;
  return <li data-own={!row || undefined} style={{ order: index }}><span className="ch-around__pic">{row ? row.thumbnailUrl ? <img src={row.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : null : own.thumbnail ? <LibraryPicture itemId={own.thumbnail} /> : <i><ClusterIcon name="image" /></i>}<em>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</em></span>
    <div><strong>{cut}</strong><small>{row ? `${compact(row.views)} views · ${since(row.publishedAt)}` : "New"}</small><small>{row ? row.channelTitle : own.channel.title}</small></div></li>;
}
