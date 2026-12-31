import { useEffect, useRef, useState } from "react";
import { CLUSTER_PRODUCTION_PROFILE_DEFINITIONS, normalizeClusterProjectTypeId, type ClusterProjectTypeDefinition } from "@cluster/shared";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSettingsRow } from "../../components/ClusterSettingsPrimitives";
import { ClusterStatus } from "../../components/ClusterStatus";
import { ClusterToggle } from "../../components/ClusterToggle";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ResourceIconPicker } from "../../components/ResourceIconPicker";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { writeProjectTypePresetsCache } from "../application/modules/project-shell-helpers";
import { ChipList, ModuleGrid, Name, ReviewsEditor, ShapeCard, StepsEditor } from "../projects/setup/shape-editors";
import "./settings-pages.css";
import "./project-types.css";

type Type = ClusterProjectTypeDefinition;
type View = { types: Type[]; defaultTypeId: string; inUse: Record<string, number>; templates: Type[] };

/** The studio's project types. Each change saves as it's made, and every project on the type follows. */
export function ProjectTypesSettings({ buildProfiles, technologies, onTechnologies, onChange }: { buildProfiles: readonly { key: string; label: string }[]; technologies: string[]; onTechnologies: (ids: string[]) => void; onChange: (types: Type[], defaultTypeId: string) => void }) {
  const [view, setView] = useState<View | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waiting = useRef(0);

  function apply(next: View) {
    setView(next);
    writeProjectTypePresetsCache(next.types);
    onChange(next.types, next.defaultTypeId);
  }
  useEffect(() => { api<View>("/api/admin/project-types").then((next) => { setView(next); setSelected((current) => current || next.defaultTypeId); }).catch((reason) => setError(apiErrorPresentation(reason).message)); }, []);

  /** Changes go out in order; the newest answer wins once they're all in. */
  function run(path: string, init: RequestInit, after?: (next: View) => void) {
    setError("");
    waiting.current += 1;
    queue.current = queue.current.then(() => api<View>(path, init)).then((next) => { waiting.current -= 1; if (!waiting.current) apply(next); after?.(next); }, async (reason) => {
      waiting.current -= 1;
      setError(apiErrorPresentation(reason).message);
      setView(await api<View>("/api/admin/project-types").catch(() => view));
    });
  }
  const put = (type: Type, after?: (next: View) => void) => run(`/api/admin/project-types/${encodeURIComponent(type.id)}`, { method: "PUT", body: JSON.stringify(type) }, after);

  if (!view) return error ? <p className="sp-error" role="alert">{error}</p> : <ClusterStatus state="loading">Loading project types…</ClusterStatus>;
  const type = view.types.find((entry) => entry.id === selected) || view.types[0];
  const change = (patch: Partial<Type>) => {
    const next = { ...type, ...patch };
    setView({ ...view, types: view.types.map((entry) => entry.id === type.id ? next : entry) });
    put(next);
  };
  const add = (base: Type, label = base.label) => {
    const taken = view.types.map((entry) => entry.id);
    let id = normalizeClusterProjectTypeId(label), name = label;
    for (let n = 2; taken.includes(id); n += 1) { name = `${label} ${n}`; id = normalizeClusterProjectTypeId(name); }
    put({ ...base, id, label: name }, () => setSelected(id));
  };
  async function remove() {
    const used = view!.inUse[type.id] || 0;
    if (!await confirmCluster({ title: `Delete ${type.label}?`, message: used ? `${used} ${used === 1 ? "project keeps" : "projects keep"} working as ${used === 1 ? "it does" : "they do"} now, but it can't be picked for new ones.` : "It can't be picked for new projects any more.", confirmLabel: "Delete type", tone: "danger" })) return;
    run(`/api/admin/project-types/${encodeURIComponent(type.id)}`, { method: "DELETE" }, (next) => setSelected(next.defaultTypeId));
  }
  const missing = view.templates.filter((template) => !view.types.some((entry) => entry.id === template.id));
  const used = view.inUse[type.id] || 0;

  return <div className="sp-split pt">
    <section className="sp-card">
      <header><h2>Types</h2><ClusterActionMenu label="Add a type" triggerLabel="Add" icon="plus" items={[
        { id: "blank", label: "Blank", icon: "plus", onSelect: () => add({ ...view.templates[0], iconId: undefined, note: "", reviews: [] }, "New type") },
        ...missing.map((template, index) => ({ id: template.id, label: template.label, description: template.note, icon: "project" as const, separatorBefore: !index, onSelect: () => add(template) })),
      ]} /></header>
      <ul className="sp-list pt-list">{view.types.map((entry) => <li key={entry.id}><button type="button" aria-pressed={entry.id === type.id} onClick={() => setSelected(entry.id)}>
        <ResourceIdentityMark iconId={entry.iconId} projectType={entry.category} label={entry.label} />
        <span><b>{entry.label}</b><small>{[entry.id === view.defaultTypeId ? "Default" : "", view.inUse[entry.id] ? `${view.inUse[entry.id]} ${view.inUse[entry.id] === 1 ? "project" : "projects"}` : ""].filter(Boolean).join(" · ") || "Not used yet"}</small></span>
      </button></li>)}</ul>
      <details className="pt-tech"><summary>Engines and platforms</summary>
        <div>{CLUSTER_PRODUCTION_PROFILE_DEFINITIONS.filter((profile) => profile.classification === "specialized").map((profile) => {
          const on = technologies.includes(profile.id);
          return <button key={profile.id} type="button" aria-pressed={on} title={profile.note} onClick={() => onTechnologies(on ? technologies.filter((id) => id !== profile.id) : [...technologies, profile.id])}>{profile.label}</button>;
        })}</div>
      </details>
    </section>

    <div className="pt-edit" key={type.id}>
      <header className="pt-head">
        <ResourceIconPicker label={type.label} projectType={type.category} value={type.iconId} onChange={(iconId) => change({ iconId: iconId || undefined })} />
        <div><Name value={type.label} max={80} label="Name" onSave={(label) => change({ label })} /><Name value={type.note} max={400} label="Description" optional placeholder="What it's for" onSave={(note) => change({ note })} /></div>
        {used ? <small>Updates {used} {used === 1 ? "project" : "projects"}</small> : null}
        <ClusterActionMenu label="Type actions" iconOnly items={[
          ...(type.id === view.defaultTypeId ? [] : [{ id: "default", label: "Use by default", icon: "star" as const, onSelect: () => run("/api/admin/project-types/default", { method: "POST", body: JSON.stringify({ typeId: type.id }) }) }]),
          { id: "copy", label: "Duplicate", icon: "copy", onSelect: () => add(type, `${type.label} copy`) },
          ...(view.types.length > 1 ? [{ id: "delete", label: "Delete", icon: "trash" as const, danger: true, separatorBefore: true, onSelect: () => void remove() }] : []),
        ]} />
      </header>
      {error ? <p className="sp-error" role="alert">{error}</p> : null}
      <ShapeCard title="Modules"><ModuleGrid on={type.modules} onToggle={(id, on) => change({ modules: on ? [...type.modules, id] : type.modules.filter((entry) => entry !== id) })} /></ShapeCard>
      <div className="pt-pair">
        <div className="pt-stack">
          <ShapeCard title="Steps"><StepsEditor steps={type.steps} onChange={(steps) => change({ steps })} /></ShapeCard>
          <ShapeCard title="Also starts with">
            <ClusterSettingsRow label="Whiteboard"><ClusterToggle checked={type.starterWhiteboard} aria-label="Whiteboard" onCheckedChange={(starterWhiteboard) => change({ starterWhiteboard })} /></ClusterSettingsRow>
            {type.modules.includes("builds") ? <ClusterSettingsRow label="Build profile"><ClusterNativeSelect aria-label="Build profile" value={type.buildProfileKey} onChange={(event) => change({ buildProfileKey: event.target.value })}>{buildProfiles.map((profile) => <option key={profile.key} value={profile.key}>{profile.label}</option>)}</ClusterNativeSelect></ClusterSettingsRow> : null}
            <h3 className="pt-sub">Folders</h3>
            <ChipList items={type.starterFolders} max={24} placeholder="Add a folder" onChange={(starterFolders) => change({ starterFolders })} />
          </ShapeCard>
        </div>
        <ShapeCard title="First board">
          <ClusterSettingsRow label="Name"><Name value={type.starterBoardName} max={100} label="Board name" onSave={(starterBoardName) => change({ starterBoardName })} /></ClusterSettingsRow>
          <ChipList items={type.boardColumns} least={1} max={12} placeholder="Add a list" onChange={(boardColumns) => change({ boardColumns })} />
        </ShapeCard>
      </div>
      <ShapeCard title="Reviews"><ReviewsEditor reviews={type.reviews} steps={type.steps} modules={type.modules} onChange={(reviews) => change({ reviews })} /></ShapeCard>
    </div>
  </div>;
}
