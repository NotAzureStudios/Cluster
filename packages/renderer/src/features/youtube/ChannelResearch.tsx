import { useCallback, useEffect, useState } from "react";
import { api } from "../../core/api";
import { compact } from "../../components/ClusterCharts";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { copyClusterText } from "../../core/clipboard";
import { duration } from "./YouTubeAnalyticsTabs";
import { problem, send, type Hub, type Idea } from "./channel-data";

export type SearchResult = { videoId: string; title: string; channelId: string; channelTitle: string; subscribers: number | null; publishedAt: string | null; views: number; likes: number; durationSeconds: number | null; thumbnailUrl: string | null; tags: string[] };
type Facts = { looked: number; smaller: number | null; under10k: number; thisYear: number; thisMonth: number; inTitle: number; shorts: number; views: { least: number; most: number }; rank: number | null; tags: Array<{ tag: string; used: number }> };
export type Keyword = { id: string; term: string; tracked: boolean; checkedAt: string | null; results: SearchResult[] | null; facts: Facts | null; ranks: Array<{ day: string; rank: number | null }>; own: { days: number | null; searches: Array<{ term: string; views: number }>; videos: Array<{ videoId: string; title: string; thumbnailUrl: string | null; views: number }> } };
type Listed = { left: number; keywords: Array<{ id: string; term: string; tracked: boolean; checkedAt: string | null; rank: number | null; before?: number | null }>; found: Array<{ term: string; views: number }> };
export const since = (value: string | null) => { if (!value) return ""; const days = Math.floor((Date.now() - Date.parse(value)) / 86_400_000); return days < 1 ? "today" : days < 31 ? `${days} day${days === 1 ? "" : "s"} ago` : days < 365 ? `${Math.round(days / 30.4)} mo ago` : `${Math.floor(days / 365)} yr ago`; };

/** Look into a search before making a video for it, and keep the ideas that come out. */
export function ChannelResearch({ channelId, hub, canEdit, onHub, onProject, onOpenVideo }: { channelId: string; hub: Hub | null; canEdit: boolean; onHub: () => void; onProject: (idea: Idea) => void; onOpenVideo: (videoId: string) => void }) {
  const [listed, setListed] = useState<Listed | null>(null), [open, setOpen] = useState<Keyword | null>(null), [query, setQuery] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const load = useCallback(() => api<Listed>(`/api/youtube/channels/${channelId}/keywords`).then(setListed).catch((cause) => setError(problem(cause))), [channelId]);
  useEffect(() => { setOpen(null); void load(); }, [load]);
  async function look(term: string, refresh = false) {
    if (term.trim().length < 2) return;
    setBusy(true); setError(""); setQuery(term);
    try { setOpen((await send<{ keyword: Keyword }>(`/api/youtube/channels/${channelId}/keywords`, "POST", { term, refresh })).keyword); void load(); } catch (cause) { setError(problem(cause)); } finally { setBusy(false); }
  }
  async function show(id: string) { setError(""); try { const { keyword } = await api<{ keyword: Keyword }>(`/api/youtube/keywords/${id}`); setQuery(keyword.term); setOpen(keyword); } catch (cause) { setError(problem(cause)); } }
  return <div className="ch-research">
    <form className="ch-search" onSubmit={(event) => { event.preventDefault(); void look(query); }}>
      <ClusterSearchField aria-label="What would people search for?" placeholder="What would people search for?" value={query} onChange={(event) => setQuery(event.target.value)} onClear={() => { setQuery(""); setOpen(null); }} />
      <ClusterButton type="submit" variant="primary" busy={busy} disabled={!canEdit || query.trim().length < 2}>Look it up</ClusterButton>{listed ? <small className="muted" title="Google's daily allowance for searches">{listed.left} left today</small> : null}
    </form>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {open ? <KeywordPage keyword={open} canEdit={canEdit} busy={busy} onClose={() => { setOpen(null); setQuery(""); }} onRefresh={() => void look(open.term, true)} onOpenVideo={onOpenVideo}
      onTrack={(tracked) => { setOpen({ ...open, tracked }); void send(`/api/youtube/keywords/${open.id}`, "PATCH", { tracked }).then(load).catch((cause) => setError(problem(cause))); }}
      onIdea={() => void send(`/api/youtube/channels/${channelId}/ideas`, "POST", { title: open.term.charAt(0).toUpperCase() + open.term.slice(1), source: "keyword", sourceId: open.id, sourceText: open.term }).then(onHub).catch((cause) => setError(problem(cause)))} saved={Boolean(hub?.ideas.some((idea) => idea.sourceId === open.id))} /> : <div className="ch-two">
      <section className="yt__panel"><header><strong>Searches</strong></header>
        {!listed?.keywords.length ? <p className="muted">What you look up stays here. Follow one to see where you come up each week.</p> : <ul className="ch-rows">{listed.keywords.map((row) => <li key={row.id}><button type="button" onClick={() => void show(row.id)}>{row.tracked ? <ClusterIcon name="bell" /> : <ClusterIcon name="search" />}<span>{row.term}</span><small>{row.rank ? <b data-tone={row.before !== undefined && (row.before === null || row.before > row.rank) ? "good" : undefined}>#{row.rank}</b> : "Not in the first 50"}{` · ${since(row.checkedAt)}`}</small></button>{canEdit ? <button type="button" aria-label={`Forget ${row.term}`} title="Forget" onClick={() => void send(`/api/youtube/keywords/${row.id}`, "DELETE").then(load)}><ClusterIcon name="close" /></button> : null}</li>)}</ul>}
        {listed?.found.length ? <><h4>People find you with</h4><div className="ch-chips">{listed.found.map((row) => <button key={row.term} type="button" disabled={!canEdit || busy} title={`${compact(row.views)} views`} onClick={() => void look(row.term)}>{row.term}<b>{compact(row.views)}</b></button>)}</div></> : null}
      </section>
      <Ideas channelId={channelId} ideas={hub?.ideas || null} canEdit={canEdit} onChanged={onHub} onProject={onProject} onLook={(term) => void look(term)} />
    </div>}
  </div>;
}

function KeywordPage({ keyword, canEdit, busy, saved, onClose, onRefresh, onTrack, onIdea, onOpenVideo }: { keyword: Keyword; canEdit: boolean; busy: boolean; saved: boolean; onClose: () => void; onRefresh: () => void; onTrack: (tracked: boolean) => void; onIdea: () => void; onOpenVideo: (videoId: string) => void }) {
  const { facts, results, own } = keyword, [copied, setCopied] = useState(false);
  return <>
    <header className="ch-head"><button type="button" className="ch-back" onClick={onClose}><ClusterIcon name="chevron-left" />Research</button><div><strong>{keyword.term}</strong><small>{keyword.checkedAt ? `Looked up ${since(keyword.checkedAt)}` : ""}</small></div>
      <span>{canEdit ? <><ClusterToggle checked={keyword.tracked} onCheckedChange={onTrack} label="Follow" /><ClusterButton size="compact" variant="secondary" disabled={saved} onClick={onIdea}><ClusterIcon name={saved ? "check" : "plus"} />{saved ? "In your ideas" : "Save as an idea"}</ClusterButton><ClusterButton size="compact" variant="quiet" busy={busy} onClick={onRefresh}>Look again</ClusterButton></> : null}</span></header>
    {!facts || !results ? <p className="yt__empty">The results are over 30 days old, so they're gone. Look again to see who ranks now.</p> : <>
      <div className="ch-meters">
        {facts.smaller !== null ? <Meter of={facts.looked} value={facts.smaller} label="channels your size or smaller" /> : null}<Meter of={facts.looked} value={facts.under10k} label="channels under 10K" /><Meter of={facts.looked} value={facts.inTitle} label="say it in the title" /><Meter of={facts.looked} value={facts.thisYear} label="from the last year" /><Meter of={facts.looked} value={facts.shorts} label="are Shorts" />
      </div>
      <div className="ch-two ch-two--wide"><section className="yt__panel"><header><strong>Who comes up</strong><small>{compact(facts.views.least)} to {compact(facts.views.most)} views in the first {facts.looked}</small></header>
        <ol className="ch-results">{results.slice(0, 20).map((row, index) => <li key={row.videoId} data-own={facts.rank === index + 1 || undefined}><b>{index + 1}</b>{row.thumbnailUrl ? <img src={row.thumbnailUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <i />}<a href={`https://www.youtube.com/watch?v=${row.videoId}`} target="_blank" rel="noreferrer"><strong>{row.title}</strong><small>{row.channelTitle}{row.subscribers != null ? ` · ${compact(row.subscribers)} subscribers` : ""}</small></a><span><b>{compact(row.views)}</b><small>{since(row.publishedAt)}{row.durationSeconds ? ` · ${duration(row.durationSeconds)}` : ""}</small></span></li>)}</ol></section>
        <div className="ch-side">
          <section className="yt__panel"><header><strong>You</strong><small>{facts.rank ? `#${facts.rank}` : "Not in the first 50"}</small></header>
            {keyword.ranks.length > 1 ? <Ranks ranks={keyword.ranks} /> : null}
            {own.searches.length ? <><h4>Views from searches like it{own.days ? `, ${own.days} days` : ""}</h4><ol className="yt__terms">{own.searches.map((row) => <li key={row.term}><span>{row.term}</span><b>{compact(row.views)}</b></li>)}</ol></> : null}
            {own.videos.length ? <><h4>Your videos about it</h4><ul className="ch-rows">{own.videos.map((video) => <li key={video.videoId}><button type="button" onClick={() => onOpenVideo(video.videoId)}>{video.thumbnailUrl ? <img src={video.thumbnailUrl} alt="" referrerPolicy="no-referrer" /> : null}<span>{video.title}</span><small>{compact(video.views)}</small></button></li>)}</ul></> : null}
            {!own.searches.length && !own.videos.length ? <p className="muted">You have nothing about this yet.</p> : null}</section>
          {facts.tags.length ? <section className="yt__panel"><header><strong>Tags they share</strong><button type="button" className="yt__cardlink" onClick={() => { void copyClusterText(facts.tags.map((entry) => entry.tag).join(", ")); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button></header><div className="ch-chips">{facts.tags.map((entry) => <span key={entry.tag} title={`${entry.used} of ${facts.looked} use it`}>{entry.tag}<b>{entry.used}</b></span>)}</div></section> : null}
        </div></div>
    </>}
  </>;
}
const Meter = ({ of, value, label }: { of: number; value: number; label: string }) => <div className="ch-meter" aria-label={`${value} of ${of} ${label}`}><b>{value}<small>/{of}</small></b><span aria-hidden="true">{Array.from({ length: of }, (_, index) => <i key={index} data-on={index < value || undefined} />)}</span><small>{label}</small></div>;
function Ranks({ ranks }: { ranks: Keyword["ranks"] }) {
  const last = ranks.slice(-16);
  return <div className="ch-ranks" role="img" aria-label={`Your place by week: ${last.map((row) => row.rank || "none").join(", ")}`}>{last.map((row) => <i key={row.day} title={`${row.day}: ${row.rank ? `#${row.rank}` : "not in the first 50"}`} data-none={!row.rank || undefined} style={{ height: `${row.rank ? Math.max(8, 100 - (row.rank - 1) * 1.9) : 4}%` }} />)}</div>;
}

const SOURCE = { manual: "bulb", comment: "comment", keyword: "search" } as const;
function Ideas({ channelId, ideas, canEdit, onChanged, onProject, onLook }: { channelId: string; ideas: Idea[] | null; canEdit: boolean; onChanged: () => void; onProject: (idea: Idea) => void; onLook: (term: string) => void }) {
  const [title, setTitle] = useState(""), [error, setError] = useState("");
  const run = (work: Promise<unknown>) => { setError(""); void work.then(onChanged).catch((cause) => setError(problem(cause))); };
  const open = (ideas || []).filter((idea) => !idea.projectId);
  return <section className="yt__panel"><header><strong>Ideas</strong>{open.length ? <small>{open.length}</small> : null}</header>
    {canEdit ? <form className="yt__inline" onSubmit={(event) => { event.preventDefault(); if (title.trim()) { run(send(`/api/youtube/channels/${channelId}/ideas`, "POST", { title: title.trim() })); setTitle(""); } }}><ClusterTextInput aria-label="New idea" placeholder="New idea" maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /><ClusterButton size="compact" variant="secondary" type="submit" disabled={!title.trim()}>Add</ClusterButton></form> : null}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {!open.length ? <p className="muted">Save a comment or a search as an idea, or write one down.</p> : <ul className="ch-ideas">{open.map((idea) => <li key={idea.id}><ClusterIcon name={SOURCE[idea.source] === "bulb" ? "star" : SOURCE[idea.source] as "comment" | "search"} /><div><strong>{idea.title}</strong>{idea.source === "comment" ? <small>“{idea.sourceText}” {idea.sourceBy}</small> : idea.note ? <small>{idea.note}</small> : null}</div>
      {canEdit ? <span><ClusterButton size="compact" variant="secondary" onClick={() => onProject(idea)}>Make a project</ClusterButton><ClusterActionMenu label={`${idea.title} actions`} iconOnly items={[{ id: "look", label: "Look it up", icon: "search", onSelect: () => onLook(idea.sourceText && idea.source === "keyword" ? idea.sourceText : idea.title) }, { id: "delete", label: "Remove", icon: "trash", danger: true, onSelect: () => run(send(`/api/youtube/ideas/${idea.id}`, "DELETE")) }]} /></span> : null}</li>)}</ul>}
  </section>;
}
