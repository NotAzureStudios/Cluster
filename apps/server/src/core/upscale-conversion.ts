import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { hostname } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DEFAULT_RESOURCE_BUDGETS, registerMediaConversionPreset, type MediaConversionPreset } from "@cluster/shared";
import { GpuMediaLeaseCoordinator } from "./gpu-media-leases.js";
import { GpuEncodeLimiter, GpuTelemetry, computeGpuMediaBudget, verifiedGpuDeviceId, type GpuDevice } from "./gpu-telemetry.js";
import { gpuBudgetOptions, mediaGpuSettings } from "./media-gpu-settings.js";
import { registerMediaConversionExecutor } from "./media-conversion.js";
import { UPSCALE_SCALES, UPSCALE_STYLES, UpscaleGpuBusyError, UpscaleInputError, forgetUpscalerProbe, inspectUpscaler, upscaleImage, type UpscaleScale, type UpscaleStyle, type UpscalerStatus } from "./upscale-runtime.js";

/**
 * Upscaling in the Convert menu: four image presets (2x or 4x, photo or art)
 * run by the "upscale" engine. Real-ESRGAN runs on the server's GPU; with no
 * hardware Vulkan GPU the copy is a plain Lanczos resize and the conversion's
 * notes say so. Convert in place, project files and on-upload rules come from
 * the Convert menu itself.
 */
export const UPSCALE_ENGINE = "upscale";

/** Formats sharp decodes without FFmpeg. */
const UPSCALE_INPUTS = ["png", "jpg", "jpeg", "webp", "gif", "avif", "tif", "tiff"] as const;
const STYLE_TEXT: Record<UpscaleStyle, { label: string; description: string }> = {
  photo: { label: "photo", description: "photos, renders and screenshots" },
  art: { label: "art", description: "concept art, illustrations and drawings" },
};

export function upscalePresets(): MediaConversionPreset[] {
  return UPSCALE_SCALES.flatMap((scale) => UPSCALE_STYLES.map((style): MediaConversionPreset => ({
    id: `image.upscale-${scale}x-${style}`,
    label: `Upscale ${scale}x · ${STYLE_TEXT[style].label}`,
    description: `A PNG ${scale} times as wide and tall, upscaled on the GPU with Real-ESRGAN, tuned for ${STYLE_TEXT[style].description}. Without a GPU it's a plain resize. Pictures up to 4096 px.`,
    group: "image",
    engine: UPSCALE_ENGINE,
    inputMedia: ["image"],
    inputExtensions: UPSCALE_INPUTS,
    outputExtension: "png",
    outputMimeType: "image/png",
    usesGpu: true,
    options: { scale, style },
  })));
}
for (const preset of upscalePresets()) registerMediaConversionPreset(preset);

function vendorOfVulkanDevice(name: string): GpuDevice["vendor"] {
  if (/nvidia|geforce|quadro|tesla|rtx|gtx/i.test(name)) return "nvidia";
  if (/amd|radeon/i.test(name)) return "amd";
  if (/intel|iris|uhd graphics|hd graphics|\barc\b/i.test(name)) return "intel";
  return "other";
}

/** A queued upscale waits this long for a free GPU slot before it settles for a resize. */
const GPU_WAIT_LIMIT_MS = 30 * 60_000;
const GPU_RETRY_MS = 5_000;

const telemetry = new GpuTelemetry();
// One upscale at a time per server process; the shared lease also counts encodes.
const local = new GpuEncodeLimiter(1);
const host = hostname();
let leases: GpuMediaLeaseCoordinator | null = null;

/** Lets upscaling share the media worker's per-card GPU leases. Without it, the per-process limit still applies. */
export function configureUpscaleConversions(input: { prisma: any }) {
  leases = new GpuMediaLeaseCoordinator(input.prisma);
}

/**
 * Run with a GPU slot. Shares the per-card PostgreSQL leases the media worker
 * uses for encodes, under the same parallel GPU jobs setting, so the two don't
 * overload one card. Resolves null when no slot came free in time.
 */
async function withGpuSlot<T>(status: UpscalerStatus, signal: AbortSignal, run: (leaseSignal?: AbortSignal) => Promise<T>, onWait: () => Promise<void>): Promise<T | null> {
  const vendor = vendorOfVulkanDevice(status.device?.name || "");
  const profile = vendor === "nvidia" ? "nvenc" : vendor === "amd" ? "amf" : vendor === "intel" ? "qsv" : null;
  const until = Date.now() + GPU_WAIT_LIMIT_MS;
  // Real-ESRGAN x4plus with automatic tiles takes about 1-1.5 GB.
  const budgetOptions = gpuBudgetOptions(mediaGpuSettings(), { memoryPerJobMiB: 1536 });
  let told = false;
  while (!signal.aborted) {
    const snapshot = await telemetry.sample().catch(() => telemetry.snapshot());
    const known = profile ? snapshot.devices.find((device) => device.vendor === vendor && verifiedGpuDeviceId(device.id)) : null;
    // The card can't be named for a shared lease: one upscale at a time here.
    if (!leases || !profile || !known) return local.run(() => run(signal), signal);
    const budget = computeGpuMediaBudget(snapshot, profile, budgetOptions);
    const lease = budget.deviceId && budget.limit > 0
      ? await leases.tryAcquire({ host, deviceId: budget.deviceId, jobId: `upscale-${randomUUID()}`, limit: budget.limit }).catch(() => null)
      : null;
    if (lease) return local.run(() => leases!.run(lease, run, signal), signal);
    if (Date.now() >= until) return null;
    if (!told) { told = true; await onWait(); }
    await delay(GPU_RETRY_MS, undefined, { signal }).catch(() => undefined);
  }
  throw Object.assign(new Error("Conversion was cancelled."), { code: "MEDIA_CONVERSION_CANCELLED" });
}

registerMediaConversionExecutor(UPSCALE_ENGINE, async (input) => {
  const scale = Number(input.preset.options.scale) as UpscaleScale;
  const style = String(input.preset.options.style) as UpscaleStyle;
  if (!(UPSCALE_SCALES as readonly number[]).includes(scale) || !(UPSCALE_STYLES as readonly string[]).includes(style)) {
    throw Object.assign(new Error("This upscale preset is not valid."), { code: "MEDIA_CONVERSION_PRESET_INVALID" });
  }
  const info = await fs.stat(input.sourcePath);
  if (info.size > DEFAULT_RESOURCE_BUDGETS.maxImageSourceBytes) throw Object.assign(new Error("This image is larger than the server's image limit."), { code: "MEDIA_CONVERSION_IMAGE_TOO_LARGE" });
  await input.updateProgress(5, "Checking for a GPU");
  let status = await inspectUpscaler();
  const run = (current: UpscalerStatus) => upscaleImage({
    sourcePath: input.sourcePath, outputPath: input.outputPath, scale, style, status: current, signal: input.signal,
    workDirectory: path.dirname(input.outputPath), outputFormat: "png",
    onStep: (progress, message) => input.updateProgress(progress, message),
    withGpu: (work) => withGpuSlot(current, input.signal, work, () => input.updateProgress(15, "Waiting for a free GPU")),
  });
  const attempt = async () => {
    try { return await run(status); }
    catch (error) {
      // Size limits are the person's to fix; say so plainly and don't retry.
      if (error instanceof UpscaleInputError) throw Object.assign(new Error(error.message), { code: error.code, terminalJobFailure: true });
      if (!(error instanceof UpscaleGpuBusyError)) throw error;
      status = { ...status, gpu: false, reason: "The GPU stayed busy for 30 minutes, so the picture was resized instead." };
      return run(status);
    }
  };
  const result = await attempt();
  if (result.gpuError) forgetUpscalerProbe();
  const notes = result.engine === "realesrgan"
    ? [`Upscaled ${scale}x on ${result.device} with Real-ESRGAN (${result.model})`]
    : [`Resized ${scale}x on the CPU, not AI upscaled: ${result.gpuError ? "the GPU run failed" : status.reason.replace(/\.$/, "")}`];
  return { acceleration: result.engine === "realesrgan" ? "vulkan" : "software", mimeType: "image/png", notes };
});
