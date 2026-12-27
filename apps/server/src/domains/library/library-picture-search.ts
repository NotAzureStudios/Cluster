import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { libraryFileRoot, type ClusterDataLayout } from "../../core/data-layout.js";
import { AUTO_TAGS_VERSION, autoTagVectors, pickAutoTags } from "../../core/auto-tags.js";
import { MEDIA_INFO_VERSION, readMediaInfo } from "../../core/media-info.js";
import { ffprobeJson, inspectMediaTools } from "../../core/media-processing.js";
import { parseMediaQuery } from "@cluster/shared";
import { embeddingFromBytes, embeddingToBytes, PICTURE_SEARCH_MODEL, PictureEmbeddingRuntime, pictureEmbeddingRuntime, pictureSearchEnabled } from "../../core/picture-embedding-runtime.js";
import type { DurableJobWorker } from "../jobs/job-worker.js";
import { libraryFilterClauses } from "./library-search-where.js";

// Search the Library by what's in a picture. Each picture (and each video's
// thumbnail frame) gets a CLIP embedding once its preview is built. A search
// turns the words, or another picture, into an embedding too, and the closest
// pictures come first. The same pass reads when, where and with what the
// picture was taken (core/media-info) and tags what it shows (core/auto-tags).
// Embeddings live in PostgreSQL as bytes; the bundled PostgreSQL has no
// pgvector, so the comparison runs here, over a cached copy of the vectors.

export const PICTURE_INDEX_JOB_TYPE = "library.picture.index";
const PICTURE_INDEX_QUEUE = "library-derivative";
const MAX_CACHED_VECTORS = 250_000;
const MAX_CANDIDATES = 100_000;
// CLIP's text-to-picture similarities sit close together. In the model test a
// picture of what was typed scores 0.25 to 0.31, and words that aren't in any
// picture ("invoice", "patch notes") still reach 0.22. A result has to be near
// the best match and above a floor. The surer floor is for pictures added under
// an ordinary search, where a wrong guess is worse than none.
const WORDS_MATCH = { floor: 0.2, gap: 0.05 };
const SURE_WORDS_MATCH = { floor: 0.235, gap: 0.05 };
// Two pictures sit much closer: unrelated ones already score about 0.5, and a
// small cropped copy of a page of text about 0.7.
const PICTURE_MATCH = { floor: 0.65, gap: 0.3 };
const SWEEP_BATCH = 200;
const SWEEP_MS = 8 * 60_000;
const SWEEP_PARALLEL = 4;

type PrismaLike = any;
type Enqueue = (input: any) => Promise<{ id: string }>;

export function pictureSourceKind(item: { type?: string | null; mimeType?: string | null }): "image" | "video" | null {
  if (String(item.type || "") !== "file") return null;
  const mime = String(item.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return null;
}

/** Queues a picture's indexing. Does nothing for other files. */
export async function queueLibraryPictureIndex(enqueue: Enqueue, item: { id: string; type?: string | null; mimeType?: string | null; projectId?: string | null }, actorId: string, sourceChecksumSha256: string, workspaceId: string | null = null) {
  if (!pictureSourceKind(item) || !/^[a-f0-9]{64}$/i.test(sourceChecksumSha256)) return null;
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
export function rankPictureMatches(scores: Array<{ id: string; score: number }>, limit: number, match = WORDS_MATCH) {
  const sorted = scores.filter((entry) => Number.isFinite(entry.score)).sort((a, b) => b.score - a.score);
  if (!sorted.length) return [];
  const floor = Math.max(match.floor, sorted[0].score - match.gap);
  return sorted.filter((entry) => entry.score >= floor).slice(0, limit);
}

/**
 * Pictures and videos with something left to read: never indexed, changed since,
 * or indexed by an older version. One that failed waits for its file to change.
 */
export async function pendingPictureItems(prisma: PrismaLike, limit: number): Promise<Array<{ id: string; checksumSha256: string }>> {
  return prisma.$queryRawUnsafe(
    `SELECT i."id", i."checksumSha256" FROM "LibraryItem" i LEFT JOIN "LibraryMediaInfo" m ON m."itemId" = i."id"
     WHERE i."type" = 'file' AND i."status" NOT IN ('archived', 'trashed') AND i."checksumSha256" IS NOT NULL
       AND (i."mimeType" LIKE 'image/%' OR i."mimeType" LIKE 'video/%')
       AND (m."id" IS NULL OR m."sourceChecksumSha256" <> lower(i."checksumSha256") OR m."infoVersion" < $1 OR ($2 AND m."tagsVersion" < $3))
     ORDER BY i."updatedAt" DESC LIMIT $4`,
    MEDIA_INFO_VERSION, pictureSearchEnabled(), AUTO_TAGS_VERSION, limit,
  );
}

function createPictureIndexer({ prisma, dataLayout }: { prisma: PrismaLike; dataLayout: ClusterDataLayout }) {
  const runtime = pictureEmbeddingRuntime(dataLayout.runtimeRoot);
  const derivativesRoot = path.join(dataLayout.runtimeRoot, "library-derivatives");

  async function sourceFile(item: any) {
    if (!item.fileName) return null;
    const root = libraryFileRoot(dataLayout, item);
    const sourcePath = path.resolve(root, item.fileName);
    const stat = isInside(root, sourcePath) ? await regularFile(sourcePath) : null;
    return stat ? { path: sourcePath, sizeBytes: stat.size } : null;
  }

  async function saveInfo(item: any, checksum: string) {
    const source = await sourceFile(item);
    const info = await readMediaInfo({
      filePath: source?.path || null, mimeType: String(item.mimeType || "").toLowerCase(), fileName: item.originalName || item.title || "",
      probe: async () => { const tools = await inspectMediaTools(); return tools.ffprobeVersion && source ? ffprobeJson(tools, source.path) : null; },
    });
    const data = { ...info, sourceChecksumSha256: checksum, infoVersion: MEDIA_INFO_VERSION };
    return prisma.libraryMediaInfo.upsert({ where: { itemId: item.id }, create: { itemId: item.id, ...data }, update: data });
  }

  async function embedding(item: any, sourceKind: string, checksum: string): Promise<Float32Array | "no-picture" | "unreadable" | "changed"> {
    const stored = await prisma.libraryPictureEmbedding.findUnique({ where: { itemId: item.id } });
    if (stored?.model === PICTURE_SEARCH_MODEL.id && stored.sourceChecksumSha256 === checksum) {
      const vector = embeddingFromBytes(stored.vector, stored.dimensions);
      if (vector) return vector;
    }
    // The thumbnail is a JPEG that FFmpeg already made from the file, so every
    // format it can read (EXR, HDR, HEIC, video) works the same way here.
    const thumbnail = await prisma.libraryDerivative.findFirst({ where: { itemId: item.id, kind: "thumbnail", sourceChecksumSha256: checksum, status: "ready" }, orderBy: { updatedAt: "desc" } });
    const thumbnailPath = thumbnail?.storagePath && isInside(derivativesRoot, thumbnail.storagePath) && await regularFile(thumbnail.storagePath) ? thumbnail.storagePath as string : null;
    const source = !thumbnailPath && sourceKind === "image" ? await sourceFile(item) : null;
    const picturePath = thumbnailPath || (source && source.sizeBytes <= 512 * 1024 * 1024 ? source.path : null);
    if (!picturePath) return "no-picture";
    const pixels = await PictureEmbeddingRuntime.pixelValues(picturePath).catch(() => null);
    if (!pixels) return "unreadable";
    const { vector, device } = await runtime.embedPixels(pixels);
    const current = await prisma.libraryItem.findUnique({ where: { id: item.id }, select: { checksumSha256: true } });
    if (String(current?.checksumSha256 || "").toLowerCase() !== checksum) return "changed";
    const data = { sourceChecksumSha256: checksum, sourceKind: thumbnailPath ? `${sourceKind}-thumbnail` : sourceKind, model: PICTURE_SEARCH_MODEL.id, dimensions: vector.length, vector: embeddingToBytes(vector), device };
    await prisma.libraryPictureEmbedding.upsert({ where: { itemId: item.id }, create: { itemId: item.id, ...data }, update: data });
    vectorIndexFor(prisma).invalidate();
    return vector;
  }

  /** Reads whatever is missing for one picture. Its date and place are saved first, so they don't wait on the model. */
  async function index(itemId: string, expectedChecksum: string, prepare: () => Promise<void>) {
    const checksum = expectedChecksum.toLowerCase();
    const item = await prisma.libraryItem.findUnique({ where: { id: itemId }, include: { mediaInfo: true } });
    const sourceKind = item ? pictureSourceKind(item) : null;
    if (!item || !sourceKind || item.status === "trashed") return { skipped: "not-a-picture", itemId };
    if (String(item.checksumSha256 || "").toLowerCase() !== checksum) return { stale: true, itemId };
    let info = item.mediaInfo;
    if (info?.sourceChecksumSha256 !== checksum || info.infoVersion < MEDIA_INFO_VERSION) info = await saveInfo(item, checksum);
    if (!pictureSearchEnabled()) return { itemId, info: true };
    await prepare();
    const vector = await embedding(item, sourceKind, checksum);
    // One with nothing to look at is marked done, so it isn't tried forever. A new version of the file starts over.
    const autoTags = typeof vector === "string" ? [] : pickAutoTags(vector, await autoTagVectors(runtime)).map((entry) => entry.tag).filter((tag) => !info.hiddenTags.includes(tag));
    await prisma.libraryMediaInfo.updateMany({ where: { itemId, sourceChecksumSha256: checksum }, data: { autoTags, tagsVersion: AUTO_TAGS_VERSION, indexError: typeof vector === "string" ? vector : null } });
    return { itemId, info: true, tags: autoTags };
  }

  return { runtime, index };
}

export function registerLibraryPictureJobs(input: { worker: DurableJobWorker; prisma: PrismaLike; dataLayout: ClusterDataLayout }) {
  const payloadSchema = z.object({ itemId: z.string().min(1).max(200), actorId: z.string().min(1).max(200), sourceChecksumSha256: z.string().regex(/^[a-f0-9]{64}$/i) });
  const indexer = createPictureIndexer(input);

  // The first run downloads the model. Progress keeps the job's lease alive meanwhile.
  const modelReady = (updateProgress: (percent: number, message: string) => Promise<unknown>) => async () => {
    const ready = indexer.runtime.ensureModel();
    let downloading = true;
    void ready.finally(() => { downloading = false; }).catch(() => undefined);
    while (downloading) {
      await Promise.race([ready.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 15_000).unref())]);
      if (!downloading) break;
      const status = await indexer.runtime.currentStatus();
      await updateProgress(12, `Downloading the picture search model (${Math.round(status.downloadedBytes / 1048576)} MB)`);
    }
    await ready;
    await indexer.runtime.prepareVision();
  };

  input.worker.register("library.picture.index", async ({ payload, updateProgress, throwIfToolUnavailable }) => {
    await throwIfToolUnavailable();
    const parsed = payloadSchema.parse(payload || {});
    const result = await indexer.index(parsed.itemId, parsed.sourceChecksumSha256, modelReady(updateProgress));
    await updateProgress(100, "Picture indexed for search");
    return result;
  });

  // Catches up on everything the upload path didn't cover: pictures from before
  // picture search, and all of them again when the tags or metadata improve.
  input.worker.register("library.picture.sweep", async ({ updateProgress, throwIfToolUnavailable, signal }) => {
    const until = Date.now() + SWEEP_MS;
    const prepare = modelReady(updateProgress);
    let indexed = 0;
    const seen = new Set<string>();
    while (Date.now() < until && !signal.aborted) {
      await throwIfToolUnavailable();
      const batch = (await pendingPictureItems(input.prisma, SWEEP_BATCH)).filter((item) => !seen.has(item.id));
      if (!batch.length) break;
      for (let start = 0; start < batch.length && Date.now() < until && !signal.aborted; start += SWEEP_PARALLEL) {
        const group = batch.slice(start, start + SWEEP_PARALLEL);
        group.forEach((item) => seen.add(item.id));
        await Promise.all(group.map((item) => indexer.index(item.id, item.checksumSha256, prepare)));
        indexed += group.length;
        if (indexed % 40 < SWEEP_PARALLEL) await updateProgress(50, `${indexed} pictures indexed`);
      }
    }
    return { indexed };
  });
}

type RouteInput = {
  app: FastifyInstance;
  prisma: PrismaLike;
  dataLayout: ClusterDataLayout;
  requireLibraryTool: (request: FastifyRequest, reply: FastifyReply, minimum?: "view" | "edit") => Promise<{ user: any; decorated: any } | null>;
  accessContext: (request: FastifyRequest) => Promise<any>;
  visibleFor: (context: any, item: any) => boolean;
  findAccessibleItem: (request: FastifyRequest, reply: FastifyReply, itemId: string, minimum?: "view" | "contribute" | "edit" | "manage") => Promise<{ item: any; context: any } | null>;
  itemInclude: any;
  accessSelect: any;
  serializeLibraryItem: (item: any) => any;
  workspaceQuerySchema: { parse: (value: unknown) => any };
  workspaceWhere: (query: any, context: any) => Promise<any>;
};

const FACET_ROWS = 20_000;
const FACET_CACHE_MS = 60_000;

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

  /** Answers for a server that can't search pictures yet; null when it can. */
  async function notReady(reply: FastifyReply) {
    if (!pictureSearchEnabled()) return reply.code(409).send({ ok: false, code: "PICTURE_SEARCH_DISABLED", error: "Picture search is turned off on this server." });
    const status = await runtime.currentStatus();
    if (status.state === "ready") return null;
    // Asking is the cue to fetch the model; the search works once it's here.
    if (status.state !== "downloading") void runtime.ensureModel().catch(() => undefined);
    const latest = await runtime.currentStatus();
    return reply.code(409).send({ ok: false, code: "PICTURE_SEARCH_NOT_READY", error: latest.state === "failed" ? `Picture search couldn't get its model: ${latest.error || "unknown error"}` : "Picture search is still downloading its model.", status: latest });
  }

  /** The pictures in view closest to a vector. Typed filters still apply; for a picture, so do typed words. */
  async function answer(request: FastifyRequest, query: any, vector: Float32Array, match: typeof WORDS_MATCH, exceptId: string | null = null) {
    const context = await input.accessContext(request);
    const limit = Math.min(200, Math.max(20, Number(query.limit) || 80));
    const byWords = match !== PICTURE_MATCH;
    const filters = byWords ? libraryFilterClauses(parseMediaQuery(query.q).filters) : [];
    const [vectors, where] = await Promise.all([
      vectorIndex.current(),
      input.workspaceWhere({ ...query, q: byWords ? "" : query.q, limit, includeContext: "0", includeTreeFiles: "0" }, context),
    ]);
    // Only items in the current view (folder, filters, section) that have an embedding.
    const candidates: Array<{ id: string; checksumSha256: string | null }> = await prisma.libraryItem.findMany({ where: { AND: [where, ...filters, { pictureEmbedding: { isNot: null } }] }, select: { id: true, checksumSha256: true }, take: MAX_CANDIDATES });
    const scores: Array<{ id: string; score: number }> = [];
    for (const candidate of candidates) {
      const entry = vectors.get(candidate.id);
      if (candidate.id === exceptId || !entry || entry.checksum !== String(candidate.checksumSha256 || "").toLowerCase()) continue;
      scores.push({ id: candidate.id, score: dot(vector, entry.vector) });
    }
    const ranked = rankPictureMatches(scores, limit * 2, match);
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
  }

  app.get("/api/library/picture-search/status", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const status = await runtime.currentStatus();
    // Counts cover the whole Library, so only admins see them.
    const counts = auth.decorated?.isAdmin ? {
      indexed: await prisma.libraryPictureEmbedding.count({ where: { model: PICTURE_SEARCH_MODEL.id } }),
      waiting: (await pendingPictureItems(prisma, FACET_ROWS)).length,
    } : null;
    return { ok: true, ...status, ...(counts ? { counts } : {}) };
  });

  // By description (q), or by a picture already in the Library (similarTo).
  app.get("/api/library/picture-search", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const query = input.workspaceQuerySchema.parse(request.query || {}) as any;
    const { similarTo, sure } = z.object({ similarTo: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(), sure: z.literal("1").optional() }).parse(request.query || {});
    if (similarTo) {
      const access = await input.findAccessibleItem(request, reply, similarTo);
      if (!access) return;
      const entry = (await vectorIndex.current()).get(similarTo);
      if (!entry || entry.checksum !== String(access.item.checksumSha256 || "").toLowerCase()) return reply.code(409).send({ ok: false, code: "PICTURE_NOT_INDEXED", error: "This picture hasn't been indexed yet. Try again in a few minutes." });
      return answer(request, query, entry.vector, PICTURE_MATCH, similarTo);
    }
    const { text } = parseMediaQuery(query.q);
    if (!text) return reply.code(400).send({ ok: false, code: "PICTURE_SEARCH_QUERY_REQUIRED", error: "Describe what's in the picture." });
    if (await notReady(reply)) return reply;
    return answer(request, query, await embedQuery(text), sure ? SURE_WORDS_MATCH : WORDS_MATCH);
  });

  // By a picture from outside the Library. It's read once and never stored.
  app.post("/api/library/picture-search", { bodyLimit: 16 * 1024 * 1024 }, async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const { picture, ...rest } = z.object({ picture: z.string().regex(/^data:image\/[a-z0-9.+-]+;base64,/i) }).passthrough().parse(request.body || {});
    const query = input.workspaceQuerySchema.parse(rest);
    if (await notReady(reply)) return reply;
    let vector: Float32Array;
    try { vector = (await runtime.embedImage(Buffer.from(picture.slice(picture.indexOf(",") + 1), "base64"))).vector; }
    catch { return reply.code(415).send({ ok: false, code: "PICTURE_UNREADABLE", error: "That picture couldn't be read. Try a JPEG or PNG." }); }
    return answer(request, query, vector, PICTURE_MATCH);
  });

  // What there is to filter by, counted over the pictures this person can see.
  const facetCache = new Map<string, { at: number; value: any }>();
  app.get("/api/library/media-facets", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const { projectId } = z.object({ projectId: z.string().max(200).optional() }).parse(request.query || {});
    const key = `${auth.user.id}:${projectId || ""}`;
    const cached = facetCache.get(key);
    if (cached && Date.now() - cached.at < FACET_CACHE_MS) return cached.value;
    const context = await input.accessContext(request);
    const rows = await prisma.libraryMediaInfo.findMany({
      where: { item: { status: { notIn: ["archived", "trashed"] }, ...(projectId ? { projectId } : {}) } },
      select: { takenAt: true, place: true, camera: true, autoTags: true, item: { select: input.accessSelect } }, orderBy: { updatedAt: "desc" }, take: FACET_ROWS,
    });
    const counts = { years: new Map<string, number>(), places: new Map<string, number>(), cameras: new Map<string, number>(), tags: new Map<string, number>() };
    const add = (map: Map<string, number>, value: string | null | undefined) => { if (value) map.set(value, (map.get(value) || 0) + 1); };
    for (const row of rows) {
      if (!input.visibleFor(context, row.item)) continue;
      add(counts.years, row.takenAt ? String(row.takenAt.getUTCFullYear()) : null);
      add(counts.places, row.place); add(counts.cameras, row.camera);
      row.autoTags.forEach((tag: string) => add(counts.tags, tag));
    }
    const top = (map: Map<string, number>, limit: number) => [...map].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([value, count]) => ({ value, count }));
    const value = { ok: true, years: [...counts.years].sort((a, b) => Number(b[0]) - Number(a[0])).map(([year, count]) => ({ value: year, count })), places: top(counts.places, 100), cameras: top(counts.cameras, 50), tags: top(counts.tags, 24) };
    if (facetCache.size > 200) facetCache.clear();
    facetCache.set(key, { at: Date.now(), value });
    return value;
  });

  // A wrong automatic tag goes away for good, also when the picture is tagged again.
  app.delete("/api/library/:itemId/auto-tags/:tag", async (request, reply) => {
    const { itemId, tag } = z.object({ itemId: z.string().min(1).max(200), tag: z.string().min(1).max(80) }).parse(request.params);
    const access = await input.findAccessibleItem(request, reply, itemId, "contribute");
    if (!access) return;
    const info = await prisma.libraryMediaInfo.findUnique({ where: { itemId } });
    if (!info?.autoTags.includes(tag)) return reply.code(404).send({ ok: false, error: "That tag is already gone." });
    await prisma.libraryMediaInfo.update({ where: { itemId }, data: { autoTags: info.autoTags.filter((entry: string) => entry !== tag), hiddenTags: [...new Set([...info.hiddenTags, tag])] } });
    return { ok: true, autoTags: info.autoTags.filter((entry: string) => entry !== tag) };
  });
}
