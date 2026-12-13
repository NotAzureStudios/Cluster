import type { MediaToolStatus } from "./media-processing.js";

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
};

const ENCODERS: Record<string, string> = { nvenc: "NVENC", amf: "AMD AMF", qsv: "Intel Quick Sync", videotoolbox: "VideoToolbox", software: "CPU" };

/**
 * One answer to "is video work using the GPU?": Library previews run on this
 * server's FFmpeg, review encodes on media workers.
 */
export function videoAccelerationStatus(input: { server: MediaToolStatus | null; workers: Worker[]; gpuDevices: number }): VideoAcceleration {
  const server = input.server;
  const serverEncoder = server?.ffmpegVersion ? server.accelerationProfiles.find((profile) => profile !== "software") || "software" : null;
  const online = input.workers.filter((worker) => worker.online);
  const encoders = [serverEncoder, ...online.map((worker) => worker.selectedAcceleration)].filter(Boolean) as string[];
  const hardware = encoders.find((encoder) => encoder !== "software") || null;
  const mode = hardware ? "gpu" : encoders.length ? "cpu" : "none";
  const reason = mode === "none" ? "FFmpeg isn't installed, so videos get no previews."
    : mode === "gpu" ? null
    : input.gpuDevices ? "A GPU is installed, but this FFmpeg has no NVENC. Use an FFmpeg build with NVIDIA support."
    : "No GPU found. Video work runs on the CPU.";
  return {
    mode, encode: hardware ? ENCODERS[hardware] || hardware : encoders.length ? "CPU" : null,
    gpuDecode: server?.thumbnailAcceleration === "cuda", gpuTonemap: Boolean(server?.gpuTonemap), reason,
    workers: input.workers.map((worker) => ({ hostname: worker.hostname, encoder: worker.selectedAcceleration ? ENCODERS[worker.selectedAcceleration] || worker.selectedAcceleration : null, online: worker.online })),
  };
}
