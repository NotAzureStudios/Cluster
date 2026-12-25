import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Texture compression for the runtime GLB that model_optimize writes.
 *
 * PNG and JPEG textures inside the GLB are re-encoded as KTX2 (Basis
 * Universal, KHR_texture_basisu). Browsers upload these straight to the GPU in
 * a compressed format, so models open faster and use far less video memory.
 * Colour maps use ETC1S, normal maps UASTC (better quality where it shows).
 *
 * The encoder is basisu (Apache-2.0). The installer ships it in
 * bin/runtime/basisu; on Windows with an OpenCL driver (NVIDIA, Intel, AMD)
 * the GPU speeds up ETC1S encoding. When the tool is missing, disabled, or a
 * model uses something this rewrite doesn't understand, the plain GLB is kept.
 */

/** Bump when the encoding choices change so old artifacts are rebuilt. */
export const MODEL_TEXTURE_RECIPE = "ktx2-basisu-v1";

const MAX_IMAGES = 256;
const MAX_IMAGE_DIMENSION = 8192;
const MIN_IMAGE_DIMENSION = 16;
const IMAGE_TIMEOUT_MS = 5 * 60 * 1000;
const TOOL_CACHE_MS = 5 * 60 * 1000;
const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;

/** Extensions that never point at bufferViews, so the GLB can be repacked safely. */
const REPACK_SAFE_EXTENSIONS = new Set([
  "KHR_texture_transform", "KHR_lights_punctual", "KHR_mesh_quantization", "KHR_materials_variants",
  "KHR_materials_emissive_strength", "KHR_materials_ior", "KHR_materials_specular", "KHR_materials_sheen",
  "KHR_materials_clearcoat", "KHR_materials_transmission", "KHR_materials_volume", "KHR_materials_iridescence",
  "KHR_materials_anisotropy", "KHR_materials_dispersion", "KHR_materials_diffuse_transmission",
  "KHR_materials_unlit", "KHR_materials_pbrSpecularGlossiness", "KHR_texture_basisu", "EXT_texture_webp",
  "KHR_xmp_json_ld", "KHR_node_visibility",
]);
const COLOR_TEXTURE_KEYS = new Set([
  "baseColorTexture", "emissiveTexture", "sheenColorTexture", "specularColorTexture",
  "diffuseTexture", "specularGlossinessTexture", "diffuseTransmissionColorTexture",
]);
const NORMAL_TEXTURE_KEYS = new Set(["normalTexture", "clearcoatNormalTexture"]);

export type BasisuTool = { path: string; directory: string; version: string | null; openCl: boolean };
type TextureUse = "color" | "normal" | "data";
export type TextureCompressionResult = {
  recipe: string;
  status: "compressed" | "unchanged" | "skipped";
  reason?: string;
  imagesCompressed: number;
  imagesKept: number;
  bytesBefore: number;
  bytesAfter: number;
  openCl: boolean;
  tool: string | null;
};

function workspaceRoot(cwd: string) {
  if (path.basename(cwd) === "server" && path.basename(path.dirname(cwd)) === "apps") return path.resolve(cwd, "../..");
  return cwd;
}

/** Explicit CLUSTER_BASISU_PATH, the installer copy (bin/runtime/basisu), a copy placed by hand in runtime/basisu, then PATH. */
export function basisuCandidates(cwd = process.cwd(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env) {
  const explicit = String(env.CLUSTER_BASISU_PATH || "").trim();
  if (explicit) return [explicit];
  const file = platform === "win32" ? "basisu.exe" : "basisu";
  const root = workspaceRoot(cwd);
  return [path.join(root, "bin", "runtime", "basisu", file), path.join(root, "runtime", "basisu", file), file];
}

/** "off" turns compression off; CLUSTER_BASISU_OPENCL=off keeps it on the CPU. */
export function textureCompressionEnabled(env: NodeJS.ProcessEnv = process.env) {
  return !/^(?:0|off|false|no|disabled)$/i.test(String(env.CLUSTER_MODEL_TEXTURE_COMPRESSION || "").trim());
}

async function exists(file: string) {
  try { await fs.access(file); return true; } catch { return false; }
}

function runBasisu(tool: { path: string; directory: string }, args: string[], timeoutMs: number, signal?: AbortSignal) {
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    if (signal?.aborted) { reject(new Error("MEDIA_JOB_CANCELLED: texture compression was cancelled.")); return; }
    const child = spawn(tool.path, args, { cwd: tool.directory, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const keep = (chunk: Buffer) => { output = (output + chunk.toString("utf8")).slice(-16_384); };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let killTimer: ReturnType<typeof setTimeout> | null = null;
    const stop = () => {
      try { child.kill("SIGTERM"); } catch { /* close decides */ }
      killTimer ??= setTimeout(() => { try { child.kill("SIGKILL"); } catch { /* close decides */ } }, 5_000);
    };
    const timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener("abort", stop, { once: true });
    child.on("error", (error) => { clearTimeout(timer); if (killTimer) clearTimeout(killTimer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) reject(new Error("MEDIA_JOB_CANCELLED: texture compression was cancelled."));
      else resolve({ code, output });
    });
  });
}

let cachedTool: { at: number; key: string; tool: BasisuTool | null } | null = null;

export async function resolveBasisuTool(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): Promise<BasisuTool | null> {
  if (!textureCompressionEnabled(env)) return null;
  const key = `${cwd}|${env.CLUSTER_BASISU_PATH || ""}|${env.CLUSTER_BASISU_OPENCL || ""}`;
  if (cachedTool && cachedTool.key === key && Date.now() - cachedTool.at < TOOL_CACHE_MS) return cachedTool.tool;
  let tool: BasisuTool | null = null;
  for (const candidate of basisuCandidates(cwd, process.platform, env)) {
    if (path.isAbsolute(candidate) && !await exists(candidate)) continue;
    const directory = path.isAbsolute(candidate) ? path.dirname(candidate) : os.tmpdir();
    try {
      const probe = await runBasisu({ path: candidate, directory }, ["-version"], 15_000);
      const version = /v(\d+\.\d+(?:\.\d+)?)/.exec(probe.output)?.[1] || null;
      if (!/basis universal/i.test(probe.output)) continue;
      const openClSetting = String(env.CLUSTER_BASISU_OPENCL || "auto").trim().toLowerCase();
      // The Windows build loads OpenCL.dll only when -opencl is passed, so it
      // is offered only where a GPU driver installed the OpenCL loader.
      const openClLoader = process.platform === "win32" && await exists(path.join(env.SystemRoot || env.windir || "C:\\Windows", "System32", "OpenCL.dll"));
      const openCl = !/^(?:0|off|false|no)$/.test(openClSetting) && (openClLoader || /^(?:1|on|true|yes)$/.test(openClSetting));
      tool = { path: candidate, directory, version, openCl };
      break;
    } catch { /* try the next candidate */ }
  }
  cachedTool = { at: Date.now(), key, tool };
  return tool;
}

type GlbParts = { json: Record<string, any>; bin: Buffer | null };

export function readGlb(buffer: Buffer): GlbParts {
  if (buffer.length < 20 || buffer.readUInt32LE(0) !== GLB_MAGIC || buffer.readUInt32LE(4) !== 2) throw new Error("Not a glTF 2.0 binary file.");
  const total = buffer.readUInt32LE(8);
  if (total > buffer.length) throw new Error("GLB is truncated.");
  let offset = 12;
  let json: Record<string, any> | null = null;
  let bin: Buffer | null = null;
  while (offset + 8 <= total) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > total) throw new Error("GLB chunk is truncated.");
    if (type === CHUNK_JSON && !json) json = JSON.parse(buffer.subarray(start, start + length).toString("utf8").replace(/[\u0000\u0020]+$/g, ""));
    else if (type === CHUNK_BIN && json && !bin) bin = buffer.subarray(start, start + length);
    offset = start + length + ((4 - (length % 4)) % 4);
  }
  if (!json) throw new Error("GLB has no JSON chunk.");
  return { json, bin };
}

export function writeGlb(json: Record<string, any>, bin: Buffer | null) {
  const jsonBytes = Buffer.from(JSON.stringify(json), "utf8");
  const jsonPadded = Buffer.concat([jsonBytes, Buffer.alloc((4 - (jsonBytes.length % 4)) % 4, 0x20)]);
  const binPadded = bin ? Buffer.concat([bin, Buffer.alloc((4 - (bin.length % 4)) % 4, 0)]) : null;
  const total = 12 + 8 + jsonPadded.length + (binPadded ? 8 + binPadded.length : 0);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(GLB_MAGIC, 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(total, 8);
  const chunkHeader = (length: number, type: number) => { const value = Buffer.alloc(8); value.writeUInt32LE(length, 0); value.writeUInt32LE(type, 4); return value; };
  return Buffer.concat([header, chunkHeader(jsonPadded.length, CHUNK_JSON), jsonPadded, ...(binPadded ? [chunkHeader(binPadded.length, CHUNK_BIN), binPadded] : [])]);
}

/** Width and height from a PNG or baseline/progressive JPEG header, without decoding. */
export function imageDimensions(bytes: Buffer): { width: number; height: number; format: "png" | "jpg" } | null {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47 && bytes.toString("ascii", 12, 16) === "IHDR") {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), format: "png" };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < bytes.length) {
      if (bytes[offset] !== 0xff) { offset += 1; continue; }
      const marker = bytes[offset + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      const length = bytes.readUInt16BE(offset + 2);
      if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7), format: "jpg" };
      }
      offset += 2 + length;
    }
  }
  return null;
}

/** How each image is used by materials: colour, normal map or other data. */
export function imageUses(json: Record<string, any>) {
  const textures: any[] = Array.isArray(json.textures) ? json.textures : [];
  const uses = new Map<number, Set<TextureUse>>();
  const visit = (value: unknown, key: string, depth: number) => {
    if (!value || typeof value !== "object" || depth > 8) return;
    const record = value as Record<string, unknown>;
    if (key.endsWith("Texture") && Number.isInteger(record.index)) {
      const source = textures[record.index as number]?.source;
      if (Number.isInteger(source)) {
        const use: TextureUse = NORMAL_TEXTURE_KEYS.has(key) ? "normal" : COLOR_TEXTURE_KEYS.has(key) ? "color" : "data";
        const set = uses.get(source) || new Set<TextureUse>();
        set.add(use);
        uses.set(source, set);
      }
    }
    for (const [childKey, child] of Object.entries(record)) visit(child, childKey, depth + 1);
  };
  for (const material of Array.isArray(json.materials) ? json.materials : []) visit(material, "material", 0);
  return uses;
}

function bufferViewReferences(json: Record<string, any>) {
  const references = new Map<number, string[]>();
  const add = (index: unknown, owner: string) => {
    if (!Number.isInteger(index)) return;
    const list = references.get(index as number) || [];
    list.push(owner);
    references.set(index as number, list);
  };
  (json.accessors || []).forEach((accessor: any, index: number) => {
    add(accessor?.bufferView, `accessor:${index}`);
    add(accessor?.sparse?.indices?.bufferView, `accessor:${index}`);
    add(accessor?.sparse?.values?.bufferView, `accessor:${index}`);
  });
  (json.images || []).forEach((image: any, index: number) => add(image?.bufferView, `image:${index}`));
  return references;
}

/** Why this GLB can't be repacked, or null when it can. */
export function repackBlocker(json: Record<string, any>, bin: Buffer | null) {
  if (!bin) return "no_binary_chunk";
  const buffers: any[] = Array.isArray(json.buffers) ? json.buffers : [];
  if (buffers.length !== 1 || typeof buffers[0]?.uri === "string") return "external_buffers";
  const used = [...(json.extensionsUsed || []), ...(json.extensionsRequired || [])].map(String);
  const unknown = used.find((name) => !REPACK_SAFE_EXTENSIONS.has(name));
  if (unknown) return `extension:${unknown}`;
  if ((json.bufferViews || []).some((view: any) => view?.buffer !== 0 || view?.extensions)) return "bufferview_extensions";
  return null;
}

function encoderArgs(use: TextureUse, input: string, output: string, tool: BasisuTool) {
  const threads = String(Math.max(1, Math.min(8, Math.floor(os.availableParallelism() / 2))));
  const mode = use === "normal" ? ["-uastc", "-normal_map"] : ["-etc1s", use === "color" ? "-srgb" : "-linear", ...(tool.openCl ? ["-opencl"] : [])];
  return ["-ktx2", ...mode, "-mipmap", "-max_threads", threads, "-output_file", output, "-file", input];
}

/**
 * Rewrites the GLB at inputPath with KTX2 textures into outputPath (which may
 * be the same file). Never throws for a texture it can't convert: that
 * texture stays as it was. Returns what happened for the artifact metadata.
 */
export async function compressGlbTextures(input: {
  inputPath: string;
  outputPath: string;
  tool: BasisuTool | null;
  signal?: AbortSignal;
  /** Checked between textures when the job has no abort signal. */
  cancellationRequested?: () => Promise<boolean>;
  onProgress?: (fraction: number) => Promise<void> | void;
}): Promise<TextureCompressionResult> {
  const source = await fs.readFile(input.inputPath);
  const result: TextureCompressionResult = { recipe: MODEL_TEXTURE_RECIPE, status: "skipped", imagesCompressed: 0, imagesKept: 0, bytesBefore: source.length, bytesAfter: source.length, openCl: false, tool: input.tool?.version ? `basisu ${input.tool.version}` : null };
  if (!input.tool) return { ...result, reason: "tool_unavailable" };
  const { json, bin } = readGlb(source);
  const blocker = repackBlocker(json, bin);
  if (blocker) return { ...result, reason: blocker };
  const images: any[] = Array.isArray(json.images) ? json.images : [];
  if (!images.length) return { ...result, status: "unchanged", reason: "no_textures" };
  const views: any[] = json.bufferViews || [];
  const references = bufferViewReferences(json);
  const uses = imageUses(json);

  const candidates: Array<{ image: number; use: TextureUse; bytes: Buffer; format: "png" | "jpg" }> = [];
  for (const [index, image] of images.slice(0, MAX_IMAGES).entries()) {
    const view = views[image?.bufferView];
    const set = uses.get(index);
    if (!view || !set || (set.has("normal") && set.has("color"))) continue;
    if ((references.get(image.bufferView) || []).length !== 1) continue;
    if (image.mimeType !== "image/png" && image.mimeType !== "image/jpeg") continue;
    const start = Number(view.byteOffset || 0);
    const bytes = bin!.subarray(start, start + Number(view.byteLength || 0));
    const size = imageDimensions(bytes);
    if (!size || size.width % 4 || size.height % 4) continue;
    if (Math.min(size.width, size.height) < MIN_IMAGE_DIMENSION || Math.max(size.width, size.height) > MAX_IMAGE_DIMENSION) continue;
    candidates.push({ image: index, use: set.has("normal") ? "normal" : set.has("color") ? "color" : "data", bytes, format: size.format });
  }
  if (!candidates.length) return { ...result, status: "unchanged", reason: "no_eligible_textures", imagesKept: images.length };

  const workDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-ktx2-"));
  const encoded = new Map<number, Buffer>();
  let usedOpenCl = false;
  try {
    for (const [position, candidate] of candidates.entries()) {
      if (input.signal?.aborted || await input.cancellationRequested?.()) throw new Error("MEDIA_JOB_CANCELLED: texture compression was cancelled.");
      const sourceFile = path.join(workDirectory, `${candidate.image}.${candidate.format}`);
      const outputFile = path.join(workDirectory, `${candidate.image}.ktx2`);
      await fs.writeFile(sourceFile, candidate.bytes);
      let run = await runBasisu(input.tool, encoderArgs(candidate.use, sourceFile, outputFile, input.tool), IMAGE_TIMEOUT_MS, input.signal);
      let bytes = run.code === 0 ? await fs.readFile(outputFile).catch(() => null) : null;
      if (!bytes && input.tool.openCl && candidate.use !== "normal") {
        // A driver that fails OpenCL setup should not cost the texture.
        run = await runBasisu(input.tool, encoderArgs(candidate.use, sourceFile, outputFile, { ...input.tool, openCl: false }), IMAGE_TIMEOUT_MS, input.signal);
        bytes = run.code === 0 ? await fs.readFile(outputFile).catch(() => null) : null;
      } else if (bytes && input.tool.openCl && candidate.use !== "normal") usedOpenCl = true;
      if (bytes && bytes.length >= 12 && bytes.toString("latin1", 1, 7) === "KTX 20") encoded.set(candidate.image, bytes);
      await input.onProgress?.((position + 1) / candidates.length);
    }
  } finally {
    await fs.rm(workDirectory, { recursive: true, force: true }).catch(() => undefined);
  }
  if (!encoded.size) return { ...result, status: "unchanged", reason: "encoder_failed", imagesKept: images.length };

  // Repack the binary chunk: copy every view that is still used, swap in the
  // KTX2 bytes for converted images, and drop the old PNG/JPEG bytes.
  const pieces: Buffer[] = [];
  let length = 0;
  const nextViews = views.map((view: any, index: number) => {
    const owner = (references.get(index) || [])[0] || "";
    const imageIndex = owner.startsWith("image:") ? Number(owner.slice(6)) : -1;
    const replacement = imageIndex >= 0 ? encoded.get(imageIndex) : undefined;
    const start = Number(view.byteOffset || 0);
    const bytes = replacement || bin!.subarray(start, start + Number(view.byteLength || 0));
    const padding = (4 - (length % 4)) % 4;
    if (padding) { pieces.push(Buffer.alloc(padding)); length += padding; }
    const next = { ...view, byteOffset: length, byteLength: bytes.length };
    pieces.push(bytes);
    length += bytes.length;
    return next;
  });
  const nextBin = Buffer.concat(pieces);
  const nextImages = images.map((image: any, index: number) => encoded.has(index) ? { ...image, mimeType: "image/ktx2" } : image);
  const nextTextures = (json.textures || []).map((texture: any) => {
    if (!Number.isInteger(texture?.source) || !encoded.has(texture.source)) return texture;
    const { source, ...rest } = texture;
    return { ...rest, extensions: { ...(texture.extensions || {}), KHR_texture_basisu: { source } } };
  });
  const addExtension = (list: unknown) => Array.from(new Set([...(Array.isArray(list) ? list : []), "KHR_texture_basisu"]));
  const nextJson = {
    ...json,
    images: nextImages,
    textures: nextTextures,
    bufferViews: nextViews,
    buffers: [{ ...json.buffers[0], byteLength: nextBin.length }],
    extensionsUsed: addExtension(json.extensionsUsed),
    // The PNG/JPEG copies are gone, so a viewer without KTX2 must say so.
    extensionsRequired: addExtension(json.extensionsRequired),
  };
  const output = writeGlb(nextJson, nextBin);
  const temporary = `${input.outputPath}.${process.pid}.${randomUUID()}.ktx2.tmp`;
  try {
    await fs.writeFile(temporary, output, { flag: "wx", mode: 0o640 });
    await fs.rename(temporary, input.outputPath);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return { ...result, status: "compressed", imagesCompressed: encoded.size, imagesKept: images.length - encoded.size, bytesAfter: output.length, openCl: usedOpenCl };
}
