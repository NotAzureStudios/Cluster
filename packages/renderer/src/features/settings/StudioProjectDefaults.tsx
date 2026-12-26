import { ClusterButton } from "../../components/ClusterButton";
import { ClusterInput, ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { ClusterSettingsRow } from "../../components/ClusterSettingsPrimitives";
import { ClusterToggle } from "../../components/ClusterToggle";
import { PROJECT_STATUS_OPTIONS } from "../projects/projects-utils";
import type { Priority, ProjectStatus, ProjectTypePreset, Settings } from "../application/application-models";
import "./settings-pages.css";

type Patch = (key: keyof Settings, value: any) => void;

/** What a new project, card or build starts with. Every setting here is read when one is made. */
export function StudioProjectDefaults({ settings, patch, presets, buildProfiles, onOpenTypes }: { settings: Settings; patch: Patch; presets: ProjectTypePreset[]; buildProfiles: readonly { key: string; label: string }[]; onOpenTypes: () => void }) {
  const typeId = settings.defaultProjectTypeId || presets[0]?.id || "general";
  const type = presets.find((preset) => preset.id === typeId) || presets[0];
  const board = settings.defaultCreateStarterBoard !== false;
  return <div className="sp-cards">
    <section className="sp-card">
      <header><h2>New projects</h2><ClusterButton type="button" size="compact" variant="quiet" onClick={onOpenTypes}>Edit types</ClusterButton></header>
      <ClusterSettingsRow label="Type"><ClusterNativeSelect aria-label="Type" value={typeId} onChange={(event) => patch("defaultProjectTypeId", event.target.value)}>{presets.filter((preset) => preset.enabled !== false).map((preset) => <option key={preset.id} value={preset.id}>{preset.label}</option>)}</ClusterNativeSelect></ClusterSettingsRow>
      <ClusterSettingsRow label="Status"><ClusterNativeSelect aria-label="Status" value={settings.defaultProjectStatus || "active"} onChange={(event) => patch("defaultProjectStatus", event.target.value as ProjectStatus)}>{PROJECT_STATUS_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</ClusterNativeSelect></ClusterSettingsRow>
      <ClusterSettingsRow label="Made for"><ClusterNativeSelect aria-label="Made for" value={settings.defaultProjectSource || "internal"} onChange={(event) => patch("defaultProjectSource", event.target.value)}><option value="internal">The studio</option><option value="external">A client or partner</option></ClusterNativeSelect></ClusterSettingsRow>
    </section>
    <section className="sp-card">
      <header><h2>Comes with</h2></header>
      <ClusterSettingsRow label="Board" description={board && type?.boardColumns?.length ? type.boardColumns.join(" · ") : undefined}><ClusterToggle checked={board} aria-label="Board" onCheckedChange={(on) => patch("defaultCreateStarterBoard", on)} /></ClusterSettingsRow>
      {board ? <ClusterSettingsRow label="Board name"><ClusterNativeSelect aria-label="Board name" value={settings.defaultProjectBoardNameMode || "type"} onChange={(event) => patch("defaultProjectBoardNameMode", event.target.value)}><option value="type">{type?.starterBoardName || "From the type"}</option><option value="project">Same as the project</option></ClusterNativeSelect></ClusterSettingsRow> : null}
      <ClusterSettingsRow label="Whiteboard"><ClusterToggle checked={settings.defaultCreateStarterWhiteboard !== false} aria-label="Whiteboard" onCheckedChange={(on) => patch("defaultCreateStarterWhiteboard", on)} /></ClusterSettingsRow>
    </section>
    <section className="sp-card">
      <header><h2>New cards</h2></header>
      <ClusterSettingsRow label="Priority"><ClusterNativeSelect aria-label="Priority" value={settings.defaultCardPriority || "medium"} onChange={(event) => patch("defaultCardPriority", event.target.value as Priority)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option></ClusterNativeSelect></ClusterSettingsRow>
      <ClusterSettingsRow label="Tags"><ClusterInput aria-label="Tags" value={settings.defaultCardLabels || ""} onChange={(event) => patch("defaultCardLabels", event.target.value)} placeholder="triage, todo" /></ClusterSettingsRow>
    </section>
    <section className="sp-card">
      <header><h2>New builds</h2></header>
      <ClusterSettingsRow label="Build profile" description="When the project's type doesn't set one."><ClusterNativeSelect aria-label="Build profile" value={settings.defaultBuildProfileKey || "generic"} onChange={(event) => patch("defaultBuildProfileKey", event.target.value)}>{buildProfiles.map((profile) => <option key={profile.key} value={profile.key}>{profile.label}</option>)}</ClusterNativeSelect></ClusterSettingsRow>
    </section>
  </div>;
}
