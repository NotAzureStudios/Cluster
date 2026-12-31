import { resolveClusterProjectType, resolveClusterProjectTypes } from "@cluster/shared";
import type { Project, ProjectTypePreset, Settings } from "../application-models";

let studioTypes: ProjectTypePreset[] = resolveClusterProjectTypes();
export function writeProjectTypePresetsCache(presets?: ProjectTypePreset[] | null) {
  studioTypes = resolveClusterProjectTypes(presets);
}
export function projectTypePresetsFromSettings(settings?: Settings | null) {
  if (settings?.projectTypePresets) writeProjectTypePresetsCache(settings.projectTypePresets);
  return studioTypes;
}
export function projectTypeMeta(type?: string | null, presets?: ProjectTypePreset[] | null): ProjectTypePreset {
  return resolveClusterProjectType(type, presets?.length ? presets : studioTypes);
}
export function projectTypeBadge(project: Project) {
  return projectTypeMeta(project.projectType).label;
}

export function boardOptions(projects: Project[]) {
  return projects.flatMap((project) => project.boards.map((board) => ({ ...board, projectId: project.id, projectName: project.name })));
}
