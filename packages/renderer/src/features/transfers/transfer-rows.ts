import type { ClusterNativeTransfer } from "../../core/desktop";
import type { ClusterBrowserDownloadHandoff } from "../../core/browser-download-transfers";
import type { FinishedUpload, LiveUpload } from "../../core/live-uploads";
import type { OfflineUploadRecord } from "../../core/offline-storage";
import { transferEtaSeconds, type TransferByteSnapshot, type TransferTelemetry } from "../shell/transfer-telemetry";

/** Where a transfer sits in the Steam-style queue. */
export type TransferPhase = "moving" | "processing" | "attention" | "queued" | "paused" | "done";
export type TransferCommand = "pause" | "resume" | "retry" | "cancel" | "remove" | "open";
export type TransferSource = "upload" | "uploaded" | "queued-upload" | "browser-download" | "desktop";

export type TransferRow = {
  key: string;
  source: TransferSource;
  sourceId: string;
  name: string;
  direction: "upload" | "download";
  phase: TransferPhase;
  status: string;
  note?: string;
  error?: string;
  doneBytes: number | null;
  totalBytes: number | null;
  percent: number | null;
  bps: number | null;
  eta: number | null;
  completedAt?: number;
  commands: TransferCommand[];
  /** Command label overrides, e.g. "Retry link". */
  labels?: Partial<Record<TransferCommand, string>>;
};

export type TransferSources = {
  live: readonly LiveUpload[];
  finished: readonly FinishedUpload[];
  queued: readonly OfflineUploadRecord[];
  downloads: readonly ClusterBrowserDownloadHandoff[];
  native: readonly ClusterNativeTransfer[];
  serverHeld: boolean;
};

export type TransferView = {
  rows: TransferRow[];
  current: TransferRow | null;
  moving: TransferRow[];
  attention: TransferRow[];
  upNext: TransferRow[];
  done: TransferRow[];
  downBps: number;
  upBps: number;
  peakBps: number;
  sessionDown: number;
  sessionUp: number;
  remainingBytes: number;
  eta: number | null;
  percent: number | null;
  activeCount: number;
  uploadingCount: number;
  downloadingCount: number;
};

const PHASE_ORDER: Record<TransferPhase, number> = { moving: 0, processing: 1, attention: 2, queued: 3, paused: 4, done: 5 };

function clampPercent(done: number | null, total: number | null) {
  if (done === null || total === null || total <= 0) return null;
  return Math.max(0, Math.min(100, Math.round(done / total * 100)));
}

function bytes(value: unknown) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function nativeStageLabel(transfer: ClusterNativeTransfer) {
  switch (transfer.stage || transfer.state) {
    case "finalizing-file": return "Finalizing Project file";
    case "linking-evidence": return "File saved · linking evidence";
    case "evidence-link-queued": return "File saved · evidence link queued";
    case "evidence-link-paused": return "File saved · evidence link paused";
    case "evidence-link-failed": return "File saved · evidence link needs attention";
    case "evidence-link-cancelled": return "File saved · evidence linking stopped";
    case "verifying": return "Verifying";
    case "committing": return "Committing";
    case "queued": return "Queued";
    case "running": return transfer.direction === "upload" ? "Uploading" : "Downloading";
    case "paused": return "Paused";
    case "failed": return "Failed";
    case "complete": return transfer.direction === "upload" ? "Uploaded" : "Downloaded";
    default: return String(transfer.stage || transfer.state);
  }
}

function liveRow(upload: LiveUpload): TransferRow {
  const done = upload.receivedBytes;
  const total = upload.totalBytes;
  return {
    key: `upload:${upload.id}`, source: "upload", sourceId: upload.queueId || upload.id, name: upload.fileName, direction: "upload",
    phase: upload.phase === "staging" ? "moving" : "processing",
    status: upload.phase === "staging" ? "Uploading" : "Verifying on the server",
    doneBytes: done, totalBytes: total, percent: total ? clampPercent(done, total) : 100, bps: null, eta: null,
    commands: upload.pausable && upload.phase === "staging" ? ["pause"] : [],
  };
}

function finishedRow(upload: FinishedUpload): TransferRow {
  return {
    key: `uploaded:${upload.id}`, source: "uploaded", sourceId: upload.id, name: upload.fileName, direction: "upload",
    phase: "done", status: "Uploaded", doneBytes: upload.totalBytes, totalBytes: upload.totalBytes, percent: 100,
    bps: null, eta: null, completedAt: upload.completedAt, commands: ["remove"],
  };
}

function queuedRow(upload: OfflineUploadRecord, serverHeld: boolean): TransferRow {
  const base = {
    key: `queued:${upload.id}`, source: "queued-upload" as const, sourceId: upload.id, name: upload.fileName, direction: "upload" as const,
    doneBytes: null, totalBytes: bytes(upload.sizeBytes), percent: null, bps: null, eta: null,
  };
  switch (upload.status) {
    case "pending": {
      const waiting = Boolean(upload.lastError);
      return { ...base, phase: "queued", status: waiting ? "Waiting to reconnect" : serverHeld ? "Held until the server is reachable" : "Queued",
        note: waiting ? upload.lastError || undefined : undefined,
        commands: waiting && !serverHeld ? ["pause", "retry", "remove"] : ["pause", "remove"], labels: { retry: "Retry now" } };
    }
    case "uploading":
      return { ...base, phase: "moving", status: "Uploading", commands: ["pause"] };
    case "paused":
      return { ...base, phase: "paused",
        status: upload.pauseReason === "auth" ? "Sign in again to resume" : upload.pauseReason === "compatibility" ? "Paused · server changed" : "Paused",
        note: upload.pauseReason === "manual" ? undefined : upload.lastError || undefined,
        commands: upload.pauseReason === "manual" ? ["resume", "remove"] : ["remove"] };
    default:
      return { ...base, phase: "attention", status: "Upload failed", error: upload.lastError || undefined,
        note: "The local file is kept until you remove it.", commands: serverHeld ? ["remove"] : ["retry", "remove"] };
  }
}

function downloadRow(download: ClusterBrowserDownloadHandoff): TransferRow {
  const done = bytes(download.receivedBytes);
  const total = bytes(download.totalBytes) || null;
  const base = {
    key: `download:${download.id}`, source: "browser-download" as const, sourceId: download.id, name: download.fileName, direction: "download" as const,
    doneBytes: done, totalBytes: total, percent: clampPercent(done, total), bps: null, eta: null,
  };
  switch (download.state) {
    case "queued": return { ...base, phase: "queued", status: "Waiting for a download slot", commands: ["cancel"] };
    case "saving": return { ...base, phase: "moving", status: "Downloading", commands: ["pause", "cancel"] };
    case "retrying": return { ...base, phase: "moving", status: `Reconnecting · attempt ${download.retryCount || 1}`, commands: ["pause", "cancel"] };
    case "verifying": return { ...base, phase: "processing", status: "Verifying", commands: ["cancel"] };
    case "paused": return { ...base, phase: "paused", status: "Paused", note: "Resumes while this window stays open.", commands: ["resume", "cancel"] };
    case "completed": return { ...base, phase: "done", status: "Downloaded", percent: 100, completedAt: download.startedAt,
      note: download.integrity === "sha256" ? "SHA-256 verified" : undefined, commands: ["remove"] };
    case "saved": return { ...base, phase: "done", status: "Saved by your browser", note: "Check your browser's downloads.", completedAt: download.startedAt, commands: ["remove"] };
    case "handed-off": return { ...base, phase: "done", status: "Handed to your browser", note: "Your browser manages this download.", completedAt: download.startedAt, commands: ["remove"] };
    case "cancelled": return { ...base, phase: "done", status: "Cancelled", completedAt: download.startedAt, commands: ["remove"] };
    default: return { ...base, phase: "attention", status: "Download failed", error: download.error, commands: ["remove"] };
  }
}

function nativeRow(transfer: ClusterNativeTransfer): TransferRow | null {
  const evidencePending = Boolean(transfer.fileSaved && transfer.evidenceStatus && transfer.evidenceStatus !== "linked");
  if (transfer.state === "cancelled" && !(transfer.fileSaved && transfer.evidenceStatus === "cancelled")) return null;
  const total = bytes(transfer.totalBytes) || null;
  const done = bytes(transfer.transferredBytes);
  const name = transfer.title || transfer.fileName || `${transfer.direction === "upload" ? "Upload" : "Download"} transfer`;
  const phase: TransferPhase = transfer.state === "running" ? "moving"
    : transfer.state === "verifying" || transfer.state === "committing" ? "processing"
    : transfer.state === "failed" ? "attention"
    : transfer.state === "queued" ? "queued"
    : transfer.state === "paused" ? "paused" : "done";
  const commands: TransferCommand[] = [];
  if (!transfer.ownedByAnotherWindow) {
    if (transfer.canPause && phase === "moving") commands.push("pause");
    if (transfer.canResume && transfer.state === "paused") commands.push("resume");
    if (transfer.canRetry && transfer.state === "failed") commands.push("retry");
    if (transfer.state === "complete" && transfer.canOpen) commands.push("open");
    if (!["complete", "cancelled"].includes(transfer.state)) commands.push("cancel");
    if (transfer.state === "complete" || (transfer.state === "cancelled" && transfer.fileSaved)) commands.push("remove");
  }
  const error = transfer.error ? (typeof transfer.error === "string" ? transfer.error : transfer.error.message) : undefined;
  const note = transfer.ownedByAnotherWindow ? "Managed by another Desktop window. This window is read-only."
    : evidencePending ? (transfer.evidenceStatus === "cancelled"
      ? "The Project file stays saved. Dismissing this entry does not delete it."
      : "The Project file is saved. Retrying only resumes the evidence link.")
    : transfer.recoveryNote;
  return {
    key: `desktop:${transfer.id}`, source: "desktop", sourceId: transfer.id, name, direction: transfer.direction,
    phase, status: nativeStageLabel(transfer), note, error,
    doneBytes: done, totalBytes: total, percent: transfer.state === "complete" ? 100 : clampPercent(done, total),
    bps: null, eta: null, completedAt: transfer.completedAt ? Date.parse(transfer.completedAt) || undefined : undefined,
    commands,
    labels: evidencePending ? { retry: "Retry link", cancel: "Stop linking", remove: "Dismiss" } : undefined,
  };
}

/** Byte counters for speed sampling; only rows that move bytes count as running. */
export function transferByteSnapshots(sources: Pick<TransferSources, "live" | "downloads" | "native">): TransferByteSnapshot[] {
  return [
    ...sources.live.map((upload) => ({ id: `upload:${upload.id}`, direction: "upload" as const, state: upload.phase === "staging" ? "running" : "processing", transferredBytes: upload.receivedBytes, totalBytes: upload.totalBytes })),
    ...sources.downloads.filter((download) => download.receivedBytes != null).map((download) => ({
      id: `download:${download.id}`, direction: "download" as const,
      state: download.state === "saving" || download.state === "retrying" ? "running" : download.state,
      transferredBytes: download.receivedBytes, totalBytes: download.totalBytes ?? null,
    })),
    ...sources.native.map((transfer) => ({ id: `desktop:${transfer.id}`, direction: transfer.direction, state: transfer.state, transferredBytes: transfer.transferredBytes ?? null, totalBytes: transfer.totalBytes ?? null })),
  ];
}

export function buildTransferView(sources: TransferSources, telemetry: TransferTelemetry, now: number): TransferView {
  // An upload sending from this window is shown once, from the live store.
  const liveQueueIds = new Set(sources.live.map((upload) => upload.queueId).filter(Boolean));
  const queued = sources.queued.filter((upload) => !liveQueueIds.has(upload.id));
  const rows = [
    ...sources.live.map(liveRow),
    ...queued.map((upload) => queuedRow(upload, sources.serverHeld)),
    ...sources.downloads.map(downloadRow),
    ...sources.native.map(nativeRow).filter((row): row is TransferRow => row !== null),
    ...sources.finished.map(finishedRow),
  ];
  const fresh = telemetry.at > 0 && now - telemetry.at < 10_000;
  for (const row of rows) {
    if (row.phase !== "moving" || !fresh) continue;
    const bps = telemetry.smoothPerItem[row.key];
    row.bps = Number.isFinite(bps) ? bps : 0;
    row.eta = transferEtaSeconds(row.totalBytes ?? undefined, row.doneBytes ?? undefined, row.bps || undefined);
  }
  rows.sort((a, b) => PHASE_ORDER[a.phase] - PHASE_ORDER[b.phase] || (b.completedAt || 0) - (a.completedAt || 0));
  const moving = rows.filter((row) => row.phase === "moving" || row.phase === "processing");
  const anyMoving = moving.some((row) => row.phase === "moving");
  const downBps = anyMoving && fresh ? telemetry.smoothDown : 0;
  const upBps = anyMoving && fresh ? telemetry.smoothUp : 0;
  const pending = rows.filter((row) => ["moving", "processing", "queued"].includes(row.phase));
  const measurable = pending.length > 0 && pending.every((row) => row.totalBytes !== null && row.totalBytes > 0);
  const totalBytes = measurable ? pending.reduce((sum, row) => sum + Number(row.totalBytes), 0) : 0;
  const doneBytes = measurable ? pending.reduce((sum, row) => sum + Math.min(Number(row.totalBytes), row.doneBytes || 0), 0) : 0;
  const remainingBytes = Math.max(0, totalBytes - doneBytes);
  const rate = downBps + upBps;
  const active = rows.filter((row) => ["moving", "processing", "queued"].includes(row.phase));
  return {
    rows,
    current: moving.find((row) => row.phase === "moving") || moving[0] || null,
    moving,
    attention: rows.filter((row) => row.phase === "attention"),
    upNext: rows.filter((row) => row.phase === "queued" || row.phase === "paused"),
    done: rows.filter((row) => row.phase === "done"),
    downBps, upBps,
    peakBps: Math.max(0, ...telemetry.points.map((point) => point.downBps + point.upBps)),
    sessionDown: telemetry.sessionDown, sessionUp: telemetry.sessionUp,
    remainingBytes,
    eta: measurable && rate > 0 && remainingBytes > 0 ? Math.ceil(remainingBytes / rate) : null,
    percent: measurable && totalBytes > 0 ? Math.round(doneBytes / totalBytes * 100) : null,
    activeCount: active.length,
    uploadingCount: active.filter((row) => row.direction === "upload").length,
    downloadingCount: active.filter((row) => row.direction === "download").length,
  };
}
