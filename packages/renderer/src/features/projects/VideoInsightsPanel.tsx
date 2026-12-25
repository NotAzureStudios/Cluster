import { useEffect, useState } from "react";
import { ClusterButton, ClusterIconButton, ClusterLinkButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { api, API_URL, apiErrorPresentation } from "../../core/api";

type Chapter = { start: number; title: string };
type Insights = {
  durationSeconds: number; sceneCuts: number; chapters: Chapter[]; chaptersEdited: boolean;
  /** "speech" when chapter titles come from the speech captions. */
  chapterSource?: "speech" | "measured";
  /** Opening lines of what is said plus the chapter list, when speech captions exist. */
  descriptionDraft?: string | null;
  highlights: Array<{ start: number; end: number; score: number }>;
  picks: Array<{ time: number; url: string }>;
};
type View = "chapters" | "highlights" | "thumbnails";

export function timestamp(seconds: number, withHours = false) {
  const total = Math.max(0, Math.floor(seconds));
  const [hours, minutes, secs] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  return withHours || hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : `${minutes}:${String(secs).padStart(2, "0")}`;
}

export function youtubeChapters(chapters: Chapter[]) {
  const long = chapters.some((chapter) => chapter.start >= 3600);
  return chapters.map((chapter) => `${timestamp(chapter.start, long)} ${chapter.title}`).join("\n");
}

/** Suggested chapters, highlights and thumbnail frames for one video. */
export function VideoInsightsPanel({ assetId, canManage, onSeek, currentTime }: { assetId: string; canManage: boolean; onSeek: (seconds: number) => void; currentTime: () => number }) {
  const [insights, setInsights] = useState<Insights | null | undefined>(undefined);
  const [view, setView] = useState<View>("chapters");
  const [draft, setDraft] = useState<Chapter[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    setInsights(undefined); setStatus("");
    api<{ insights: Insights | null }>(`/api/review-assets/${encodeURIComponent(assetId)}/insights`)
      .then((result) => { if (live) { setInsights(result.insights); setDraft(result.insights?.chapters || []); } })
      .catch(() => { if (live) setInsights(null); });
    return () => { live = false; };
  }, [assetId]);

  if (insights === undefined) return null;

  async function generate() {
    setBusy(true);
    try {
      await api(`/api/review-assets/${encodeURIComponent(assetId)}/processing-jobs`, { method: "POST", body: JSON.stringify({ jobs: ["video_insights"] }) });
      setStatus("Analyzing. Check back in a minute.");
    } catch (cause) { setStatus(apiErrorPresentation(cause).message); }
    finally { setBusy(false); }
  }

  if (!insights) return <section className="vr-insights vr-insights--empty" aria-label="Insights">
    <span>No chapters or highlights yet</span>
    {status ? <span className="muted">{status}</span> : canManage ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void generate()}>Analyze video</ClusterButton> : null}
  </section>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(insights.chapters);
  const sorted = [...draft].sort((a, b) => a.start - b.start);

  async function save() {
    setBusy(true);
    try {
      const result = await api<{ chapters: Chapter[] }>(`/api/review-assets/${encodeURIComponent(assetId)}/insights/chapters`, { method: "PUT", body: JSON.stringify({ chapters: sorted }) });
      setInsights((current) => current ? { ...current, chapters: result.chapters, chaptersEdited: true } : current);
      setDraft(result.chapters); setStatus("Saved");
      // The description draft is built from the saved chapters.
      if (insights?.descriptionDraft) void api<{ insights: Insights | null }>(`/api/review-assets/${encodeURIComponent(assetId)}/insights`)
        .then((fresh) => setInsights((current) => current && fresh.insights ? { ...current, descriptionDraft: fresh.insights.descriptionDraft } : current)).catch(() => undefined);
    } catch (cause) { setStatus(apiErrorPresentation(cause).message); }
    finally { setBusy(false); }
  }

  async function copy() {
    await navigator.clipboard.writeText(youtubeChapters(sorted)).then(() => setStatus("Copied for YouTube"), () => setStatus("Couldn't copy"));
  }

  // Built from the saved chapters; unsaved edits are left out until saved.
  async function copyDescription() {
    await navigator.clipboard.writeText(insights?.descriptionDraft || "").then(() => setStatus("Description draft copied"), () => setStatus("Couldn't copy"));
  }

  return <section className="vr-insights" aria-label="Insights">
    <header>
      <ClusterSegmentedControl label="Insights" value={view} onChange={setView} options={[
        { value: "chapters", label: `Chapters ${insights.chapters.length || ""}`.trim() },
        { value: "highlights", label: `Highlights ${insights.highlights.length || ""}`.trim() },
        { value: "thumbnails", label: `Thumbnails ${insights.picks.length || ""}`.trim() },
      ]} />
      {status ? <span className="muted" role="status">{status}</span> : null}
      {view === "chapters" ? <div className="vr-insights__actions">
        {canManage ? <ClusterButton size="compact" variant="quiet" onClick={() => setDraft((rows) => [...rows, { start: Math.floor(currentTime()), title: "New chapter" }])}>Add at playhead</ClusterButton> : null}
        {canManage && dirty ? <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void save()}>Save</ClusterButton> : null}
        <ClusterButton size="compact" variant="secondary" disabled={sorted.length < 3} onClick={() => void copy()}>Copy for YouTube</ClusterButton>
        {insights.descriptionDraft ? <ClusterButton size="compact" variant="quiet" disabled={dirty} title={dirty ? "Save the chapters first" : "Opening lines from the speech captions, then the chapters"} onClick={() => void copyDescription()}>Copy description</ClusterButton> : null}
      </div> : null}
    </header>

    {view === "chapters" ? sorted.length ? <ol className="vr-insights__list">
      {sorted.map((chapter) => {
        const index = draft.indexOf(chapter);
        return <li key={`${index}-${chapter.start}`}>
          <ClusterButton size="compact" variant="quiet" className="vr-insights__time" onClick={() => onSeek(chapter.start)}>{timestamp(chapter.start)}</ClusterButton>
          {canManage ? <ClusterTextInput aria-label={`Chapter at ${timestamp(chapter.start)}`} value={chapter.title} maxLength={100}
            onChange={(event) => { const title = event.target.value; setDraft((rows) => rows.map((row, at) => at === index ? { ...row, title } : row)); }} /> : <span>{chapter.title}</span>}
          {canManage ? chapter.start !== 0 ? <ClusterIconButton size="compact" label="Remove chapter" onClick={() => setDraft((rows) => rows.filter((_, at) => at !== index))}><ClusterIcon name="close" /></ClusterIconButton> : <span className="vr-insights__spacer" aria-hidden="true" /> : null}
        </li>;
      })}
    </ol> : <p className="muted">Too short for chapters</p> : null}

    {view === "highlights" ? insights.highlights.length ? <ol className="vr-insights__list">
      {insights.highlights.map((highlight) => <li key={highlight.start}>
        <ClusterButton size="compact" variant="quiet" className="vr-insights__time" onClick={() => onSeek(highlight.start)}>{timestamp(highlight.start)}–{timestamp(highlight.end)}</ClusterButton>
        <span className="vr-insights__bar" aria-label={`Strength ${highlight.score}`}><i style={{ width: `${Math.max(6, highlight.score)}%` }} /></span>
      </li>)}
    </ol> : <p className="muted">Too short for highlights</p> : null}

    {view === "thumbnails" ? insights.picks.length ? <div className="vr-insights__picks">
      {insights.picks.map((pick, index) => <figure key={pick.url}>
        <button type="button" onClick={() => onSeek(pick.time)} aria-label={`Go to ${timestamp(pick.time)}`}><img src={`${API_URL}${pick.url}`} alt="" loading="lazy" /></button>
        <figcaption>{timestamp(pick.time)}<ClusterLinkButton size="compact" variant="quiet" href={`${API_URL}${pick.url}`} download={`thumbnail-${index + 1}.jpg`} aria-label="Download" title="Download"><ClusterIcon name="download" /></ClusterLinkButton></figcaption>
      </figure>)}
    </div> : <p className="muted">No clear frames found</p> : null}
  </section>;
}
