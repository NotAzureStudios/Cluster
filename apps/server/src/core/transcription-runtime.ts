/**
 * Speech to text with whisper.cpp (MIT). The Windows Server ships the CPU build
 * under bin/runtime/whisper/cpu. The NVIDIA build and the speech model are
 * downloaded once into the data folder the first time they're needed: together
 * they're over a gigabyte that most installs and every update would carry for
 * nothing.
 *
 * Default model: large-v3-turbo, quantized to 5 bits (ggml-large-v3-turbo-q5_0,
 * about 550 MB on disk and roughly 1 to 1.5 GB of GPU memory while running).
 * On a 6 GB card such as a GTX 1660 Ti that leaves room for NVENC and frame
 * work at the same time. Turbo is close to large-v3 in accuracy, several times
 * faster, and much better than medium. Every setting below can be changed with
 * an environment variable on the Server.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { captureMediaCommand } from "./media-probe-runtime.js";

export const DEFAULT_WHISPER_MODEL = "large-v3-turbo-q5_0";
export const DEFAULT_WHISPER_MODEL_SOURCE = "https://huggingface.co/ggerganov/whisper.cpp";

/** Approximate model file sizes in MB, for messages and the download sanity check. */
const KNOWN_MODEL_MB: Record<string, number> = {
  "tiny": 75, "tiny.en": 75, "base": 142, "base.en": 142, "small": 466, "small.en": 466,
  "medium": 1500, "medium.en": 1500, "large-v3-turbo": 1620, "large-v3-turbo-q5_0": 547, "large-v3-turbo-q8_0": 834,
  "large-v3": 3100, "large-v3-q5_0": 1080,
};

export type TranscriptionMode = "on" | "gpu" | "off";

export type TranscriptionSettings = {
  /** on: GPU when a lease is free, CPU otherwise. gpu: only on the GPU. off: never. */
  mode: TranscriptionMode;
  modelName: string;
  /** A model file the administrator placed by hand; nothing is downloaded then. */
  modelPath: string | null;
  modelSource: string;
  modelSha256: string | null;
  download: boolean;
  language: string;
  maxSeconds: number;
  threads: number;
};

function env(name: string) {
  return String(process.env[name] || "").trim();
}

export function transcriptionSettings(): TranscriptionSettings {
  const rawMode = env("CLUSTER_TRANSCRIPTION").toLowerCase();
  const mode: TranscriptionMode = rawMode === "off" || rawMode === "gpu" ? rawMode : "on";
  const rawModel = env("CLUSTER_WHISPER_MODEL") || DEFAULT_WHISPER_MODEL;
  const modelName = /^[a-z0-9][a-z0-9._-]{0,63}$/i.test(rawModel) && !rawModel.includes("..") ? rawModel : DEFAULT_WHISPER_MODEL;
  const rawSource = env("CLUSTER_WHISPER_MODEL_URL") || DEFAULT_WHISPER_MODEL_SOURCE;
  const modelSource = /^https:\/\/[^\s/]+(\/[^\s?#]*)?$/i.test(rawSource) ? rawSource.replace(/\/+$/, "") : DEFAULT_WHISPER_MODEL_SOURCE;
  const sha = env("CLUSTER_WHISPER_MODEL_SHA256").toLowerCase();
  const language = env("CLUSTER_WHISPER_LANGUAGE").toLowerCase() || "auto";
  const maxMinutes = Number(env("CLUSTER_TRANSCRIPTION_MAX_MINUTES") || 240);
  const threads = Number(env("CLUSTER_WHISPER_THREADS") || Math.min(8, Math.max(1, os.cpus().length - 1)));
  return {
    mode,
    modelName,
    modelPath: env("CLUSTER_WHISPER_MODEL_PATH") || null,
    modelSource,
    modelSha256: /^[0-9a-f]{64}$/.test(sha) ? sha : null,
    download: env("CLUSTER_WHISPER_MODEL_DOWNLOAD").toLowerCase() !== "off",
    language: /^(auto|[a-z]{2,3})$/.test(language) ? language : "auto",
    maxSeconds: Number.isFinite(maxMinutes) && maxMinutes > 0 ? Math.min(24 * 60, maxMinutes) * 60 : 240 * 60,
    threads: Number.isFinite(threads) ? Math.max(1, Math.min(32, Math.floor(threads))) : 4,
  };
}

function workspaceRoot(cwd = process.cwd()) {
  if (path.basename(cwd) === "server" && path.basename(path.dirname(cwd)) === "apps") return path.resolve(cwd, "../..");
  return cwd;
}

export type WhisperBinaries = { gpu: string | null; cpu: string | null; version: string | null };

async function isFile(candidate: string) {
  try { return (await fs.stat(candidate)).isFile(); } catch { return false; }
}

async function firstExisting(candidates: string[]) {
  for (const candidate of candidates) if (path.isAbsolute(candidate) && await isFile(candidate)) return candidate;
  return null;
}

async function runs(command: string) {
  // whisper-cli has no --version; --help exits 0 on every release since 1.7.
  return captureMediaCommand(command, ["--help"], 10_000).then(() => true, () => false);
}

let binaryCache: { key: string; expiresAt: number; value: Promise<WhisperBinaries> } | null = null;

/**
 * GPU build: CLUSTER_WHISPER_PATH, then the downloaded one in the data folder,
 * then a development copy under runtime/whisper/cuda. CPU build: CLUSTER_WHISPER_CPU_PATH,
 * bin/runtime/whisper/cpu, runtime/whisper/cpu, then whisper-cli on PATH.
 */
export async function resolveWhisperBinaries(runtimeRoot: string, cwd = process.cwd()): Promise<WhisperBinaries> {
  const key = `${path.resolve(cwd)}\n${runtimeRoot}\n${env("CLUSTER_WHISPER_PATH")}\n${env("CLUSTER_WHISPER_CPU_PATH")}`;
  if (binaryCache && binaryCache.key === key && binaryCache.expiresAt > Date.now()) return binaryCache.value;
  const file = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const root = workspaceRoot(cwd);
  const value = (async () => {
    const gpuCandidate = await firstExisting([env("CLUSTER_WHISPER_PATH"), path.join(gpuBuildDirectory(runtimeRoot), file), path.join(root, "runtime", "whisper", "cuda", file)].filter(Boolean));
    let cpuCandidate = await firstExisting([env("CLUSTER_WHISPER_CPU_PATH"), path.join(root, "bin", "runtime", "whisper", "cpu", file), path.join(root, "runtime", "whisper", "cpu", file)].filter(Boolean));
    const gpu = gpuCandidate && await runs(gpuCandidate) ? gpuCandidate : null;
    if (!cpuCandidate && await runs(file)) cpuCandidate = file;
    const cpu = cpuCandidate && (cpuCandidate === file || await runs(cpuCandidate)) ? cpuCandidate : null;
    const stamp = async (candidate: string | null) => {
      if (!candidate || !path.isAbsolute(candidate)) return candidate ? "path" : "none";
      const info = await fs.stat(candidate).catch(() => null);
      return info ? `${info.size}-${Math.floor(info.mtimeMs)}` : "none";
    };
    const version = gpu || cpu ? `whisper.cpp gpu:${await stamp(gpu)} cpu:${await stamp(cpu)}` : null;
    return { gpu, cpu, version };
  })();
  binaryCache = { key, expiresAt: Date.now() + 10 * 60_000, value };
  return value;
}

export function modelDirectory(runtimeRoot: string) {
  return path.join(runtimeRoot, "speech-models");
}

async function sha256File(filePath: string) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(filePath), hash);
  return hash.digest("hex");
}

/** GGML model files start with "lmgg" (0x67676d6c little-endian). */
async function looksLikeGgml(filePath: string) {
  const handle = await fs.open(filePath, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4), 0, 4, 0);
    return bytesRead === 4 && buffer.readUInt32LE(0) === 0x67676d6c;
  } finally { await handle.close(); }
}

/**
 * The publisher's own checksum for a model: Hugging Face keeps large files in
 * Git LFS, and the pointer file holds their SHA-256 and size.
 */
export function parseLfsPointer(text: string): { sha256: string; size: number } | null {
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text);
  const size = /^size (\d+)$/m.exec(text);
  return oid && size ? { sha256: oid[1], size: Number(size[1]) } : null;
}

const downloads = new Map<string, Promise<unknown>>();

/** One download of a thing at a time, however many jobs ask for it. */
async function once<T>(key: string, work: () => Promise<T>): Promise<T> {
  const running = downloads.get(key) as Promise<T> | undefined;
  if (running) return running;
  const job = work();
  downloads.set(key, job);
  try { return await job; } finally { downloads.delete(key); }
}

export type ModelProgress = (message: string, fraction: number | null) => Promise<void> | void;

/** Downloads to `partial` and checks its size and SHA-256. The caller moves it into place or removes it. */
async function downloadVerified(input: { url: string; partial: string; sha256: string; size: number; approximateSize?: number; what: string; code: string; onProgress?: ModelProgress; signal?: AbortSignal }) {
  const fail = (reason: string) => new Error(`${input.code}: ${reason}`);
  const response = await fetch(input.url, { signal: input.signal, redirect: "follow" });
  if (!response.ok || !response.body) throw fail(`HTTP ${response.status} for the ${input.what}.`);
  const total = Number(response.headers.get("content-length")) || input.size || input.approximateSize || 0;
  let received = 0, lastReport = 0;
  const source = Readable.fromWeb(response.body as any);
  source.on("data", (chunk: Buffer) => {
    received += chunk.length;
    if (input.size && received > input.size) source.destroy(fail("the download was larger than the published size."));
    const now = Date.now();
    if (input.onProgress && now - lastReport > 2_000) { lastReport = now; void input.onProgress(`Downloading ${input.what} ${Math.round(received / 1048576)} MB`, total ? Math.min(1, received / total) : null); }
  });
  await pipeline(source, createWriteStream(input.partial, { mode: 0o640 }));
  const info = await fs.stat(input.partial);
  if (input.size && info.size !== input.size) throw fail("the download was cut short.");
  if (await sha256File(input.partial) !== input.sha256) throw fail(`the ${input.what}'s checksum didn't match, so it was deleted.`);
}

/** The whisper.cpp release's NVIDIA build. A new version needs its own size and SHA-256 from the release page. */
export const WHISPER_GPU_BUILD = {
  version: "v1.7.6",
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/v1.7.6/whisper-cublas-12.4.0-bin-x64.zip",
  sha256: "3fc4d3ebd9a678313de50c04d9e59c43117ae190f0cb7bff602d4aeefc4efe3d",
  size: 443_253_884,
};

function gpuBuildDirectory(runtimeRoot: string) {
  return path.join(runtimeRoot, "speech-tools", `cuda-${WHISPER_GPU_BUILD.version}`);
}

/**
 * The NVIDIA build, downloaded on the first captions job that holds a GPU.
 * Returns false where there's nothing to download: another platform, a build
 * the administrator chose, or downloads turned off.
 */
export async function ensureWhisperGpuBuild(runtimeRoot: string, settings = transcriptionSettings(), onProgress?: ModelProgress, signal?: AbortSignal, build = WHISPER_GPU_BUILD): Promise<boolean> {
  if (process.platform !== "win32" || env("CLUSTER_WHISPER_PATH") || !settings.download) return false;
  const target = gpuBuildDirectory(runtimeRoot);
  return once(target, async () => {
    if (await isFile(path.join(target, "whisper-cli.exe"))) return true;
    await fs.mkdir(path.dirname(target), { recursive: true });
    const work = await fs.mkdtemp(`${target}.part-`);
    try {
      const archive = path.join(work, "build.zip"), unpacked = path.join(work, "unpacked");
      await downloadVerified({ ...build, partial: archive, what: "NVIDIA speech support", code: "TRANSCRIPTION_GPU_DOWNLOAD_FAILED", onProgress, signal });
      await fs.mkdir(unpacked);
      await unpackGpuBuild(archive, unpacked, signal);
      // An older version, or what a restart left half done.
      for (const name of await fs.readdir(path.dirname(target))) {
        if (name.startsWith("cuda-") && name !== path.basename(work)) await fs.rm(path.join(path.dirname(target), name), { recursive: true, force: true });
      }
      await fs.rename(unpacked, target);
      binaryCache = null;
      return true;
    } finally {
      await fs.rm(work, { recursive: true, force: true }).catch(() => undefined);
    }
  });
}

/** Windows 10 and later include a tar that reads zip files. */
async function unpackGpuBuild(archive: string, directory: string, signal?: AbortSignal) {
  const tar = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe");
  await promisify(execFile)(tar, ["-xf", archive, "-C", directory, "--strip-components=1", "Release/whisper-cli.exe", "Release/*.dll"], { windowsHide: true, timeout: 10 * 60_000, signal });
}

/**
 * The model file, downloading it on first use. The download goes to a
 * temporary file and is only moved into place after its size, SHA-256 and
 * file header check out, so a cut connection never leaves a broken model.
 */
export async function ensureWhisperModel(runtimeRoot: string, settings = transcriptionSettings(), onProgress?: ModelProgress, signal?: AbortSignal): Promise<string> {
  if (settings.modelPath) {
    if (!await isFile(settings.modelPath)) throw new Error(`TRANSCRIPTION_MODEL_MISSING: CLUSTER_WHISPER_MODEL_PATH points to ${settings.modelPath}, which doesn't exist.`);
    return settings.modelPath;
  }
  const directory = modelDirectory(runtimeRoot);
  const target = path.join(directory, `ggml-${settings.modelName}.bin`);
  if (await isFile(target)) return target;
  if (!settings.download) throw new Error(`TRANSCRIPTION_MODEL_MISSING: the speech model isn't downloaded yet and downloads are off. Put ggml-${settings.modelName}.bin in ${directory}.`);
  return once(target, async () => {
    await fs.mkdir(directory, { recursive: true });
    let expected = settings.modelSha256 ? { sha256: settings.modelSha256, size: 0 } : null;
    if (!expected) {
      const pointer = await fetch(`${settings.modelSource}/raw/main/ggml-${settings.modelName}.bin`, { signal, redirect: "follow" });
      if (!pointer.ok) throw new Error(`TRANSCRIPTION_MODEL_DOWNLOAD_FAILED: couldn't read the checksum for ${settings.modelName} (HTTP ${pointer.status}).`);
      expected = parseLfsPointer((await pointer.text()).slice(0, 4096));
      if (!expected) throw new Error("TRANSCRIPTION_MODEL_DOWNLOAD_FAILED: the model source gave no checksum, so the download was not trusted.");
    }
    const partial = `${target}.${process.pid}.${Date.now()}.part`;
    try {
      await downloadVerified({ url: `${settings.modelSource}/resolve/main/ggml-${settings.modelName}.bin`, partial, ...expected, approximateSize: (KNOWN_MODEL_MB[settings.modelName] || 0) * 1024 * 1024, what: "speech model", code: "TRANSCRIPTION_MODEL_DOWNLOAD_FAILED", onProgress, signal });
      if (!await looksLikeGgml(partial)) throw new Error("TRANSCRIPTION_MODEL_DOWNLOAD_FAILED: the file isn't a whisper.cpp model.");
      await fs.rename(partial, target);
      return target;
    } finally {
      await fs.rm(partial, { force: true }).catch(() => undefined);
    }
  });
}

/** 16 kHz mono 16-bit WAV: the only input whisper-cli reads on every build. */
export function speechAudioArgs(sourcePath: string, outputPath: string, audioStreamIndex?: number | null) {
  return ["-hide_banner", "-nostdin", "-y", "-i", sourcePath, "-map", Number.isInteger(audioStreamIndex) ? `0:${audioStreamIndex}` : "0:a:0",
    "-vn", "-sn", "-dn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-map_metadata", "-1", outputPath];
}

/** whisper-cli writes `<outputBase>.json`. GPU is the default; -ng turns it off. */
export function whisperArgs(input: { modelPath: string; audioPath: string; outputBase: string; language: string; threads: number; gpu: boolean }) {
  return ["-m", input.modelPath, "-f", input.audioPath, "-l", input.language, "-t", String(input.threads),
    "-oj", "-of", input.outputBase, "-np", ...(input.gpu ? [] : ["-ng"])];
}
