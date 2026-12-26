import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { previewMaintenanceWindows, validMaintenanceTimezone } from "./operations-maintenance-window.js";

const execFileAsync = promisify(execFile);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export type NativeUpdateStatus = {
  ok: boolean; state: string; available?: boolean; message: string;
  release?: string; sequence?: number; sha256?: string;
  manualReleaseUrl?: string; installSupported: boolean; updatedAt?: string;
  step?: string; progress?: number;
  /** The release that failed, or that someone went back from. */
  failedSequence?: number;
  /** Someone chose to go back a version; nothing failed. */
  wentBack?: boolean;
  /** Why the downloaded update can't be installed yet. */
  installBlocker?: string;
};

// The native Windows binary owns publisher-signature verification, staging
// bounds and canonical update-channel configuration. Callers may not supply
// executables, URLs, installer paths or arguments.
export function nativeUpdateBinary(dataRoot: string) {
  if (process.platform !== "win32" || path.basename(dataRoot).toLowerCase() !== "data") return null;
  const root = path.dirname(dataRoot);
  // ClusterServer.exe is the native manager; "Cluster Server.exe" is only the
  // small starter that opens the panel and ignores these arguments.
  return { root, binary: path.join(root, "bin", "ClusterServer.exe") };
}

export async function readNativeWebUpdate(dataRoot: string, action: "check" | "status" | "install") {
  const native = nativeUpdateBinary(dataRoot);
  if (!native) return null;
  try {
    const { stdout } = await execFileAsync(native.binary, ["--root", native.root, "--web-server-update", action],
      // Status re-hashes a staged installer and check hits the feed; on a busy
      // or antivirus-scanned machine either can take well over 8 s.
      { windowsHide: true, timeout: 90_000, maxBuffer: 8 * 1024 });
    const result = JSON.parse(stdout) as NativeUpdateStatus;
    if (action === "check") lastFeed = feedAnswer(result);
    return result;
  } catch (error) {
    if (action === "check") lastFeed = feedAnswer(null);
    throw error;
  }
}

/** What the update feed last said. Only a signed answer carries a sequence. */
export type ServerUpdateFeed = { checkedAt: string; ok: boolean; newer: boolean; release: string | null; sequence: number };
let lastFeed: ServerUpdateFeed | null = null;

export function feedAnswer(result: NativeUpdateStatus | null, now = Date.now()): ServerUpdateFeed {
  return { checkedAt: new Date(now).toISOString(), ok: Boolean(result?.sequence), newer: result?.available === true, release: result?.release || null, sequence: result?.sequence || 0 };
}

export const latestServerUpdateFeed = () => lastFeed;

/** When a downloaded update installs by itself, or null when it won't. */
export function nextServerUpdateInstall(settings: AutoUpdateSettings, now = Date.now()) {
  if (settings.serverAutoUpdate === false) return null;
  const window = nextServerUpdateWindow(settings, now);
  return window ? window.active ? new Date(now).toISOString() : window.startAt : null;
}

// One detached native child downloads and verifies the signed installer and
// records its result; status reports progress.
export function startNativeUpdateStage(dataRoot: string) {
  const native = nativeUpdateBinary(dataRoot);
  if (!native) return Promise.resolve(false);
  return new Promise<boolean>((resolve, reject) => {
    const child = spawn(native.binary, ["--root", native.root, "--web-server-update", "stage"], { windowsHide: true, detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(true); });
  });
}

type AutoUpdateSettings = {
  serverAutoUpdate?: boolean;
  studioTimezone?: string;
  maintenanceWindowEnabled?: boolean;
  maintenanceWindowTimezone?: string;
  maintenanceWindowDaysCsv?: string;
  maintenanceWindowStart?: string;
  maintenanceWindowDurationMinutes?: number;
};

// Installs wait for the maintenance window; without one, nightly 03:00-04:00
// studio time.
function nextServerUpdateWindow(settings: AutoUpdateSettings, now = Date.now()) {
  const policy = settings.maintenanceWindowEnabled ? settings : {
    maintenanceWindowEnabled: true,
    maintenanceWindowTimezone: validMaintenanceTimezone(settings.studioTimezone || "") ? settings.studioTimezone : "America/New_York",
    maintenanceWindowDaysCsv: "Sun, Mon, Tue, Wed, Thu, Fri, Sat",
    maintenanceWindowStart: "03:00",
    maintenanceWindowDurationMinutes: 60,
  };
  return previewMaintenanceWindows(policy, { now, count: 1 }).windows[0] || null;
}

export function inServerUpdateWindow(settings: AutoUpdateSettings, now = Date.now()) {
  return nextServerUpdateWindow(settings, now)?.active === true;
}

export type ServerAutoUpdateDeps = {
  dataRoot: string;
  readSettings: () => Promise<AutoUpdateSettings>;
  log: { info: (data: object, message: string) => void };
  logSecurityEvent?: (input: { event: string; result: "SUCCESS" | "FAILURE"; reasonCode: string; metadata?: Record<string, unknown> }) => Promise<unknown>;
  now?: () => number;
  // Injected in tests; default to the installed native binary.
  native?: (action: "check" | "status" | "install") => Promise<NativeUpdateStatus | null>;
  stage?: () => Promise<boolean>;
  /** When the feed was last asked about a release newer than the staged one. */
  feed?: { checkedAt: number };
  /** Why an overnight restart should wait, or null when nobody would notice. */
  inUse?: () => Promise<string | null>;
  /** Tell admins what's wrong with updates, or that nothing is (null). */
  report?: (problem: string | null) => Promise<unknown>;
  trouble?: { since: number };
};

const feedChecks = { checkedAt: 0 };
const trouble = { since: 0 };
// People come first, but not forever: after three nights the update installs.
const LONGEST_WAIT = 3 * 24 * HOUR;

/** What an admin has to hear about, in the updater's own words. Downloads that
 *  fail are retried on their own, so they count only after six hours of it. */
export function serverUpdateProblem(status: NativeUpdateStatus, failingFor = 0): string | null {
  const release = status.release ? `Cluster ${status.release}` : "The update";
  if (status.state === "blocked" || (status.state === "recovered" && !status.wentBack)) return status.message;
  if (status.state === "failed" && (status.step || failingFor >= 6 * HOUR)) return status.message;
  if (status.state === "verified" && !status.installSupported) return `${release} is downloaded but can't install. ${status.installBlocker || "Open Cluster Server on the server and choose Fix it."}`;
  return null;
}

// Check the signed main feed, download what's newer, and hand a verified
// installer to the protected update broker inside the window. The broker
// still stops, backs up, installs, verifies and rolls back on failure.
// An unreachable feed or a native CLI error is an update problem, not a
// Server health problem: log it and try again later instead of failing the
// background task (which marks the whole Server degraded).
export async function serverAutoUpdateTick(deps: ServerAutoUpdateDeps): Promise<{ nextDelayMs: number }> {
  try {
    return await autoUpdateStep(deps);
  } catch (error) {
    deps.log.info({ error: error instanceof Error ? error.message : String(error) }, "Automatic Server update check failed; retrying later");
    return { nextDelayMs: 30 * MINUTE };
  }
}

async function autoUpdateStep(deps: ServerAutoUpdateDeps): Promise<{ nextDelayMs: number }> {
  const settings = await deps.readSettings();
  const native = deps.native ?? ((action) => readNativeWebUpdate(deps.dataRoot, action));
  if (settings.serverAutoUpdate === false || (!deps.native && !nativeUpdateBinary(deps.dataRoot))) return { nextDelayMs: HOUR };
  const now = deps.now?.() ?? Date.now();
  const status = await native("status");
  if (!status) return { nextDelayMs: HOUR };
  rememberServerUpdateStatus(status, now);
  const failing = deps.trouble ?? trouble;
  failing.since = status.state === "failed" ? failing.since || now : 0;
  if (!["staging", "queued", "installing"].includes(status.state)) await deps.report?.(serverUpdateProblem(status, failing.since ? now - failing.since : 0));
  if (["staging", "queued", "installing"].includes(status.state)) return { nextDelayMs: 5 * MINUTE };
  // Blocked waits for a person. A rolled-back release is never retried
  // automatically, but a newer release still downloads and installs.
  if (status.state === "blocked") return { nextDelayMs: HOUR };
  if (status.state === "recovered") {
    const newer = await native("check");
    if (newer?.available && newer.sequence !== status.failedSequence) await (deps.stage ?? (() => startNativeUpdateStage(deps.dataRoot)))();
    return { nextDelayMs: 6 * HOUR };
  }
  if (status.state === "failed" && now - Date.parse(status.updatedAt || "") < HOUR) return { nextDelayMs: HOUR };
  if (status.state === "verified") {
    // A release published after this one was downloaded replaces it, so a
    // staged installer is never installed once the feed has moved on.
    const feed = deps.feed ?? feedChecks;
    if (now - feed.checkedAt >= HOUR) {
      feed.checkedAt = now;
      // A feed that can't be reached never holds up a verified installer.
      const latest = await native("check").catch(() => null);
      if (latest?.available && (latest.sequence || 0) > (status.sequence || 0)) {
        await (deps.stage ?? (() => startNativeUpdateStage(deps.dataRoot)))();
        rememberServerUpdateStatus({ ...status, state: "staging", release: latest.release, message: "Downloading a newer release." }, now);
        deps.log.info({ staged: status.release, latest: latest.release }, "A newer Server release replaces the staged one");
        return { nextDelayMs: 5 * MINUTE };
      }
    }
    if (!status.installSupported || !inServerUpdateWindow(settings, now)) return { nextDelayMs: 5 * MINUTE };
    const waiting = now - Date.parse(status.updatedAt || "") < LONGEST_WAIT ? await deps.inUse?.() : null;
    if (waiting) {
      deps.log.info({ release: status.release, reason: waiting }, "The Server update waits until nobody is working");
      return { nextDelayMs: 5 * MINUTE };
    }
    const queued = await native("install");
    if (queued) rememberServerUpdateStatus(queued, now);
    deps.log.info({ release: queued?.release }, "Automatic Server update queued for installation");
    await deps.logSecurityEvent?.({ event: "server.update.install_requested", result: "SUCCESS", reasonCode: "AUTOMATIC_SERVER_UPDATE", metadata: { release: queued?.release, sequence: queued?.sequence, channel: "main" } });
    return { nextDelayMs: 5 * MINUTE };
  }
  const check = await native("check");
  if (!check?.available) return { nextDelayMs: 30 * MINUTE };
  await (deps.stage ?? (() => startNativeUpdateStage(deps.dataRoot)))();
  rememberServerUpdateStatus({ ...status, state: "staging", release: check.release, message: "Downloading the update." }, now);
  deps.log.info({}, "Automatic Server update download started");
  await deps.logSecurityEvent?.({ event: "server.update.stage_requested", result: "SUCCESS", reasonCode: "AUTOMATIC_SERVER_UPDATE", metadata: { channel: "main" } });
  return { nextDelayMs: 5 * MINUTE };
}

/* ---- What everyone sees ---------------------------------------------------
 * The native status re-hashes the staged installer, so it's never asked per
 * browser. The updater and the admin page keep the last answer here; the
 * notice reads it, asking the native updater itself at most every couple of
 * minutes (every 15 s while something is moving).
 */
export type ServerUpdateNotice = {
  /** current (checked, nothing newer), available (published, not downloaded yet),
   *  downloading, ready (waiting for an owner), scheduled (installs in the next window),
   *  installing (Cluster goes offline), attention (needs an owner), or none. */
  state: "none" | "current" | "available" | "downloading" | "ready" | "scheduled" | "installing" | "attention";
  release: string | null;
  /** When Cluster goes offline to install: the next window's start, or now inside one. */
  installAt: string | null;
  step: string | null;
  progress: number | null;
  message: string | null;
};

const ACTIVE_STATES = ["staging", "queued", "installing"];
let remembered: { status: NativeUpdateStatus; at: number } | null = null;
let asking: Promise<NativeUpdateStatus | null> | null = null;

export function rememberServerUpdateStatus(status: NativeUpdateStatus, now = Date.now()) {
  remembered = { status, at: now };
}

export async function latestServerUpdateStatus(dataRoot: string, now = Date.now()) {
  const maxAge = remembered && ACTIVE_STATES.includes(remembered.status.state) ? 15_000 : 2 * MINUTE;
  if (remembered && now - remembered.at < maxAge) return remembered.status;
  if (!nativeUpdateBinary(dataRoot)) return remembered?.status ?? null;
  asking ??= readNativeWebUpdate(dataRoot, "status")
    .then((status) => { if (status) rememberServerUpdateStatus(status); return status; })
    .catch(() => remembered?.status ?? null)
    .finally(() => { asking = null; });
  return asking;
}

export function serverUpdateNotice(status: (NativeUpdateStatus & { step?: string; progress?: number }) | null, settings: AutoUpdateSettings, now = Date.now(), feed: ServerUpdateFeed | null = null): ServerUpdateNotice {
  const base = { release: status?.release || null, installAt: null, step: status?.step || null, progress: typeof status?.progress === "number" ? status.progress : null, message: status?.message || null };
  if (!status) return { ...base, state: "none" };
  if (status.state === "staging") return { ...base, state: "downloading" };
  if (status.state === "queued" || status.state === "installing") return { ...base, state: "installing", installAt: new Date(now).toISOString() };
  if (status.state === "verified") {
    if (!status.installSupported) return { ...base, state: "attention", message: serverUpdateProblem(status) };
    const installAt = nextServerUpdateInstall(settings, now);
    return installAt ? { ...base, state: "scheduled", installAt } : { ...base, state: "ready" };
  }
  if (status.wentBack && status.state === "recovered") return { ...base, state: "none" };
  if (["blocked", "failed", "recovered", "unknown"].includes(status.state)) return { ...base, state: "attention" };
  if (feed?.newer) return { ...base, state: "available", release: feed.release };
  return { ...base, state: feed?.ok ? "current" : "none" };
}
