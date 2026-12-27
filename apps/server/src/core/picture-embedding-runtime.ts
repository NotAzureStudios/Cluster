import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import sharp from "sharp";
import { ClipTokenizer } from "./clip-tokenizer.js";

// Picture search turns a picture, or a few words, into 512 numbers with CLIP
// ViT-B/32. Pictures that look like the words land close to them. The model
// runs through ONNX Runtime: DirectML on Windows (any DirectX 12 GPU, so the
// GTX 1660 Ti), CUDA on Linux when its libraries are there, else the CPU.
// The model files (about 600 MB) download once, the first time they're needed.

export const PICTURE_SEARCH_MODEL = {
  id: "clip-vit-b32",
  label: "CLIP ViT-B/32",
  source: "Xenova/clip-vit-base-patch32",
  dimensions: 512,
  imageSize: 224,
  files: {
    vision: "onnx/vision_model.onnx",
    text: "onnx/text_model.onnx",
    tokenizer: "tokenizer.json",
  },
} as const;

const DEFAULT_MODEL_BASE_URL = `https://huggingface.co/${PICTURE_SEARCH_MODEL.source}/resolve/main/`;
// Hugging Face answers from its own site and sends large files on to its CDN.
const HUGGING_FACE_HOST = /^(?:[a-z0-9-]+\.)*(?:huggingface\.co|hf\.co)$/i;
const MAX_MODEL_FILE_BYTES = 1536 * 1024 * 1024;
const MAX_REDIRECTS = 6;
const SESSION_IDLE_MS = 10 * 60_000;
// CLIP's own image normalization.
const CLIP_MEAN = [0.48145466, 0.4578275, 0.40821073];
const CLIP_STD = [0.26862954, 0.26130258, 0.27577711];

type Ort = typeof import("onnxruntime-node");
type InferenceSession = import("onnxruntime-node").InferenceSession;
type FileKey = keyof typeof PICTURE_SEARCH_MODEL.files;
type Manifest = { model: string; source: string; downloadedAt: string; files: Partial<Record<FileKey, { sha256: string; sizeBytes: number; verifiedBy: "source-checksum" | "first-download" }>> };

export type PictureSearchDevice = "dml" | "cuda" | "cpu";
export type PictureSearchRuntimeStatus = {
  enabled: boolean;
  model: string;
  modelLabel: string;
  state: "disabled" | "not-downloaded" | "downloading" | "ready" | "failed";
  downloadedBytes: number;
  totalBytes: number | null;
  device: PictureSearchDevice | null;
  error: string | null;
};

export function pictureSearchEnabled(env: NodeJS.ProcessEnv = process.env) {
  return !["0", "off", "false", "no", "disabled"].includes(String(env.CLUSTER_PICTURE_SEARCH || "on").trim().toLowerCase());
}

function modelBaseUrl(env: NodeJS.ProcessEnv = process.env) {
  const configured = String(env.CLUSTER_PICTURE_SEARCH_MODEL_BASE_URL || "").trim();
  const value = configured || DEFAULT_MODEL_BASE_URL;
  const url = new URL(value.endsWith("/") ? value : `${value}/`);
  if (url.protocol !== "https:") throw new Error("PICTURE_SEARCH_MODEL_URL_INVALID: the model address must use https.");
  return url;
}

/** Devices to try, best first. The CPU is always last. */
export function pictureSearchDeviceOrder(platform = process.platform, arch = process.arch, preference = String(process.env.CLUSTER_PICTURE_SEARCH_DEVICE || "auto").trim().toLowerCase()): PictureSearchDevice[] {
  if (preference === "cpu") return ["cpu"];
  const gpu: PictureSearchDevice[] = platform === "win32" ? ["dml"] : platform === "linux" && arch === "x64" ? ["cuda"] : [];
  return [...gpu, "cpu"];
}

/** Unit length, so a dot product is the cosine similarity. */
export function normalizeEmbedding(values: ArrayLike<number>) {
  const vector = Float32Array.from(values as ArrayLike<number>);
  let sum = 0;
  for (let index = 0; index < vector.length; index += 1) sum += vector[index] * vector[index];
  const length = Math.sqrt(sum);
  if (!Number.isFinite(length) || length === 0) throw new Error("PICTURE_EMBEDDING_INVALID: the model returned an empty embedding.");
  for (let index = 0; index < vector.length; index += 1) vector[index] /= length;
  return vector;
}

export function embeddingToBytes(vector: Float32Array) {
  const bytes = Buffer.alloc(vector.length * 4);
  for (let index = 0; index < vector.length; index += 1) bytes.writeFloatLE(vector[index], index * 4);
  return bytes;
}

export function embeddingFromBytes(value: Uint8Array | Buffer | null | undefined, dimensions: number = PICTURE_SEARCH_MODEL.dimensions) {
  if (!value || value.byteLength !== dimensions * 4) return null;
  const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  const vector = new Float32Array(dimensions);
  for (let index = 0; index < dimensions; index += 1) vector[index] = bytes.readFloatLE(index * 4);
  return vector;
}

/** Hugging Face gives a large file's SHA-256 as x-linked-etag. Its CDN's own tags aren't SHA-256, so they're ignored. */
function checksumFromHeaders(headers: Record<string, unknown>, host: string) {
  const names = host.toLowerCase() === "huggingface.co" ? ["x-linked-etag", "etag"] : ["x-linked-etag"];
  for (const name of names) {
    const value = String(headers[name] || "").replace(/^W\//, "").replace(/"/g, "").trim().toLowerCase();
    if (/^[a-f0-9]{64}$/.test(value)) return value;
  }
  return null;
}

async function sha256File(filePath: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

type LoadedSession = { session: InferenceSession; device: PictureSearchDevice; idleTimer: NodeJS.Timeout | null };

export class PictureEmbeddingRuntime {
  private ort: Ort | null = null;
  private download: Promise<void> | null = null;
  private status: PictureSearchRuntimeStatus;
  private tokenizer: ClipTokenizer | null = null;
  private readonly sessions = new Map<"vision" | "text", Promise<LoadedSession>>();
  /** Set when the GPU loaded the model but couldn't run it. */
  private gpuFailed = false;
  private readonly locks = { vision: new Mutex(), text: new Mutex() };

  constructor(readonly modelRoot: string, private readonly env: NodeJS.ProcessEnv = process.env) {
    this.status = { enabled: pictureSearchEnabled(env), model: PICTURE_SEARCH_MODEL.id, modelLabel: PICTURE_SEARCH_MODEL.label, state: pictureSearchEnabled(env) ? "not-downloaded" : "disabled", downloadedBytes: 0, totalBytes: null, device: null, error: null };
  }

  private filePath(key: FileKey) { return path.join(this.modelRoot, path.basename(PICTURE_SEARCH_MODEL.files[key])); }
  private manifestPath() { return path.join(this.modelRoot, "manifest.json"); }

  async readManifest(): Promise<Manifest | null> {
    try { const parsed = JSON.parse(await fs.readFile(this.manifestPath(), "utf8")); return parsed?.model === PICTURE_SEARCH_MODEL.id ? parsed : null; } catch { return null; }
  }

  async currentStatus(): Promise<PictureSearchRuntimeStatus> {
    if (!this.status.enabled) return { ...this.status };
    if (this.status.state === "not-downloaded" && await this.modelFilesPresent()) this.status = { ...this.status, state: "ready" };
    return { ...this.status };
  }

  private async modelFilesPresent() {
    const manifest = await this.readManifest();
    if (!manifest) return false;
    for (const key of Object.keys(PICTURE_SEARCH_MODEL.files) as FileKey[]) {
      const recorded = manifest.files[key];
      const stat = await fs.stat(this.filePath(key)).catch(() => null);
      if (!recorded || !stat?.isFile() || stat.size !== recorded.sizeBytes) return false;
    }
    return true;
  }

  /** Downloads the model once. Later calls wait for the same download. */
  async ensureModel() {
    if (!this.status.enabled) throw Object.assign(new Error("PICTURE_SEARCH_DISABLED: picture search is turned off on this server."), { code: "PICTURE_SEARCH_DISABLED" });
    if (await this.modelFilesPresent()) { if (this.status.state !== "ready") this.status = { ...this.status, state: "ready", error: null }; return; }
    if (!this.download) {
      this.download = this.downloadModel().then(() => { this.status = { ...this.status, state: "ready", error: null }; }, (error) => {
        this.status = { ...this.status, state: "failed", error: error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500) };
        throw error;
      }).finally(() => { this.download = null; });
    }
    return this.download;
  }

  private async downloadModel() {
    await fs.mkdir(this.modelRoot, { recursive: true });
    const base = modelBaseUrl(this.env);
    const manifest: Manifest = { model: PICTURE_SEARCH_MODEL.id, source: base.toString(), downloadedAt: new Date().toISOString(), files: {} };
    this.status = { ...this.status, state: "downloading", downloadedBytes: 0, totalBytes: null, error: null };
    let finishedBytes = 0;
    for (const key of ["tokenizer", "text", "vision"] as FileKey[]) {
      const url = new URL(PICTURE_SEARCH_MODEL.files[key], base);
      const target = this.filePath(key);
      const partial = `${target}.partial`;
      const result = await this.downloadFile(url, partial, base.hostname, (bytes) => { this.status = { ...this.status, downloadedBytes: finishedBytes + bytes }; });
      if (result.expectedSha256 && result.expectedSha256 !== result.sha256) {
        await fs.rm(partial, { force: true });
        throw new Error(`PICTURE_SEARCH_MODEL_CHECKSUM: ${PICTURE_SEARCH_MODEL.files[key]} did not match the checksum its source gave.`);
      }
      await fs.rename(partial, target);
      finishedBytes += result.sizeBytes;
      manifest.files[key] = { sha256: result.sha256, sizeBytes: result.sizeBytes, verifiedBy: result.expectedSha256 ? "source-checksum" : "first-download" };
    }
    await fs.writeFile(this.manifestPath(), JSON.stringify(manifest, null, 2), { mode: 0o640 });
  }

  private downloadFile(url: URL, target: string, baseHost: string, progress: (bytes: number) => void, redirects = 0): Promise<{ sha256: string; sizeBytes: number; expectedSha256: string | null }> {
    const customSource = baseHost.toLowerCase() !== "huggingface.co";
    const hostAllowed = (host: string) => customSource ? host.toLowerCase() === baseHost.toLowerCase() : HUGGING_FACE_HOST.test(host);
    if (url.protocol !== "https:" || !hostAllowed(url.hostname)) return Promise.reject(new Error(`PICTURE_SEARCH_MODEL_HOST_REFUSED: ${url.hostname} is not an allowed model source.`));
    return new Promise((resolve, reject) => {
      const request = https.get(url, { headers: { "user-agent": "Cluster-Server", accept: "*/*" }, timeout: 60_000 }, (response) => {
        const status = response.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
          response.resume();
          if (redirects >= MAX_REDIRECTS) { reject(new Error("PICTURE_SEARCH_MODEL_REDIRECTS: too many redirects.")); return; }
          // Hugging Face puts the file's checksum on the first answer, before the CDN hop.
          const expected = checksumFromHeaders(response.headers as Record<string, unknown>, url.hostname);
          this.downloadFile(new URL(response.headers.location, url), target, baseHost, progress, redirects + 1)
            .then((result) => resolve({ ...result, expectedSha256: expected || result.expectedSha256 }), reject);
          return;
        }
        if (status !== 200) { response.resume(); reject(new Error(`PICTURE_SEARCH_MODEL_DOWNLOAD: ${url.pathname} answered ${status}.`)); return; }
        const declared = Number(response.headers["content-length"] || 0);
        if (declared > MAX_MODEL_FILE_BYTES) { response.resume(); reject(new Error("PICTURE_SEARCH_MODEL_TOO_LARGE: a model file is larger than expected.")); return; }
        if (declared > 0) this.status = { ...this.status, totalBytes: (this.status.totalBytes || 0) + declared };
        const expectedSha256 = checksumFromHeaders(response.headers as Record<string, unknown>, url.hostname);
        const hash = createHash("sha256");
        let sizeBytes = 0;
        const meter = new Transform({
          transform(chunk: Buffer, _encoding, callback) {
            sizeBytes += chunk.length;
            if (sizeBytes > MAX_MODEL_FILE_BYTES) { callback(new Error("PICTURE_SEARCH_MODEL_TOO_LARGE: a model file is larger than expected.")); return; }
            hash.update(chunk);
            progress(sizeBytes);
            callback(null, chunk);
          },
        });
        pipeline(response, meter, createWriteStream(target, { mode: 0o640 }))
          .then(() => {
            if (declared > 0 && declared !== sizeBytes) throw new Error("PICTURE_SEARCH_MODEL_DOWNLOAD: a model file arrived incomplete.");
            resolve({ sha256: hash.digest("hex"), sizeBytes, expectedSha256 });
          })
          .catch(async (error) => { await fs.rm(target, { force: true }).catch(() => undefined); reject(error); });
      });
      request.on("timeout", () => request.destroy(new Error("PICTURE_SEARCH_MODEL_DOWNLOAD: the model source stopped answering.")));
      request.on("error", reject);
    });
  }

  private async loadOrt(): Promise<Ort> {
    if (this.ort) return this.ort;
    const loaded: any = await import("onnxruntime-node");
    this.ort = (loaded?.default?.InferenceSession ? loaded.default : loaded) as Ort;
    return this.ort;
  }

  /** Checks once, on first load, that the files on disk are the ones that were downloaded. */
  private verified = false;
  private async verifyFiles() {
    if (this.verified) return;
    const manifest = await this.readManifest();
    if (!manifest) throw new Error("PICTURE_SEARCH_MODEL_MISSING: the picture search model is not downloaded.");
    for (const key of Object.keys(PICTURE_SEARCH_MODEL.files) as FileKey[]) {
      const recorded = manifest.files[key];
      if (!recorded || await sha256File(this.filePath(key)) !== recorded.sha256) {
        await fs.rm(this.manifestPath(), { force: true });
        this.status = { ...this.status, state: "not-downloaded" };
        throw new Error(`PICTURE_SEARCH_MODEL_CHANGED: ${PICTURE_SEARCH_MODEL.files[key]} changed on disk and will download again.`);
      }
    }
    this.verified = true;
  }

  private session(kind: "vision" | "text"): Promise<LoadedSession> {
    const existing = this.sessions.get(kind);
    if (existing) return existing.then((loaded) => { this.touch(kind, loaded); return loaded; });
    const created = (async () => {
      await this.ensureModel();
      await this.verifyFiles();
      const ort = await this.loadOrt();
      const modelPath = this.filePath(kind);
      // Text queries are tiny and run in the web server: the CPU answers them
      // without waking the GPU. Pictures go to the GPU when there is one.
      const devices = kind === "text" || this.gpuFailed ? ["cpu" as const] : pictureSearchDeviceOrder(process.platform, process.arch, String(this.env.CLUSTER_PICTURE_SEARCH_DEVICE || "auto").toLowerCase());
      let lastError: unknown = null;
      for (const device of devices) {
        try {
          const options: any = { executionProviders: [device], graphOptimizationLevel: "all", logSeverityLevel: 3 };
          // DirectML needs sequential execution without memory patterns.
          if (device === "dml") { options.enableMemPattern = false; options.executionMode = "sequential"; }
          if (device === "cpu") options.intraOpNumThreads = Math.max(1, Math.min(4, Number(this.env.CLUSTER_PICTURE_SEARCH_CPU_THREADS || 0) || 4));
          const session = await ort.InferenceSession.create(modelPath, options);
          if (kind === "vision") this.status = { ...this.status, device };
          const loaded: LoadedSession = { session, device, idleTimer: null };
          this.touch(kind, loaded);
          return loaded;
        } catch (error) { lastError = error; }
      }
      throw lastError instanceof Error ? lastError : new Error("PICTURE_SEARCH_RUNTIME_UNAVAILABLE: ONNX Runtime could not load the model.");
    })();
    this.sessions.set(kind, created);
    created.catch(() => this.sessions.delete(kind));
    return created;
  }

  /** Lets go of an unused model after ten idle minutes, giving its memory back. */
  private touch(kind: "vision" | "text", loaded: LoadedSession) {
    if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
    loaded.idleTimer = setTimeout(() => {
      void this.locks[kind].run(async () => {
        if (this.sessions.get(kind) === undefined) return;
        this.sessions.delete(kind);
        await loaded.session.release().catch(() => undefined);
      });
    }, SESSION_IDLE_MS);
    loaded.idleTimer.unref?.();
  }

  private pickOutput(session: InferenceSession, results: Record<string, any>, preferred: string) {
    const tensor = results[preferred] ?? Object.values(results).find((value: any) => Array.isArray(value?.dims) && value.dims[value.dims.length - 1] === PICTURE_SEARCH_MODEL.dimensions);
    if (!tensor?.data) throw new Error(`PICTURE_EMBEDDING_OUTPUT_MISSING: ${session.outputNames.join(", ")} has no ${PICTURE_SEARCH_MODEL.dimensions}-number embedding.`);
    return normalizeEmbedding(Array.from(tensor.data as ArrayLike<number>).slice(0, PICTURE_SEARCH_MODEL.dimensions));
  }

  /** CLIP's input: the picture's short side scaled to 224, center crop, normalized RGB. */
  static async pixelValues(imagePath: string | Buffer, maxPixels = 160_000_000) {
    const size = PICTURE_SEARCH_MODEL.imageSize;
    const { data, info } = await sharp(imagePath, { limitInputPixels: maxPixels, failOn: "none", animated: false })
      .rotate()
      .resize(size, size, { fit: "cover", position: "centre", kernel: "cubic" })
      .flatten({ background: "#ffffff" })
      .toColourspace("srgb")
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.channels !== 3 || info.width !== size || info.height !== size) throw new Error("PICTURE_EMBEDDING_IMAGE_INVALID: the picture could not be read as RGB.");
    const plane = size * size;
    const values = new Float32Array(3 * plane);
    for (let pixel = 0; pixel < plane; pixel += 1) {
      for (let channel = 0; channel < 3; channel += 1) values[channel * plane + pixel] = (data[pixel * 3 + channel] / 255 - CLIP_MEAN[channel]) / CLIP_STD[channel];
    }
    return values;
  }

  /** Downloads and loads the picture model, so a server that can't run it fails here and not on a picture. */
  async prepareVision() { await this.session("vision"); }

  async embedImage(imagePath: string | Buffer) { return this.embedPixels(await PictureEmbeddingRuntime.pixelValues(imagePath)); }

  async embedPixels(pixels: Float32Array): Promise<{ vector: Float32Array; device: PictureSearchDevice }> {
    const loaded = await this.session("vision");
    try { return await this.runVision(loaded, pixels); }
    catch (error) {
      if (loaded.device === "cpu") throw error;
      // The CPU always can, so a failing GPU slows indexing down but never stops it.
      this.gpuFailed = true;
      if (loaded.idleTimer) clearTimeout(loaded.idleTimer);
      this.sessions.delete("vision");
      return this.runVision(await this.session("vision"), pixels);
    }
  }

  private async runVision(loaded: LoadedSession, pixels: Float32Array) {
    const ort = await this.loadOrt();
    return this.locks.vision.run(async () => {
      const inputName = loaded.session.inputNames.includes("pixel_values") ? "pixel_values" : loaded.session.inputNames[0];
      const size = PICTURE_SEARCH_MODEL.imageSize;
      const results = await loaded.session.run({ [inputName]: new ort.Tensor("float32", pixels, [1, 3, size, size]) });
      return { vector: this.pickOutput(loaded.session, results, "image_embeds"), device: loaded.device };
    });
  }

  private async loadTokenizer() {
    if (this.tokenizer) return this.tokenizer;
    await this.ensureModel();
    this.tokenizer = ClipTokenizer.fromTokenizerJson(await fs.readFile(this.filePath("tokenizer"), "utf8"));
    return this.tokenizer;
  }

  async embedText(text: string) {
    const tokenizer = await this.loadTokenizer();
    const loaded = await this.session("text");
    const ort = await this.loadOrt();
    const ids = tokenizer.encode(text);
    return this.locks.text.run(async () => {
      const feeds: Record<string, any> = {};
      const names = loaded.session.inputNames;
      feeds[names.includes("input_ids") ? "input_ids" : names[0]] = new ort.Tensor("int64", BigInt64Array.from(ids, (id) => BigInt(id)), [1, ids.length]);
      if (names.includes("attention_mask")) feeds.attention_mask = new ort.Tensor("int64", BigInt64Array.from(ids, () => 1n), [1, ids.length]);
      const results = await loaded.session.run(feeds);
      return this.pickOutput(loaded.session, results, "text_embeds");
    });
  }
}

const runtimes = new Map<string, PictureEmbeddingRuntime>();
/** One runtime per model folder, shared by the search route and the indexing job. */
export function pictureEmbeddingRuntime(runtimeRoot: string) {
  const modelRoot = path.join(runtimeRoot, "models", PICTURE_SEARCH_MODEL.id);
  let runtime = runtimes.get(modelRoot);
  if (!runtime) { runtime = new PictureEmbeddingRuntime(modelRoot); runtimes.set(modelRoot, runtime); }
  return runtime;
}
