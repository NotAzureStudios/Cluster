import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { MediaToolStatus } from "./media-processing.js";
import { captureMediaCommand } from "./media-probe-runtime.js";
import { vulkanDeviceIsGpu } from "./media-gpu-pipeline.js";

/**
 * One check per GPU feature that later media work relies on. Each runs a
 * tiny real job, because an FFmpeg build lists hardware encoders whether or
 * not the hardware (or its driver) is there.
 */
export type FfmpegSelfTestStatus = "works" | "failed" | "not_in_build";
export type FfmpegSelfTestCheck = {
  id: string;
  label: string;
  kind: "encode" | "decode" | "filter";
  status: FfmpegSelfTestStatus;
  /** First line of FFmpeg's error when a check failed. */
  detail?: string;
};
export type FfmpegSelfTest = {
  schema: 1;
  ffmpegPath: string;
  ffmpegVersion: string;
  /** The build that ships with the installer, rather than one found elsewhere. */
  bundled: boolean;
  testedAt: string;
  durationMs: number;
  checks: FfmpegSelfTestCheck[];
  /** Labels of the checks that passed, for a one-line summary. */
  working: string[];
};

const RESULT_FILE = "ffmpeg-self-test.json";
const CHECK_TIMEOUT_MS = 20_000;

type EncoderCheck = { id: string; label: string; encoder: string };
const ENCODER_CHECKS: EncoderCheck[] = [
  { id: "nvenc.h264", label: "NVENC H.264", encoder: "h264_nvenc" },
  { id: "nvenc.hevc", label: "NVENC HEVC", encoder: "hevc_nvenc" },
  { id: "nvenc.av1", label: "NVENC AV1", encoder: "av1_nvenc" },
  { id: "qsv.h264", label: "Quick Sync H.264", encoder: "h264_qsv" },
  { id: "qsv.hevc", label: "Quick Sync HEVC", encoder: "hevc_qsv" },
  { id: "qsv.av1", label: "Quick Sync AV1", encoder: "av1_qsv" },
  { id: "amf.h264", label: "AMD AMF H.264", encoder: "h264_amf" },
  { id: "amf.hevc", label: "AMD AMF HEVC", encoder: "hevc_amf" },
  { id: "cpu.h264", label: "CPU H.264 (x264)", encoder: "libx264" },
  { id: "cpu.hevc", label: "CPU HEVC (x265)", encoder: "libx265" },
];

const TINY_INPUT = ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=256x256:d=0.2:r=10"];

function firstLine(error: unknown) {
  const text = String((error as any)?.message || error || "")
    .replace(/\[[^\]]*@ 0x[0-9a-f]+\]\s*/gi, "")
    .replace(/\s+/g, " ").trim();
  return text.slice(0, 160) || "FFmpeg exited with an error.";
}

async function attempt(ffmpegPath: string, args: string[]): Promise<{ ok: true } | { ok: false; detail: string }> {
  try {
    await captureMediaCommand(ffmpegPath, args, CHECK_TIMEOUT_MS);
    return { ok: true };
  } catch (error) {
    return { ok: false, detail: firstLine(error) };
  }
}

export function isBundledFfmpeg(ffmpegPath: string) {
  return /[\\/]bin[\\/]runtime[\\/]ffmpeg[\\/]bin[\\/]ffmpeg(?:\.exe)?$/i.test(ffmpegPath);
}

/** Runs every check once. Checks run one at a time so they never crowd real GPU work. */
export async function runFfmpegSelfTest(tools: Pick<MediaToolStatus, "ffmpegPath" | "ffmpegVersion">): Promise<FfmpegSelfTest | null> {
  if (!tools.ffmpegVersion) return null;
  const ffmpeg = tools.ffmpegPath;
  const started = Date.now();
  const [encoders, filters, hwaccels] = await Promise.all([
    captureMediaCommand(ffmpeg, ["-hide_banner", "-encoders"], 15_000).catch(() => ""),
    captureMediaCommand(ffmpeg, ["-hide_banner", "-filters"], 15_000).catch(() => ""),
    captureMediaCommand(ffmpeg, ["-hide_banner", "-hwaccels"], 15_000).catch(() => ""),
  ]);
  const has = (list: string, name: string) => new RegExp(`(^|\\s)${name}(\\s|$)`, "m").test(list);
  const checks: FfmpegSelfTestCheck[] = [];
  const record = (check: Omit<FfmpegSelfTestCheck, "status" | "detail">, result: { ok: true } | { ok: false; detail: string } | null) => {
    checks.push(result === null ? { ...check, status: "not_in_build" }
      : result.ok ? { ...check, status: "works" } : { ...check, status: "failed", detail: result.detail });
  };

  for (const check of ENCODER_CHECKS) {
    const built = has(encoders, check.encoder);
    record({ id: check.id, label: check.label, kind: "encode" }, built
      ? await attempt(ffmpeg, [...TINY_INPUT, "-frames:v", "2", "-c:v", check.encoder, "-f", "null", "-"])
      : null);
  }

  // Hardware decoders need a real file to decode. Make one with whichever H.264 encoder works.
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-ffmpeg-test-"));
  try {
    const sample = path.join(workDir, `${randomUUID()}.mp4`);
    const sampleEncoder = ["libx264", "h264_nvenc", "h264_qsv", "h264_amf"]
      .find((encoder) => checks.some((check) => check.status === "works" && ENCODER_CHECKS.find((item) => item.id === check.id)?.encoder === encoder));
    const sampleMade = sampleEncoder
      ? (await attempt(ffmpeg, [...TINY_INPUT, "-c:v", sampleEncoder, "-pix_fmt", "yuv420p", "-y", sample])).ok
      : false;
    // hwdownload fails if FFmpeg quietly fell back to software decoding, so a pass means the GPU decoded.
    record({ id: "nvdec.h264", label: "NVIDIA decode (CUDA)", kind: "decode" }, !has(hwaccels, "cuda") ? null
      : sampleMade ? await attempt(ffmpeg, ["-hide_banner", "-v", "error", "-hwaccel", "cuda", "-hwaccel_output_format", "cuda", "-i", sample, "-vf", "hwdownload,format=nv12", "-f", "null", "-"])
      : { ok: false, detail: "No H.264 sample could be made to decode." });
    record({ id: "qsv.decode", label: "Quick Sync decode", kind: "decode" }, !has(hwaccels, "qsv") ? null
      : sampleMade ? await attempt(ffmpeg, ["-hide_banner", "-v", "error", "-hwaccel", "qsv", "-hwaccel_output_format", "qsv", "-i", sample, "-vf", "hwdownload,format=nv12", "-f", "null", "-"])
      : { ok: false, detail: "No H.264 sample could be made to decode." });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }

  record({ id: "cuda.scale", label: "GPU resize (scale_cuda)", kind: "filter" }, !has(filters, "scale_cuda") ? null
    : await attempt(ffmpeg, ["-hide_banner", "-v", "error", "-init_hw_device", "cuda=gpu", "-filter_hw_device", "gpu", "-f", "lavfi", "-i", "testsrc2=s=256x256:d=0.1", "-vf", "format=nv12,hwupload,scale_cuda=128:128,hwdownload,format=nv12", "-f", "null", "-"]));
  if (!has(filters, "libplacebo")) record({ id: "vulkan.libplacebo", label: "GPU HDR tonemap (libplacebo)", kind: "filter" }, null);
  else {
    const probe = await captureMediaCommand(ffmpeg, ["-hide_banner", "-v", "verbose", "-init_hw_device", "vulkan", "-f", "lavfi", "-i", "nullsrc=s=16x16:d=0.04", "-vf", "libplacebo=format=yuv420p", "-f", "null", "-"], CHECK_TIMEOUT_MS)
      .then((output) => ({ output, error: "" }), () => ({ output: "", error: "Vulkan found no usable GPU." }));
    record({ id: "vulkan.libplacebo", label: "GPU HDR tonemap (libplacebo)", kind: "filter" }, vulkanDeviceIsGpu(probe.output) ? { ok: true }
      : { ok: false, detail: probe.error || "Vulkan found no GPU, only a software device." });
  }
  record({ id: "cpu.zscale", label: "HDR to SDR on CPU (zscale)", kind: "filter" }, !has(filters, "zscale") ? null
    : await attempt(ffmpeg, ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=256x256:d=0.1", "-vf", "zscale=w=128:h=128", "-f", "null", "-"]));

  return {
    schema: 1,
    ffmpegPath: ffmpeg,
    ffmpegVersion: String(tools.ffmpegVersion),
    bundled: isBundledFfmpeg(ffmpeg),
    testedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    checks,
    working: checks.filter((check) => check.status === "works").map((check) => check.label),
  };
}

function resultFile(runtimeRoot: string) {
  return path.join(runtimeRoot, RESULT_FILE);
}

/** The last result for this exact FFmpeg, or null when it hasn't been tested yet. */
export async function readFfmpegSelfTest(runtimeRoot: string, tools: Pick<MediaToolStatus, "ffmpegPath" | "ffmpegVersion"> | null): Promise<FfmpegSelfTest | null> {
  if (!tools?.ffmpegVersion) return null;
  try {
    const saved = JSON.parse(await fs.readFile(resultFile(runtimeRoot), "utf8")) as FfmpegSelfTest;
    if (saved?.schema !== 1 || saved.ffmpegPath !== tools.ffmpegPath || saved.ffmpegVersion !== tools.ffmpegVersion || !Array.isArray(saved.checks)) return null;
    return saved;
  } catch {
    return null;
  }
}

const inflight = new Map<string, Promise<FfmpegSelfTest | null>>();

/**
 * Tests this FFmpeg and saves the result. With force false it only runs when
 * this FFmpeg build hasn't been tested yet: on first start and after an
 * update brings a new FFmpeg.
 */
export function ensureFfmpegSelfTest(runtimeRoot: string, tools: Pick<MediaToolStatus, "ffmpegPath" | "ffmpegVersion">, options: { force?: boolean } = {}) {
  const key = path.resolve(runtimeRoot);
  const running = inflight.get(key);
  if (running) return running;
  const task = (async () => {
    if (!options.force) {
      const saved = await readFfmpegSelfTest(runtimeRoot, tools);
      if (saved) return saved;
    }
    const result = await runFfmpegSelfTest(tools);
    if (!result) return null;
    await fs.mkdir(runtimeRoot, { recursive: true });
    const target = resultFile(runtimeRoot);
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(result, null, 2)}\n`, "utf8");
    await fs.rename(temporary, target);
    return result;
  })().finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

/** One line for the admin panel: what works, or why nothing does. */
export function ffmpegSelfTestSummary(test: FfmpegSelfTest | null) {
  if (!test) return null;
  const gpu = test.checks.filter((check) => check.status === "works" && !check.id.startsWith("cpu."));
  if (!gpu.length) {
    const failed = test.checks.find((check) => check.status === "failed" && !check.id.startsWith("cpu."));
    return failed ? `No GPU feature passed. ${failed.label}: ${failed.detail}` : "This FFmpeg has no GPU features.";
  }
  return `Passed: ${gpu.map((check) => check.label).join(", ")}`;
}
