import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { inferReviewMediumFromResource, mediaConversionOutputName, mediaConversionPreset, mediaConversionPresetsFor, type MediaConversionPreset } from "@cluster/shared";
import { libraryFileRoot, libraryFolderRelativePath, projectStorageDirectory, type ClusterDataLayout } from "../../core/data-layout.js";
import { libraryDisplayTitle, libraryFileExtension } from "../../core/library.js";
import { inspectMediaTools } from "../../core/media-processing.js";
import { mediaConversionExecutor } from "../../core/media-conversion.js";
import { storageLocatorForManagedFile } from "../../core/storage/storage-runtime.js";
import type { DurableJobWorker } from "../jobs/job-worker.js";
import { parseModelBundle } from "../library/library-item-serialization.js";
import type { LibraryAccessService } from "../library/library-access-service.js";
import { finalizeProjectAssetRecord } from "../projects/project-asset-finalization.js";
import { MEDIA_CONVERSION_JOB_TYPE } from "./media-conversion-service.js";

const payloadSchema = z.object({
  sourceKind: z.enum(["library", "file"]),
  sourceId: z.string().min(1).max(200),
  presetId: z.string().min(1).max(80),
  actorId: z.string().min(1).max(200),
  sourceChecksumSha256: z.string().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  startSeconds: z.number().nonnegative().nullable().optional(),
  endSeconds: z.number().nonnegative().nullable().optional(),
  trigger: z.enum(["manual", "upload"]).default("manual"),
});

type Storage = { materializeToFile: (locator: any, targetPath: string, signal?: AbortSignal) => Promise<unknown>; stat: (locator: any) => Promise<{ size: number }> };

function isInside(root: string, candidate: string) {
  const a = path.resolve(root); const b = path.resolve(candidate);
  return b === a || b.startsWith(`${a}${path.sep}`);
}
async function hashFile(filePath: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}
function parseObject(value: unknown): Record<string, any> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, any>;
  try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
}
function failure(message: string, code: string) { return Object.assign(new Error(message), { code }); }

async function uniqueLibraryName(prisma: any, parentId: string | null, projectId: string | null, requested: string) {
  const extension = path.extname(requested); const stem = requested.slice(0, requested.length - extension.length) || requested;
  for (let index = 1; index <= 999; index += 1) {
    const candidate = index === 1 ? requested : `${stem} (${index})${extension}`;
    const exists = await prisma.libraryItem.findFirst({ where: { parentId, projectId, originalName: { equals: candidate, mode: "insensitive" }, status: { not: "trashed" } }, select: { id: true } });
    if (!exists) return candidate;
  }
  throw failure("Couldn't find a free name for the converted file.", "MEDIA_CONVERSION_NAME_EXHAUSTED");
}

async function freeFilePath(folder: string, requested: string) {
  const extension = path.extname(requested); const stem = requested.slice(0, requested.length - extension.length) || requested;
  for (let index = 1; index <= 999; index += 1) {
    const candidate = path.join(folder, index === 1 ? requested : `${stem} (${index})${extension}`);
    try { await fs.access(candidate); } catch { return candidate; }
  }
  throw failure("Couldn't find a free name for the converted file.", "MEDIA_CONVERSION_NAME_EXHAUSTED");
}

/** Plain file-system-safe names; the Library keeps the readable title separately. */
function safeName(name: string) {
  const cleaned = name.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim().replace(/^[. ]+|[. ]+$/g, "");
  return (cleaned || "converted").slice(0, 200);
}

export type ResolvedConversionSource = {
  kind: "library" | "file";
  record: any;
  sourcePath: string;
  originalName: string;
  extension: string;
  medium: string | null;
  checksumSha256: string | null;
  projectId: string | null;
  /** Temporary copy to remove when done (managed storage). */
  temporary?: string;
};

export function presetFitsSource(preset: MediaConversionPreset, source: { mimeType?: string | null; originalName?: string | null }) {
  const name = String(source.originalName || "");
  const medium = inferReviewMediumFromResource(String(source.mimeType || ""), name);
  return mediaConversionPresetsFor(medium, libraryFileExtension(name) || "").some((entry) => entry.id === preset.id);
}

export function registerMediaConversionJobHandler(input: {
  worker: DurableJobWorker; prisma: any; dataLayout: ClusterDataLayout; storageRuntime: Storage; libraryAccess: LibraryAccessService;
  logActivity?: (entry: any) => Promise<unknown>;
}) {
  const { prisma, dataLayout } = input;

  async function resolveSource(parsed: z.infer<typeof payloadSchema>, workRoot: string, signal: AbortSignal): Promise<ResolvedConversionSource> {
    if (parsed.sourceKind === "library") {
      const item = await prisma.libraryItem.findUnique({ where: { id: parsed.sourceId } });
      if (!item || item.type !== "file" || !item.fileName || item.status === "trashed") throw failure("The file to convert is no longer in the Library.", "MEDIA_CONVERSION_SOURCE_MISSING");
      const root = libraryFileRoot(dataLayout, item);
      const sourcePath = path.resolve(root, item.fileName);
      if (!isInside(root, sourcePath)) throw failure("The Library file path is invalid.", "MEDIA_CONVERSION_SOURCE_PATH");
      const originalName = item.originalName || item.title;
      return { kind: "library", record: item, sourcePath, originalName, extension: String(item.extension || libraryFileExtension(originalName) || "").toLowerCase(), medium: inferReviewMediumFromResource(String(item.mimeType || ""), originalName), checksumSha256: item.checksumSha256 || null, projectId: item.projectId || null };
    }
    const file = await prisma.projectFile.findUnique({ where: { id: parsed.sourceId }, include: { managedBlob: true } });
    if (!file || file.archived) throw failure("The project file to convert no longer exists.", "MEDIA_CONVERSION_SOURCE_MISSING");
    const extension = String(libraryFileExtension(file.originalName) || "").toLowerCase();
    const base = { kind: "file" as const, record: file, originalName: file.originalName, extension, medium: inferReviewMediumFromResource(String(file.mimeType || ""), file.originalName), checksumSha256: file.checksumSha256 || null, projectId: file.projectId };
    const locator = storageLocatorForManagedFile(file);
    if (locator) {
      const temporary = path.join(workRoot, `source${extension ? `.${extension}` : ""}`);
      await input.storageRuntime.materializeToFile(locator, temporary, signal);
      return { ...base, sourcePath: temporary, temporary };
    }
    const directory = await projectStorageDirectory(prisma, dataLayout, file.projectId);
    return { ...base, sourcePath: path.join(directory, "Files", path.basename(file.fileName)) };
  }

  /** Linked texture files for a Library 3D model, limited to what the actor may open. */
  async function modelCompanions(source: ResolvedConversionSource, actorId: string) {
    if (source.kind !== "library") return [];
    const bundle = parseModelBundle(parseObject(source.record.metadata).modelBundle);
    if (!bundle.length) return [];
    const user = await prisma.user.findUnique({ where: { id: actorId } });
    if (!user) return [];
    const context = await input.libraryAccess.contextForUser(user);
    const items = await prisma.libraryItem.findMany({ where: { id: { in: bundle.map((entry) => entry.id) } }, include: { project: { include: { memberships: { where: { status: "active" } } } } } });
    const byId = new Map<string, any>(items.map((item: any) => [item.id, item]));
    const companions: Array<{ sourcePath: string; relativeName: string }> = [];
    for (const entry of bundle) {
      const item = byId.get(entry.id);
      if (!item?.fileName || item.status === "trashed") continue;
      if (!input.libraryAccess.explainAccess(context, item, "view").allowed) continue;
      const root = libraryFileRoot(dataLayout, item);
      const companionPath = path.resolve(root, item.fileName);
      if (!isInside(root, companionPath)) continue;
      companions.push({ sourcePath: companionPath, relativeName: entry.name });
    }
    return companions;
  }

  async function publishLibrary(source: ResolvedConversionSource, preset: MediaConversionPreset, outputPath: string, actorId: string, jobId: string, details: Record<string, unknown>) {
    const item = source.record;
    const requested = safeName(mediaConversionOutputName(source.originalName, preset));
    const name = await uniqueLibraryName(prisma, item.parentId || null, item.projectId || null, requested);
    const root = dataLayout.libraryFilesRoot;
    const folder = path.join(root, await libraryFolderRelativePath(prisma, item.parentId || null));
    await fs.mkdir(folder, { recursive: true });
    const destination = await freeFilePath(folder, name);
    await fs.rename(outputPath, destination).catch(async () => { await fs.copyFile(outputPath, destination); await fs.rm(outputPath, { force: true }); });
    const stat = await fs.stat(destination);
    const checksumSha256 = await hashFile(destination);
    const now = new Date();
    const metadata = { conversion: { ...details, sourceKind: "library", sourceId: item.id, sourceChecksumSha256: source.checksumSha256, presetId: preset.id, presetLabel: preset.label, jobId, convertedAt: now.toISOString() } };
    try {
      const created = await prisma.libraryItem.create({ data: {
        projectId: item.projectId || null, parentId: item.parentId || null, ownerId: actorId, creatorId: actorId, uploaderId: actorId, lastEditorId: actorId,
        title: libraryDisplayTitle(name), type: "file", status: "active", reviewState: "draft", priority: item.priority || "medium", tags: item.tags || "[]",
        visibility: item.visibility || "internal", classification: item.classification || "internal",
        fileName: path.relative(root, destination), originalName: name, mimeType: preset.outputMimeType, sizeBytes: stat.size, checksumSha256, extension: preset.outputExtension,
        integrityState: "verified", integrityCheckedAt: now, fileModifiedAt: now, source: "conversion", originKind: "conversion", originRef: item.id,
        generatedByKind: "media-conversion", generatedById: jobId, metadata: JSON.stringify(metadata),
        changelog: JSON.stringify([{ at: now.toISOString(), by: actorId, from: null, to: "active", note: `Converted from ${source.originalName} with ${preset.label}.` }]),
      } });
      return { kind: "library" as const, id: created.id, projectId: created.projectId || null, title: created.title, checksumSha256, sizeBytes: stat.size };
    } catch (error) {
      await fs.rm(destination, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async function publishProjectFile(source: ResolvedConversionSource, preset: MediaConversionPreset, outputPath: string, actorId: string, jobId: string, details: Record<string, unknown>) {
    const file = source.record;
    const name = safeName(mediaConversionOutputName(source.originalName, preset));
    const folder = path.join(await projectStorageDirectory(prisma, dataLayout, file.projectId), "Files");
    await fs.mkdir(folder, { recursive: true });
    const destination = await freeFilePath(folder, `${randomUUID().slice(0, 8)}-${name}`);
    await fs.rename(outputPath, destination).catch(async () => { await fs.copyFile(outputPath, destination); await fs.rm(outputPath, { force: true }); });
    const stat = await fs.stat(destination);
    const checksumSha256 = await hashFile(destination);
    try {
      const finalized = await finalizeProjectAssetRecord(prisma, {
        projectId: file.projectId, title: libraryDisplayTitle(name), description: `Converted from ${source.originalName} with ${preset.label}.`,
        category: file.category || "shared", assetRole: "export", status: "active", tags: (() => { try { return JSON.parse(file.tags || "[]"); } catch { return []; } })(),
        exportOfId: file.id, duplicatePolicy: "keep", checksumSha256, fileName: path.basename(destination), originalName: name, mimeType: preset.outputMimeType, sizeBytes: stat.size,
        uploadedById: actorId, metadata: { conversion: { ...details, sourceKind: "file", sourceId: file.id, sourceChecksumSha256: source.checksumSha256, presetId: preset.id, presetLabel: preset.label, jobId, convertedAt: new Date().toISOString() } },
      });
      return { kind: "file" as const, id: finalized.file.id, projectId: file.projectId, title: finalized.file.title, checksumSha256, sizeBytes: stat.size };
    } catch (error) {
      await fs.rm(destination, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  input.worker.register(MEDIA_CONVERSION_JOB_TYPE, async ({ job, payload, updateProgress, throwIfToolUnavailable, signal, enqueue }) => {
    await throwIfToolUnavailable();
    const parsed = payloadSchema.parse(payload || {});
    const preset = mediaConversionPreset(parsed.presetId);
    if (!preset) throw failure("That conversion preset no longer exists.", "MEDIA_CONVERSION_PRESET_UNKNOWN");
    const executor = mediaConversionExecutor(preset.engine);
    if (!executor) throw failure(`This server can't run ${preset.label} conversions.`, "MEDIA_CONVERSION_ENGINE_MISSING");
    const workRoot = path.join(dataLayout.runtimeRoot, "media-conversions", job.id);
    await fs.mkdir(workRoot, { recursive: true });
    try {
      await updateProgress(3, "Finding the file");
      const source = await resolveSource(parsed, workRoot, signal);
      if (parsed.sourceChecksumSha256 && source.checksumSha256 && source.checksumSha256.toLowerCase() !== parsed.sourceChecksumSha256.toLowerCase()) {
        // The file changed after the conversion was asked for; the newer file gets its own.
        return { stale: true, sourceKind: parsed.sourceKind, sourceId: parsed.sourceId };
      }
      if (!presetFitsSource(preset, { mimeType: source.record.mimeType, originalName: source.originalName })) throw failure(`${preset.label} can't read this kind of file.`, "MEDIA_CONVERSION_PRESET_MISMATCH");
      await fs.access(source.sourcePath).catch(() => { throw failure("The stored bytes for this file are missing.", "MEDIA_CONVERSION_SOURCE_MISSING"); });
      const tools = await inspectMediaTools().catch(() => null);
      const outputPath = path.join(workRoot, `output.${preset.outputExtension}`);
      const companions = preset.group === "3d" ? await modelCompanions(source, parsed.actorId) : [];
      const result = await executor({
        preset, sourcePath: source.sourcePath, sourceName: source.originalName, sourceExtension: source.extension, outputPath, tools, signal,
        startSeconds: parsed.startSeconds ?? null, endSeconds: parsed.endSeconds ?? null, companions,
        updateProgress: (progress, message) => updateProgress(Math.max(5, Math.min(92, progress)), message),
      });
      const output = await fs.stat(outputPath).catch(() => null);
      if (!output?.size) throw failure("The conversion finished without writing a file.", "MEDIA_CONVERSION_EMPTY_OUTPUT");
      // Stop before publishing if Library was turned off meanwhile; the job can run again later.
      await throwIfToolUnavailable();
      await updateProgress(94, "Saving the converted file");
      const details = { acceleration: result.acceleration || null, notes: result.notes || [], trigger: parsed.trigger, range: parsed.startSeconds || parsed.endSeconds ? { startSeconds: parsed.startSeconds ?? null, endSeconds: parsed.endSeconds ?? null } : null };
      const published = source.kind === "library"
        ? await publishLibrary(source, preset, outputPath, parsed.actorId, job.id, details)
        : await publishProjectFile(source, preset, outputPath, parsed.actorId, job.id, details);
      if (published.kind === "library") {
        await enqueue({ type: "library.derivative.build", queue: "library-derivative", payload: { itemId: published.id, actorId: parsed.actorId, sourceChecksumSha256: published.checksumSha256 }, priority: 10, costUnits: 3, maxAttempts: 4, dedupeKey: `library-derivatives:${published.id}:${published.checksumSha256}`, createdById: parsed.actorId, authorization: { actorUserId: parsed.actorId, action: "view", resource: { kind: "target", targetKind: "library", targetId: published.id, projectId: published.projectId }, minimum: "view", tool: "library" } }).catch(() => undefined);
      }
      await input.logActivity?.({ userId: parsed.actorId, projectId: published.projectId, type: "created", entityType: published.kind === "library" ? "library" : "file", entityId: published.id, title: "File converted", message: `${source.originalName} → ${published.title} (${preset.label})`, metadata: { presetId: preset.id, sourceId: parsed.sourceId, acceleration: result.acceleration || null } }).catch(() => undefined);
      await updateProgress(100, "Converted");
      return { output: published, presetId: preset.id, presetLabel: preset.label, acceleration: result.acceleration || null, notes: result.notes || [] };
    } finally {
      await fs.rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}
