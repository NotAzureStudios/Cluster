import { useEffect, useMemo, useState } from "react";
import type { EditorView } from "prosemirror-view";
import { api, apiErrorPresentation } from "../../../core/api";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterEmptyState } from "../../../components/ClusterEmptyState";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../../components/ClusterSegmentedControl";
import { ClusterStatus } from "../../../components/ClusterStatus";
import { confirmCluster, promptCluster } from "../../../components/cluster-dialog-service";
import { openClusterMenu, showClusterMenu } from "../../../components/cluster-menu-service";
import { showToast } from "../../../core/toasts";
import type { Project } from "../../application/application-models";
import { NoteDocument } from "../../notes/NoteDocument";
import type { ProjectSetupControl } from "../setup/use-project-setup";
import { EntryPicture } from "./EntryPicture";
import { ScriptStatus, StoryLinks } from "./ScriptBar";
import { StoryEntries } from "./StoryEntries";
import { openCard, remembered, takeOpenScript, trashNote, useStory, type MenuItems, type Story, type StoryControl, type StoryScript } from "./story-data";
import "./story.css";

type Part = "outline" | "scenes" | "characters" | "world";
const PARTS: Array<{ value: Part; label: string }> = [{ value: "outline", label: "Outline" }, { value: "scenes", label: "Scenes" }, { value: "characters", label: "Characters" }, { value: "world", label: "World" }];
export type WorkspaceProps = { project: Project; canEdit: boolean; setup: ProjectSetupControl };

export default function StoryWorkspace({ project, canEdit, setup }: WorkspaceProps) {
  const control = useStory(project.id), { story, error, load, setError } = control;
  const partKey = `cluster:story-part:${project.id}`, sceneKey = `cluster:story-scene:${project.id}`;
  const [asked] = useState(() => takeOpenScript(project.id));
  const [part, setPart] = useState<Part>(() => asked ? "scenes" : (PARTS.find((entry) => entry.value === remembered(partKey))?.value || "outline"));
  const [sceneId, setSceneId] = useState<string | null>(() => asked || remembered(sceneKey) || null);
  const [entryId, setEntryId] = useState<string | null>(null);
  // Who's in a scene comes from its text, so it's read again when you go somewhere else.
  const go = (next: Part) => { setPart(next); remembered(partKey, next); if (part === "scenes") void load(); };
  const openScene = (id: string) => { setSceneId(id); remembered(sceneKey, id); if (part !== "scenes") go("scenes"); else void load(); };
  const openEntry = (id: string) => { const entry = story?.entries.find((item) => item.id === id); if (!entry) return; setEntryId(id); go(entry.kind === "character" ? "characters" : "world"); };
  const addScene = async (chapterId: string | null, open = false) => {
    try {
      const { script } = await api<{ script: StoryScript }>(`/api/projects/${project.id}/scripts`, { method: "POST", body: JSON.stringify({ kind: "scene", chapterId }) });
      await load(); if (open) openScene(script.id);
    } catch (reason) { setError(apiErrorPresentation(reason).message); }
  };
  if (!story) return error ? <ClusterEmptyState kind="restricted" title={error} actions={<ClusterButton onClick={() => void load()}>Try again</ClusterButton>} /> : <ClusterStatus state="loading">Loading story…</ClusterStatus>;
  return <section className="st" data-part={part}>
    <header className="st-bar">
      <ClusterSegmentedControl label="Story" value={part} onChange={go} options={PARTS} />
      <small>{[story.scenes.length ? `${story.scenes.reduce((total, scene) => total + scene.words, 0).toLocaleString()} words` : "", setup.setup?.series ? setup.setup.series.name : ""].filter(Boolean).join(" · ")}</small>
      {error ? <p role="alert">{error}</p> : null}
    </header>
    {part === "outline" ? <Outline story={story} control={control} projectId={project.id} canEdit={canEdit} onOpen={openScene} onAdd={addScene} /> : null}
    {part === "scenes" ? <Scenes story={story} control={control} project={project} setup={setup} canEdit={canEdit} openId={sceneId} onOpen={openScene} onAdd={(chapterId) => addScene(chapterId, true)} onEntry={openEntry} /> : null}
    {part === "characters" ? <StoryEntries key="characters" kinds={["character"]} story={story} control={control} projectId={project.id} canEdit={canEdit} openId={entryId} onOpen={setEntryId} onScene={openScene} /> : null}
    {part === "world" ? <StoryEntries key="world" kinds={["place", "faction", "item", "lore"]} story={story} control={control} projectId={project.id} canEdit={canEdit} openId={entryId} onOpen={setEntryId} onScene={openScene} /> : null}
  </section>;
}

/** Chapters in order, then the scenes that aren't in one. */
function groups(story: Story) {
  const loose = story.scenes.filter((scene) => !scene.chapterId || !story.chapters.some((chapter) => chapter.id === scene.chapterId));
  return [...story.chapters.map((chapter) => ({ ...chapter, scenes: story.scenes.filter((scene) => scene.chapterId === chapter.id) })), ...(loose.length || !story.chapters.length ? [{ id: null as string | null, title: story.chapters.length ? "No chapter" : "Scenes", scenes: loose }] : [])];
}
const StatusIcon = ({ status }: { status: StoryScript["status"] }) => status === "draft" ? null : <i className="st-state" data-status={status} title={status === "locked" ? "Locked" : "In review"}><ClusterIcon name={status === "locked" ? "lock" : "clock"} /></i>;

function Outline({ story, control, projectId, canEdit, onOpen, onAdd }: { story: Story; control: StoryControl; projectId: string; canEdit: boolean; onOpen: (id: string) => void; onAdd: (chapterId: string | null) => Promise<void> }) {
  const { run, setStory, load, setError } = control;
  const [dragging, setDragging] = useState<{ type: "scene" | "chapter"; id: string } | null>(null);
  const [over, setOver] = useState("");
  const parts = groups(story);
  function save(chapters: Story["chapters"], scenes: StoryScript[]) {
    setStory({ ...story, chapters, scenes });
    void run(`/api/projects/${projectId}/story/order`, "PUT", { chapters: chapters.map((chapter) => chapter.id), scenes: scenes.map((scene) => ({ id: scene.id, chapterId: scene.chapterId })) });
  }
  /** Put a scene in a chapter, before another scene or at its end. */
  function place(sceneId: string, chapterId: string | null, beforeId: string | null) {
    if (sceneId === beforeId) return;
    const scene = { ...story.scenes.find((entry) => entry.id === sceneId)!, chapterId }, rest = parts.map((part) => ({ id: part.id, scenes: part.scenes.filter((entry) => entry.id !== sceneId) }));
    const target = rest.find((part) => part.id === chapterId) || (rest.push({ id: chapterId, scenes: [] }), rest[rest.length - 1]), at = beforeId ? target.scenes.findIndex((entry) => entry.id === beforeId) : -1;
    target.scenes.splice(at < 0 ? target.scenes.length : at, 0, scene);
    save(story.chapters, rest.flatMap((part) => part.scenes));
  }
  function moveChapter(id: string, beforeId: string | null) {
    if (id === beforeId) return;
    const rest = story.chapters.filter((chapter) => chapter.id !== id), at = beforeId ? rest.findIndex((chapter) => chapter.id === beforeId) : rest.length;
    rest.splice(at, 0, story.chapters.find((chapter) => chapter.id === id)!);
    save(rest, story.scenes);
  }
  const drop = (chapterId: string | null, beforeId: string | null) => ({
    onDragOver: (event: React.DragEvent) => { if (dragging?.type !== "scene") return; event.preventDefault(); event.stopPropagation(); setOver(`${chapterId}:${beforeId}`); },
    onDrop: (event: React.DragEvent) => { if (dragging?.type !== "scene") return; event.preventDefault(); event.stopPropagation(); place(dragging.id, chapterId, beforeId); setDragging(null); setOver(""); },
    "data-over": over === `${chapterId}:${beforeId}` || undefined,
  });
  const end = () => { setDragging(null); setOver(""); };
  const renameChapter = async (chapter: { id: string; title: string }) => { const title = await promptCluster({ title: "Rename chapter", message: "", label: "Name", initialValue: chapter.title, confirmLabel: "Rename" }); if (title?.trim() && title.trim() !== chapter.title) await run(`/api/story-chapters/${chapter.id}`, "PATCH", { title: title.trim() }); };
  const addChapter = async () => { const title = await promptCluster({ title: "New chapter", message: "", label: "Name", initialValue: `Chapter ${story.chapters.length + 1}`, confirmLabel: "Add" }); if (title?.trim()) await run(`/api/projects/${projectId}/story/chapters`, "POST", { title: title.trim() }); };
  const chapterMenu = (chapter: { id: string; title: string }, index: number): MenuItems => [
    { id: "rename", label: "Rename", icon: "pen", onSelect: () => void renameChapter(chapter) },
    { id: "up", label: "Move up", icon: "chevron-up", disabled: !index, onSelect: () => moveChapter(chapter.id, story.chapters[index - 1].id) },
    { id: "down", label: "Move down", icon: "chevron-down", disabled: index === story.chapters.length - 1, onSelect: () => moveChapter(chapter.id, story.chapters[index + 2]?.id || null) },
    { id: "delete", label: "Delete chapter", description: "Its scenes stay", icon: "trash", danger: true, separatorBefore: true, onSelect: () => void run(`/api/story-chapters/${chapter.id}`, "DELETE") },
  ];
  const sceneMenu = (scene: StoryScript): MenuItems => [
    { id: "open", label: "Open", icon: "note", onSelect: () => onOpen(scene.id) },
    ...(canEdit ? [
      ...story.chapters.filter((chapter) => chapter.id !== scene.chapterId).map((chapter, index) => ({ id: `to-${chapter.id}`, label: `Move to ${chapter.title}`, icon: "forward" as const, separatorBefore: !index, onSelect: () => place(scene.id, chapter.id, null) })),
      { id: "trash", label: "Move to Trash", icon: "trash" as const, danger: true, separatorBefore: true, onSelect: () => void remove(scene) },
    ] : []),
  ];
  async function remove(scene: StoryScript) {
    if (!await confirmCluster({ title: `Move ${scene.title} to Trash?`, message: "You can restore it from the Library's Trash.", confirmLabel: "Move to Trash", tone: "danger" })) return;
    try { await trashNote(scene.noteId); } catch (reason) { setError(apiErrorPresentation(reason).message); }
    await load();
  }
  async function summarize(scene: StoryScript, summary: string) {
    if (summary.trim() === (scene.summary || "")) return;
    try { await api(`/api/project-scripts/${scene.id}`, { method: "PATCH", body: JSON.stringify({ summary: summary.trim() || null }) }); await load(); } catch (reason) { setError(apiErrorPresentation(reason).message); }
  }
  return <div className="st-outline">
    {parts.map((part, partIndex) => <section key={part.id || "loose"} className="st-chapter" data-dragging={dragging?.id === part.id || undefined}
      data-chapter-over={over === `chapter:${part.id}` || undefined}
      onDragOver={(event) => { if (dragging?.type === "chapter" && part.id) { event.preventDefault(); setOver(`chapter:${part.id}`); } }}
      onDrop={(event) => { if (dragging?.type === "chapter" && part.id) { event.preventDefault(); moveChapter(dragging.id, part.id); end(); } }}>
      <header draggable={Boolean(canEdit && part.id)} onDragStart={(event) => { if (!part.id) return; event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", part.title); setDragging({ type: "chapter", id: part.id }); }} onDragEnd={end}
        onContextMenu={(event) => { if (canEdit && part.id) openClusterMenu(event, part.title, chapterMenu({ id: part.id, title: part.title }, partIndex)); }}>
        <h3>{part.title}</h3><small>{part.scenes.length || ""}</small>
        {canEdit && part.id ? <ClusterIconButton size="compact" label={`${part.title} actions`} onClick={(event) => { const box = event.currentTarget.getBoundingClientRect(); showClusterMenu({ x: box.left, y: box.bottom + 4 }, event.currentTarget, part.title, chapterMenu({ id: part.id!, title: part.title }, partIndex)); }}><ClusterIcon name="more" /></ClusterIconButton> : null}
      </header>
      <ol className="st-cards" {...drop(part.id, null)}>
        {part.scenes.map((scene) => <li key={scene.id} className="st-card" data-dragging={dragging?.id === scene.id || undefined} {...drop(part.id, scene.id)} draggable={canEdit}
          onDragStart={(event) => { if ((event.target as HTMLElement).closest?.("textarea")) return; event.stopPropagation(); event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", scene.title); setDragging({ type: "scene", id: scene.id }); }} onDragEnd={end}
          onContextMenu={(event) => openClusterMenu(event, scene.title, sceneMenu(scene))}>
          <button type="button" className="st-card__title" onClick={() => onOpen(scene.id)}><b>{scene.title}</b><StatusIcon status={scene.status} /></button>
          {canEdit ? <textarea defaultValue={scene.summary || ""} key={scene.summary || ""} rows={2} maxLength={600} placeholder="What happens" aria-label={`What happens in ${scene.title}`} onFocus={(event) => { event.currentTarget.closest("li")!.draggable = false; }} onBlur={(event) => { event.currentTarget.closest("li")!.draggable = true; void summarize(scene, event.currentTarget.value); }} /> : scene.summary ? <p>{scene.summary}</p> : null}
          <footer><Cast story={story} scene={scene} /><small>{scene.words ? scene.words.toLocaleString() : ""}</small></footer>
        </li>)}
        {canEdit ? <li className="st-add"><button type="button" onClick={() => void onAdd(part.id)}><ClusterIcon name="plus" />Scene</button></li> : null}
      </ol>
    </section>)}
    {canEdit ? <ClusterButton size="compact" variant="quiet" className="st-newchapter" onClick={() => void addChapter()}><ClusterIcon name="plus" />Chapter</ClusterButton> : null}
  </div>;
}

function Cast({ story, scene, onEntry }: { story: Story; scene: StoryScript; onEntry?: (id: string) => void }) {
  const cast = scene.entryIds.map((id) => story.entries.find((entry) => entry.id === id)).filter((entry): entry is Story["entries"][number] => Boolean(entry && entry.kind === "character")).sort((a, b) => (scene.lines[b.id] || 0) - (scene.lines[a.id] || 0));
  if (!cast.length) return <span className="st-cast" />;
  return <span className="st-cast">{cast.slice(0, 6).map((entry) => { const title = `${entry.name}${scene.lines[entry.id] ? `, ${scene.lines[entry.id]} ${scene.lines[entry.id] === 1 ? "line" : "lines"}` : ""}`; return onEntry ? <button key={entry.id} type="button" aria-label={title} onClick={() => onEntry(entry.id)}><EntryPicture entry={entry} title={title} /></button> : <EntryPicture key={entry.id} entry={entry} title={title} />; })}{cast.length > 6 ? <small>+{cast.length - 6}</small> : null}</span>;
}

function Scenes({ story, control, project, setup, canEdit, openId, onOpen, onAdd, onEntry }: { story: Story; control: StoryControl; project: Project; setup: ProjectSetupControl; canEdit: boolean; openId: string | null; onOpen: (id: string) => void; onAdd: (chapterId: string | null) => Promise<void>; onEntry: (id: string) => void }) {
  const { load, setError } = control;
  const parts = groups(story), scene = story.scenes.find((entry) => entry.id === openId) || parts.flatMap((part) => part.scenes)[0] || null;
  const cast = useMemo(() => story.entries.map((entry) => ({ id: entry.id, kind: entry.kind, name: entry.name, aliases: entry.aliases, summary: entry.summary, color: entry.color, pictureItemId: entry.pictureItemId })), [story.entries]);
  const reviewState = setup.setup?.reviews.map((review) => review.latest?.status).join();
  useEffect(() => { void load(); }, [reviewState]);
  const addCharacter = (view: EditorView): MenuItems => {
    const { from, to } = view.state.selection, name = view.state.doc.textBetween(from, to, " ").replace(/\u200b/g, "").trim();
    return [
      ...(canEdit && name && name.length <= 60 && !story.entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase()) ? [{ id: "character", label: `Add ${name} as a character`, icon: "user" as const, onSelect: () => void control.run(`/api/projects/${project.id}/story/entries`, "POST", { kind: "character", name }) }] : []),
      ...(canEdit && scene ? [{ id: "card", label: name ? "Make a card from this" : "Make a card for the scene", icon: "board" as const, separatorBefore: false, onSelect: () => void makeCard(name || scene.title) }] : []),
    ];
  };
  async function makeCard(title: string) {
    try { const made = await api<{ boardId: string; boardName: string; cardIds: string[] }>(`/api/project-scripts/${scene!.id}/cards`, { method: "POST", body: JSON.stringify({ cards: [{ title: title.slice(0, 200) }] }) }); await load(); showToast({ tone: "success", title: `Card added to ${made.boardName}`, duration: 6_000, action: { label: "Open", onSelect: () => openCard(project.id, made.boardId, made.cardIds[0]) } }); }
    catch (reason) { setError(apiErrorPresentation(reason).message); }
  }
  if (!scene) return <ClusterEmptyState title="No scenes yet" icon="note" actions={canEdit ? <ClusterButton variant="primary" onClick={() => void onAdd(null)}>Write the first scene</ClusterButton> : undefined} />;
  return <div className="st-split">
    <nav className="st-list" aria-label="Scenes">
      {parts.map((part) => <section key={part.id || "loose"}><h3>{part.title}{canEdit ? <button type="button" aria-label={`Add a scene to ${part.title}`} title="Add a scene" onClick={() => void onAdd(part.id)}><ClusterIcon name="plus" /></button> : null}</h3>
        {part.scenes.map((entry) => <button key={entry.id} type="button" aria-current={entry.id === scene.id || undefined} onClick={() => onOpen(entry.id)}><span>{entry.title}</span><StatusIcon status={entry.status} /></button>)}
      </section>)}
    </nav>
    <div className="st-main">
      <div className="st-strip">
        <Cast story={story} scene={scene} onEntry={onEntry} />
        <StoryLinks owner={{ scriptId: scene.id }} projectId={project.id} links={scene.links} titles={story.titles} canEdit={canEdit} onChanged={() => void load()} onError={setError} />
        {canEdit ? <ClusterIconButton size="compact" label="Make a card for this scene" onClick={() => void makeCard(scene.title)}><ClusterIcon name="board" /></ClusterIconButton> : null}
        <ScriptStatus script={scene} setup={setup} canEdit={canEdit} onChanged={() => void load()} onError={setError} />
      </div>
      <NoteDocument key={scene.noteId} id={scene.noteId} canEdit={canEdit} cast={cast} onEntry={onEntry} menuExtra={addCharacter} onDelete={() => void load()} />
    </div>
  </div>;
}
