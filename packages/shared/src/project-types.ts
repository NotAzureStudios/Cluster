import { z } from "zod";

/*
 * A project type is a template: which modules a project has, the steps it goes through, the
 * reviews it needs, and what's already there when it starts. Projects read their type live,
 * so changing a type changes its projects; what a project's lead changed by hand is kept on
 * the project (see ClusterProjectSetup) and wins.
 */

export type ClusterProjectSourceControlMode = "optional" | "default" | "required";
export type ClusterProjectSourceControlDefaults = {
  defaultBranch: string;
  lfs: boolean;
  ignoreTemplate: "generic" | "unreal" | "software";
};

export const CLUSTER_PROJECT_STATUSES = ["active", "on_hold", "paused", "completed", "cancelled"] as const;
export type ClusterProjectStatus = (typeof CLUSTER_PROJECT_STATUSES)[number];
export type ClusterProjectStatusTone = "good" | "warning" | "neutral" | "danger" | "accent";
export const CLUSTER_PROJECT_STATUS_DEFINITIONS: ReadonlyArray<{
  value: ClusterProjectStatus;
  label: string;
  tone: ClusterProjectStatusTone;
  description: string;
}> = [
  { value: "active", label: "Active", tone: "good", description: "Currently moving." },
  { value: "on_hold", label: "On Hold", tone: "warning", description: "Temporarily paused for scheduling, staffing, or dependency reasons." },
  { value: "paused", label: "Shelved", tone: "neutral", description: "Set aside for now, not closed." },
  { value: "completed", label: "Completed", tone: "accent", description: "Delivered or wrapped." },
  { value: "cancelled", label: "Cancelled", tone: "danger", description: "Closed without further work." },
];

/** What a project can have. Each is a tab, except Channel, which is a card on the overview. */
export const CLUSTER_PROJECT_MODULES = [
  { id: "boards", label: "Boards", detail: "Boards and whiteboards", icon: "layout-kanban" },
  { id: "tickets", label: "Tickets", detail: "Requests and bugs", icon: "ticket" },
  { id: "story", label: "Story", detail: "Scenes, characters, world", icon: "book-2" },
  { id: "script", label: "Script", detail: "What's said and shown", icon: "script" },
  { id: "media", label: "Media", detail: "Pictures, notes, links", icon: "photo" },
  { id: "library", label: "Files", detail: "The project's folder", icon: "folder" },
  { id: "viewer", label: "Video review", detail: "Cuts with timed notes", icon: "movie" },
  { id: "channel", label: "Channel", detail: "Upload date and checklist", icon: "brand-youtube" },
  { id: "source", label: "Source control", detail: "Git repository", icon: "git-branch" },
  { id: "builds", label: "Builds", detail: "Versions and releases", icon: "package" },
  { id: "qa", label: "QA", detail: "Test plans and runs", icon: "bug" },
] as const;
export type ClusterProjectModuleId = (typeof CLUSTER_PROJECT_MODULES)[number]["id"];
export const CLUSTER_PROJECT_MODULE_IDS = CLUSTER_PROJECT_MODULES.map((item) => item.id) as [ClusterProjectModuleId, ...ClusterProjectModuleId[]];

export type ClusterProjectStep = { key: string; label: string };

/** What a review looks at. */
export const CLUSTER_REVIEW_SUBJECTS = [
  { id: "none", label: "The project" },
  { id: "script", label: "Script", module: "script" },
  { id: "scene", label: "Scene", module: "story" },
  { id: "video", label: "Video cut", module: "viewer" },
  { id: "file", label: "File" },
  { id: "build", label: "Build", module: "builds" },
] as const;
export type ClusterReviewSubject = (typeof CLUSTER_REVIEW_SUBJECTS)[number]["id"];
const REVIEW_SUBJECT_IDS = CLUSTER_REVIEW_SUBJECTS.map((item) => item.id) as [ClusterReviewSubject, ...ClusterReviewSubject[]];

/** Who approves: the project lead, anyone on the crew, or whoever holds a crew role (the lead when nobody does). */
export type ClusterProjectReviewRule = {
  key: string;
  label: string;
  subject: ClusterReviewSubject;
  approver: string;
  everyone: boolean;
  step: string;
};

export type ClusterProjectTypeDefinition = {
  id: string;
  label: string;
  category: string;
  note: string;
  iconId?: string;
  modules: ClusterProjectModuleId[];
  steps: ClusterProjectStep[];
  reviews: ClusterProjectReviewRule[];
  starterBoardName: string;
  boardColumns: string[];
  starterFolders: string[];
  starterWhiteboard: boolean;
  tracks: string[];
  buildProfileKey: string;
  enabled?: boolean;
  /** Set on every type the studio has saved: its list is then used exactly
   * as saved, and the built-in definitions are only templates. */
  source?: "studio";
};

/** What a project's lead changed by hand. Anything not here follows the type. */
export type ClusterProjectSetup = {
  modules?: Partial<Record<ClusterProjectModuleId, boolean>>;
  steps?: ClusterProjectStep[];
  reviews?: ClusterProjectReviewRule[];
  /** Reviews on a step must be approved before the project moves past it. */
  reviewsBlock?: boolean;
};

const step = (label: string): ClusterProjectStep => ({ key: normalizeClusterProjectTypeId(label), label });
const steps = (...labels: string[]) => labels.map(step);
const review = (label: string, subject: ClusterReviewSubject, approver: string, at: string, everyone = false): ClusterProjectReviewRule => ({ key: normalizeClusterProjectTypeId(label), label, subject, approver, everyone, step: normalizeClusterProjectTypeId(at) });
type Template = Omit<ClusterProjectTypeDefinition, "starterFolders" | "starterWhiteboard" | "buildProfileKey" | "category"> & Partial<Pick<ClusterProjectTypeDefinition, "starterFolders" | "starterWhiteboard" | "buildProfileKey" | "category">>;
const template = (type: Template): ClusterProjectTypeDefinition => ({ category: type.id, starterFolders: [], starterWhiteboard: false, buildProfileKey: "generic", ...type });

export const CLUSTER_PROJECT_TYPE_TEMPLATES: ClusterProjectTypeDefinition[] = [
  template({
    id: "general", label: "General", note: "Plans, tasks and files.", tracks: ["studio"],
    modules: ["boards", "tickets", "media", "library"], steps: steps("Plan", "Work", "Review"), reviews: [],
    starterBoardName: "Project Board", boardColumns: ["Backlog", "To Do", "In Progress", "Review", "Done"],
  }),
  template({
    id: "video", label: "YouTube video", note: "Script to upload.", tracks: ["video", "review", "media", "delivery"],
    modules: ["boards", "script", "media", "library", "viewer", "channel"], steps: steps("Idea", "Script", "Film", "Edit", "Thumbnail"),
    reviews: [review("Script", "script", "lead", "Script"), review("Rough cut", "video", "producer", "Edit"), review("Final cut", "video", "lead", "Edit"), review("Thumbnail", "file", "crew", "Thumbnail")],
    starterBoardName: "Video Board", boardColumns: ["To Do", "Filming", "Editing", "Review", "Done"], starterFolders: ["Raw footage", "Edits", "Thumbnails"],
  }),
  template({
    id: "game", label: "Game", note: "Production, builds and testing.", tracks: ["game", "builds", "qa", "playtest", "release"],
    modules: ["boards", "tickets", "story", "media", "library", "source", "builds", "qa"], steps: steps("Concept", "Prototype", "Production", "Playtest", "Release"),
    reviews: [review("Design", "file", "game_designer", "Concept"), review("Prototype", "build", "lead", "Prototype"), review("Playtest", "build", "qa_lead", "Playtest"), review("Release build", "build", "lead", "Release")],
    starterBoardName: "Game Production", boardColumns: ["Backlog", "Ready", "In Progress", "Review", "QA", "Done"], starterFolders: ["Design", "Art", "Audio"], starterWhiteboard: true,
  }),
  template({
    id: "mod", label: "Mod or map", category: "game", iconId: "icon:tabler:puzzle", note: "Mods, maps and islands.", tracks: ["game", "mod", "builds", "qa"],
    modules: ["boards", "tickets", "media", "library", "source", "builds"], steps: steps("Idea", "Build", "Test", "Publish"),
    reviews: [review("Test build", "build", "crew", "Test"), review("Store page", "file", "lead", "Publish")],
    starterBoardName: "Mod Board", boardColumns: ["Ideas", "In Progress", "Test", "Publish", "Done"], starterFolders: ["Store page"],
  }),
  template({
    id: "creative", label: "Art", note: "Concepts to finished assets.", tracks: ["creative", "assets", "review", "delivery"],
    modules: ["boards", "media", "library"], steps: steps("Brief", "Concept", "Production", "Final"),
    reviews: [review("Concept", "file", "creative_director", "Concept"), review("Final art", "file", "creative_director", "Final")],
    starterBoardName: "Art Board", boardColumns: ["Brief", "Concept", "In Progress", "Review", "Done"], starterFolders: ["References", "Work in progress", "Final"], starterWhiteboard: true,
  }),
  template({
    id: "software", label: "Software", note: "Features, builds and releases.", tracks: ["software", "builds", "qa", "deployments", "release"],
    modules: ["boards", "tickets", "library", "source", "builds", "qa"], steps: steps("Plan", "Build", "Test", "Release"),
    reviews: [review("Release build", "build", "lead", "Release")],
    starterBoardName: "Software Delivery", boardColumns: ["Backlog", "Ready", "In Progress", "Review", "QA", "Released"],
  }),
];

/** Types that are no longer offered; a project still on one keeps working. */
const RETIRED_TYPES: ClusterProjectTypeDefinition[] = ([["marketing", "Marketing", ["Planning", "Production", "Review", "Live"]], ["event", "Event", ["Planning", "Booked", "Ready", "Live", "Wrap"]], ["operations", "Operations", ["Intake", "In Progress", "Review"]]] as const)
  .map(([id, label, names]) => template({ id, label, note: label, tracks: [id], modules: ["boards", "tickets", "media", "library"], steps: steps(...names), reviews: [], starterBoardName: `${label} Board`, boardColumns: ["Backlog", "In Progress", "Review", "Done"] }));

const text = (max: number) => z.string().trim().min(1).max(max);
const keyText = z.string().regex(/^[a-z0-9_-]{1,64}$/);
export const clusterProjectStepsSchema = z.array(z.object({ key: keyText, label: text(24) }).strict()).min(1).max(10);
export const clusterProjectReviewsSchema = z.array(z.object({ key: keyText, label: text(40), subject: z.enum(REVIEW_SUBJECT_IDS), approver: keyText, everyone: z.boolean(), step: keyText }).strict()).max(16);
export const clusterProjectSetupSchema = z.object({
  modules: z.partialRecord(z.enum(CLUSTER_PROJECT_MODULE_IDS), z.boolean()).optional(),
  steps: clusterProjectStepsSchema.optional(), reviews: clusterProjectReviewsSchema.optional(), reviewsBlock: z.boolean().optional(),
}).strict();
export const clusterProjectTypeDefinitionSchema = z.object({
  id: text(64), label: text(80), category: z.string().trim().max(40).default("general"), note: z.string().trim().max(400).default(""), iconId: z.string().trim().max(100).optional(),
  modules: z.array(z.enum(CLUSTER_PROJECT_MODULE_IDS)).max(CLUSTER_PROJECT_MODULE_IDS.length), steps: clusterProjectStepsSchema, reviews: clusterProjectReviewsSchema.default([]),
  starterBoardName: z.string().trim().max(100).default(""), boardColumns: z.array(text(80)).min(1).max(12), starterFolders: z.array(text(120)).max(24).default([]), starterWhiteboard: z.boolean().default(false),
  tracks: z.array(text(48)).max(12).default([]), buildProfileKey: text(64).default("generic"), enabled: z.boolean().optional(), source: z.literal("studio").optional(),
});

export function normalizeClusterProjectTypeId(value: unknown) {
  return (String(value || "general").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 64) || "general");
}

export type ClusterProductionProfileOverrides = Partial<Pick<ClusterProjectTypeDefinition,
  "tracks" | "boardColumns" | "starterBoardName"
>>;

export type ClusterProductionProfileDefinition = {
  id: string;
  label: string;
  purposeType: string;
  buildProfileKey: string;
  tracks: string[];
  note: string;
  classification: "standard" | "specialized";
  provider?: string;
  projectOverrides?: ClusterProductionProfileOverrides;
};

export const CLUSTER_PRODUCTION_PROFILE_DEFINITIONS: ClusterProductionProfileDefinition[] = [
  { id: "generic", label: "Generic", purposeType: "general", buildProfileKey: "generic", tracks: ["studio"], note: "No technology-specific production assumptions.", classification: "standard" },
  { id: "unreal", label: "Unreal Engine", purposeType: "game", buildProfileKey: "unreal", tracks: ["game", "unreal", "builds"], note: "Unreal Engine production, cooked builds, QA, and release candidates.", classification: "specialized", provider: "Epic", projectOverrides: { boardColumns: ["Backlog", "To Do", "In Progress", "Review", "Done"], starterBoardName: "Unreal Production" } },
  { id: "unreal_video", label: "Unreal + Video", purposeType: "game", buildProfileKey: "unreal", tracks: ["game", "unreal", "video", "review", "builds"], note: "Game production with Unreal Engine plus capture/editorial delivery.", classification: "specialized", provider: "Epic", projectOverrides: { boardColumns: ["Backlog", "Production", "Capture", "Review", "Done"], starterBoardName: "Game + Video Delivery" } },
  { id: "blender", label: "Blender", purposeType: "creative", buildProfileKey: "blender", tracks: ["art", "export", "assets"], note: "Blender asset production, exports, renders, and review.", classification: "specialized", provider: "Blender", projectOverrides: { boardColumns: ["Brief", "Model", "Export", "Review", "Delivered"], starterBoardName: "Blender Asset Pipeline" } },
  { id: "uefn", label: "UEFN / Fortnite", purposeType: "game", buildProfileKey: "fortnite_island", tracks: ["game", "fortnite", "submission"], note: "UEFN island production, validation, playtests, and Creator Portal submission.", classification: "specialized", provider: "Epic", projectOverrides: { boardColumns: ["Layout", "Devices", "Playtest", "Submit"], starterBoardName: "Fortnite Island Pipeline" } },
  { id: "curseforge", label: "CurseForge Publishing", purposeType: "game", buildProfileKey: "generic", tracks: ["game", "curseforge", "publishing"], note: "CurseForge packaging, changelogs, QA, dependencies, and publishing.", classification: "specialized", provider: "Publishing", projectOverrides: { boardColumns: ["Dev", "Package", "Test", "Publish"], starterBoardName: "CurseForge Publishing" } },
  { id: "ark_mod", label: "ARK Mod", purposeType: "game", buildProfileKey: "ark_mod", tracks: ["game", "ark", "mod", "curseforge"], note: "ARK mod cooking, validation, and publishing.", classification: "specialized", provider: "Publishing", projectOverrides: { boardColumns: ["Dev", "Cook", "Test", "Publish"], starterBoardName: "ARK Mod Pipeline" } },
  { id: "ark_map", label: "ARK Map", purposeType: "game", buildProfileKey: "ark_map", tracks: ["game", "ark", "map", "curseforge"], note: "ARK map cooking, validation, and publishing.", classification: "specialized", provider: "Publishing", projectOverrides: { boardColumns: ["Dev", "Cook", "Test", "Publish"], starterBoardName: "ARK Map Pipeline" } },
  { id: "minecraft_map", label: "Minecraft Map", purposeType: "game", buildProfileKey: "minecraft_map", tracks: ["game", "minecraft", "map", "curseforge"], note: "Minecraft world packaging, QA, and publishing.", classification: "specialized", provider: "Publishing", projectOverrides: { boardColumns: ["Ideas", "Build", "Test", "Publish"], starterBoardName: "Minecraft Map Pipeline" } },
  { id: "minecraft_mod", label: "Minecraft Mod", purposeType: "game", buildProfileKey: "minecraft_mod", tracks: ["game", "minecraft", "mod", "curseforge"], note: "Minecraft mod packaging, loader/dependency validation, QA, and publishing.", classification: "specialized", provider: "Publishing", projectOverrides: { boardColumns: ["Ideas", "Dev", "Test", "Publish"], starterBoardName: "Minecraft Mod Pipeline" } },
];

/** Studio opt-in: specialized profiles are unavailable for NEW projects by default.
 * An existing profile can still be presented for a retained Project. */
export function enabledClusterProductionProfiles(enabledIds: unknown, purposeType?: unknown, existingProfile?: unknown): ClusterProductionProfileDefinition[] {
  const enabled = new Set(Array.isArray(enabledIds) ? enabledIds.filter((id): id is string => typeof id === "string") : []);
  const purpose = typeof purposeType === "object" && purposeType !== null
    ? normalizeClusterProjectTypeId((purposeType as Partial<ClusterProjectTypeDefinition>).category || (purposeType as Partial<ClusterProjectTypeDefinition>).id)
    : purposeType ? normalizeClusterProjectTypeId(purposeType) : null;
  const retained = existingProfile ? normalizeClusterProjectTypeId(existingProfile) : null;
  return CLUSTER_PRODUCTION_PROFILE_DEFINITIONS.filter((profile) =>
    (profile.classification === "standard" || enabled.has(profile.id) || profile.id === retained)
    && (profile.id === "generic" || !purpose || profile.purposeType === purpose)
  );
}

export function resolveClusterProductionProfile(profile: unknown, projectType?: unknown) {
  const id = normalizeClusterProjectTypeId(profile || "generic");
  const direct = CLUSTER_PRODUCTION_PROFILE_DEFINITIONS.find((item) => item.id === id) || CLUSTER_PRODUCTION_PROFILE_DEFINITIONS[0];
  if (direct.id === "generic" || projectType === undefined || projectType === null || projectType === "") return direct;
  const projectDefinition = typeof projectType === "object" && projectType !== null ? projectType as Partial<ClusterProjectTypeDefinition> : null;
  const rawProjectType = normalizeClusterProjectTypeId(projectDefinition?.id || projectType);
  const knownPurpose = projectDefinition?.category
    ? normalizeClusterProjectTypeId(projectDefinition.category)
    : CLUSTER_PROJECT_TYPE_TEMPLATES.find((item) => item.id === rawProjectType)?.category || null;
  if (!knownPurpose) return direct;
  return direct.purposeType === normalizeClusterProjectTypeId(knownPurpose) ? direct : CLUSTER_PRODUCTION_PROFILE_DEFINITIONS[0];
}

export function resolveClusterProjectDefinitionForProfile(definition: ClusterProjectTypeDefinition, productionProfile?: unknown): ClusterProjectTypeDefinition {
  const profile = resolveClusterProductionProfile(productionProfile, definition);
  const overrides = profile.projectOverrides || {};
  return {
    ...definition,
    ...overrides,
    id: definition.id,
    label: definition.label,
    category: definition.category,
    buildProfileKey: profile.id === "generic" ? definition.buildProfileKey : profile.buildProfileKey,
    tracks: Array.from(new Set([...(definition.tracks || []), ...(profile.tracks || []), ...(overrides.tracks || [])])),
  };
}

export const CLUSTER_PROJECT_LIFECYCLE_TRANSITIONS: Readonly<Record<ClusterProjectStatus, readonly ClusterProjectStatus[]>> = {
  active: ["on_hold", "paused", "completed", "cancelled"],
  on_hold: ["active", "paused", "cancelled"],
  paused: ["active", "on_hold", "cancelled"],
  completed: ["active"],
  cancelled: ["active"],
};

export function canTransitionClusterProjectStatus(from: unknown, to: unknown) {
  const source = String(from || "active") as ClusterProjectStatus;
  const target = String(to || "active") as ClusterProjectStatus;
  return source === target || Boolean(CLUSTER_PROJECT_LIFECYCLE_TRANSITIONS[source]?.includes(target));
}

function uniqueStrings(values: unknown, fallback: string[] = [], limit = 24) {
  const source = Array.isArray(values) ? values : fallback;
  return Array.from(new Set(source.map((item) => String(item || "").trim()).filter(Boolean))).slice(0, limit);
}
const listOf = <T>(schema: { safeParse: (value: unknown) => { success: boolean; data?: T } }, value: unknown, fallback: T): T => { const parsed = schema.safeParse(value); return parsed.success ? parsed.data! : fallback; };

export function sanitizeClusterProjectTypeDefinition(input: Partial<ClusterProjectTypeDefinition> | null | undefined, fallback?: ClusterProjectTypeDefinition): ClusterProjectTypeDefinition {
  const base = fallback || CLUSTER_PROJECT_TYPE_TEMPLATES[0];
  const label = String(input?.label || base.label).trim().slice(0, 80) || "Project";
  return {
    id: normalizeClusterProjectTypeId(input?.id || base.id || label), label, category: String(input?.category || base.category).trim().slice(0, 40),
    note: String(input?.note ?? base.note).trim().slice(0, 400),
    modules: Array.isArray(input?.modules) ? CLUSTER_PROJECT_MODULE_IDS.filter((id) => input.modules!.includes(id)) : base.modules,
    steps: listOf(clusterProjectStepsSchema, input?.steps, base.steps), reviews: listOf(clusterProjectReviewsSchema, input?.reviews, base.reviews),
    starterBoardName: String(input?.starterBoardName || base.starterBoardName || `${label} Board`).trim().slice(0, 100), boardColumns: uniqueStrings(input?.boardColumns, base.boardColumns, 12),
    starterFolders: uniqueStrings(input?.starterFolders, base.starterFolders), starterWhiteboard: input?.starterWhiteboard ?? base.starterWhiteboard,
    tracks: uniqueStrings(input?.tracks, base.tracks, 12), buildProfileKey: normalizeClusterProjectTypeId(input?.buildProfileKey || base.buildProfileKey),
    enabled: input?.enabled !== false,
    ...(input?.source === "studio" ? { source: "studio" as const } : {}),
    ...(typeof input?.iconId === "string" && input.iconId ? { iconId: input.iconId.slice(0, 100) } : {}),
  };
}

export function resolveClusterProjectTypes(custom?: unknown): ClusterProjectTypeDefinition[] {
  const saved = (Array.isArray(custom) ? custom : []).filter((entry): entry is Partial<ClusterProjectTypeDefinition> => Boolean(entry && typeof entry === "object"));
  const studio = saved.some((entry) => entry.source === "studio");
  const types = new Map<string, ClusterProjectTypeDefinition>(studio ? [] : CLUSTER_PROJECT_TYPE_TEMPLATES.map((item) => [item.id, sanitizeClusterProjectTypeDefinition(item, item)]));
  for (const entry of saved) {
    const id = normalizeClusterProjectTypeId(entry.id || entry.label);
    if (studio && types.has(id)) continue;
    const known = [...CLUSTER_PROJECT_TYPE_TEMPLATES, ...RETIRED_TYPES];
    const clean = sanitizeClusterProjectTypeDefinition(studio ? { ...entry, source: "studio" } : entry, known.find((item) => item.id === id) || known.find((item) => item.id === entry.category));
    if (clean.enabled === false) types.delete(clean.id); else types.set(clean.id, clean);
  }
  return types.size ? [...types.values()] : [sanitizeClusterProjectTypeDefinition({ ...CLUSTER_PROJECT_TYPE_TEMPLATES[0], source: "studio" })];
}

export function resolveClusterProjectType(type: unknown, custom?: unknown) {
  const id = normalizeClusterProjectTypeId(type);
  const definitions = resolveClusterProjectTypes(custom);
  // A project keeps its behaviour after its type is removed from the studio's list.
  const known = [...CLUSTER_PROJECT_TYPE_TEMPLATES, ...RETIRED_TYPES].find((item) => item.id === id);
  return definitions.find((item) => item.id === id) || (known ? sanitizeClusterProjectTypeDefinition(known, known) : undefined) || definitions.find((item) => item.id === "general") || definitions[0];
}

export function parseClusterProjectSetup(value: unknown): ClusterProjectSetup {
  try { const parsed = clusterProjectSetupSchema.safeParse(typeof value === "string" ? JSON.parse(value || "{}") : value || {}); return parsed.success ? parsed.data : {}; } catch { return {}; }
}

export type ClusterProjectShape = { modules: ClusterProjectModuleId[]; steps: ClusterProjectStep[]; reviews: ClusterProjectReviewRule[]; reviewsBlock: boolean };

/** The project's type with its own changes on top. */
export function clusterProjectShape(definition: ClusterProjectTypeDefinition, setup: ClusterProjectSetup = {}): ClusterProjectShape {
  const steps = setup.steps?.length ? setup.steps : definition.steps;
  const last = steps[steps.length - 1]?.key || "";
  return {
    modules: CLUSTER_PROJECT_MODULE_IDS.filter((id) => setup.modules?.[id] ?? definition.modules.includes(id)),
    steps,
    // A review whose step is gone belongs to the last one.
    reviews: (setup.reviews || definition.reviews).map((rule) => steps.some((item) => item.key === rule.step) ? rule : { ...rule, step: last }),
    reviewsBlock: setup.reviewsBlock === true,
  };
}

/** Git comes with the project when the type has it, always for Unreal; otherwise it can be turned on. */
export function clusterProjectSourceControlMode(definition: ClusterProjectTypeDefinition, productionProfile?: unknown): ClusterProjectSourceControlMode {
  if (resolveClusterProductionProfile(productionProfile, definition).id === "unreal") return "required";
  return definition.modules.includes("source") ? "default" : "optional";
}

export function clusterProjectSourceControlDefaultsForDefinition(definition: ClusterProjectTypeDefinition, productionProfile?: unknown): ClusterProjectSourceControlDefaults {
  const effective = resolveClusterProjectDefinitionForProfile(definition, productionProfile);
  const unreal = resolveClusterProductionProfile(productionProfile, definition).id === "unreal" || effective.buildProfileKey === "unreal" || effective.tracks.includes("unreal");
  return { defaultBranch: "main", lfs: unreal, ignoreTemplate: unreal ? "unreal" : effective.category === "software" ? "software" : "generic" };
}

/** The checks a release of this type has to pass. */
export function clusterProjectGatePolicy(definition: ClusterProjectTypeDefinition) {
  const optionalGateIds = ["release_notes", "delivery_schedule"], software = definition.category === "software";
  if (definition.modules.includes("builds")) return {
    requiredGateIds: [...(definition.modules.includes("qa") ? ["qa_pass"] : []), "fixes_clear", "rebuild_clear", "build_approval", "reviewer_approval", ...(software ? ["signed_artifact"] : []), "no_active_hold"],
    optionalGateIds, channels: ["internal", "release", ...(software ? ["production"] : [])],
  };
  return definition.modules.includes("viewer") ? { requiredGateIds: ["fixes_clear", "reviewer_approval", "no_active_hold"], optionalGateIds, channels: ["internal", "release"] } : null;
}
