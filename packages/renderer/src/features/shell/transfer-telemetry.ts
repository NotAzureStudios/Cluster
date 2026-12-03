/** Local, bounded transfer telemetry derived from observed byte counters
 * (native broker pushes, browser upload chunks, browser disk streams).
 * No network requests or artificial throughput estimates. Browser handoffs
 * cannot report actual bytes and are deliberately excluded.
 */
export type TransferRatePoint = { at: number; upBps: number; downBps: number };
export type TransferByteSnapshot = {
  id: string;
  direction: "upload" | "download";
  state: string;
  totalBytes?: number | null;
  transferredBytes?: number | null;
};
type SeenBytes = { bytes: number; direction: "upload" | "download" };
export type TransferTelemetry = {
  at: number;
  windowStarted: number;
  windowUp: number;
  windowDown: number;
  windowPerItem: Record<string, number>;
  seen: Record<string, SeenBytes>;
  points: TransferRatePoint[];
  upBps: number | null;
  downBps: number | null;
  perItemBps: Record<string, number>;
  /** Smoothed rates for display; uploads arrive in chunk-sized bursts. */
  smoothUp: number;
  smoothDown: number;
  smoothPerItem: Record<string, number>;
  /** Bytes actually moved while this window was open. */
  sessionUp: number;
  sessionDown: number;
};
export const EMPTY_TRANSFER_TELEMETRY: TransferTelemetry = {
  at: 0, windowStarted: 0, windowUp: 0, windowDown: 0,
  seen: {}, points: [], windowPerItem: {}, upBps: null, downBps: null, perItemBps: {},
  smoothUp: 0, smoothDown: 0, smoothPerItem: {}, sessionUp: 0, sessionDown: 0,
};
const SMOOTHING = 0.35;
const ease = (previous: number, next: number) => previous + (next - previous) * SMOOTHING;
const MAX_SAMPLES = 90;
const MIN_WINDOW_MS = 750;
const MAX_RATE_GAP_MS = 15_000;
const LIVE_STATES = new Set(["running"]);

export function appendTransferTelemetry(
  previous: TransferTelemetry,
  transfers: readonly TransferByteSnapshot[],
  at: number,
): TransferTelemetry {
  if (!Number.isFinite(at) || at <= 0 || (previous.at > 0 && at <= previous.at)) return previous;
  const seen: Record<string, SeenBytes> = {};
  const perItemBytes: Record<string, number> = { ...previous.windowPerItem };
  const dt = previous.at ? at - previous.at : 0;
  const measurable = dt > 0 && dt <= MAX_RATE_GAP_MS;
  let up = 0;
  let down = 0;
  for (const transfer of transfers) {
    if (!transfer.id) continue;
    const bytes = Number(transfer.transferredBytes);
    if (!Number.isSafeInteger(bytes) || bytes < 0) continue;
    const capped = Number.isSafeInteger(transfer.totalBytes) && Number(transfer.totalBytes) > 0
      ? Math.min(bytes, Number(transfer.totalBytes)) : bytes;
    seen[transfer.id] = { bytes: capped, direction: transfer.direction };
    const old = previous.seen[transfer.id];
    // New jobs, resets, completed jobs and pauses cannot manufacture speed.
    if (!old || !measurable || !LIVE_STATES.has(transfer.state) || old.direction !== transfer.direction) continue;
    const delta = capped - old.bytes;
    if (delta <= 0) continue;
    if (transfer.direction === "upload") up += delta;
    else down += delta;
    perItemBytes[transfer.id] = (perItemBytes[transfer.id] || 0) + delta;
  }
  // A new set of jobs restarts the rate window; the history graph stays.
  const overlap = transfers.some((item) => previous.seen[item.id]);
  const points = previous.points;
  const sessionUp = previous.sessionUp + up;
  const sessionDown = previous.sessionDown + down;
  const windowPerItem = overlap ? perItemBytes : {};
  const start = !previous.windowStarted || !overlap ? at : previous.windowStarted;
  const windowUp = (overlap ? previous.windowUp : 0) + up;
  const windowDown = (overlap ? previous.windowDown : 0) + down;
  const windowMs = at - start;
  if (windowMs < MIN_WINDOW_MS) {
    return { ...previous, at, seen, windowStarted: start, windowUp, windowDown, windowPerItem, points, sessionUp, sessionDown,
      upBps: overlap ? previous.upBps : null, downBps: overlap ? previous.downBps : null,
      perItemBps: overlap ? previous.perItemBps : {} };
  }
  // Suppress stale / delayed recovery snapshots: a long sleep is not a download.
  const recent = windowMs <= MAX_RATE_GAP_MS;
  const upBps = recent ? windowUp * 1000 / windowMs : null;
  const downBps = recent ? windowDown * 1000 / windowMs : null;
  const perItemBps: Record<string, number> = {};
  if (recent) for (const [id, bytes] of Object.entries(windowPerItem)) {
    if (bytes > 0 && seen[id]) perItemBps[id] = bytes * 1000 / windowMs;
  }
  const smoothUp = ease(previous.smoothUp, upBps ?? 0);
  const smoothDown = ease(previous.smoothDown, downBps ?? 0);
  const smoothPerItem: Record<string, number> = {};
  for (const transfer of transfers) {
    if (!seen[transfer.id] || !LIVE_STATES.has(transfer.state)) continue;
    const prior = previous.smoothPerItem[transfer.id];
    const rate = perItemBps[transfer.id] || 0;
    smoothPerItem[transfer.id] = prior === undefined ? rate : ease(prior, rate);
  }
  const sample: TransferRatePoint = { at, upBps: smoothUp, downBps: smoothDown };
  return {
    at, seen, windowStarted: at, windowUp: 0, windowDown: 0, windowPerItem: {},
    points: [...points.slice(-(MAX_SAMPLES - 1)), sample],
    upBps, downBps, perItemBps, smoothUp, smoothDown, smoothPerItem, sessionUp, sessionDown,
  };
}

export function transferEtaSeconds(total: number | undefined, done: number | undefined, bytesPerSecond: number | undefined): number | null {
  if (!Number.isFinite(total) || !Number.isFinite(done) || !Number.isFinite(bytesPerSecond)) return null;
  if (Number(total) <= 0 || Number(done) < 0 || Number(done) >= Number(total) || Number(bytesPerSecond) <= 0) return null;
  const seconds = Math.ceil((Number(total) - Number(done)) / Number(bytesPerSecond));
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

export function transferEtaLabel(seconds: number | null): string {
  if (seconds === null) return "Time unknown";
  return `${transferDuration(seconds)} remaining`;
}

/** Compact clock-style duration: 45s, 3m 05s, 1h 12m. */
export function transferDuration(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

export function formatTransferBytes(value: number | null | undefined) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatTransferRate(bps: number | null | undefined) {
  const n = Number(bps);
  if (!Number.isFinite(n) || n <= 0) return "0 B/s";
  return `${formatTransferBytes(n)}/s`;
}
