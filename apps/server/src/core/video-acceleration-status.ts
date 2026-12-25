import type { MediaToolStatus } from "./media-processing.js";
import { ffmpegSelfTestSummary, type FfmpegSelfTest } from "./ffmpeg-self-test.js";

type Worker = { hostname: string; selectedAcceleration: string | null; online: boolean };
export type VideoAcceleration = {
  /** Where video encodes run: on a GPU somewhere, only on CPUs, or nowhere (no FFmpeg). */
  mode: "gpu" | "cpu" | "none";
  encode: string | null;
  gpuDecode: boolean;
  gpuTonemap: boolean;
  /** Why the GPU isn't used, when a fix is in reach. */
  reason: string | null;
  workers: Array<{ hostname: string; encoder: string | null; online: boolean }>;
  /** The saved first-run self-test of this server's FFmpeg, or null before it has run. */
  selfTest: { testedAt: string; bundled: boolean; summary: string | null; checks: FfmpegSelfTest["checks"] } | null;
};

const ENCODERS: Record<string, string> = { nvenc: "NVENC", amf: "AMD AMF", qsv: "Intel Quick Sync", videotoolbox: "VideoToolbox", software: "CPU" };

/**
 * One answer to "is video work using the GPU?": Library previews run on this
 * server's FFmpeg, review encodes on media workers.
 */
export function videoAccelerationStatus(input: { server: MediaToolStatus | null; workers: Worker[]; gpuDevices: number; selfTest?: FfmpegSelfTest | null }): VideoAcceleration {
  const server = input.server;
  const nvidia = input.gpuDevices > 0;
  // accelerationProfiles only lists encoders that passed a test encode on this machine.
  const serverHardware = server?.ffmpegVersion ? server.accelerationProfiles.find((profile) => profile !== "software") || null : null;
  const online = input.workers.filter((worker) => worker.online);
  const workerHardware = online.map((worker) => worker.selectedAcceleration).find((encoder) => encoder && encoder !== "software") || null;
  const hardware = serverHardware || workerHardware;
  const anyFfmpeg = Boolean(server?.ffmpegVersion) || online.length > 0;
  const mode = hardware ? "gpu" : anyFfmpeg ? "cpu" : "none";
  const reason = mode === "none" ? "FFmpeg isn't installed, so videos get no previews."
    : mode === "gpu" ? null
    : nvidia ? "A GPU is installed, but this FFmpeg has no NVENC. Use an FFmpeg build with NVIDIA support."
    : "No GPU found. Video work runs on the CPU.";
  return {
    mode, encode: hardware ? ENCODERS[hardware] || hardware : anyFfmpeg ? "CPU" : null,
    gpuDecode: server?.thumbnailAcceleration === "cuda" && (nvidia || Boolean(server?.accelerationProfiles.includes("nvenc"))), gpuTonemap: Boolean(server?.gpuTonemap), reason,
    workers: online.slice(0, 8).map((worker) => ({ hostname: worker.hostname, encoder: worker.selectedAcceleration ? ENCODERS[worker.selectedAcceleration] || worker.selectedAcceleration : null, online: true })),
    selfTest: input.selfTest ? { testedAt: input.selfTest.testedAt, bundled: input.selfTest.bundled, summary: ffmpegSelfTestSummary(input.selfTest), checks: input.selfTest.checks } : null,
  };
}
