import { useEffect, useState } from "react";
import type { ClusterProjectTypeDefinition } from "@cluster/shared";
import { api, apiErrorPresentation } from "../../../core/api";
import { ClusterButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterSelect } from "../../../components/ClusterSelect";
import { ClusterSettingsRow } from "../../../components/ClusterSettingsPrimitives";
import { ClusterStatus } from "../../../components/ClusterStatus";
import { ClusterToggle } from "../../../components/ClusterToggle";
import { confirmCluster, promptCluster } from "../../../components/cluster-dialog-service";
import { LibraryIcon } from "../../../components/LibraryIcon";
import { showToast } from "../../../core/toasts";
import { ItemPicker } from "../../picker";
import { projectTypePresetsFromSettings, writeProjectTypePresetsCache } from "../../application/modules/project-shell-helpers";
import { FollowType, ModuleGrid, ReviewsEditor, ShapeCard, StepsEditor } from "./shape-editors";
import { ClusterTextInput } from "../../../components/ClusterTextInput";
import type { ProjectSetupControl } from "./use-project-setup";
import "../../settings/settings-pages.css";
import "../../settings/project-types.css";

const NEW_SERIES = "+new";

/** What this project has, and where it differs from its type. */
export function ProjectSetupPanel({ control, projectName, isAdmin, onChanged }: { control: ProjectSetupControl; projectName: string; isAdmin: boolean; onChanged: () => void }) {
  const { setup, run, error, busy } = control;
  const [series, setSeries] = useState<Array<{ id: string; name: string; channelId: string | null }>>([]), [channels, setChannels] = useState<Array<{ id: string; name: string }>>([]), [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]), [episode, setEpisode] = useState("");
  useEffect(() => { api<Array<{ id: string; name: string; archived?: boolean }>>("/api/projects").then((list) => setProjects(list.filter((project) => !project.archived).map(({ id, name }) => ({ id, name })))).catch(() => undefined); }, []);
  useEffect(() => { setEpisode(setup?.episode == null ? "" : String(setup.episode)); }, [setup?.episode]);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState("");
  useEffect(() => { api<{ series: Array<{ id: string; name: string; channelId: string | null }>; channels: Array<{ id: string; name: string }> }>("/api/project-series").then((result) => { setSeries(result.series); setChannels(result.channels); }).catch(() => undefined); }, [setup?.series?.id]);
  if (!setup) return error ? <p className="sp-error">{error}</p> : <ClusterStatus state="loading">Loading…</ClusterStatus>;
  const locked = !setup.canManage || busy, types = projectTypePresetsFromSettings();
  const patch = async (body: Record<string, unknown>) => { if (await run(`/api/projects/${setup.projectId}/setup`, "PATCH", body)) onChanged(); };
  async function changeType(typeId: string) {
    const next = types.find((entry) => entry.id === typeId);
    if (!next || next.id === setup!.type.id) return;
    if (await confirmCluster({ title: `Change to ${next.label}?`, message: `Its modules, steps and reviews come from ${next.label}. Nothing in the project is deleted, and anything with work in it stays.`, confirmLabel: "Change type", tone: "default" })) await patch({ typeId });
  }
  async function chooseSeries(value: string) {
    if (value !== NEW_SERIES) { await patch({ seriesId: value || null }); return; }
    const name = await promptCluster({ title: "New series", message: "", label: "Name", initialValue: "", confirmLabel: "Create" });
    if (name?.trim() && await run("/api/project-series", "POST", { name: name.trim(), projectId: setup!.projectId })) onChanged();
  }
  async function saveAsType() {
    const label = await promptCluster({ title: "Save as a type", message: "New projects can start with this one's modules, steps, reviews, lists and folders.", label: "Name", initialValue: projectName, confirmLabel: "Save type" });
    if (!label?.trim()) return;
    setNote("");
    try {
      const result = await api<{ types: ClusterProjectTypeDefinition[] }>(`/api/projects/${setup!.projectId}/save-as-type`, { method: "POST", body: JSON.stringify({ label: label.trim() }) });
      writeProjectTypePresetsCache(result.types);
      showToast({ tone: "success", title: `${label.trim()} is a project type now`, duration: 4_000 });
    } catch (reason) { setNote(apiErrorPresentation(reason).message); }
  }
  return <div className="ps-setup">
    {error || note ? <p className="sp-error" role="alert">{error || note}</p> : null}
    <ShapeCard title="Project" action={isAdmin ? <ClusterButton size="compact" variant="quiet" onClick={() => void saveAsType()}><ClusterIcon name="copy" />Save as a type</ClusterButton> : undefined}>
      <ClusterSettingsRow label="Type"><ClusterSelect ariaLabel="Type" value={setup.type.id} disabled={locked} options={[...(types.some((entry) => entry.id === setup.type.id) ? [] : [{ value: setup.type.id, label: setup.type.label }]), ...types.map((entry) => ({ value: entry.id, label: entry.label }))]} onChange={(value) => void changeType(value)} /></ClusterSettingsRow>
      <ClusterSettingsRow label="Series" description="Projects that belong together. Their characters and places are shared."><ClusterSelect ariaLabel="Series" value={setup.series?.id || ""} disabled={locked} options={[{ value: "", label: "None" }, ...series.map((entry) => ({ value: entry.id, label: entry.name })), { value: NEW_SERIES, label: "New series…" }]} onChange={(value) => void chooseSeries(value)} /></ClusterSettingsRow>
      {setup.series ? <ClusterSettingsRow label="Episode"><ClusterTextInput className="ps-episode" type="number" min={0} aria-label="Episode" value={episode} disabled={locked} onChange={(event) => setEpisode(event.target.value)} onBlur={() => { const next = episode ? Math.max(0, Math.round(Number(episode))) : null; if (next !== (setup.episode ?? null)) void patch({ episode: next }); }} /></ClusterSettingsRow> : null}
      {channels.length ? <ClusterSettingsRow label="Channel" description={setup.channelId ? undefined : "Studio work, not for a channel."}><ClusterSelect ariaLabel="Channel" value={setup.channelId || ""} disabled={locked} options={[{ value: "", label: "Studio" }, ...channels.map((entry) => ({ value: entry.id, label: entry.name }))]} onChange={(value) => void patch({ channelId: value || null })} /></ClusterSettingsRow> : null}
      {channels.length || setup.about ? <ClusterSettingsRow label="About" description="The game or project this is about. Its page shows the videos."><ClusterSelect ariaLabel="What it's about" value={setup.about?.id || ""} disabled={locked} options={[{ value: "", label: "Nothing" }, ...(setup.about && !projects.some((entry) => entry.id === setup.about!.id) ? [{ value: setup.about.id, label: setup.about.name }] : []), ...projects.filter((entry) => entry.id !== setup.projectId).map((entry) => ({ value: entry.id, label: entry.name }))]} onChange={(value) => void patch({ aboutProjectId: value || null })} /></ClusterSettingsRow> : null}
      <ClusterSettingsRow label="Cover" description={setup.coverItemId ? undefined : "The video's thumbnail or newest picture."}><span className="ps-cover">
        <ClusterButton size="compact" variant="secondary" disabled={locked} onClick={() => setPicking(true)}><ClusterIcon name="image" />{setup.coverItemId ? "Change" : "Choose"}</ClusterButton>
        {setup.coverItemId ? <ClusterButton size="compact" variant="quiet" disabled={locked} onClick={() => void patch({ coverItemId: null })}>Automatic</ClusterButton> : null}
      </span></ClusterSettingsRow>
      <ClusterSettingsRow label="Reviews must pass before the next step"><ClusterToggle checked={setup.reviewsBlock} disabled={locked} aria-label="Reviews must pass before the next step" onCheckedChange={(reviewsBlock) => void patch({ reviewsBlock })} /></ClusterSettingsRow>
    </ShapeCard>
    <ShapeCard title="Modules" action={Object.keys(setup.own.modules || {}).length ? <FollowType label={setup.type.label} disabled={locked} onReset={() => void patch({ modules: null })} /> : undefined}>
      <ModuleGrid on={setup.modules} disabled={locked} onToggle={(id, on) => void patch({ modules: { [id]: on } })}
        note={(id) => setup.inUse.includes(id) && !(setup.own.modules?.[id] ?? setup.typeModules.includes(id)) ? "Off, but has work in it" : null} />
    </ShapeCard>
    <div className="pt-pair">
      <ShapeCard title="Steps" action={setup.own.steps ? <FollowType label={setup.type.label} disabled={locked} onReset={() => void patch({ steps: null })} /> : undefined}>
        <StepsEditor steps={setup.steps.map(({ key, label }) => ({ key, label }))} disabled={locked} onChange={(steps) => void patch({ steps })} />
      </ShapeCard>
    </div>
    <ShapeCard title="Reviews" action={setup.own.reviews ? <FollowType label={setup.type.label} disabled={locked} onReset={() => void patch({ reviews: null })} /> : undefined}>
      <ReviewsEditor reviews={setup.reviews.map(({ approverIds: _people, latest: _latest, ...rule }) => rule)} steps={setup.steps} modules={setup.modules} disabled={locked} onChange={(reviews) => void patch({ reviews })} />
    </ShapeCard>
    {setup.canManage ? null : <p className="sp-note"><LibraryIcon set="tabler" name="lock" /> Only the project's lead can change this.</p>}
    {picking ? <ItemPicker filesOnly accept="image/*" title="Cover" action="Use" onClose={() => setPicking(false)} onChoose={async (items) => { setPicking(false); const file = items[0]?.library; if (file) await patch({ coverItemId: file.id }); }} /> : null}
  </div>;
}
