import { compact } from "../../components/ClusterCharts";
import { useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { StepsEditor, VideoTimeline, type Timeline } from "./YouTubeTimeline";

const shortDate = (value: string | null | undefined, withYear = false) => value ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) }) : "";
const todayInput = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10); };

/* ---- Title and thumbnail tests ------------------------------------------ */

type Stats = { views: number; impressions: number; ctr: number; avgViewPercent: number; days: number; viewsPerDay: number };
type Period = { id: string | null; kind: "title" | "thumbnail"; value: string; imageUrl: string | null; source: string; startedAt: string; endedAt: string | null; stats: Stats | null; note: string | null };

/** Every title and thumbnail a video has had, and how each did while it was live. */
export function VariantTests({ videoId }: { videoId: string }) {
  const [data, setData] = useState<{ periods: Period[]; canEdit: boolean } | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => api<{ periods: Period[]; canEdit: boolean }>(`/api/youtube/videos/${videoId}/variants`).then(setData).catch((cause) => setError(apiErrorPresentation(cause).message)), [videoId]);
  useEffect(() => { void load(); }, [load]);
  async function remove(period: Period) {
    if (!period.id) return;
    try { await api(`/api/youtube/variants/${period.id}`, { method: "DELETE" }); await load(); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
  }
  if (!data) return error ? <section className="yt__panel"><header><strong>Title and thumbnail tests</strong></header><p className="muted">{error}</p></section> : null;
  const kinds = (["title", "thumbnail"] as const).map((kind) => ({ kind, rows: data.periods.filter((period) => period.kind === kind) })).filter((group) => group.rows.length);
  return <section className="yt__panel yt__tests">
    <header><strong>Title and thumbnail tests</strong>{data.canEdit && !adding ? <ClusterButton size="compact" variant="quiet" onClick={() => setAdding(true)}><ClusterIcon name="plus" />Log a change</ClusterButton> : null}</header>
    {error ? <p className="muted">{error}</p> : null}
    {adding ? <VariantForm videoId={videoId} onDone={() => { setAdding(false); void load(); }} onCancel={() => setAdding(false)} /> : null}
    {!kinds.length && !adding ? <p className="muted">Nothing logged yet. Title changes on YouTube are picked up on the next sync; log thumbnail swaps here.</p> : null}
    {kinds.map(({ kind, rows }) => {
      const scored = rows.filter((row) => row.stats && row.stats.impressions >= 100);
      const best = scored.length >= 2 ? scored.reduce((top, row) => row.stats!.ctr > top.stats!.ctr ? row : top) : null;
      return <table key={kind} className="yt__testtable">
        <thead><tr><th>{kind === "title" ? "Title" : "Thumbnail"}</th><th>Live</th><th className="num">Views / day</th><th className="num">CTR</th><th className="num">Avg viewed</th><th aria-label="Actions" /></tr></thead>
        <tbody>{rows.map((row, index) => <tr key={row.id || `implied-${kind}-${index}`} data-best={row === best || undefined}>
          <td className="yt__testvalue">{row.imageUrl ? <img src={row.imageUrl} alt="" referrerPolicy="no-referrer" /> : null}<span><strong>{row.value}</strong>{row.source === "sync" ? <small>Noticed on sync</small> : row.source === "implied" ? <small>Before the first logged change</small> : null}</span></td>
          <td>{shortDate(row.startedAt)} – {row.endedAt ? shortDate(row.endedAt) : "now"}{row.stats ? <small>{row.stats.days} day{row.stats.days === 1 ? "" : "s"}</small> : null}</td>
          {row.stats ? <>
            <td className="num">{compact(row.stats.viewsPerDay)}</td>
            <td className="num">{row.stats.impressions ? `${row.stats.ctr.toFixed(1)}%` : "—"}{row === best ? <small>Best</small> : null}</td>
            <td className="num">{row.stats.avgViewPercent ? `${Math.round(row.stats.avgViewPercent)}%` : "—"}</td>
          </> : <td colSpan={3} className="muted">{row.note || "—"}</td>}
          <td>{data.canEdit && row.id ? <button type="button" className="yt__icon" aria-label={`Remove ${row.value}`} title="Remove" onClick={() => void remove(row)}><ClusterIcon name="close" /></button> : null}</td>
        </tr>)}</tbody>
      </table>;
    })}
    {kinds.some((group) => group.rows.some((row) => !row.endedAt && row.note)) ? <p className="yt__fine">The live stretch is partial: YouTube reports about two days behind.</p> : null}
  </section>;
}

function VariantForm({ videoId, onDone, onCancel }: { videoId: string; onDone: () => void; onCancel: () => void }) {
  const [kind, setKind] = useState<"title" | "thumbnail">("thumbnail");
  const [value, setValue] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [day, setDay] = useState(todayInput());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try {
      const startedAt = day === todayInput() ? new Date().toISOString() : new Date(`${day}T00:00:00`).toISOString();
      await api(`/api/youtube/videos/${videoId}/variants`, { method: "POST", body: JSON.stringify({ kind, value: value.trim(), imageUrl: imageUrl.trim() || null, startedAt }) });
      onDone();
    } catch (cause) { setError(apiErrorPresentation(cause).message); setBusy(false); }
  }
  return <form className="yt__form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <ClusterSegmentedControl label="What changed" value={kind} onChange={setKind} options={[{ value: "thumbnail", label: "Thumbnail" }, { value: "title", label: "Title" }]} />
    <ClusterTextInput aria-label={kind === "title" ? "New title" : "What the thumbnail shows"} placeholder={kind === "title" ? "New title" : "What the new thumbnail shows"} value={value} maxLength={200} onChange={(event) => setValue(event.target.value)} required />
    {kind === "thumbnail" ? <ClusterTextInput aria-label="Image link" placeholder="Image link (optional)" type="url" value={imageUrl} onChange={(event) => setImageUrl(event.target.value)} /> : null}
    <ClusterTextInput aria-label="Changed on" type="date" value={day} max={todayInput()} onChange={(event) => setDay(event.target.value)} />
    <div className="yt__formactions"><ClusterButton size="compact" variant="quiet" type="button" onClick={onCancel}>Cancel</ClusterButton><ClusterButton size="compact" variant="primary" type="submit" busy={busy} disabled={!value.trim()}>Log</ClusterButton></div>
    {error ? <p className="yt__error">{error}</p> : null}
  </form>;
}

/* ---- Video projects on the Planner -------------------------------------- */

type Plan = { projectId: string; name: string; color: string | null; status: string; plannedAt: string | null; published: boolean; timeline: Timeline;
  checklist: { done: number; total: number }; clips: { total: number; published: number }; videos: Array<{ videoId: string; title: string; thumbnailUrl: string | null; views: number }>; sponsors: string[] };

/** Video projects on the channel as timelines, soonest first, and on the Planner what's just gone out. */
export function ProductionPlans({ channelId, canEdit, canManage, quiet = false }: { channelId: string; canEdit: boolean; canManage: boolean; quiet?: boolean }) {
  const [data, setData] = useState<{ plans: Plan[]; steps: Array<{ key: string; label: string }> } | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ plans: Plan[]; steps: Array<{ key: string; label: string }> }>(`/api/youtube/channels/${channelId}/plans`).then(setData).catch(() => setData({ plans: [], steps: [] })), [channelId]);
  useEffect(() => { void load(); }, [load]);
  if (!data) return null;
  const coming = data.plans.filter((plan) => !plan.published);
  const out = quiet ? [] : data.plans.filter((plan) => plan.published).slice(-5).reverse();
  if (quiet && !coming.length) return null;
  const open = (projectId: string) => openClusterWorkNavigation({ screen: "project", projectId });
  async function toggle(plan: Plan, key: string, done: boolean) {
    setError("");
    // Shown at once; the reload corrects it if the server says otherwise.
    setData((current) => current && { ...current, plans: current.plans.map((row) => row !== plan ? row : { ...row, timeline: withStep(row.timeline, key, done) }) });
    try { await api(`/api/projects/${encodeURIComponent(plan.projectId)}/channel`, { method: "PUT", body: JSON.stringify({ channelId, steps: { [key]: done } }) }); }
    catch (cause) { setError(apiErrorPresentation(cause).message); }
    await load();
  }
  return <section className="yt__panel yt__plans">
    <header><strong>In production <span className="muted">{coming.length}</span></strong>{canManage ? <ClusterButton size="compact" variant="quiet" onClick={() => setEditing(true)}>Edit steps</ClusterButton> : null}</header>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {!coming.length ? <p className="muted">No video projects yet. Open a project and add it to the channel.</p>
      : <ul className="yt__production">{coming.map((plan) => {
        const late = plan.plannedAt && new Date(plan.plannedAt).getTime() < Date.now();
        return <li key={plan.projectId}>
          <button type="button" className="yt__planrow" onClick={() => open(plan.projectId)}>
            <i style={{ background: plan.color || "var(--accent)" }} />
            <span><strong>{plan.name}</strong><small>{[plan.sponsors.length ? `Sponsored by ${plan.sponsors.join(", ")}` : null, plan.clips.total ? `${plan.clips.total} Short${plan.clips.total === 1 ? "" : "s"}` : null, `${plan.checklist.done} of ${plan.checklist.total} ready to upload`].filter(Boolean).join(" · ")}</small></span>
            <b data-late={late || undefined}>{plan.plannedAt ? `${late ? "Due" : "Out"} ${shortDate(plan.plannedAt)}` : "No date"}</b>
          </button>
          <VideoTimeline timeline={plan.timeline} onToggle={canEdit ? (key, done) => void toggle(plan, key, done) : undefined} />
        </li>;
      })}</ul>}
    {out.length ? <><h4>Out now</h4><ul>{out.map((plan) => <li key={plan.projectId}><button type="button" className="yt__planrow" onClick={() => open(plan.projectId)}>
      <i style={{ background: plan.color || "var(--accent)" }} />
      <span><strong>{plan.name}</strong><small>{plan.clips.total ? `${plan.clips.published}/${plan.clips.total} Shorts out` : "No Shorts"}</small></span>
      <b>{compact(plan.videos.reduce((sum, video) => sum + video.views, 0))} views</b>
    </button></li>)}</ul></> : null}
    {editing ? <StepsEditor steps={data.steps} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); void load(); }} /> : null}
  </section>;
}

function withStep(timeline: Timeline, key: string, done: boolean): Timeline {
  const steps = timeline.steps.map((step) => step.key === key ? { ...step, done, at: done ? new Date().toISOString() : null } : step);
  return { steps, current: steps.find((step) => !step.done)?.key || null };
}

/* ---- Comments into cards ------------------------------------------------ */

/** Turn a comment into a card on a project's board; once it has one, open it. */
export function CommentCard({ commentId, card, projects, onMade }: { commentId: string; card: { id: string; title: string; boardId: string; projectId: string } | null; projects: Array<{ id: string; name: string }>; onMade: () => void }) {
  const [picking, setPicking] = useState(false);
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (card) return <button type="button" className="yt__cardlink" onClick={() => openClusterWorkNavigation({ screen: "board", projectId: card.projectId, boardId: card.boardId })}><ClusterIcon name="board" />{card.title}</button>;
  if (!picking) return <button type="button" className="yt__cardlink" onClick={() => setPicking(true)}><ClusterIcon name="plus" />Make card</button>;
  async function make() {
    setBusy(true); setError("");
    try { await api(`/api/youtube/comments/${encodeURIComponent(commentId)}/card`, { method: "POST", body: JSON.stringify({ projectId }) }); onMade(); }
    catch (cause) { setError(apiErrorPresentation(cause).message); setBusy(false); }
  }
  return <span className="yt__makecard">
    <ClusterSelect ariaLabel="Project for the card" placeholder="Project" value={projectId} onChange={setProjectId} options={projects.map((project) => ({ value: project.id, label: project.name }))} />
    <ClusterButton size="compact" variant="primary" busy={busy} disabled={!projectId} onClick={() => void make()}>Make card</ClusterButton>
    <ClusterButton size="compact" variant="quiet" onClick={() => setPicking(false)}>Cancel</ClusterButton>
    {error ? <small className="yt__error">{error}</small> : null}
  </span>;
}
