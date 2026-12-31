/**
 * The teams a studio starts with. Each holds roles; a project adds teams and puts
 * people into their roles, several per person. Team and role keys are the names
 * project types use for approvers (producer, qa_lead…), so whoever holds a
 * matching role gets that review. Areas are the stages, list titles and kinds of work a
 * team picks up, for suggesting and assigning people to new work.
 */
import type { ClusterProjectAccessLevel } from "./project-role-policy.js";

export type ClusterTeamPresetRole = { key: string; name: string; accessLevel: ClusterProjectAccessLevel };
export type ClusterTeamPreset = { key: string; name: string; color: string; areas: string[]; roles: ClusterTeamPresetRole[] };

const role = (key: string, name: string, accessLevel: ClusterProjectAccessLevel = "contribute"): ClusterTeamPresetRole => ({ key, name, accessLevel });

export const CLUSTER_TEAM_PRESETS: ClusterTeamPreset[] = [
  { key: "direction", name: "Direction", color: "#57c1ff", areas: ["review", "client", "final"], roles: [role("director", "Director", "manage"), role("assistant_director", "Assistant Director")] },
  { key: "production", name: "Production", color: "#8fd694", areas: ["planning", "preproduction", "content_lock", "release_candidate", "release", "master", "delivered", "wrap"], roles: [role("producer", "Producer", "manage"), role("production_manager", "Production Manager", "manage"), role("coordinator", "Coordinator")] },
  { key: "writing", name: "Writing", color: "#f2c94c", areas: ["script", "story", "narrative", "brief", "writing"], roles: [role("writer", "Writer"), role("script_editor", "Script Editor")] },
  { key: "editorial", name: "Editorial", color: "#bb86fc", areas: ["edit", "rough_cut", "fine_cut", "picture_lock"], roles: [role("editor", "Editor"), role("assistant_editor", "Assistant Editor"), role("color", "Colorist")] },
  { key: "audio", name: "Audio", color: "#ff9f6e", areas: ["audio", "sound", "music", "mix"], roles: [role("sound_designer", "Sound Designer"), role("composer", "Composer"), role("audio_mixer", "Audio Mixer")] },
  { key: "vfx", name: "Visual Effects", color: "#4dd0e1", areas: ["vfx", "finishing", "motion", "compositing"], roles: [role("vfx_artist", "VFX Artist"), role("motion_designer", "Motion Designer")] },
  { key: "engineering", name: "Engineering", color: "#64b5f6", areas: ["development", "system", "feature", "staging", "code", "bug"], roles: [role("developer", "Developer"), role("technical_artist", "Technical Artist"), role("build_engineer", "Build Engineer")] },
  { key: "design", name: "Design", color: "#f48fb1", areas: ["design", "level", "feature", "playtest", "ux"], roles: [role("game_designer", "Game Designer"), role("level_designer", "Level Designer"), role("ux_designer", "UX Designer")] },
  { key: "art", name: "Art", color: "#ffb74d", areas: ["asset", "art", "concept", "animation", "model"], roles: [role("artist", "Artist"), role("animator", "Animator"), role("modeler", "3D Modeler")] },
  { key: "qa", name: "QA", color: "#e57373", areas: ["qa", "test", "testing", "playtest", "bug"], roles: [role("qa_lead", "QA Lead"), role("qa_tester", "QA Tester")] },
  { key: "creative", name: "Creative", color: "#ce93d8", areas: ["concept", "creative", "production"], roles: [role("creative_director", "Creative Director", "manage"), role("designer", "Designer"), role("copywriter", "Copywriter")] },
  { key: "marketing", name: "Marketing", color: "#81c784", areas: ["planning", "scheduled", "live", "campaign", "social"], roles: [role("marketing_lead", "Marketing Lead", "manage"), role("strategy", "Strategist"), role("social_manager", "Social Media Manager"), role("analytics", "Analyst")] },
  { key: "operations", name: "Operations", color: "#90a4ae", areas: ["intake", "active", "live", "production", "operations"], roles: [role("operations_lead", "Operations Lead", "manage"), role("technical", "Technician")] },
  { key: "stakeholders", name: "Stakeholders", color: "#b0bec5", areas: ["review", "approval"], roles: [role("stakeholder", "Stakeholder", "view"), role("owner", "Client / Owner", "view"), role("reviewer", "Reviewer", "view")] },
];

/** The teams a new project of each type starts with suggested. */
export const CLUSTER_PROJECT_TYPE_TEAMS: Record<string, string[]> = {
  general: ["production"],
  video: ["direction", "production", "writing", "editorial", "audio", "vfx"],
  game: ["direction", "production", "design", "engineering", "art", "audio", "writing", "qa"],
  software: ["engineering", "design", "qa", "operations", "production"],
  mod: ["design", "engineering", "art", "qa"],
  creative: ["creative", "production", "stakeholders"],
  marketing: ["marketing", "creative", "stakeholders"],
  event: ["production", "operations"],
  operations: ["operations", "stakeholders"],
};

const ACCESS_RANK: Record<ClusterProjectAccessLevel, number> = { view: 0, contribute: 1, manage: 2 };

/** Access adds up across roles: the highest one wins. No roles means contribute. */
export function clusterCrewAccessLevel(levels: string[]): ClusterProjectAccessLevel {
  const known = levels.filter((level): level is ClusterProjectAccessLevel => level in ACCESS_RANK);
  if (!known.length) return "contribute";
  return known.reduce((best, level) => ACCESS_RANK[level] > ACCESS_RANK[best] ? level : best);
}

/** Lowercase words joined by underscores: "Picture Lock" → "picture_lock". */
export function clusterAreaKey(value: string) {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}
