import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { MEDIA_CONVERSION_GROUPS, inferReviewMediumFromResource, mediaConversionPresets, mediaConversionPresetsFor } from "@cluster/shared";
import { libraryFileExtension } from "../../core/library.js";
import { inspectMediaTools } from "../../core/media-processing.js";
import { mediaConversionAvailable } from "../../core/media-conversion.js";
import type { LibraryAccessService } from "../library/library-access-service.js";
import { MEDIA_CONVERSION_JOB_TYPE, enqueueMediaConversion, readUploadConversionRules, writeUploadConversionRules } from "./media-conversion-service.js";

type Dependencies = {
  app: FastifyInstance;
  prisma: any;
  operationRuntime: { get: (id: string) => Promise<any> };
  libraryAccess: LibraryAccessService;
  authorization: { requireProjectResource: (request: FastifyRequest, reply: FastifyReply, project: any, tool: string, min?: string) => Promise<unknown> };
  getCurrentUser: (request: FastifyRequest) => Promise<any>;
  decorateUserForClient: (user: any) => Promise<any>;
};

const sourceSchema = z.object({ kind: z.enum(["library", "file"]), id: z.string().min(1).max(200) });

/** Convert menu: list presets for a file, queue a conversion, follow its job. */
export function registerMediaConversionRoutes(deps: Dependencies) {
  const { app, prisma, operationRuntime, libraryAccess, authorization, getCurrentUser, decorateUserForClient } = deps;

  async function requireUser(request: FastifyRequest, reply: FastifyReply) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Authentication required." }); return null; }
    return user;
  }

  /** The source and the caller's right to make a converted copy beside it. */
  async function requireSource(request: FastifyRequest, reply: FastifyReply, source: z.infer<typeof sourceSchema>, minimum: "view" | "contribute" | "edit") {
    const user = await requireUser(request, reply);
    if (!user) return null;
    if (source.kind === "library") {
      const item = await prisma.libraryItem.findUnique({ where: { id: source.id }, include: { project: { include: { memberships: { where: { status: "active" } } } } } });
      if (!item || item.type !== "file" || !item.fileName || item.status === "trashed") { reply.code(404).send({ ok: false, code: "MEDIA_CONVERSION_SOURCE_MISSING", error: "Only Library files can be converted." }); return null; }
      const records = await prisma.personnelRecordAttachment?.findFirst?.({ where: { libraryItemId: item.id }, select: { libraryItemId: true } }).catch(() => null);
      if (records) { reply.code(403).send({ ok: false, code: "PERSONNEL_RECORD_POLICY_REQUIRED", error: "Personnel Record attachments can't be converted." }); return null; }
      if (!(await libraryAccess.canAccessItem(request, item, minimum))) { reply.code(403).send({ ok: false, code: "LIBRARY_ACCESS_DENIED", error: minimum === "view" ? "You can't open this file." : minimum === "edit" ? "You need edit access to replace this file." : "You need permission to add files here." }); return null; }
      return { user, record: item, source: { kind: "library" as const, id: item.id, projectId: item.projectId || null, checksumSha256: item.checksumSha256 || null, mimeType: item.mimeType, originalName: item.originalName || item.title } };
    }
    const file = await prisma.projectFile.findUnique({ where: { id: source.id }, include: { project: { include: { memberships: { where: { status: "active" } } } } } });
    if (!file || file.archived) { reply.code(404).send({ ok: false, code: "MEDIA_CONVERSION_SOURCE_MISSING", error: "Project file not found." }); return null; }
    if (!(await authorization.requireProjectResource(request, reply, file.project, "library", minimum === "edit" ? "contribute" : minimum))) return null;
    return { user, record: file, source: { kind: "file" as const, id: file.id, projectId: file.projectId, checksumSha256: file.checksumSha256 || null, mimeType: file.mimeType, originalName: file.originalName } };
  }

  app.get("/api/media/conversions/presets", async (request, reply) => {
    const query = sourceSchema.parse(request.query || {});
    const access = await requireSource(request, reply, query, "view");
    if (!access) return;
    const medium = inferReviewMediumFromResource(String(access.source.mimeType || ""), String(access.source.originalName || ""));
    const extension = libraryFileExtension(access.source.originalName) || "";
    const [tools, rules, decorated] = await Promise.all([inspectMediaTools().catch(() => null), readUploadConversionRules(prisma), decorateUserForClient(access.user)]);
    const presets = mediaConversionPresetsFor(medium, extension).map((preset) => {
      const rule = rules.find((entry) => entry.presetId === preset.id);
      return { ...preset, available: mediaConversionAvailable(preset, tools, extension), runOnUpload: Boolean(rule), uploadInPlace: Boolean(rule?.inPlace) };
    });
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true, medium, extension, groups: MEDIA_CONVERSION_GROUPS, presets,
      gpu: tools ? { encoders: tools.accelerationProfiles.filter((profile) => profile !== "software") } : { encoders: [] },
      // Project files are checked again when the conversion is queued.
      canConvert: access.source.kind === "library" ? await libraryAccess.canAccessItem(request, access.record, "contribute") : true,
      canReplace: access.source.kind === "library" ? await libraryAccess.canAccessItem(request, access.record, "edit") : true,
      canManageUploadRules: Boolean(decorated?.isAdmin),
    };
  });

  app.post("/api/media/conversions", async (request, reply) => {
    const body = z.object({
      source: sourceSchema,
      presetId: z.string().min(1).max(80),
      startSeconds: z.number().nonnegative().max(24 * 3600).nullable().optional(),
      endSeconds: z.number().nonnegative().max(24 * 3600).nullable().optional(),
      inPlace: z.boolean().optional().default(false),
    }).parse(request.body || {});
    const access = await requireSource(request, reply, body.source, body.inPlace ? "edit" : "contribute");
    if (!access) return;
    const medium = inferReviewMediumFromResource(String(access.source.mimeType || ""), String(access.source.originalName || ""));
    const extension = libraryFileExtension(access.source.originalName) || "";
    const preset = mediaConversionPresetsFor(medium, extension).find((entry) => entry.id === body.presetId);
    if (!preset) return reply.code(400).send({ ok: false, code: "MEDIA_CONVERSION_PRESET_MISMATCH", error: "That conversion doesn't fit this file." });
    const tools = await inspectMediaTools().catch(() => null);
    if (!mediaConversionAvailable(preset, tools, extension)) return reply.code(409).send({ ok: false, code: "MEDIA_CONVERSION_TOOL_MISSING", error: "This server is missing the tool for that conversion (usually FFmpeg)." });
    const operation = await enqueueMediaConversion({ source: access.source, presetId: preset.id, actorId: access.user.id, startSeconds: body.startSeconds ?? null, endSeconds: body.endSeconds ?? null, inPlace: body.inPlace });
    reply.code(202);
    return { ok: true, operation: { id: operation.id, status: operation.status || "queued" }, preset: { id: preset.id, label: preset.label } };
  });

  app.get("/api/media/conversions/:operationId", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const { operationId } = z.object({ operationId: z.string().min(1).max(200) }).parse(request.params);
    const operation = await operationRuntime.get(operationId);
    if (!operation || operation.type !== MEDIA_CONVERSION_JOB_TYPE) return reply.code(404).send({ ok: false, code: "MEDIA_CONVERSION_NOT_FOUND", error: "Conversion not found." });
    const decorated = await decorateUserForClient(user);
    if (!decorated?.isAdmin && operation.createdById !== user.id) return reply.code(403).send({ ok: false, code: "MEDIA_CONVERSION_ACCESS_DENIED", error: "This conversion belongs to someone else." });
    reply.header("Cache-Control", "private, no-store");
    return {
      ok: true,
      operation: { id: operation.id, status: operation.status, progress: operation.progress, progressMessage: operation.progressMessage, lastError: operation.lastError, finishedAt: operation.finishedAt },
      result: operation.status === "succeeded" ? operation.result || null : null,
    };
  });

  /** Which presets run by themselves on every fitting upload. Admins only. */
  app.get("/api/media/conversions/upload-rules", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const rules = await readUploadConversionRules(prisma, true);
    return { ok: true, rules, presets: mediaConversionPresets().map(({ id, label, group }) => ({ id, label, group })) };
  });

  app.put("/api/media/conversions/upload-rules/:presetId", async (request, reply) => {
    const user = await requireUser(request, reply);
    if (!user) return;
    const decorated = await decorateUserForClient(user);
    if (!decorated?.isAdmin) return reply.code(403).send({ ok: false, code: "ADMIN_REQUIRED", error: "Only admins can change what converts on upload." });
    const { presetId } = z.object({ presetId: z.string().min(1).max(80) }).parse(request.params);
    const { enabled, inPlace } = z.object({ enabled: z.boolean(), inPlace: z.boolean().optional().default(false) }).parse(request.body || {});
    if (!mediaConversionPresets().some((preset) => preset.id === presetId)) return reply.code(404).send({ ok: false, code: "MEDIA_CONVERSION_PRESET_UNKNOWN", error: "That conversion preset doesn't exist." });
    const current = (await readUploadConversionRules(prisma, true)).filter((rule) => rule.presetId !== presetId);
    // One preset at most replaces uploads of a kind; turning another on moves it.
    const preset = mediaConversionPresets().find((entry) => entry.id === presetId)!;
    const kept = enabled && inPlace ? current.map((rule) => rule.inPlace && mediaConversionPresets().find((entry) => entry.id === rule.presetId)?.group === preset.group ? { ...rule, inPlace: false } : rule) : current;
    const next = enabled ? [...kept, { presetId, inPlace }] : kept;
    return { ok: true, rules: await writeUploadConversionRules(prisma, next) };
  });
}
