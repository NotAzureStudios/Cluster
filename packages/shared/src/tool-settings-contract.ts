/**
 * Canonical persisted Studio setting keys for the Tools page. Every field here is
 * read by something: a setting nothing reads isn't offered.
 * Tool-level controls that share Studio authority are explicitly named here.
 * A tool must never dynamically synthesize storage keys from user input.
 */
import type { ClusterAdminConfigurableToolId } from "./cluster-manifest.js";

export type ClusterSettingPrecondition = { exists: boolean; value?: unknown };
export const CLUSTER_TOOL_SETTING_KEYS: Readonly<Record<ClusterAdminConfigurableToolId, Readonly<Record<string, string>>>> = {
      timeline: { enabled: "timelineEnabled", includeCalendar: "timelineIncludeCalendar", includeDueDates: "timelineIncludeDueDates", includeSchedule: "timelineIncludeSchedule" },
      tickets: { enabled: "ticketsEnabled", requireProject: "ticketsRequireProject", autoAssignCreator: "ticketsAutoAssignCreator" },
      calendar: { enabled: "calendarEnabled", defaultView: "calendarDefaultView", weekStartsMonday: "calendarWeekStartsMonday", includeDueCards: "calendarIncludeDueCards" },
      scheduler: { enabled: "schedulerEnabled", defaultBillable: "schedulerDefaultBillable", billableProjectIds: "schedulerBillableProjectIds", billableCategories: "schedulerBillableCategories", autoCloseHours: "schedulerAutoCloseHours", allowManualEntries: "schedulerAllowManualEntries", resourcePlanningEnabled: "schedulerResourcePlanningEnabled", conflictWarnings: "schedulerConflictWarnings", calendarMirrorDefault: "schedulerCalendarMirrorDefault", requireProject: "schedulerRequireProject", timezone: "studioTimezone" },
      library: { enabled: "libraryEnabled", tagPresetCsv: "tagPresetCsv", maxUploadMb: "libraryMaxUploadMb", modelPreviewMaxMb: "libraryModelPreviewMaxMb", allowExternalLinks: "libraryAllowExternalLinks", allowYoutube: "libraryAllowYoutube", allowModelPreviews: "libraryAllowModelPreviews", allowBlendPreviews: "libraryAllowBlendPreviews", desktopMountPolicy: "libraryDesktopMountPolicy", desktopMountIsolation: "libraryDesktopMountIsolation", sensitiveOfflineCachePolicy: "librarySensitiveOfflineCachePolicy", crossServerTransferPolicy: "libraryCrossServerTransferPolicy", desktopMountReadOnly: "libraryDesktopMountReadOnly" },
      packets: { enabled: "packetsEnabled", rootName: "packetsRootName", defaultView: "packetsDefaultView", showDescriptions: "packetsShowDescriptions", allowYoutube: "packetsAllowYoutube", allowPdf: "packetsAllowPdf", allowExternalLinks: "packetsAllowExternalLinks", featuredLimit: "packetsFeaturedLimit" },
      youtube: { enabled: "youtubeEnabled" },
      contacts: { enabled: "contactsEnabled", allowShared: "contactsAllowShared" },
      whiteboards: { enabled: "whiteboardsEnabled", defaultWidth: "whiteboardDefaultWidth", defaultHeight: "whiteboardDefaultHeight" }
    };

export function clusterToolSettingsPatch(tool: ClusterAdminConfigurableToolId, config: Record<string, unknown>): Record<string, unknown> {
  const mapping = CLUSTER_TOOL_SETTING_KEYS[tool];
  const patch: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(config)) {
    if (Object.prototype.hasOwnProperty.call(mapping, field) && value !== undefined) patch[mapping[field]] = value;
  }
  return patch;
}

export function clusterToolSettingKeys(tool: ClusterAdminConfigurableToolId): string[] {
  return [...new Set(Object.values(CLUSTER_TOOL_SETTING_KEYS[tool]))];
}

/** Studio-wide policy fields exposed by a Tool editor. These do not belong
 * privately to the tool: writes affect the whole Studio and other consumers.
 * Keep this explicit until independently scoped overrides are implemented.
 */
export const CLUSTER_LINKED_STUDIO_TOOL_FIELDS: Readonly<Partial<Record<ClusterAdminConfigurableToolId, Readonly<Record<string, string>>>>> = {
  scheduler: {
    timezone: "Studio timezone (Calendar and time reporting)",
  },
};

export type ClusterToolSettingAuthority = "tool" | "studio";
export function clusterToolSettingAuthority(tool: ClusterAdminConfigurableToolId, field: string): {
  persistedKey: string;
  scope: ClusterToolSettingAuthority;
  description: string;
} | null {
  if (!Object.prototype.hasOwnProperty.call(CLUSTER_TOOL_SETTING_KEYS[tool], field)) return null;
  const linked = CLUSTER_LINKED_STUDIO_TOOL_FIELDS[tool]?.[field];
  return {
    persistedKey: CLUSTER_TOOL_SETTING_KEYS[tool][field],
    scope: linked ? "studio" : "tool",
    description: linked || `${tool} tool configuration`,
  };
}

/** Return Studio-owned Tool Configuration fields affected by a changed-key patch.
 * The check is keyed by persisted setting identity, not by the UI field label.
 * Used by API enforcement and client impact previews. */
export function clusterToolStudioChangeImpact(
  tool: ClusterAdminConfigurableToolId,
  changedSettingKeys: readonly string[],
): Array<{ field: string; persistedKey: string; description: string }> {
  const changed = new Set(changedSettingKeys);
  const studioFields = CLUSTER_LINKED_STUDIO_TOOL_FIELDS[tool] || {};
  const mapping = CLUSTER_TOOL_SETTING_KEYS[tool];
  return Object.entries(studioFields)
    .filter(([field]) => changed.has(mapping[field]))
    .map(([field, description]) => ({ field, persistedKey: mapping[field], description }));
}


/** Explain the origin of each effective Tool Config field without exposing its
 * raw persisted value. Missing AppSetting rows mean the normal resolved
 * setting fallback was used; this is NOT project/user inheritance yet.
 * A stored JSON null remains an explicit stored value, never a fallback.
 */
export type ClusterToolSettingProvenance = {
  field: string;
  persistedKey: string;
  scope: ClusterToolSettingAuthority;
  description: string;
  source: "stored" | "resolved";
};

export function clusterToolSettingProvenance(
  tool: ClusterAdminConfigurableToolId,
  preconditions: Readonly<Record<string, ClusterSettingPrecondition>>,
): ClusterToolSettingProvenance[] {
  return Object.keys(CLUSTER_TOOL_SETTING_KEYS[tool]).map((field) => {
    const authority = clusterToolSettingAuthority(tool, field);
    if (!authority) throw new Error(`Unknown tool configuration field: ${tool}.${field}`);
    const baseline = preconditions[authority.persistedKey];
    if (!baseline || typeof baseline.exists !== "boolean") {
      throw new Error(`Missing authoritative setting source for ${authority.persistedKey}`);
    }
    return {
      field,
      persistedKey: authority.persistedKey,
      scope: authority.scope,
      description: authority.description,
      source: baseline.exists ? "stored" : "resolved",
    };
  });
}


/** Value and constraint metadata for Tool Configuration. This is deliberately
 * dependency-free: the renderer consumes limits without bundling server Zod.
 * A change to a field's type/range/allowed values belongs here, not in routes.
 */
export type ClusterToolFieldSpec =
  | { readonly kind: "boolean" }
  | { readonly kind: "number"; readonly integer?: boolean; readonly min?: number; readonly max?: number }
  | { readonly kind: "string"; readonly min?: number; readonly max?: number; readonly format?: "HH:mm" }
  | { readonly kind: "string-array"; readonly max?: number }
  | { readonly kind: "enum"; readonly values: readonly string[] };

export const CLUSTER_TOOL_CONFIG_FIELDS = {
  timeline: {
    enabled: { kind: "boolean" },
    includeCalendar: { kind: "boolean" },
    includeDueDates: { kind: "boolean" },
    includeSchedule: { kind: "boolean" },
  },
  tickets: {
    enabled: { kind: "boolean" },
    requireProject: { kind: "boolean" },
    autoAssignCreator: { kind: "boolean" },
  },
  calendar: {
    enabled: { kind: "boolean" },
    defaultView: { kind: "enum", values: ["agenda", "week", "month", "day"] },
    weekStartsMonday: { kind: "boolean" },
    includeDueCards: { kind: "boolean" },
  },
  scheduler: {
    enabled: { kind: "boolean" },
    defaultBillable: { kind: "boolean" },
    billableProjectIds: { kind: "string-array", max: 5000 },
    billableCategories: { kind: "string-array", max: 100 },
    autoCloseHours: { kind: "number", min: 1, max: 72 },
    allowManualEntries: { kind: "boolean" },
    resourcePlanningEnabled: { kind: "boolean" },
    conflictWarnings: { kind: "boolean" },
    calendarMirrorDefault: { kind: "boolean" },
    requireProject: { kind: "boolean" },
    timezone: { kind: "string", min: 1, max: 100 },
  },
  library: {
    enabled: { kind: "boolean" },
    tagPresetCsv: { kind: "string", max: 5000 },
    maxUploadMb: { kind: "number", integer: true, min: 1, max: 4096 },
    modelPreviewMaxMb: { kind: "number", integer: true, min: 8, max: 4096 },
    allowExternalLinks: { kind: "boolean" },
    allowYoutube: { kind: "boolean" },
    allowModelPreviews: { kind: "boolean" },
    allowBlendPreviews: { kind: "boolean" },
    desktopMountPolicy: { kind: "enum", values: ["disabled", "user-choice", "required"] },
    desktopMountIsolation: { kind: "enum", values: ["shared", "dedicated", "exclusive"] },
    sensitiveOfflineCachePolicy: { kind: "enum", values: ["disabled", "protected"] },
    crossServerTransferPolicy: { kind: "enum", values: ["allowed", "approval", "trusted-only", "disabled"] },
    desktopMountReadOnly: { kind: "boolean" },
  },
  packets: {
    enabled: { kind: "boolean" },
    rootName: { kind: "string", min: 1, max: 100 },
    defaultView: { kind: "enum", values: ["grid", "list"] },
    showDescriptions: { kind: "boolean" },
    allowYoutube: { kind: "boolean" },
    allowPdf: { kind: "boolean" },
    allowExternalLinks: { kind: "boolean" },
    featuredLimit: { kind: "number", integer: true, min: 1, max: 100 },
  },
  youtube: {
    enabled: { kind: "boolean" },
  },
  contacts: {
    enabled: { kind: "boolean" },
    allowShared: { kind: "boolean" },
  },
  whiteboards: {
    enabled: { kind: "boolean" },
    defaultWidth: { kind: "number", integer: true, min: 600, max: 4000 },
    defaultHeight: { kind: "number", integer: true, min: 400, max: 2400 },
  },
} as const satisfies Readonly<Record<ClusterAdminConfigurableToolId, Readonly<Record<string, ClusterToolFieldSpec>>>>;

/** Use the same numeric bounds in the editor and server validation. */
export function clusterToolNumericRange(tool: ClusterAdminConfigurableToolId, field: string): { min: number; max: number } {
  const spec: ClusterToolFieldSpec | undefined = (CLUSTER_TOOL_CONFIG_FIELDS[tool] as Readonly<Record<string, ClusterToolFieldSpec>>)[field];
  if (spec?.kind !== "number") throw new Error(`Not a numeric Tool Config field: ${tool}.${field}`);
  return { min: spec.min ?? Number.MIN_SAFE_INTEGER, max: spec.max ?? Number.MAX_SAFE_INTEGER };
}

/** Resolved values for the six existing Tool Config editors. These are Studio
 * setting projections, not Project/User inheritance or raw storage values. */
export function clusterResolveToolConfig(tool: ClusterAdminConfigurableToolId, settings: Record<string, any>): Record<string, any> {
    if (tool === "timeline") return {
      enabled: settings.timelineEnabled !== false,
      includeCalendar: settings.timelineIncludeCalendar !== false,
      includeDueDates: settings.timelineIncludeDueDates !== false,
      includeSchedule: settings.timelineIncludeSchedule !== false
    };
    if (tool === "tickets") return {
      enabled: settings.ticketsEnabled !== false,
      requireProject: Boolean(settings.ticketsRequireProject),
      autoAssignCreator: settings.ticketsAutoAssignCreator !== false
    };
    if (tool === "calendar") return {
      enabled: settings.calendarEnabled !== false,
      defaultView: settings.calendarDefaultView || "agenda",
      weekStartsMonday: settings.calendarWeekStartsMonday !== false,
      includeDueCards: settings.calendarIncludeDueCards !== false
    };
    if (tool === "scheduler") return {
      enabled: settings.schedulerEnabled !== false,
      defaultBillable: Boolean(settings.schedulerDefaultBillable),
      billableProjectIds: settings.schedulerBillableProjectIds || [],
      billableCategories: settings.schedulerBillableCategories || [],
      autoCloseHours: settings.schedulerAutoCloseHours || 16,
      allowManualEntries: settings.schedulerAllowManualEntries === true,
      resourcePlanningEnabled: settings.schedulerResourcePlanningEnabled !== false,
      conflictWarnings: settings.schedulerConflictWarnings !== false,
      calendarMirrorDefault: settings.schedulerCalendarMirrorDefault === true,
      requireProject: Boolean(settings.schedulerRequireProject),
      timezone: settings.studioTimezone || "America/New_York"
    };
    if (tool === "contacts") return {
      enabled: settings.contactsEnabled !== false,
      allowShared: settings.contactsAllowShared !== false,
    };
    if (tool === "whiteboards") return {
      enabled: settings.whiteboardsEnabled !== false,
      defaultWidth: settings.whiteboardDefaultWidth || 1800,
      defaultHeight: settings.whiteboardDefaultHeight || 950,
    };
    if (tool === "youtube") return {
      enabled: settings.youtubeEnabled !== false
    };
    if (tool === "packets") return {
      enabled: settings.packetsEnabled !== false,
      rootName: settings.packetsRootName || "Packets",
      defaultView: settings.packetsDefaultView || "grid",
      showDescriptions: settings.packetsShowDescriptions !== false,
      allowYoutube: settings.packetsAllowYoutube !== false,
      allowPdf: settings.packetsAllowPdf !== false,
      allowExternalLinks: settings.packetsAllowExternalLinks !== false,
      featuredLimit: settings.packetsFeaturedLimit || 12
    };
    return {
      enabled: settings.libraryEnabled !== false,
      tagPresetCsv: settings.tagPresetCsv || "",
      maxUploadMb: settings.libraryMaxUploadMb || settings.uploadLimitMb || 512,
      modelPreviewMaxMb: settings.libraryModelPreviewMaxMb || 512,
      allowExternalLinks: settings.libraryAllowExternalLinks !== false,
      allowYoutube: settings.libraryAllowYoutube !== false,
      allowModelPreviews: settings.libraryAllowModelPreviews !== false,
      allowBlendPreviews: settings.libraryAllowBlendPreviews !== false,
      desktopMountPolicy: settings.libraryDesktopMountPolicy || "user-choice",
      desktopMountIsolation: settings.libraryDesktopMountIsolation || "shared",
      sensitiveOfflineCachePolicy: settings.librarySensitiveOfflineCachePolicy || "disabled",
      crossServerTransferPolicy: settings.libraryCrossServerTransferPolicy || "disabled",
      desktopMountReadOnly: Boolean(settings.libraryDesktopMountReadOnly)
    };
  }
