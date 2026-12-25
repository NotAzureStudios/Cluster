import { loadRuntimeConfig } from "./runtime-config.js";

/** Largest per-GPU job count Cluster accepts; matches the lease coordinator's bound. */
export const MAX_GPU_PARALLEL_JOBS = 16;
/** Adaptive per-GPU ceiling used when nobody picked a number. */
export const AUTOMATIC_GPU_PARALLEL_JOBS = 4;

export type MediaGpuSettings = {
  /** Intel Quick Sync runs as an encoder of its own beside NVENC/AMF. Off unless turned on. */
  quickSync: boolean;
  /**
   * automatic: adapt to the card, at most 4 jobs per GPU.
   * fixed: the administrator's number per GPU; only heat or heavy load lowers it.
   * cap: legacy CLUSTER_MEDIA_GPU_MAX_CONCURRENT, a ceiling on the adaptive budget.
   */
  parallelJobsMode: "automatic" | "fixed" | "cap";
  parallelJobs: number;
};

function boundedJobs(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(1, Math.min(MAX_GPU_PARALLEL_JOBS, Math.floor(parsed)));
}

function switchValue(value: unknown): boolean | null {
  const text = String(value ?? "").trim().toLowerCase();
  if (["on", "true", "1", "yes"].includes(text)) return true;
  if (["off", "false", "0", "no"].includes(text)) return false;
  return null;
}

/**
 * Operator environment variables keep winning over Server Configuration, as
 * they do for other boot settings, so a dedicated GPU worker can be tuned
 * without the server's config file.
 */
export function resolveMediaGpuSettings(input: { env?: NodeJS.ProcessEnv; settings?: Record<string, unknown> | null }): MediaGpuSettings {
  const env = input.env ?? process.env;
  const settings = input.settings || {};
  const quickSync = switchValue(env.CLUSTER_MEDIA_QUICK_SYNC) ?? settings.mediaQuickSyncEnabled === true;
  const legacyCap = boundedJobs(env.CLUSTER_MEDIA_GPU_MAX_CONCURRENT);
  if (legacyCap != null) return { quickSync, parallelJobsMode: "cap", parallelJobs: legacyCap };
  const fixed = boundedJobs(settings.mediaGpuParallelJobs);
  if (fixed != null) return { quickSync, parallelJobsMode: "fixed", parallelJobs: fixed };
  return { quickSync, parallelJobsMode: "automatic", parallelJobs: AUTOMATIC_GPU_PARALLEL_JOBS };
}

let cached: { cwd: string; value: MediaGpuSettings } | null = null;

/** Read once per process: both settings are applied on the next server restart. */
export function mediaGpuSettings(cwd = process.cwd()): MediaGpuSettings {
  if (cached && cached.cwd === cwd) return cached.value;
  let settings: Record<string, unknown> = {};
  try { settings = loadRuntimeConfig({ cwd }).bootSettings || {}; } catch { /* Unreadable config keeps the safe defaults. */ }
  const value = resolveMediaGpuSettings({ settings });
  cached = { cwd, value };
  return value;
}

/** Budget options for computeGpuMediaBudget/nvidiaDeviceBudgets from the settings. */
export function gpuBudgetOptions(settings: MediaGpuSettings, extra: { memoryPerJobMiB?: number } = {}) {
  return settings.parallelJobsMode === "fixed"
    ? { maxJobs: settings.parallelJobs, fixedJobs: settings.parallelJobs, ...extra }
    : { maxJobs: settings.parallelJobs, ...extra };
}
