import { encodeArgs, hdrTransferOf, storyboardArgs, storyboardUsesKeyframes, type EncodeProfile, type HdrTransfer } from "../../core/media-gpu-pipeline.js";
import { selectedMediaAcceleration, type MediaToolStatus } from "../../core/media-processing.js";
import { storyboardManifest } from "../../core/media-storyboard.js";

type Probe = { streams?: any[]; format?: { duration?: string; bit_rate?: string; format_name?: string } };

const BROWSER_VIDEO = new Set(["h264", "vp8", "vp9", "av1"]);
const BROWSER_AUDIO = new Set(["aac", "mp3", "opus", "vorbis", "flac"]);
const BROWSER_CONTAINERS = /(^|,)(mov|mp4|m4a|3gp|3g2|mj2|webm|matroska)(,|$)/;
/** Above this the original is too heavy to stream comfortably over a remote link. */
const MAX_PLAYBACK_HEIGHT = 1440;
const MAX_PLAYBACK_BITRATE = 25_000_000;

export function videoFacts(probe: Probe | null) {
  const streams = Array.isArray(probe?.streams) ? probe!.streams : [];
  const video = streams.find((stream) => stream?.codec_type === "video" && !stream?.disposition?.attached_pic) || null;
  const audio = streams.find((stream) => stream?.codec_type === "audio") || null;
  return {
    video, audio,
    durationSeconds: Math.max(0, Number(probe?.format?.duration || video?.duration || 0)),
    width: Number(video?.width || 0), height: Number(video?.height || 0),
    bitrate: Number(probe?.format?.bit_rate || video?.bit_rate || 0),
    tonemap: hdrTransferOf(video?.color_transfer) as HdrTransfer | null,
  };
}

/**
 * Why the original can't simply play in a browser, or null when it can.
 * A playback copy is only made when one of these is true.
 */
export function playbackCopyReason(probe: Probe | null, extension: string): string | null {
  const facts = videoFacts(probe);
  if (!facts.video) return null;
  const codec = String(facts.video.codec_name || "").toLowerCase();
  const pixel = String(facts.video.pix_fmt || "").toLowerCase();
  const container = String(probe?.format?.format_name || "").toLowerCase();
  if (!BROWSER_VIDEO.has(codec)) return `codec:${codec || "unknown"}`;
  if (facts.tonemap) return "hdr";
  if (pixel && pixel !== "yuv420p" && pixel !== "yuvj420p") return `pixel-format:${pixel}`;
  if (!BROWSER_CONTAINERS.test(container) || ["mkv", "avi", "mts", "m2ts", "ts", "wmv", "flv"].includes(extension)) return `container:${extension || container}`;
  if (facts.audio && !BROWSER_AUDIO.has(String(facts.audio.codec_name || "").toLowerCase())) return `audio:${facts.audio.codec_name}`;
  if (facts.height > MAX_PLAYBACK_HEIGHT) return "resolution";
  if (facts.bitrate > MAX_PLAYBACK_BITRATE) return "bitrate";
  return null;
}

/** Hardware attempts in order; the CPU encode is always the last resort. */
export function playbackAttempts(tools: MediaToolStatus): Array<{ profile: EncodeProfile; gpuDecode: boolean }> {
  const profile = selectedMediaAcceleration(tools);
  if (profile === "software") return [];
  return profile === "nvenc" && tools.thumbnailAcceleration === "cuda"
    ? [{ profile, gpuDecode: true }, { profile, gpuDecode: false }]
    : [{ profile, gpuDecode: false }];
}

/** A 1080p H.264 copy that plays everywhere, made on the GPU when there is one. */
export async function buildPlaybackCopy(input: { tools: MediaToolStatus; sourcePath: string; outputPath: string; probe: Probe | null; run: (args: string[]) => Promise<unknown>; removePartial: () => Promise<unknown>; cancelled: () => boolean }) {
  const { tonemap } = videoFacts(input.probe);
  const gpuTonemap = Boolean(tonemap && input.tools.gpuTonemap);
  const args = (attempt: { profile: EncodeProfile; gpuDecode: boolean }, placebo: boolean) => encodeArgs({
    sourcePath: input.sourcePath, outputPath: input.outputPath, maxHeight: 1080, profile: attempt.profile,
    crf: "23", preset: "veryfast", fast: true, gpuDecode: attempt.gpuDecode, gpuBound: false, tonemap, gpuTonemap: placebo,
  });
  const tries = [
    ...playbackAttempts(input.tools).map((attempt) => ({ attempt, placebo: gpuTonemap })),
    ...(gpuTonemap ? [{ attempt: { profile: "software" as const, gpuDecode: false }, placebo: true }] : []),
    { attempt: { profile: "software" as const, gpuDecode: false }, placebo: false },
  ];
  let lastError: unknown = null;
  for (const { attempt, placebo } of tries) {
    try {
      await input.run(args(attempt, placebo));
      return { acceleration: attempt.profile, gpuDecode: attempt.gpuDecode, gpuTonemap: placebo };
    } catch (error) {
      if (input.cancelled()) throw error;
      lastError = error;
      await input.removePartial();
    }
  }
  throw lastError;
}

/** The hover/scrub contact sheet the video viewer already reads. */
export async function buildStoryboard(input: { tools: MediaToolStatus; sourcePath: string; outputPath: string; probe: Probe | null; maxFrames: number; run: (args: string[]) => Promise<unknown>; removePartial: () => Promise<unknown>; cancelled: () => boolean }) {
  const facts = videoFacts(input.probe);
  if (!facts.video || !facts.durationSeconds) return null;
  const frameCount = Math.max(1, Math.min(input.maxFrames, facts.durationSeconds < 60 ? 24 : 60));
  const columns = Math.min(10, frameCount);
  const rows = Math.ceil(frameCount / columns);
  const frameWidth = 240;
  // Even, because 4:2:0 video can't have odd dimensions.
  const frameHeight = Math.max(2, Math.round(frameWidth * Math.max(1, facts.height || 135) / Math.max(1, facts.width || 240) / 2) * 2);
  const manifest = storyboardManifest(facts.durationSeconds, columns, rows, frameWidth, frameHeight, frameCount);
  const gpuTonemap = Boolean(facts.tonemap && input.tools.gpuTonemap);
  const args = (mode: "cuda" | "software", placebo: boolean) => storyboardArgs({
    sourcePath: input.sourcePath, outputPath: input.outputPath, fps: Math.max(0.000001, frameCount / facts.durationSeconds), frameWidth, frameHeight,
    columns, rows, padding: manifest.padding || 0, margin: manifest.margin || 0, mode, gpuBound: false,
    keyframesOnly: storyboardUsesKeyframes(facts.durationSeconds, frameCount), tonemap: facts.tonemap, gpuTonemap: placebo,
  });
  const tries: Array<["cuda" | "software", boolean]> = [
    ...(input.tools.thumbnailAcceleration === "cuda" ? [["cuda", gpuTonemap] as ["cuda", boolean]] : []),
    ...(gpuTonemap ? [["software", true] as ["software", boolean]] : []),
    ["software", false],
  ];
  let lastError: unknown = null;
  for (const [mode, placebo] of tries) {
    try { await input.run(args(mode, placebo)); return { manifest, acceleration: mode }; }
    catch (error) { if (input.cancelled()) throw error; lastError = error; await input.removePartial(); }
  }
  throw lastError;
}
