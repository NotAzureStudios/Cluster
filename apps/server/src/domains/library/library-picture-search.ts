import fs from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { libraryFileRoot, type ClusterDataLayout } from "../../core/data-layout.js";
import { AUTO_TAGS_VERSION, autoTagVectors, pickAutoTags } from "../../core/auto-tags.js";
import { MEDIA_INFO_VERSION, readMediaInfo } from "../../core/media-info.js";
import { PICTURE_TEXT_VERSION, pictureTextEnabled, preparePictureText, readPictureText } from "../../core/picture-text.js";
import { videoFrames } from "../../core/video-frames.js";
import { readLibraryPdfSnapshot } from "../../core/library-pdf-snapshot.js";
import { drawPdfPage, openPdf, pdfPageText } from "../../core/pdf-pages.js";
import { ffprobeJson, inspectMediaTools } from "../../core/media-processing.js";
import { foldPictureText, parseMediaQuery } from "@cluster/shared";
import { embeddingFromBytes, embeddingToBytes, PICTURE_SEARCH_MODEL, PictureEmbeddingRuntime, pictureEmbeddingRuntime, pictureSearchEnabled } from "../../core/picture-embedding-runtime.js";
import type { DurableJobWorker } from "../jobs/job-worker.js";
import { libraryFilterClauses } from "./library-search-where.js";

// Search the Library by what's in a picture. Each picture gets a CLIP embedding
// once its preview is built, and each video one for every scene in its storyboard. A search
// turns the words, or another picture, into an embedding too, and the closest
// pictures come first. The same pass reads when, where and with what the
// picture was taken (core/media-info), the text in it (core/picture-text) and
// tags what it shows (core/auto-tags).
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
// Two moments of one shot are closer than this. Different scenes rarely are.
const SAME_SHOT = 0.93;
const MAX_TAGS = 8;
const SWEEP_BATCH = 200;
const SWEEP_MS = 8 * 60_000;
const SWEEP_PARALLEL = 4;
// A page with fewer letters than this is a picture of a page, not the page itself.
const TYPED_PAGE = 24;
const SCANNED_PAGES = 60, SCAN_EDGE = 2200, SCAN_TEXT = 200_000;

type PrismaLike = any;
type Enqueue = (input: any) => Promise<{ id: string }>;

export function pictureSourceKind(item: { type?: string | null; mimeType?: string | null }): "image" | "video" | null {
  if (String(item.type || "") !== "file") return null;
  const mime = String(item.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  return null;
}

const isPdf = (item: { type?: string | null; mimeType?: string | null }) => String(item.type || "") === "file" && String(item.mimeType || "").toLowerCase() === "application/pdf";

/** The words on a PDF's scanned pages. Pages that were typed are read elsewhere, as words. A PDF or page that won't open has none. */
export async function readScannedPages(filePath: string): Promise<string> {
  const source = await readLibraryPdfSnapshot(filePath).then(openPdf).catch(() => null);
  if (!source) return "";
  try {
    const found: string[] = [];
    for (let number = 1, scanned = 0; number <= source.document.numPages && scanned < SCANNED_PAGES && found.join("").length < SCAN_TEXT; number += 1) {
      const picture = await (async () => {
        const page = await source.document.getPage(number);
        return (await pdfPageText(page)).replace(/\s/g, "").length >= TYPED_PAGE ? null : (await drawPdfPage(page, SCAN_EDGE)).canvas.encode("jpeg", 88);
      })().catch(() => null);
      if (!picture) continue;
      scanned += 1;
      const { text } = await readPictureText(picture);
      if (text) found.push(text);
    }
    return found.join("\n\n").slice(0, SCAN_TEXT);
  } finally { await source.close(); }
}

/** Queues a picture's indexing. Does nothing for other files. */
export async function queueLibraryPictureIndex(enqueue: Enqueue, item: { id: string; type?: string | null; mimeType?: string | null; projectId?: string | null }, actorId: string, sourceChecksumSha256: string, workspaceId: string | null = null) {
  if (!(pictureSourceKind(item) || (isPdf(item) && pictureTextEnabled())) || !/^[a-f0-9]{64}$/i.test(sourceChecksumSha256)) return null;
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

type Frame = { seconds: number; vector: Float32Array };
type IndexedPicture = { checksum: string; vector: Float32Array; frames: Frame[] };

function framesFromRow(row: { frameTimes?: number[] | null; frameVectors?: Uint8Array | null; dimensions: number }): Frame[] {
  const size = row.dimensions * 4;
  const bytes = row.frameVectors;
  if (!bytes || !row.frameTimes || bytes.byteLength !== row.frameTimes.length * size) return [];
  return row.frameTimes.map((seconds, index) => ({ seconds, vector: embeddingFromBytes(bytes.subarray(index * size, (index + 1) * size), row.dimensions)! }));
}

/** The cached vectors, refreshed from PostgreSQL when the table changes. */
class PictureVectorIndex {
  private vectors = new Map<string, IndexedPicture>();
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
      if (vector) this.vectors.set(row.itemId, { checksum: String(row.sourceChecksumSha256 || "").toLowerCase(), vector, frames: framesFromRow(row) });
    };
    const select = { itemId: true, sourceChecksumSha256: true, dimensions: true, vector: true, frameTimes: true, frameVectors: true, updatedAt: true };
    // New and changed rows only, when that's enough to match the table.
    if (this.count >= 0 && this.maxUpdatedAt && count >= this.count) {
      const changed = await this.prisma.libraryPictureEmbedding.findMany({ where: { model, updatedAt: { gte: this.maxUpdatedAt } }, select, take: MAX_CACHED_VECTORS });
      changed.forEach(add);
      if (this.vectors.size === count) { this.count = count; this.maxUpdatedAt = maxUpdatedAt; return; }
    }
    const next = new Map<string, IndexedPicture>();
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
 * PDFs come first: they need no download, so a server without the model still reads them.
 */
export async function pendingPictureItems(prisma: PrismaLike, limit: number): Promise<Array<{ id: string; checksumSha256: string }>> {
  return prisma.$queryRawUnsafe(
    `SELECT i."id", i."checksumSha256" FROM "LibraryItem" i LEFT JOIN "LibraryMediaInfo" m ON m."itemId" = i."id"
     WHERE i."type" = 'file' AND i."status" NOT IN ('archived', 'trashed') AND i."checksumSha256" IS NOT NULL
       AND (i."mimeType" LIKE 'image/%' OR i."mimeType" LIKE 'video/%' OR ($5 AND i."mimeType" = 'application/pdf'))
       AND (m."id" IS NULL OR m."sourceChecksumSha256" <> lower(i."checksumSha256") OR m."infoVersion" < $1 OR ($2 AND m."tagsVersion" < $3) OR ($5 AND m."textVersion" < $6))
     ORDER BY i."mimeType" = 'application/pdf' DESC, i."updatedAt" DESC LIMIT $4`,
    MEDIA_INFO_VERSION, pictureSearchEnabled(), AUTO_TAGS_VERSION, limit, pictureTextEnabled(), PICTURE_TEXT_VERSION,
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
      filePath: isPdf(item) ? null : source?.path || null, mimeType: String(item.mimeType || "").toLowerCase(), fileName: isPdf(item) ? "" : item.originalName || item.title || "",
      probe: async () => { const tools = await inspectMediaTools(); return tools.ffprobeVersion && source ? ffprobeJson(tools, source.path) : null; },
    });
    const data = { ...info, sourceChecksumSha256: checksum, infoVersion: MEDIA_INFO_VERSION };
    return prisma.libraryMediaInfo.upsert({ where: { itemId: item.id }, create: { itemId: item.id, ...data }, update: data });
  }

  /** A preview FFmpeg already made from this version of the file. */
  async function derivative(item: any, kind: "thumbnail" | "storyboard", checksum: string) {
    const row = await prisma.libraryDerivative.findFirst({ where: { itemId: item.id, kind, sourceChecksumSha256: checksum, status: "ready" }, orderBy: { updatedAt: "desc" } });
    return row?.storagePath && isInside(derivativesRoot, row.storagePath) && await regularFile(row.storagePath) ? { path: row.storagePath as string, metadata: String(row.metadata || "{}") } : null;
  }

  type Looked = { vector: Float32Array; frames: Frame[] } | "no-picture" | "unreadable" | "changed";
  async function embedding(item: any, sourceKind: string, checksum: string): Promise<Looked> {
    const storyboard = sourceKind === "video" ? await derivative(item, "storyboard", checksum) : null;
    const stored = await prisma.libraryPictureEmbedding.findUnique({ where: { itemId: item.id } });
    if (stored?.model === PICTURE_SEARCH_MODEL.id && stored.sourceChecksumSha256 === checksum && (!storyboard || stored.frameVectors)) {
      const vector = embeddingFromBytes(stored.vector, stored.dimensions);
      if (vector) return { vector, frames: framesFromRow(stored) };
    }
    // The thumbnail is a JPEG that FFmpeg already made from the file, so every
    // format it can read (EXR, HDR, HEIC, video) works the same way here.
    const thumbnail = await derivative(item, "thumbnail", checksum);
    const source = !thumbnail && sourceKind === "image" ? await sourceFile(item) : null;
    const picturePath = thumbnail?.path || (source && source.sizeBytes <= 512 * 1024 * 1024 ? source.path : null);
    if (!picturePath) return "no-picture";
    const pixels = await PictureEmbeddingRuntime.pixelValues(picturePath).catch(() => null);
    if (!pixels) return "unreadable";
    const { vector, device } = await runtime.embedPixels(pixels);
    const frames: Frame[] = [];
    if (storyboard) for await (const frame of videoFrames(storyboard.path, storyboard.metadata)) {
      const seen = (await runtime.embedImage(frame.picture)).vector;
      // A long shot looks the same throughout. Only its first moment is kept.
      if (!frames.length || dot(seen, frames[frames.length - 1].vector) < SAME_SHOT) frames.push({ seconds: frame.seconds, vector: seen });
    }
    const current = await prisma.libraryItem.findUnique({ where: { id: item.id }, select: { checksumSha256: true } });
    if (String(current?.checksumSha256 || "").toLowerCase() !== checksum) return "changed";
    const data = {
      sourceChecksumSha256: checksum, sourceKind: thumbnail ? `${sourceKind}-thumbnail` : sourceKind, model: PICTURE_SEARCH_MODEL.id, dimensions: vector.length, vector: embeddingToBytes(vector), device,
      frameTimes: frames.map((frame) => frame.seconds), frameVectors: storyboard ? Buffer.concat(frames.map((frame) => embeddingToBytes(frame.vector))) : null,
    };
    await prisma.libraryPictureEmbedding.upsert({ where: { itemId: item.id }, create: { itemId: item.id, ...data }, update: data });
    vectorIndexFor(prisma).invalidate();
    return { vector, frames };
  }

  /** A picture's own tags, plus what a video shows for more than a moment. */
  async function tagsFor({ vector, frames }: { vector: Float32Array; frames: Frame[] }) {
    const list = await autoTagVectors(runtime);
    const tags = pickAutoTags(vector, list).map((entry) => entry.tag);
    const seen = new Map<string, number>();
    for (const frame of frames) for (const { tag, score } of pickAutoTags(frame.vector, list)) if (score >= 0.5) seen.set(tag, (seen.get(tag) || 0) + 1);
    const often = [...seen].filter(([tag, count]) => count >= Math.max(2, frames.length * 0.15) && !tags.includes(tag)).sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
    return [...tags, ...often].slice(0, MAX_TAGS);
  }

  async function saveText(item: any, sourceKind: string, checksum: string) {
    // The original, because a preview can be too small to read. The preview for formats only FFmpeg opens, and for video.
    const source = sourceKind === "image" ? await sourceFile(item) : null;
    let read: Awaited<ReturnType<typeof readPictureText>> | null = null;
    for (const picturePath of [source && source.sizeBytes <= 512 * 1024 * 1024 ? source.path : null, (await derivative(item, "thumbnail", checksum))?.path]) {
      if (!picturePath) continue;
      try { read = await readPictureText(picturePath); break; }
      catch (error) { if ((error as { code?: string })?.code !== "PICTURE_UNREADABLE") throw error; }
    }
    await prisma.libraryMediaInfo.updateMany({ where: { itemId: item.id, sourceChecksumSha256: checksum }, data: { pictureText: read?.text || null, pictureTextSearch: read?.text ? foldPictureText(read.text) : null, pictureLines: read?.lines || [], textVersion: PICTURE_TEXT_VERSION } });
  }

  /** PDFs only have their scanned pages read. */
  async function indexPdf(item: any, checksum: string) {
    const known = item.mediaInfo?.sourceChecksumSha256 === checksum ? item.mediaInfo : null;
    if (!pictureTextEnabled() || (known?.textVersion >= PICTURE_TEXT_VERSION && known.infoVersion >= MEDIA_INFO_VERSION && known.tagsVersion >= AUTO_TAGS_VERSION)) return { itemId: item.id, info: true };
    await saveInfo(item, checksum);
    const source = await sourceFile(item);
    const text = source ? await readScannedPages(source.path) : "";
    await prisma.libraryMediaInfo.updateMany({ where: { itemId: item.id, sourceChecksumSha256: checksum }, data: { pictureText: text || null, pictureTextSearch: text ? foldPictureText(text) : null, pictureLines: [], textVersion: PICTURE_TEXT_VERSION, autoTags: [], tagsVersion: AUTO_TAGS_VERSION } });
    return { itemId: item.id, info: true };
  }

  /** Reads whatever is missing for one picture. What needs no download is saved first, so it doesn't wait on the model. */
  async function index(itemId: string, expectedChecksum: string, prepare: () => Promise<void>) {
    const checksum = expectedChecksum.toLowerCase();
    const item = await prisma.libraryItem.findUnique({ where: { id: itemId }, include: { mediaInfo: true } });
    if (item && isPdf(item) && item.status !== "trashed") return String(item.checksumSha256 || "").toLowerCase() === checksum ? indexPdf(item, checksum) : { stale: true, itemId };
    const sourceKind = item ? pictureSourceKind(item) : null;
    if (!item || !sourceKind || item.status === "trashed") return { skipped: "not-a-picture", itemId };
    if (String(item.checksumSha256 || "").toLowerCase() !== checksum) return { stale: true, itemId };
    let info = item.mediaInfo;
    const fresh = info?.sourceChecksumSha256 !== checksum;
    if (fresh || info.infoVersion < MEDIA_INFO_VERSION) info = await saveInfo(item, checksum);
    if (pictureTextEnabled() && (fresh || info.textVersion < PICTURE_TEXT_VERSION)) await saveText(item, sourceKind, checksum);
    if (!pictureSearchEnabled()) return { itemId, info: true };
    await prepare();
    const looked = await embedding(item, sourceKind, checksum);
    // One with nothing to look at is marked done, so it isn't tried forever. A new version of the file starts over.
    const failed = typeof looked === "string" ? looked : null;
    const autoTags = typeof looked === "string" ? [] : (await tagsFor(looked)).filter((tag) => !info.hiddenTags.includes(tag));
    await prisma.libraryMediaInfo.updateMany({ where: { itemId, sourceChecksumSha256: checksum }, data: { autoTags, tagsVersion: AUTO_TAGS_VERSION, indexError: failed } });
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

  const textReady = async () => { if (pictureTextEnabled()) await preparePictureText(); };

  input.worker.register("library.picture.index", async ({ payload, updateProgress, throwIfToolUnavailable }) => {
    await throwIfToolUnavailable();
    const parsed = payloadSchema.parse(payload || {});
    await textReady();
    const result = await indexer.index(parsed.itemId, parsed.sourceChecksumSha256, modelReady(updateProgress));
    await updateProgress(100, "Picture indexed for search");
    return result;
  });

  // Catches up on everything the upload path didn't cover: pictures from before
  // picture search, and all of them again when the tags or metadata improve.
  input.worker.register("library.picture.sweep", async ({ updateProgress, throwIfToolUnavailable, signal }) => {
    const until = Date.now() + SWEEP_MS;
    const prepare = modelReady(updateProgress);
    await textReady();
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
    // For a video, the moment that matched best.
    const moments = new Map<string, number>();
    for (const candidate of candidates) {
      const entry = vectors.get(candidate.id);
      if (candidate.id === exceptId || !entry || entry.checksum !== String(candidate.checksumSha256 || "").toLowerCase()) continue;
      let score = dot(vector, entry.vector);
      for (const frame of entry.frames) { const at = dot(vector, frame.vector); if (at > score) { score = at; moments.set(candidate.id, frame.seconds); } }
      scores.push({ id: candidate.id, score });
    }
    const ranked = rankPictureMatches(scores, limit * 2, match);
    const rows = ranked.length ? await prisma.libraryItem.findMany({ where: { id: { in: ranked.map((entry) => entry.id) } }, include: input.itemInclude }) : [];
    const byId = new Map(rows.filter((item: any) => input.visibleFor(context, item)).map((item: any) => [item.id, item]));
    const page = ranked.filter((entry) => byId.has(entry.id)).slice(0, limit);
    return {
      ok: true,
      items: page.map((entry) => ({ ...input.serializeLibraryItem(byId.get(entry.id)), ...(moments.has(entry.id) ? { matchSeconds: moments.get(entry.id) } : {}) })),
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

  // Where the text is, for selecting it in the viewer.
  app.get("/api/library/:id/picture-text", async (request, reply) => {
    const auth = await input.requireLibraryTool(request, reply, "view");
    if (!auth) return;
    const { id } = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(request.params);
    const access = await input.findAccessibleItem(request, reply, id);
    if (!access) return;
    const info = await prisma.libraryMediaInfo.findUnique({ where: { itemId: id }, select: { sourceChecksumSha256: true, pictureLines: true } });
    // A newer version of the file is read again first.
    return { ok: true, lines: info?.sourceChecksumSha256 === String(access.item.checksumSha256 || "").toLowerCase() ? info.pictureLines || [] : [] };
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
