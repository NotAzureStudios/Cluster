import { useEffect, useRef, useState } from "react";
import { apiErrorPresentation } from "../../../core/api";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterEmptyState } from "../../../components/ClusterEmptyState";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterTextArea } from "../../../components/ClusterTextArea";
import { ClusterTextInput } from "../../../components/ClusterTextInput";
import { CompactColorField } from "../../../components/ColorField";
import { confirmCluster } from "../../../components/cluster-dialog-service";
import { LibraryIcon } from "../../../components/LibraryIcon";
import { ItemPicker } from "../../picker";
import { Name } from "../setup/shape-editors";
import { EntryPicture } from "./EntryPicture";
import { StoryLinks } from "./ScriptBar";
import { KINDS, type Story, type StoryControl, type StoryEntry, type StoryKind } from "./story-data";

const FIELDS: Record<StoryKind, Array<{ key: string; label: string; rows: number }>> = {
  character: [{ key: "bio", label: "Who they are", rows: 6 }, { key: "voice", label: "How they talk", rows: 4 }],
  place: [{ key: "about", label: "About", rows: 8 }], faction: [{ key: "about", label: "About", rows: 8 }], item: [{ key: "about", label: "About", rows: 8 }], lore: [{ key: "about", label: "About", rows: 14 }],
};

/** Characters, or the places, factions, items and lore: a list, and one of them open. */
export function StoryEntries({ kinds, story, control, projectId, canEdit, openId, onOpen, onScene }: { kinds: StoryKind[]; story: Story; control: StoryControl; projectId: string; canEdit: boolean; openId: string | null; onOpen: (id: string | null) => void; onScene: (id: string) => void }) {
  const { run, setError } = control;
  const [adding, setAdding] = useState<StoryKind | null>(null);
  const mine = story.entries.filter((entry) => kinds.includes(entry.kind)), entry = mine.find((item) => item.id === openId) || mine[0] || null;
  const used = (id: string) => story.scenes.filter((scene) => scene.entryIds.includes(id)).length;
  async function add(kind: StoryKind, name: string) {
    setAdding(null);
    if (!name.trim()) return;
    const made = await run<Story & { entryId: string }>(`/api/projects/${projectId}/story/entries`, "POST", { kind, name: name.trim() });
    if (made) onOpen(made.entryId);
  }
  return <div className="st-split">
    <nav className="st-list st-people" aria-label={kinds.length > 1 ? "World" : KINDS[kinds[0]].many}>
      {kinds.map((kind) => <section key={kind}><h3>{KINDS[kind].many}{canEdit ? <button type="button" aria-label={`Add ${KINDS[kind].one.toLowerCase()}`} title={`Add ${KINDS[kind].one.toLowerCase()}`} onClick={() => setAdding(kind)}><ClusterIcon name="plus" /></button> : null}</h3>
        {mine.filter((item) => item.kind === kind).map((item) => <button key={item.id} type="button" aria-current={item.id === entry?.id || undefined} onClick={() => onOpen(item.id)}><EntryPicture entry={item} /><span>{item.name}{item.from ? <small>{item.from}</small> : null}</span>{used(item.id) ? <em title={`In ${used(item.id)} ${used(item.id) === 1 ? "scene" : "scenes"}`}>{used(item.id)}</em> : null}</button>)}
        {adding === kind ? <ClusterTextInput autoFocus placeholder="Name" aria-label={`${KINDS[kind].one} name`} maxLength={120} onBlur={(event) => void add(kind, event.currentTarget.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { event.currentTarget.value = ""; setAdding(null); } }} /> : null}
      </section>)}
    </nav>
    {entry ? <EntryPage key={entry.id} entry={entry} story={story} control={control} projectId={projectId} canEdit={canEdit && !entry.from} onScene={onScene} onError={setError} onDeleted={() => onOpen(null)} />
      : <ClusterEmptyState title={kinds.length > 1 ? "Nothing in the world yet" : "No characters yet"} icon={kinds.length > 1 ? "globe" : "users"} actions={canEdit ? <>{kinds.map((kind) => <ClusterButton key={kind} size="compact" onClick={() => setAdding(kind)}><LibraryIcon set="tabler" name={KINDS[kind].icon} />{KINDS[kind].one}</ClusterButton>)}</> : undefined} />}
  </div>;
}

function EntryPage({ entry, story, control, projectId, canEdit, onScene, onError, onDeleted }: { entry: StoryEntry; story: Story; control: StoryControl; projectId: string; canEdit: boolean; onScene: (id: string) => void; onError: (message: string) => void; onDeleted: () => void }) {
  const { run, load } = control;
  const [picking, setPicking] = useState(false);
  const scenes = story.scenes.filter((scene) => scene.entryIds.includes(entry.id));
  // The newest revision, so two quick edits in a row don't argue with each other.
  const revision = useRef(entry.revision);
  useEffect(() => { revision.current = entry.revision; }, [entry.revision]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const change = (body: Record<string, unknown>) => { queue.current = queue.current.then(async () => { const next = await run(`/api/story-entries/${entry.id}`, "PATCH", { ...body, expectedRevision: revision.current }); const saved = next?.entries.find((item) => item.id === entry.id); if (saved) revision.current = saved.revision; }).catch((reason) => onError(apiErrorPresentation(reason).message)); };
  const latest = useRef(entry.details); latest.current = entry.details;
  const remove = async () => { if (await confirmCluster({ title: `Delete ${entry.name}?`, message: scenes.length ? "The scenes keep the name in their text." : "", confirmLabel: "Delete", tone: "danger" }) && await run(`/api/story-entries/${entry.id}`, "DELETE")) onDeleted(); };
  return <article className="st-entry">
    <header>
      <button type="button" className="st-entry__pic" disabled={!canEdit} aria-label={entry.pictureItemId ? "Change picture" : "Add a picture"} title={canEdit ? entry.pictureItemId ? "Change picture" : "Add a picture" : undefined} onClick={() => setPicking(true)}><EntryPicture entry={entry} size="large" /></button>
      <div className="st-entry__name">
        {canEdit ? <><Name value={entry.name} max={120} label="Name" onSave={(name) => change({ name })} /><Name value={entry.summary || ""} max={600} label="In a line" optional placeholder={entry.kind === "character" ? "Who they are, in a line" : "What it is, in a line"} onSave={(summary) => change({ summary: summary || null })} /></> : <><h2>{entry.name}</h2>{entry.summary ? <p>{entry.summary}</p> : null}</>}
        <Aliases value={entry.aliases} canEdit={canEdit} onChange={(aliases) => change({ aliases })} />
      </div>
      {entry.from ? <small className="st-from">From {entry.from}</small> : null}
      {canEdit ? <><CompactColorField label="Color" ariaLabel="Color in scenes" showLabel={false} showValue={false} value={entry.color || "#57c1ff"} onChange={(color) => change({ color })} /><ClusterIconButton size="compact" label={`Delete ${entry.name}`} onClick={() => void remove()}><ClusterIcon name="trash" /></ClusterIconButton></> : null}
    </header>
    <div className="st-entry__body">
      <div className="st-entry__fields">{FIELDS[entry.kind].map((field) => canEdit ? <label key={field.key}><span>{field.label}</span><ClusterTextArea key={entry.details[field.key] || ""} rows={field.rows} defaultValue={entry.details[field.key] || ""} maxLength={20_000} onBlur={(event) => { const value = event.currentTarget.value; if (value !== (latest.current[field.key] || "")) { latest.current = { ...latest.current, [field.key]: value }; change({ details: latest.current }); } }} /></label>
        : entry.details[field.key] ? <section key={field.key}><h3>{field.label}</h3><p>{entry.details[field.key]}</p></section> : null)}</div>
      <aside>
        <h3>Scenes</h3>
        {scenes.length ? <ul>{scenes.map((scene) => <li key={scene.id}><button type="button" onClick={() => onScene(scene.id)}><span>{scene.title}</span>{scene.lines[entry.id] ? <small>{scene.lines[entry.id]} {scene.lines[entry.id] === 1 ? "line" : "lines"}</small> : null}</button></li>)}</ul> : <p>{`Shows up here once a scene mentions ${entry.name}.`}</p>}
        <h3>Linked</h3>
        <StoryLinks owner={{ entryId: entry.id }} projectId={projectId} links={entry.links} titles={story.titles} canEdit={canEdit} onChanged={() => void load()} onError={onError} />
      </aside>
    </div>
    {picking ? <ItemPicker filesOnly accept="image/*" title={`Picture of ${entry.name}`} action="Use" onClose={() => setPicking(false)} onChoose={(items) => { setPicking(false); const file = items[0]?.library; if (file) change({ pictureItemId: file.id }); }} /> : null}
  </article>;
}

/** Other names a scene might use for them. */
function Aliases({ value, canEdit, onChange }: { value: string[]; canEdit: boolean; onChange: (value: string[]) => void }) {
  if (!canEdit && !value.length) return null;
  return <span className="st-aliases">{value.map((name) => <span key={name}>{name}{canEdit ? <button type="button" aria-label={`Remove ${name}`} onClick={() => onChange(value.filter((entry) => entry !== name))}><ClusterIcon name="close" /></button> : null}</span>)}
    {canEdit && value.length < 12 ? <input placeholder={value.length ? "Add a name" : "Also called"} aria-label="Also called" maxLength={80} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} onBlur={(event) => { const name = event.currentTarget.value.trim(); event.currentTarget.value = ""; if (name && !value.includes(name)) onChange([...value, name]); }} /> : null}</span>;
}
