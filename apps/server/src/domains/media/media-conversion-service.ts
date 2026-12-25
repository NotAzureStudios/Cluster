import { inferReviewMediumFromResource, mediaConversionPreset, mediaConversionPresetsFor, normalizeMediaConversionRange, type MediaConversionSourceKind } from "@cluster/shared";
import type { BackgroundJobAuthorizationRequirement } from "../jobs/job-types.js";

/**
 * Queues Convert-menu jobs. Routes and upload paths call this module; the
 * server wires it to the durable job runtime once at startup.
 */
export const MEDIA_CONVERSION_JOB_TYPE = "media.convert";
// Conversions share the Library background queue so the resource governor
// pauses them with other heavy Library work when the server is busy.
export const MEDIA_CONVERSION_QUEUE = "library-derivative";
export const MEDIA_CONVERSION_AUTO_SETTING = "_internal.mediaConversion.autoPresets";

export type MediaConversionJobPayload = {
  sourceKind: MediaConversionSourceKind;
  sourceId: string;
  presetId: string;
  actorId: string;
  sourceChecksumSha256: string | null;
  startSeconds: number | null;
  endSeconds: number | null;
  trigger: "manual" | "upload";
  /** Replace the original instead of saving a copy next to it. */
  inPlace: boolean;
};

/** An upload rule: which preset, and whether it replaces the upload. */
export type MediaConversionUploadRule = { presetId: string; inPlace: boolean };

type Enqueue = (input: {
  type: string; queue: string; createdById: string; dedupeKey: string; maxAttempts: number; priority: number; costUnits: number;
  payload: MediaConversionJobPayload; authorization: BackgroundJobAuthorizationRequirement;
}) => Promise<{ id: string; status?: string }>;

let runtime: { prisma: any; enqueue: Enqueue } | null = null;
let autoCache: { at: number; rules: MediaConversionUploadRule[] } | null = null;

export function configureMediaConversions(input: { prisma: any; enqueue: Enqueue }) {
  runtime = input;
  autoCache = null;
}

export function mediaConversionAuthorization(source: { kind: MediaConversionSourceKind; id: string; projectId?: string | null }, actorId: string, inPlace = false): BackgroundJobAuthorizationRequirement {
  return source.kind === "library"
    // Replacing a Library file needs edit rights on it; a copy beside it needs contribute.
    ? { actorUserId: actorId, action: "contribute", resource: { kind: "target", targetKind: "library", targetId: source.id, projectId: source.projectId || null }, minimum: inPlace ? "edit" : "contribute", tool: "library" }
    : { actorUserId: actorId, action: "contribute", resource: { kind: "project", projectId: String(source.projectId || "") }, minimum: "contribute", tool: "library" };
}

export async function enqueueMediaConversion(input: {
  source: { kind: MediaConversionSourceKind; id: string; projectId?: string | null; checksumSha256?: string | null };
  presetId: string; actorId: string; trigger?: "manual" | "upload"; startSeconds?: number | null; endSeconds?: number | null; inPlace?: boolean;
}) {
  if (!runtime) throw Object.assign(new Error("Conversions are not available on this server yet."), { code: "MEDIA_CONVERSION_UNAVAILABLE", statusCode: 503 });
  const preset = mediaConversionPreset(input.presetId);
  if (!preset) throw Object.assign(new Error("That conversion preset doesn't exist."), { code: "MEDIA_CONVERSION_PRESET_UNKNOWN", statusCode: 400 });
  const range = preset.supportsRange ? normalizeMediaConversionRange(input) : { startSeconds: null, endSeconds: null };
  const checksum = input.source.checksumSha256 ? String(input.source.checksumSha256).toLowerCase() : null;
  const rangeKey = range.startSeconds != null || range.endSeconds != null ? `:${range.startSeconds ?? 0}-${range.endSeconds ?? "end"}` : "";
  return runtime.enqueue({
    type: MEDIA_CONVERSION_JOB_TYPE,
    queue: MEDIA_CONVERSION_QUEUE,
    createdById: input.actorId,
    // The same file, preset and range is converted once at a time.
    dedupeKey: `convert:${input.source.kind}:${input.source.id}:${checksum || "unknown"}:${preset.id}${rangeKey}${input.inPlace ? ":in-place" : ""}`.slice(0, 200),
    maxAttempts: 2,
    priority: input.trigger === "upload" ? 30 : 5,
    costUnits: preset.group === "video" ? 6 : 2,
    payload: {
      sourceKind: input.source.kind, sourceId: input.source.id, presetId: preset.id, actorId: input.actorId,
      sourceChecksumSha256: checksum, startSeconds: range.startSeconds, endSeconds: range.endSeconds, trigger: input.trigger || "manual", inPlace: Boolean(input.inPlace),
    },
    authorization: mediaConversionAuthorization(input.source, input.actorId, Boolean(input.inPlace)),
  });
}

function parseRules(value: unknown): MediaConversionUploadRule[] {
  let parsed: unknown = [];
  try { parsed = JSON.parse(String(value || "[]")); } catch { parsed = []; }
  if (!Array.isArray(parsed)) return [];
  const rules = new Map<string, MediaConversionUploadRule>();
  for (const entry of parsed) {
    // Plain ids are copy rules (the first format this setting used).
    const presetId = typeof entry === "string" ? entry : typeof entry?.presetId === "string" ? entry.presetId : "";
    if (!presetId || !mediaConversionPreset(presetId)) continue;
    rules.set(presetId, { presetId, inPlace: typeof entry === "object" && entry?.inPlace === true });
  }
  return [...rules.values()].slice(0, 64);
}

export async function readUploadConversionRules(prisma = runtime?.prisma, force = false): Promise<MediaConversionUploadRule[]> {
  if (!prisma) return [];
  if (!force && autoCache && Date.now() - autoCache.at < 10_000) return autoCache.rules;
  const row = await prisma.appSetting.findUnique({ where: { key: MEDIA_CONVERSION_AUTO_SETTING } }).catch(() => null);
  const rules = parseRules(row?.value);
  autoCache = { at: Date.now(), rules };
  return rules;
}

export async function writeUploadConversionRules(prisma: any, rules: MediaConversionUploadRule[]) {
  const valid = parseRules(JSON.stringify(rules));
  await prisma.appSetting.upsert({ where: { key: MEDIA_CONVERSION_AUTO_SETTING }, update: { value: JSON.stringify(valid) }, create: { key: MEDIA_CONVERSION_AUTO_SETTING, value: JSON.stringify(valid) } });
  autoCache = { at: Date.now(), rules: valid };
  return valid;
}

/**
 * Called after a file is uploaded. Queues every preset an admin turned on for
 * upload that fits the file. Never throws: an upload must not fail because a
 * follow-up conversion couldn't be queued.
 */
export async function queueUploadConversions(input: {
  source: { kind: MediaConversionSourceKind; id: string; projectId?: string | null; checksumSha256?: string | null; mimeType?: string | null; originalName?: string | null; originKind?: string | null };
  actorId: string;
  log?: (error: unknown) => void;
}) {
  try {
    if (!runtime) return [];
    // Converted files never trigger more conversions.
    if (input.source.originKind === "conversion") return [];
    const rules = await readUploadConversionRules();
    if (!rules.length) return [];
    const name = String(input.source.originalName || "");
    const medium = inferReviewMediumFromResource(String(input.source.mimeType || ""), name);
    const extension = name.includes(".") ? name.split(".").pop() || "" : "";
    const fitting = mediaConversionPresetsFor(medium, extension).flatMap((preset) => rules.filter((rule) => rule.presetId === preset.id));
    // Only one rule may replace an upload; copies come from the original first.
    // Any other replacing rule that also fits makes a copy instead.
    const replacing = fitting.find((rule) => rule.inPlace) || null;
    const ordered = [...fitting.filter((rule) => rule !== replacing).map((rule) => ({ ...rule, inPlace: false })), ...(replacing ? [replacing] : [])];
    const queued = [];
    for (const rule of ordered) queued.push(await enqueueMediaConversion({ source: input.source, presetId: rule.presetId, actorId: input.actorId, trigger: "upload", inPlace: rule.inPlace }));
    return queued;
  } catch (error) {
    input.log?.(error);
    return [];
  }
}
