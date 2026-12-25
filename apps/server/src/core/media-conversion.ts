import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { DEFAULT_RESOURCE_BUDGETS, type MediaConversionPreset } from "@cluster/shared";
import { ffprobeJson, selectedMediaAcceleration, type MediaToolStatus } from "./media-processing.js";
import {
  conversionAudioArgs,
  conversionVideoArgs,
  hdrTransferOf,
  type ConversionAudioOptions,
  type ConversionVideoOptions,
  type EncodeProfile,
} from "./media-gpu-pipeline.js";
import { runMediaProcess } from "./media-process-runtime.js";
import { createModelGlbDerivative, MODEL_EXPORT_FORMATS, type BlendPreviewCompanion, type ModelExportFormat } from "./blender-preview.js";

/**
 * Executors for the Convert menu. Each preset names an engine; the engine
 * reads the source file and writes exactly one output file. Other features
 * register their own engines here (upscaling, texture conversion).
 */
export type MediaConversionExecutorInput = {
  preset: MediaConversionPreset;
  sourcePath: string;
  sourceName: string;
  sourceExtension: string;
  outputPath: string;
  tools: MediaToolStatus | null;
  signal: AbortSignal;
  startSeconds: number | null;
  endSeconds: number | null;
  /** Texture and other files a 3D model points at, already permission-checked. */
  companions?: BlendPreviewCompanion[];
  updateProgress: (progress: number, message: string) => Promise<void>;
};

export type MediaConversionExecutorResult = {
  /** "nvenc", "qsv", "software", ... when a video encoder ran. */
  acceleration?: string | null;
  mimeType?: string | null;
  notes?: string[];
};

export type MediaConversionExecutor = (input: MediaConversionExecutorInput) => Promise<MediaConversionExecutorResult>;

const executors = new Map<string, MediaConversionExecutor>();

export function registerMediaConversionExecutor(engine: string, executor: MediaConversionExecutor) {
  const key = String(engine || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,63}$/.test(key)) throw new Error(`Conversion engine id "${key}" is not valid.`);
  if (executors.has(key)) throw new Error(`Conversion engine ${key} is already registered.`);
  executors.set(key, executor);
}

export function mediaConversionExecutor(engine: string) {
  return executors.get(engine) || null;
}

/** True when this server can run the preset right now (its tool is present). */
export function mediaConversionAvailable(preset: MediaConversionPreset, tools: MediaToolStatus | null, sourceExtension = "") {
  if (!executors.has(preset.engine)) return false;
  if (preset.engine.startsWith("ffmpeg.")) return Boolean(tools?.ffmpegVersion);
  if (preset.engine === "image" && SHARP_UNREADABLE.has(String(sourceExtension).toLowerCase())) return Boolean(tools?.ffmpegVersion);
  return true;
}

const cancelledError = () => Object.assign(new Error("Conversion was cancelled."), { code: "MEDIA_CONVERSION_CANCELLED" });

function cancellation(signal: AbortSignal) {
  return Object.assign(async () => signal.aborted, { signal });
}

function withProgress(args: string[]) {
  // -progress goes before the output path so FFmpeg reports out_time_us.
  return [...args.slice(0, -1), "-progress", "pipe:1", "-nostats", args[args.length - 1]];
}

async function probe(tools: MediaToolStatus, sourcePath: string) {
  return ffprobeJson(tools, sourcePath).catch(() => null);
}

function durationOf(probed: any, startSeconds: number | null, endSeconds: number | null) {
  const total = Number(probed?.format?.duration || 0);
  const start = startSeconds || 0;
  const end = endSeconds && endSeconds > start ? endSeconds : total;
  return end > start ? end - start : total || null;
}

/** Hardware encoders first (the one this worker selected), then the CPU. */
export function conversionEncodeAttempts(tools: MediaToolStatus | null, codec: string): EncodeProfile[] {
  if ((codec !== "h264" && codec !== "hevc") || !tools) return ["software"];
  const selected = selectedMediaAcceleration(tools);
  return selected === "software" ? ["software"] : [selected, "software"];
}

registerMediaConversionExecutor("ffmpeg.video", async (input) => {
  const tools = input.tools;
  if (!tools?.ffmpegVersion) throw Object.assign(new Error("FFmpeg is not installed on this server."), { code: "MEDIA_CONVERSION_TOOL_MISSING" });
  const probed = await probe(tools, input.sourcePath);
  const video = Array.isArray(probed?.streams) ? probed.streams.find((stream: any) => stream?.codec_type === "video" && !stream?.disposition?.attached_pic) : null;
  if (probed && !video) throw Object.assign(new Error("This file has no video track to convert."), { code: "MEDIA_CONVERSION_NO_VIDEO" });
  const presetOptions = input.preset.options as unknown as ConversionVideoOptions;
  // Subtitles copy cleanly only from containers whose subtitle codecs MKV also holds.
  const options: ConversionVideoOptions = { ...presetOptions, copySubtitles: Boolean(presetOptions.copySubtitles && ["mkv", "webm"].includes(input.sourceExtension)) };
  // HDR game captures and phone clips look washed out in 8-bit copies unless converted to SDR.
  const tonemap = options.codec !== "copy" && options.codec !== "prores" && !(options.codec === "hevc" && options.keepHdr) && tools.hdrTonemap ? hdrTransferOf(video?.color_transfer) : null;
  const duration = options.codec === "frame" ? null : durationOf(probed, input.startSeconds, input.endSeconds);
  let lastError: unknown = null;
  for (const profile of conversionEncodeAttempts(tools, options.codec)) {
    if (input.signal.aborted) throw cancelledError();
    await input.updateProgress(10, profile === "software" ? `Converting on the CPU` : `Converting on the GPU (${profile})`);
    try {
      const args = conversionVideoArgs({ sourcePath: input.sourcePath, outputPath: input.outputPath, profile, options, startSeconds: input.startSeconds, endSeconds: input.endSeconds, tonemap });
      await runMediaProcess({
        command: tools.ffmpegPath, args: withProgress(args), cancellationRequested: cancellation(input.signal), durationSeconds: duration,
        onProgress: (fraction) => input.updateProgress(10 + Math.round(fraction * 80), "Converting"),
      });
      return { acceleration: profile, notes: [...(tonemap ? ["HDR converted to SDR"] : []), ...(profile === "software" && options.codec === "hevc" && conversionEncodeAttempts(tools, "hevc").length > 1 ? ["The GPU couldn't encode HEVC, so the CPU did"] : [])] };
    } catch (error) {
      if (input.signal.aborted) throw cancelledError();
      lastError = error;
      await fs.rm(input.outputPath, { force: true }).catch(() => undefined);
    }
  }
  throw lastError;
});

registerMediaConversionExecutor("ffmpeg.audio", async (input) => {
  const tools = input.tools;
  if (!tools?.ffmpegVersion) throw Object.assign(new Error("FFmpeg is not installed on this server."), { code: "MEDIA_CONVERSION_TOOL_MISSING" });
  const probed = await probe(tools, input.sourcePath);
  if (probed && !(Array.isArray(probed.streams) && probed.streams.some((stream: any) => stream?.codec_type === "audio"))) {
    throw Object.assign(new Error("This file has no audio track to convert."), { code: "MEDIA_CONVERSION_NO_AUDIO" });
  }
  await input.updateProgress(10, "Converting audio");
  const args = conversionAudioArgs({ sourcePath: input.sourcePath, outputPath: input.outputPath, options: input.preset.options as unknown as ConversionAudioOptions, startSeconds: input.startSeconds, endSeconds: input.endSeconds });
  await runMediaProcess({
    command: tools.ffmpegPath, args: withProgress(args), cancellationRequested: cancellation(input.signal), durationSeconds: durationOf(probed, input.startSeconds, input.endSeconds),
    onProgress: (fraction) => input.updateProgress(10 + Math.round(fraction * 80), "Converting audio"),
  });
  return { acceleration: "software" };
});

/** Production formats sharp can't decode; FFmpeg reads these instead. */
const SHARP_UNREADABLE = new Set(["exr", "dpx", "hdr", "bmp", "heic", "heif"]);

type ImageOptions = { format: "png" | "jpeg" | "webp" | "avif" | "tiff"; quality?: number; maxSize?: number; coverWidth?: number; coverHeight?: number; maxBytes?: number };

function boundedInt(value: unknown, minimum: number, maximum: number) {
  const number = Math.round(Number(value));
  return Number.isFinite(number) && number > 0 ? Math.max(minimum, Math.min(maximum, number)) : null;
}

async function encodeImage(source: Buffer | string, options: ImageOptions, quality: number | null) {
  let image = sharp(source, { limitInputPixels: DEFAULT_RESOURCE_BUDGETS.maxImagePixels, failOn: "error", animated: false }).rotate();
  const coverWidth = boundedInt(options.coverWidth, 16, 8192);
  const coverHeight = boundedInt(options.coverHeight, 16, 8192);
  const maxSize = boundedInt(options.maxSize, 16, 16384);
  if (coverWidth && coverHeight) image = image.resize(coverWidth, coverHeight, { fit: "cover", position: "attention" });
  else if (maxSize) image = image.resize(maxSize, maxSize, { fit: "inside", withoutEnlargement: true });
  const q = quality ?? undefined;
  if (options.format === "jpeg") image = image.flatten({ background: "#ffffff" }).jpeg({ quality: q ?? 90, mozjpeg: true });
  else if (options.format === "webp") image = image.webp({ quality: q ?? 85 });
  else if (options.format === "avif") image = image.avif({ quality: q ?? 55 });
  else if (options.format === "tiff") image = image.tiff({ compression: "lzw" });
  else image = image.png({ compressionLevel: 9 });
  // Strip EXIF/GPS by default: sharp only copies metadata when asked.
  return image.toBuffer();
}

registerMediaConversionExecutor("image", async (input) => {
  const options = input.preset.options as unknown as ImageOptions;
  let source: Buffer | string = input.sourcePath;
  const info = await fs.stat(input.sourcePath);
  if (info.size > DEFAULT_RESOURCE_BUDGETS.maxImageSourceBytes) throw Object.assign(new Error("This image is larger than the server's image limit."), { code: "MEDIA_CONVERSION_IMAGE_TOO_LARGE" });
  if (SHARP_UNREADABLE.has(input.sourceExtension)) {
    // Decode EXR/DPX/HDR/BMP/HEIC to a 16-bit PNG with FFmpeg, then finish with sharp.
    const tools = input.tools;
    if (!tools?.ffmpegVersion) throw Object.assign(new Error("FFmpeg is needed to read this image format and is not installed."), { code: "MEDIA_CONVERSION_TOOL_MISSING" });
    await input.updateProgress(15, "Reading the image");
    const decoded = `${input.outputPath}.decode.png`;
    try {
      await runMediaProcess({ command: tools.ffmpegPath, args: ["-y", "-v", "error", "-i", input.sourcePath, "-frames:v", "1", "-pix_fmt", "rgb48be", decoded], cancellationRequested: cancellation(input.signal), timeoutMs: 10 * 60_000 });
      source = await fs.readFile(decoded);
    } finally {
      await fs.rm(decoded, { force: true }).catch(() => undefined);
    }
  }
  await input.updateProgress(40, "Converting the image");
  const maxBytes = boundedInt(options.maxBytes, 1024, 512 * 1024 * 1024);
  let quality = boundedInt(options.quality, 1, 100);
  let output = await encodeImage(source, options, quality);
  // Size-limited presets (YouTube thumbnails) step the quality down until they fit.
  while (maxBytes && output.byteLength > maxBytes && (options.format === "jpeg" || options.format === "webp" || options.format === "avif") && (quality ?? 90) > 40) {
    if (input.signal.aborted) throw cancelledError();
    quality = (quality ?? 90) - 8;
    output = await encodeImage(source, options, quality);
  }
  if (input.signal.aborted) throw cancelledError();
  await fs.writeFile(input.outputPath, output, { mode: 0o640 });
  return { notes: maxBytes && output.byteLength > maxBytes ? ["Still over the size limit at the lowest quality"] : [] };
});

registerMediaConversionExecutor("model", async (input) => {
  const format = String(input.preset.options.format || "glb2") as ModelExportFormat;
  if (!(format in MODEL_EXPORT_FORMATS)) throw Object.assign(new Error("Unsupported 3D export format."), { code: "MEDIA_CONVERSION_MODEL_FORMAT" });
  await input.updateProgress(20, "Converting the model");
  await createModelGlbDerivative({
    sourcePath: input.sourcePath,
    sourceRelativeName: path.basename(input.sourceName || input.sourcePath),
    companions: input.companions || [],
    outputPath: input.outputPath,
    maxSourceBytes: DEFAULT_RESOURCE_BUDGETS.maxModelSourceBytes,
    format,
  });
  return { notes: input.companions?.length ? [`${input.companions.length} linked file${input.companions.length === 1 ? "" : "s"} included`] : [] };
});
