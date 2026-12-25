import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { libraryFileRoot, type ClusterDataLayout } from "../../core/data-layout.js";
import { embeddingFromBytes, embeddingToBytes, PICTURE_SEARCH_MODEL, pictureEmbeddingRuntime, pictureSearchEnabled } from "../../core/picture-embedding-runtime.js";
import type { DurableJobWorker } from "../jobs/job-worker.js";

// Search the Library by what's in a picture. Each picture (and each video's
// thumbnail frame) gets a CLIP embedding once its preview is built. A search
// turns the words into an embedding too, and the closest pictures come first.
// Embeddings live in PostgreSQL as bytes; the bundled PostgreSQL has no
// pgvector, so the comparison runs here, over a cached copy of the vectors.

export const PICTURE_INDEX_JOB_TYPE = "library.picture.index";
const PICTURE_INDEX_QUEUE = "library-derivative";
const MAX_CACHED_VECTORS = 250_000;
const MAX_CANDIDATES = 100_000;
// CLIP's text-to-picture similarities sit close together (about 0.15 to 0.35).
// A result has to be near the best match and above a floor to be shown.
const MIN_SIMILARITY = 0.16;
const MAX_GAP_FROM_BEST = 0.09;

type PrismaLike = any;
type Enqueue = (input: any) => Promise<{ id: string }>;

export function pictureSourceKind(item: { type?: string | null; mimeType?: string | null }): "image" | "video" | null {
  if (String(item.type || "") !== "file") return null;
  const mime = String(item.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return null;
}

/** Queues a picture's indexing. Does nothing for other files or when picture search is off. */
export async function queueLibraryPictureIndex(enqueue: Enqueue, item: { id: string; type?: string | null; mimeType?: string | null; projectId?: string | null }, actorId: string, sourceChecksumSha256: string, workspaceId: string | null = null) {
  if (!pictureSearchEnabled() || !pictureSourceKind(item) || !/^[a-f0-9]{64}$/i.test(sourceChecksumSha256)) return null;
  return enqueue({
    type: PICTURE_INDEX_JOB_TYPE, queue: PICTURE_INDEX_QUEUE, workspaceId,
    payload: { itemId: item.id, actorId, sourceChecksumSha256: sourceChecksumSha256.toLowerCase() },
    priority: 20, costUnits: 2, maxAttempts: 3,
    dedupeKey: `library-picture:${item.id}:${sourceChecksumSha256.toLowerCase()}`,
    createdById: actorId,
    authorization: { actorUserId: actorId, action: "view", resource: { kind: "target", targetKind: "library", targetId: item.id, projectId: item.projectId || null }, minimum: "view", tool: "library" },
  });
}

function isInside(root: string, candidate: string) {
  const a = path.resolve(root); const b = path.resolve(candidate);
  return b === a || b.startsWith(`${a}${path.sep}`);
}

async function regularFile(filePath: string) {
  const stat = await fs.lstat(filePath).catch(() => null);
  return stat?.isFile() && !stat.isSymbolicLink() ? stat : null;
}

/** The cached vectors, refreshed from PostgreSQL when the table changes. */
class PictureVectorIndex {
  private vectors = new Map<string, { checksum: string; vector: Float32Array }>();
  private count = -1;
  private maxUpdatedAt: Date | null = null;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly prisma: PrismaLike) {}

  async current() {
    if (!this.refreshing) this.refreshing = this.refresh().finally(() => { this.refreshing = null; });
    await this.refreshing;
    return this.vectors;
  }

  invalidate() { this.count = -1; }

  private async refresh() {
    const model = PICTURE_SEARCH_MODEL.id;
    const stats = await this.prisma.libraryPictureEmbedding.aggregate({ where: { model }, _count: { _all: true }, _max: { updatedAt: true } });
    const count = Number(stats?._count?._all || 0);
    const maxUpdatedAt: Date | null = stats?._max?.updatedAt || null;
    if (count > MAX_CACHED_VECTORS) throw Object.assign(new Error(`Picture search holds at most ${MAX_CACHED_VECTORS} pictures.`), { code: "PICTURE_SEARCH_INDEX_TOO_LARGE", statusCode: 409 });
    if (count === this.count && (maxUpdatedAt?.getTime() || 0) === (this.maxUpdatedAt?.getTime() || 0)) return;
    const add = (row: any) => {
      const vector = embeddingFromBytes(row.vector, row.dimensions);
      if (vector) this.vectors.set(row.itemId, { checksum: String(row.sourceChecksumSha256 || "").toLowerCase(), vector });
    };
    const select = { itemId: true, sourceChecksumSha256: true, dimensions: true, vector: true, updatedAt: true };
    // New and changed rows only, when that's enough to match the table.
    if (this.count >= 0 && this.maxUpdatedAt && count >= this.count) {
      const changed = await this.prisma.libraryPictureEmbedding.findMany({ where: { model, updatedAt: { gte: this.maxUpdatedAt } }, select, take: MAX_CACHED_VECTORS });
      changed.forEach(add);
      if (this.vectors.size === count) { this.count = count; this.maxUpdatedAt = maxUpdatedAt; return; }
    }
    const next = new Map<string, { checksum: string; vector: Float32Array }>();
    this.vectors = next;
    let cursor: string | null = null;
    for (;;) {
      const page: any[] = await this.prisma.libraryPictureEmbedding.findMany({ where: { model }, select: { id: true, ...select }, orderBy: { id: "asc" }, take: 5000, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
      page.forEach(add);
      if (page.length < 5000) break;
      cursor = page[page.length - 1].id;
    }
    this.count = count;
    this.maxUpdatedAt = maxUpdatedAt;
  }
}

const vectorIndexes = new WeakMap<object, PictureVectorIndex>();
function vectorIndexFor(prisma: PrismaLike) {
  let index = vectorIndexes.get(prisma);
  if (!index) { index = new PictureVectorIndex(prisma); vectorIndexes.set(prisma, index); }
  return index;
}

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += a[index] * b[index];
  return sum;
}

/** Highest first, cut to what is close enough to the best match. */
export function rankPictureMatches(scores: Array<{ id: string; score: number }>, limit: number) {
  const sorted = scores.filter((entry) => Number.isFinite(entry.score)).sort((a, b) => b.score - a.score);
  if (!sorted.length) return [];
  const floor = Math.max(MIN_SIMILARITY, sorted[0].score - MAX_GAP_FROM_BEST);
  return sorted.filter((entry) => entry.score >= floor).slice(0, limit);
}

export function registerLibraryPictureIndexJob(input: { worker: DurableJobWorker; prisma: PrismaLike; dataLayout: ClusterDataLayout }) {
  const payloadSchema = z.object({ itemId: z.string().min(1).max(200), actorId: z.string().min(1).max(200), sourceChecksumSha256: z.string().regex(/^[a-f0-9]{64}$/i) });
  const runtime = pictureEmbeddingRuntime(input.dataLayout.runtimeRoot);
  input.worker.register("library.picture.index", async ({ payload, updateProgress, throwIfToolUnavailable }) => {
    await throwIfToolUnavailable();
    const parsed = payloadSchema.parse(payload || {});
    if (!pictureSearchEnabled()) return { skipped: "picture-search-disabled", itemId: parsed.itemId };
    const checksum = parsed.sourceChecksumSha256.toLowerCase();
    const item = await input.prisma.libraryItem.findUnique({ where: { id: parsed.itemId } });
    const sourceKind = item ? pictureSourceKind(item) : null;
    if (!item || !sourceKind || item.status === "trashed") return { skipped: "not-a-picture", itemId: parsed.itemId };
    if (String(item.checksumSha256 || "").toLowerCase() !== checksum) return { stale: true, itemId: item.id };

    // The thumbnail is a JPEG that FFmpeg already made from the file, so every
    // format it can read (EXR, HDR, HEIC, video) works the same way here.
    const derivativesRoot = path.join(input.dataLayout.runtimeRoot, "library-derivatives");
    const thumbnail = await input.prisma.libraryDerivative.findFirst({ where: { itemId: item.id, kind: "thumbnail", sourceChecksumSha256: checksum, status: "ready" }, orderBy: { updatedAt: "desc" } });
    let picturePath: string | null = null;
    if (thumbnail?.storagePath && isInside(derivativesRoot, thumbnail.storagePath) && await regularFile(thumbnail.storagePath)) picturePath = thumbnail.storagePath;
    if (!picturePath && sourceKind === "image" && item.fileName) {
      const root = libraryFileRoot(input.dataLayout, item);
      const sourcePath = path.resolve(root, item.fileName);
      const stat = isInside(root, sourcePath) ? await regularFile(sourcePath) : null;
      if (stat && stat.size <= 512 * 1024 * 1024) picturePath = sourcePath;
    }
    if (!picturePath) return { skipped: "no-picture-yet", itemId: item.id };

    await updateProgress(10, "Getting picture search ready");
    // The first run downloads the model. Progress keeps the job's lease alive meanwhile.
    const ready = runtime.ensureModel();
    let downloading = true;
    void ready.finally(() => { downloading = false; }).catch(() => undefined);
    while (downloading) {
      await Promise.race([ready.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15_000))]);
      if (!downloading) break;
      const status = await runtime.currentStatus();
      await updateProgress(12, `Downloading the picture search model (${Math.round(status.downloadedBytes / 1048576)} MB)`);
    }
    await ready;
    await throwIfToolUnavailable();
    await updateProgress(60, "Reading what's in the picture");
    const { vector, device } = await runtime.embedImage(picturePath);

    const current = await input.prisma.libraryItem.findUnique({ where: { id: item.id }, select: { checksumSha256: true, status: true } });
    if (!current || String(current.checksumSha256 || "").toLowerCase() !== checksum || current.status === "trashed") return { stale: true, itemId: item.id };
    const data = { sourceChecksumSha256: checksum, sourceKind: picturePath === thumbnail?.storagePath ? `${sourceKind}-thumbnail` : sourceKind, model: PICTURE_SEARCH_MODEL.id, dimensions: vector.length, vector: embeddingToBytes(vector), device };
    await input.prisma.libraryPictureEmbedding.upsert({ where: { itemId: item.id }, create: { itemId: item.id, ...data }, update: data });
    vectorIndexFor(input.prisma).invalidate();
    await updateProgress(100, "Picture indexed for search");
    return { itemId: item.id, model: PICTURE_SEARCH_MODEL.id, device, sourceKind: data.sourceKind };
  });
}

type RouteInput = {
  app: FastifyInstance;
  prisma: PrismaLike;
  dataLayout: ClusterDataLayout;
  jobQueue: { enqueue: Enqueue };
  requireLibraryTool: (request: FastifyRequest, reply: FastifyReply, minimum?: "view" | "edit") => Promise<{ user: any; decorated: any } | null>;
  accessContext: (request: FastifyRequest) => Promise<any>;
  visibleFor: (context: any, item: any) => boolean;
  itemInclude: any;
  serializeLibraryItem: (item: any) => any;
  workspaceQuerySchema: { parse: (value: unknown) => any };
  workspaceWhere: (query: any, context: any) => Promise<any>;
};

const PICTURE_MEDIA_WHERE = { type: "file", status: { notIn: ["archived", "trashed"] }, OR: [{ mimeType: { startsWith: "image/" } }, { mimeType: { startsWith: "video/" } }] };

export function registerLibraryPictureSearchRoutes(input: RouteInput) {
  const { app, prisma } = input;
  const runtime = pictureEmbeddingRuntime(input.dataLayout.runtimeRoot);
  const vectorIndex = vectorIndexFor(prisma);
  const queryEmbeddings = new Map<string, Float32Array>();

  async function embedQuery(text: string) {
    const key = text.trim().toLowerCase();
    const cached = queryEmbeddings.get(key);
    if (cached) { queryEmbeddings.delete(key); queryEmbeddings.set(key, cached); return cached; }
    const vector = await runtime.embedText(key);
    queryEmbeddings.set(key, vector);
    if (queryEmbeddings.size > 200) queryEmbeddings.delete(queryEmbeddings.keys().next().value as string);
    return vector;
  }

  async function indexCounts() {
    const [indexed, waiting] = await Promise.all([
      prisma.libraryPictureEmbedding.count({ where: { model: PICTURE_SEARCH_MODEL.id } }),
      prisma.libraryItem.count({ where: { ...PICTURE_MEDIA_WHERE, pictureEmbedding: { is: null } } }),
    ]);
    return { indexed, waiting };
  }

  app.get("/api/library/picture-search/status", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const status = await runtime.currentStatus();
    // Counts cover the whole Library, so only admins see them.
    const counts = auth.decorated?.isAdmin ? await indexCounts() : null;
    return { ok: true, ...status, ...(counts ? { counts } : {}) };
  });

  // Admins can index pictures that were added before picture search existed.
  app.post("/api/library/picture-search/index", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "edit");
    if (!auth) return;
    if (!auth.decorated?.isAdmin) return reply.code(403).send({ ok: false, code: "ADMIN_REQUIRED", error: "Only admins can index older pictures." });
    if (!pictureSearchEnabled()) return reply.code(409).send({ ok: false, code: "PICTURE_SEARCH_DISABLED", error: "Picture search is turned off on this server." });
    const items = await prisma.libraryItem.findMany({
      where: { type: "file", status: PICTURE_MEDIA_WHERE.status, checksumSha256: { not: null }, AND: [{ OR: PICTURE_MEDIA_WHERE.OR }, { OR: [{ pictureEmbedding: { is: null } }, { pictureEmbedding: { is: { model: { not: PICTURE_SEARCH_MODEL.id } } } }] }] },
      select: { id: true, type: true, mimeType: true, projectId: true, checksumSha256: true }, orderBy: { updatedAt: "desc" }, take: 5000,
    });
    // Pictures whose file changed since they were indexed.
    const changed = await prisma.$queryRawUnsafe(
      `SELECT i."id", i."type", i."mimeType", i."projectId", i."checksumSha256" FROM "LibraryItem" i JOIN "LibraryPictureEmbedding" e ON e."itemId" = i."id"
       WHERE i."type" = 'file' AND i."status" NOT IN ('archived', 'trashed') AND i."checksumSha256" IS NOT NULL AND e."sourceChecksumSha256" <> lower(i."checksumSha256") LIMIT 5000`,
    ).catch(() => []) as any[];
    let queued = 0;
    for (const item of [...items, ...changed]) {
      const job = await queueLibraryPictureIndex(input.jobQueue.enqueue.bind(input.jobQueue), item, auth.user.id, String(item.checksumSha256)).catch(() => null);
      if (job) queued += 1;
    }
    return { ok: true, queued, more: items.length >= 5000 };
  });

  app.get("/api/library/picture-search", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const query = input.workspaceQuerySchema.parse(request.query || {}) as any;
    const text = String(query.q || "").trim();
    if (!text) return reply.code(400).send({ ok: false, code: "PICTURE_SEARCH_QUERY_REQUIRED", error: "Describe what's in the picture." });
    if (!pictureSearchEnabled()) return reply.code(409).send({ ok: false, code: "PICTURE_SEARCH_DISABLED", error: "Picture search is turned off on this server." });
    const status = await runtime.currentStatus();
    if (status.state !== "ready") {
      // Asking is the cue to fetch the model; the search works once it's here.
      if (status.state !== "downloading") void runtime.ensureModel().catch(() => undefined);
      const latest = await runtime.currentStatus();
      return reply.code(409).send({ ok: false, code: "PICTURE_SEARCH_NOT_READY", error: latest.state === "failed" ? `Picture search couldn't get its model: ${latest.error || "unknown error"}` : "Picture search is still downloading its model.", status: latest });
    }
    const context = await input.accessContext(request);
    const limit = Math.min(200, Math.max(20, Number(query.limit) || 80));
    const [vector, vectors, where] = await Promise.all([
      embedQuery(text),
      vectorIndex.current(),
      input.workspaceWhere({ ...query, q: "", limit, includeContext: "0", includeTreeFiles: "0" }, context),
    ]);
    // Only items in the current view (folder, filters, section) that have an embedding.
    const candidates: Array<{ id: string; checksumSha256: string | null }> = await prisma.libraryItem.findMany({ where: { AND: [where, { pictureEmbedding: { isNot: null } }] }, select: { id: true, checksumSha256: true }, take: MAX_CANDIDATES });
    const scores: Array<{ id: string; score: number }> = [];
    for (const candidate of candidates) {
      const entry = vectors.get(candidate.id);
      if (!entry || entry.checksum !== String(candidate.checksumSha256 || "").toLowerCase()) continue;
      scores.push({ id: candidate.id, score: dot(vector, entry.vector) });
    }
    const ranked = rankPictureMatches(scores, limit * 2);
    const rows = ranked.length ? await prisma.libraryItem.findMany({ where: { id: { in: ranked.map((entry) => entry.id) } }, include: input.itemInclude }) : [];
    const byId = new Map(rows.filter((item: any) => input.visibleFor(context, item)).map((item: any) => [item.id, item]));
    const page = ranked.filter((entry) => byId.has(entry.id)).slice(0, limit);
    return {
      ok: true,
      items: page.map((entry) => input.serializeLibraryItem(byId.get(entry.id))),
      pictureScores: Object.fromEntries(page.map((entry) => [entry.id, Math.round(entry.score * 1000) / 1000])),
      searched: candidates.length,
      pagination: { cursor: null, hasMore: false, limit, loaded: page.length },
    };
  });
}
