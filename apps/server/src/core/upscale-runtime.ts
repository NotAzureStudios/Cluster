import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { DEFAULT_RESOURCE_BUDGETS } from "@cluster/shared";
import { runManagedSubprocess } from "./managed-subprocess.js";

/**
 * Image upscaling for Library pictures (thumbnails, concept art).
 *
 * The GPU path runs Real-ESRGAN through realesrgan-ncnn-vulkan (MIT; models
 * BSD-3-Clause), which works on any Vulkan GPU: NVIDIA, AMD or Intel. The tool
 * has no CPU mode, so without a hardware Vulkan device the fallback is a plain
 * Lanczos resize with sharp. Callers record which engine ran so nobody takes a
 * resize for an AI upscale.
 */

export const UPSCALE_SCALES = [2, 4] as const;
export type UpscaleScale = typeof UPSCALE_SCALES[number];
export const UPSCALE_STYLES = ["photo", "art"] as const;
export type UpscaleStyle = typeof UPSCALE_STYLES[number];
export type UpscaleEngine = "realesrgan" | "resize";

/** Real-ESRGAN's two general models are both 4x; 2x is a 4x pass scaled down, which looks better than a 2x model. */
const MODEL_FOR_STYLE: Record<UpscaleStyle, string> = {
  photo: "realesrgan-x4plus",
  art: "realesrgan-x4plus-anime",
};
const MODEL_SCALE = 4;

/** Inputs larger than this are refused: 4096 x 4096 in, 16384 x 16384 out at most. */
export const MAX_UPSCALE_SOURCE_PIXELS = 4096 * 4096;
/** Output is capped below the image budget the rest of Cluster decodes. */
export const MAX_UPSCALE_OUTPUT_PIXELS = Math.min(DEFAULT_RESOURCE_BUDGETS.maxImagePixels, 100_000_000);
/** Formats written back as themselves; anything else becomes PNG. */
const KEEP_FORMATS = new Map<string, { extension: string; mimeType: string }>([
  ["jpeg", { extension: "jpg", mimeType: "image/jpeg" }],
  ["png", { extension: "png", mimeType: "image/png" }],
  ["webp", { extension: "webp", mimeType: "image/webp" }],
]);

const SOFTWARE_VULKAN = /llvmpipe|lavapipe|swiftshader|software rasterizer|microsoft basic render/i;
const PROBE_TTL_MS = 10 * 60_000;
const BINARY_NAME = process.platform === "win32" ? "realesrgan-ncnn-vulkan.exe" : "realesrgan-ncnn-vulkan";

export type UpscaleDevice = { index: number; name: string; software: boolean };
export type UpscalerStatus = {
  /** True when Real-ESRGAN can run on a hardware GPU here. */
  gpu: boolean;
  binaryPath: string | null;
  modelsPath: string | null;
  device: UpscaleDevice | null;
  devices: UpscaleDevice[];
  /** Plain words for people: why the GPU path is or isn't used. */
  reason: string;
};

/** Every GPU slot is taken; the caller can wait and try again. */
export class UpscaleGpuBusyError extends Error {
  constructor() { super("Every GPU slot is in use."); this.name = "UpscaleGpuBusyError"; }
}

export class UpscaleInputError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(message); this.name = "UpscaleInputError"; this.code = code; }
}

function workspaceRoot(cwd = process.cwd()) {
  if (path.basename(cwd) === "server" && path.basename(path.dirname(cwd)) === "apps") return path.resolve(cwd, "../..");
  return cwd;
}

async function isFile(candidate: string) {
  try { return (await fs.stat(candidate)).isFile(); } catch { return false; }
}

async function isDirectory(candidate: string) {
  try { return (await fs.stat(candidate)).isDirectory(); } catch { return false; }
}

/** CLUSTER_REALESRGAN_PATH, then the bundled copy (bin/runtime/realesrgan), then a dev copy in runtime/realesrgan. */
export function upscalerBinaryCandidates(cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env) {
  const root = workspaceRoot(cwd);
  const explicit = String(env.CLUSTER_REALESRGAN_PATH || "").trim();
  return [
    ...(explicit ? [path.resolve(explicit)] : []),
    path.join(root, "bin", "runtime", "realesrgan", BINARY_NAME),
    path.join(root, "runtime", "realesrgan", BINARY_NAME),
  ];
}

/** Parse the "[0 NVIDIA GeForce GTX 1660 Ti]  queueC=..." lines ncnn prints for each Vulkan device. */
export function parseVulkanDevices(output: string): UpscaleDevice[] {
  const devices = new Map<number, UpscaleDevice>();
  for (const match of String(output || "").matchAll(/^\[(\d{1,2}) ([^\]\r\n]{1,200})\]\s+queueC=/gm)) {
    const index = Number(match[1]);
    const name = match[2].trim();
    if (!devices.has(index)) devices.set(index, { index, name, software: SOFTWARE_VULKAN.test(name) });
  }
  return [...devices.values()].sort((a, b) => a.index - b.index);
}

/** Prefer the first hardware device; a CPU-emulated Vulkan device is far slower than a resize. */
export function chooseUpscaleDevice(devices: UpscaleDevice[]) {
  return devices.find((device) => !device.software) || null;
}

async function withTempDirectory<T>(prefix: string, run: (directory: string) => Promise<T>, parent = os.tmpdir()) {
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, prefix));
  try { return await run(directory); } finally { await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined); }
}

async function inspectUpscalerUncached(cwd: string): Promise<UpscalerStatus> {
  let binaryPath: string | null = null;
  for (const candidate of upscalerBinaryCandidates(cwd)) if (await isFile(candidate)) { binaryPath = candidate; break; }
  if (!binaryPath) return { gpu: false, binaryPath: null, modelsPath: null, device: null, devices: [], reason: "The Real-ESRGAN upscaler isn't installed on this server." };
  const modelsPath = path.resolve(String(process.env.CLUSTER_REALESRGAN_MODELS || "").trim() || path.join(path.dirname(binaryPath), "models"));
  for (const model of Object.values(MODEL_FOR_STYLE)) {
    if (!(await isFile(path.join(modelsPath, `${model}.param`))) || !(await isFile(path.join(modelsPath, `${model}.bin`)))) {
      return { gpu: false, binaryPath, modelsPath, device: null, devices: [], reason: `The Real-ESRGAN model ${model} is missing.` };
    }
  }
  // One tiny real upscale proves the binary, its libraries, the Vulkan
  // loader, the driver and the models all work, and lists the devices.
  return withTempDirectory("cluster-upscale-probe-", async (directory) => {
    const input = path.join(directory, "probe.png");
    const output = path.join(directory, "probe-out.png");
    await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 96, g: 128, b: 160 } } }).png().toFile(input);
    let stderr = "";
    try {
      const result = await runManagedSubprocess({ command: binaryPath!, args: ["-i", input, "-o", output, "-n", MODEL_FOR_STYLE.art, "-m", modelsPath, "-s", String(MODEL_SCALE), "-f", "png"], timeoutMs: 60_000, maxOutputBytes: 256_000 });
      stderr = `${result.stdout}\n${result.stderr}`;
    } catch (error) {
      stderr = error instanceof Error ? error.message : String(error);
    }
    const devices = parseVulkanDevices(stderr);
    const device = chooseUpscaleDevice(devices);
    const produced = await sharp(output).metadata().then((meta) => meta.width === 16 * MODEL_SCALE && meta.height === 16 * MODEL_SCALE, () => false);
    if (!produced) {
      return { gpu: false, binaryPath, modelsPath, device: null, devices, reason: devices.length ? "Real-ESRGAN couldn't run on this server's GPU." : "No Vulkan GPU was found on this server." };
    }
    if (!device) return { gpu: false, binaryPath, modelsPath, device: null, devices, reason: "Only a software (CPU) Vulkan device was found, so pictures are resized instead." };
    return { gpu: true, binaryPath, modelsPath, device, devices, reason: `Real-ESRGAN runs on ${device.name}.` };
  });
}

const probes = new Map<string, { expiresAt: number; value: Promise<UpscalerStatus> }>();

export async function inspectUpscaler(cwd = process.cwd()): Promise<UpscalerStatus> {
  const key = path.resolve(cwd);
  const cached = probes.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const value = inspectUpscalerUncached(key).catch((error) => ({
    gpu: false, binaryPath: null, modelsPath: null, device: null, devices: [],
    reason: `The upscaler check failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300)}`,
  } satisfies UpscalerStatus));
  probes.set(key, { expiresAt: Date.now() + PROBE_TTL_MS, value });
  return value;
}

/** Forget the cached check, for example after a GPU run failed. */
export function forgetUpscalerProbe(cwd = process.cwd()) { probes.delete(path.resolve(cwd)); }

/** "Concept art.png" at 4x becomes "Concept art (4x).png". */
export function upscaledFileName(originalName: string, scale: UpscaleScale, extension: string) {
  const base = path.basename(String(originalName || "Picture").replace(/\\/g, "/"));
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base).trim() || "Picture";
  return `${stem} (${scale}x).${extension}`;
}

export function upscaleOutputFormat(sourceFormat: string | undefined) {
  return KEEP_FORMATS.get(String(sourceFormat || "").toLowerCase()) || KEEP_FORMATS.get("png")!;
}

/** Throws a plain-words UpscaleInputError when the picture is too large for the chosen scale. */
export function assertUpscaleFits(width: number, height: number, scale: UpscaleScale) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new UpscaleInputError("UPSCALE_IMAGE_UNREADABLE", "This picture's size couldn't be read.");
  if (width * height > MAX_UPSCALE_SOURCE_PIXELS) throw new UpscaleInputError("UPSCALE_SOURCE_TOO_LARGE", `This picture is ${width} x ${height}. Upscaling works on pictures up to 4096 x 4096.`);
  if (width * scale * height * scale > MAX_UPSCALE_OUTPUT_PIXELS) {
    throw new UpscaleInputError("UPSCALE_OUTPUT_TOO_LARGE", scale === 4
      ? `At 4x this picture would be ${width * 4} x ${height * 4}, which is too large. Try 2x.`
      : `At 2x this picture would be ${width * 2} x ${height * 2}, which is too large.`);
  }
}

async function encodeOutput(image: ReturnType<typeof sharp>, format: { extension: string }, outputPath: string) {
  if (format.extension === "jpg") return image.jpeg({ quality: 92, mozjpeg: true }).toFile(outputPath);
  if (format.extension === "webp") return image.webp({ quality: 92 }).toFile(outputPath);
  return image.png({ compressionLevel: 9 }).toFile(outputPath);
}

async function runRealEsrgan(status: UpscalerStatus, input: string, output: string, style: UpscaleStyle, signal?: AbortSignal) {
  const base = ["-i", input, "-o", output, "-n", MODEL_FOR_STYLE[style], "-m", status.modelsPath!, "-s", String(MODEL_SCALE), "-g", String(status.device!.index), "-f", "png"];
  // Automatic tiling usually fits; on a memory error, retry once with small tiles.
  for (const tile of [null, "128"]) {
    await fs.rm(output, { force: true }).catch(() => undefined);
    let detail = "";
    try {
      const result = await runManagedSubprocess({ command: status.binaryPath!, args: tile ? [...base, "-t", tile] : base, signal, timeoutMs: 30 * 60_000, maxOutputBytes: 2 * 1024 * 1024 });
      detail = result.stderr;
    } catch (error) {
      if (signal?.aborted) throw error;
      detail = error instanceof Error ? error.message : String(error);
    }
    // realesrgan-ncnn-vulkan exits 0 even when it fails, so the output decides.
    if (await isFile(output)) return { tile: tile ? Number(tile) : 0 };
    if (tile) throw new Error(`Real-ESRGAN didn't produce an image. ${detail.replace(/\s+/g, " ").trim().slice(-400)}`);
  }
  throw new Error("Real-ESRGAN didn't produce an image.");
}

export type UpscaleResult = {
  engine: UpscaleEngine;
  model: string | null;
  device: string | null;
  scale: UpscaleScale;
  style: UpscaleStyle;
  sourceWidth: number;
  sourceHeight: number;
  width: number;
  height: number;
  extension: string;
  mimeType: string;
  /** Set when the GPU was there but its run failed and the resize ran instead. */
  gpuError?: string;
};

/**
 * Upscale one picture into outputPath (whose extension the caller takes from
 * the result). The source is never changed. Animated pictures use their
 * first frame; EXIF orientation is applied and other metadata is not copied.
 */
export async function upscaleImage(input: {
  sourcePath: string;
  outputPath: string;
  scale: UpscaleScale;
  style: UpscaleStyle;
  status: UpscalerStatus;
  signal?: AbortSignal;
  workDirectory?: string;
  /** Write this format instead of keeping the source's (JPEG, PNG and WebP are kept, others become PNG). */
  outputFormat?: "png" | "jpeg" | "webp";
  onStep?: (progress: number, message: string) => Promise<void>;
  /** Hold a GPU slot around the Real-ESRGAN run; resolves null when none is free (then UpscaleGpuBusyError is thrown). */
  withGpu?: <T>(run: (signal?: AbortSignal) => Promise<T>) => Promise<T | null>;
}): Promise<UpscaleResult> {
  const { scale, style, status } = input;
  const step = input.onStep || (async () => undefined);
  const decodeOptions = { limitInputPixels: MAX_UPSCALE_SOURCE_PIXELS, failOn: "error" as const };
  const meta = await sharp(input.sourcePath, decodeOptions).metadata().catch(() => {
    throw new UpscaleInputError("UPSCALE_IMAGE_UNREADABLE", "This picture couldn't be read, or it's larger than 4096 x 4096.");
  });
  const rotated = (meta.orientation || 1) >= 5;
  const sourceWidth = Number(rotated ? meta.height : meta.width);
  const sourceHeight = Number(rotated ? meta.width : meta.height);
  assertUpscaleFits(sourceWidth, sourceHeight, scale);
  const format = upscaleOutputFormat(input.outputFormat || meta.format);
  const width = sourceWidth * scale;
  const height = sourceHeight * scale;
  const resize = async (gpuError?: string): Promise<UpscaleResult> => {
    await step(40, "Resizing on the CPU");
    await encodeOutput(sharp(input.sourcePath, decodeOptions).rotate().resize(width, height, { kernel: "lanczos3", fit: "fill" }), format, input.outputPath);
    return { engine: "resize", model: null, device: null, scale, style, sourceWidth, sourceHeight, width, height, extension: format.extension, mimeType: format.mimeType, ...(gpuError ? { gpuError } : {}) };
  };
  if (!status.gpu || !status.binaryPath || !status.modelsPath || !status.device) return resize();
  return withTempDirectory("cluster-upscale-", async (directory) => {
    const normalized = path.join(directory, "source.png");
    const upscaled = path.join(directory, "upscaled.png");
    await step(10, "Preparing the picture");
    await sharp(input.sourcePath, decodeOptions).rotate().png().toFile(normalized);
    await step(20, `Upscaling on ${status.device!.name}`);
    let gpuError = "";
    const run = (signal?: AbortSignal) => runRealEsrgan(status, normalized, upscaled, style, signal || input.signal).catch((error) => {
      if (input.signal?.aborted || signal?.aborted) throw error;
      gpuError = error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
      return null;
    });
    const ran = input.withGpu ? await input.withGpu(run) : await run();
    if (ran === null && !gpuError) throw new UpscaleGpuBusyError();
    if (!ran) return resize(gpuError);
    await step(85, "Saving the upscaled copy");
    // Real-ESRGAN always returns 4x; 2x is that result scaled down.
    const result = sharp(upscaled, { limitInputPixels: MAX_UPSCALE_OUTPUT_PIXELS * 4 });
    await encodeOutput(scale === MODEL_SCALE ? result : result.resize(width, height, { kernel: "lanczos3", fit: "fill" }), format, input.outputPath);
    return { engine: "realesrgan", model: MODEL_FOR_STYLE[style], device: status.device!.name, scale, style, sourceWidth, sourceHeight, width, height, extension: format.extension, mimeType: format.mimeType };
  }, input.workDirectory);
}
