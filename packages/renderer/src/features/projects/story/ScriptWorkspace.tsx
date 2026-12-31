import { useCallback, useEffect, useState } from "react";
import type { EditorView } from "prosemirror-view";
import { api, apiErrorPresentation } from "../../../core/api";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterEmptyState } from "../../../components/ClusterEmptyState";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterInput } from "../../../components/ClusterNativeControls";
import { ClusterModal } from "../../../components/ClusterModal";
import { ClusterStatus } from "../../../components/ClusterStatus";
import { LibraryIcon } from "../../../components/LibraryIcon";
import { showToast } from "../../../core/toasts";
import { NoteDocument } from "../../notes/NoteDocument";
import { runtimeLabel, scriptRows, type ScriptRow } from "../../notes/note-writing";
import { ScriptStatus, StoryLinks } from "./ScriptBar";
import type { WorkspaceProps } from "./StoryWorkspace";
import { openCard, remembered, takeOpenScript, type LinkTitles, type MenuItems, type StoryScript } from "./story-data";
import "./story.css";

/** What's said, beside what's on screen. Usually one script; a project can have more. */
export default function ScriptWorkspace({ project, canEdit, setup }: WorkspaceProps) {
  const key = `cluster:script:${project.id}`;
  const [data, setData] = useState<{ scripts: StoryScript[]; titles: LinkTitles } | null>(null);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState<string>(() => takeOpenScript(project.id) || remembered(key));
  const [view, setView] = useState<EditorView | null>(null);
  const [shots, setShots] = useState<ScriptRow[] | null>(null);
  const load = useCallback(() => api<{ scripts: StoryScript[]; titles: LinkTitles }>(`/api/projects/${encodeURIComponent(project.id)}/scripts`).then(setData).catch((reason) => setError(apiErrorPresentation(reason).message)), [project.id]);
  const reviewState = setup.setup?.reviews.map((review) => review.latest?.status).join();
  useEffect(() => { void load(); }, [load, reviewState]);
  const open = (id: string) => { setOpenId(id); remembered(key, id); void load(); };
  async function add() {
    try { const made = await api<{ script: StoryScript }>(`/api/projects/${project.id}/scripts`, { method: "POST", body: JSON.stringify({ kind: "video", title: data?.scripts.length ? `Script ${data.scripts.length + 1}` : project.name }) }); await load(); open(made.script.id); }
    catch (reason) { setError(apiErrorPresentation(reason).message); }
  }
  if (!data) return error ? <ClusterEmptyState kind="restricted" title={error} actions={<ClusterButton onClick={() => { setError(""); void load(); }}>Try again</ClusterButton>} /> : <ClusterStatus state="loading">Loading script…</ClusterStatus>;
  const script = data.scripts.find((entry) => entry.id === openId) || data.scripts[0];
  if (!script) return <ClusterEmptyState title="No script yet" icon="note" actions={canEdit ? <ClusterButton variant="primary" onClick={() => void add()}>Start the script</ClusterButton> : undefined} />;
  async function makeCards(cards: Array<{ title: string; description?: string }>) {
    setShots(null);
    try {
      const made = await api<{ boardId: string; boardName: string; cardIds: string[] }>(`/api/project-scripts/${script.id}/cards`, { method: "POST", body: JSON.stringify({ cards }) });
      await load();
      showToast({ tone: "success", title: made.cardIds.length === 1 ? `Card added to ${made.boardName}` : `${made.cardIds.length} cards added to ${made.boardName}`, duration: 6_000, action: { label: "Open", onSelect: () => openCard(project.id, made.boardId, made.cardIds[0]) } });
    } catch (reason) { setError(apiErrorPresentation(reason).message); }
  }
  const lineMenu = (editor: EditorView): MenuItems => {
    const { from, to } = editor.state.selection, line = (from === to ? editor.state.selection.$from.parent.textContent : editor.state.doc.textBetween(from, to, " ")).replace(/\u200b/g, "").trim();
    return canEdit && line ? [{ id: "card", label: "Make a card from this", icon: "board", onSelect: () => void makeCards([{ title: line.slice(0, 200) }]) }] : [];
  };
  return <section className="st st-script">
    {error ? <p className="st-error" role="alert">{error}</p> : null}
    <div className="st-main">
      <div className="st-strip">
        {data.scripts.length > 1 ? <span className="st-tabs" role="tablist" aria-label="Scripts">{data.scripts.map((entry) => <button key={entry.id} type="button" role="tab" aria-selected={entry.id === script.id} onClick={() => open(entry.id)}>{entry.title}</button>)}</span> : null}
        <StoryLinks owner={{ scriptId: script.id }} projectId={project.id} links={script.links} titles={data.titles} canEdit={canEdit} onChanged={() => void load()} onError={setError} />
        {canEdit ? <><ClusterButton size="compact" variant="quiet" disabled={!view} onClick={() => setShots(view ? scriptRows(view.state.doc) : [])}><LibraryIcon set="tabler" name="layout-kanban" />Shots to cards</ClusterButton>
          <ClusterIconButton size="compact" label="Another script" onClick={() => void add()}><ClusterIcon name="plus" /></ClusterIconButton></> : null}
        <ScriptStatus script={script} setup={setup} canEdit={canEdit} onChanged={() => void load()} onError={setError} />
      </div>
      <NoteDocument key={script.noteId} id={script.noteId} canEdit={canEdit} onView={setView} menuExtra={lineMenu} onDelete={() => void load()} />
    </div>
    {shots ? <Shots rows={shots} made={new Set(script.links.filter((link) => link.targetType === "card").map((link) => data.titles[`card:${link.targetId}`]?.title))} onClose={() => setShots(null)} onMake={(cards) => void makeCards(cards)} /> : null}
  </section>;
}

/** Pick which shots become cards. Ones that already are start unticked. */
function Shots({ rows, made, onClose, onMake }: { rows: ScriptRow[]; made: Set<string | undefined>; onClose: () => void; onMake: (cards: Array<{ title: string; description?: string }>) => void }) {
  const shots = rows.filter((row) => row.shown).slice(0, 100).map((row) => ({ ...row, title: row.shown.slice(0, 200) }));
  const [off, setOff] = useState(() => new Set(shots.flatMap((shot, index) => made.has(shot.title) ? [index] : [])));
  const chosen = shots.filter((_shot, index) => !off.has(index));
  return <ClusterModal open onClose={onClose} className="modal panel st-shotbox" ariaLabel="Shots to cards">
    <header><strong>Shots to cards</strong><ClusterIconButton size="compact" label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    {shots.length ? <ul className="st-shots">{shots.map((shot, index) => <li key={index}><label><ClusterInput type="checkbox" checked={!off.has(index)} onChange={(event) => { const next = new Set(off); if (event.target.checked) next.delete(index); else next.add(index); setOff(next); }} /><span><b>{shot.title}</b><small>{[shot.section, shot.said ? runtimeLabel(shot.said.split(/\s+/).length) : ""].filter(Boolean).join(" · ")}</small></span></label></li>)}</ul>
      : <p className="muted">Nothing is written on the "On screen" side yet.</p>}
    <footer><ClusterButton variant="primary" disabled={!chosen.length} onClick={() => onMake(chosen.map((shot) => ({ title: shot.title, ...(shot.said || shot.section ? { description: [shot.section, shot.said].filter(Boolean).join("\n\n") } : {}) })))}>{chosen.length === 1 ? "Make 1 card" : `Make ${chosen.length} cards`}</ClusterButton></footer>
  </ClusterModal>;
}
