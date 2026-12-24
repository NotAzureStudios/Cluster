import { useMemo, useSyncExternalStore } from "react";
import { createClusterLatestResponse } from "../../components/cluster-action-flight";
import { createNavigationState, navigationHash } from "../../core/navigation";
import { clearFinishedUploads, getFinishedUploads, getLiveUploads, subscribeLiveUploads } from "../../core/live-uploads";
import { cancelBrowserDownload, getBrowserDownloadSnapshot, pauseBrowserDownload, removeBrowserDownloadHandoff, resumeBrowserDownload, subscribeBrowserDownloads } from "../../core/browser-download-transfers";
import { discardOfflineUpload, getOfflineSyncSnapshot, pauseOfflineUpload, resumeOfflineUpload, retryAllOfflineFailures, retryOfflineUpload, subscribeOfflineSync } from "../../core/offline-runtime";
import {
  cancelNativeTransfer, claimNativeTransferQueue, getNativeTransferQueueStatus, getNativeTransfers, openNativeTransferResult,
  pauseNativeTransfer, removeNativeTransfer, resumeNativeTransfer, retryAllNativeTransfers, retryNativeTransfer, subscribeNativeTransfers,
  type ClusterNativeTransfer, type ClusterNativeTransferQueueStatus,
} from "../../core/desktop";
import { appendTransferTelemetry, EMPTY_TRANSFER_TELEMETRY, type TransferTelemetry } from "../shell/transfer-telemetry";
import { buildTransferView, transferByteSnapshots, type TransferCommand, type TransferRow } from "./transfer-rows";

type Activity = { native: ClusterNativeTransfer[]; queueStatus: ClusterNativeTransferQueueStatus | null; telemetry: TransferTelemetry };

let activity: Activity = { native: [], queueStatus: null, telemetry: EMPTY_TRANSFER_TELEMETRY };
const listeners = new Set<() => void>();
let stopSources: (() => void) | null = null;
const nativeRefreshGeneration = createClusterLatestResponse();

function emit() { for (const listener of listeners) listener(); }
function set(next: Partial<Activity>) { activity = { ...activity, ...next }; emit(); }

/** Record one speed sample from every byte counter this window can see. */
function sample() {
  const telemetry = appendTransferTelemetry(activity.telemetry, transferByteSnapshots({
    live: getLiveUploads(), downloads: getBrowserDownloadSnapshot(), native: activity.native,
  }), Date.now());
  if (telemetry !== activity.telemetry) set({ telemetry });
}

function anythingMoving() {
  return getLiveUploads().some((upload) => upload.phase === "staging")
    || getBrowserDownloadSnapshot().some((download) => download.state === "saving" || download.state === "retrying")
    || activity.native.some((transfer) => transfer.state === "running");
}

export function refreshNativeTransfers() {
  const request = nativeRefreshGeneration.next();
  void getNativeTransfers().then((items) => {
    if (!nativeRefreshGeneration.isCurrent(request)) return;
    activity = { ...activity, native: items || [] };
    sample();
    emit();
  }).catch(() => {
    // An unavailable native bridge should not affect browser-only transfers.
  });
  void getNativeTransferQueueStatus().then((status) => {
    if (nativeRefreshGeneration.isCurrent(request)) set({ queueStatus: status || null });
  }).catch(() => {
    if (nativeRefreshGeneration.isCurrent(request)) set({ queueStatus: null });
  });
}

function startSources() {
  refreshNativeTransfers();
  const unsubscribeNative = subscribeNativeTransfers((event) => {
    // The native broker pushes the authoritative snapshot with each change.
    // A late list reply must never overwrite a newer push.
    nativeRefreshGeneration.invalidate();
    activity = { ...activity, native: event.items || [], queueStatus: event.queueStatus || activity.queueStatus };
    sample();
    emit();
  });
  const unsubscribeLive = subscribeLiveUploads(sample);
  const unsubscribeDownloads = subscribeBrowserDownloads(sample);
  // Stalls must read as 0 B/s, so keep sampling once a second while bytes move.
  const ticker = window.setInterval(() => { if (anythingMoving()) sample(); }, 1000);
  return () => {
    nativeRefreshGeneration.invalidate();
    unsubscribeNative(); unsubscribeLive(); unsubscribeDownloads();
    window.clearInterval(ticker);
  };
}

function subscribeActivity(listener: () => void) {
  listeners.add(listener);
  if (!stopSources) stopSources = startSources();
  return () => {
    listeners.delete(listener);
    if (!listeners.size && stopSources) { stopSources(); stopSources = null; }
  };
}
function getActivity() { return activity; }

const SERVER_HOLD_STATES = ["maintenance", "draining", "restarting", "restoring", "recovery", "read-only", "offline", "unreachable", "incompatible"];

/** Every transfer this window knows about, with live speed and time remaining. */
export function useTransferCenter() {
  const state = useSyncExternalStore(subscribeActivity, getActivity, getActivity);
  const offline = useSyncExternalStore(subscribeOfflineSync, getOfflineSyncSnapshot, getOfflineSyncSnapshot);
  const downloads = useSyncExternalStore(subscribeBrowserDownloads, getBrowserDownloadSnapshot, getBrowserDownloadSnapshot);
  const live = useSyncExternalStore(subscribeLiveUploads, getLiveUploads, getLiveUploads);
  const finished = useSyncExternalStore(subscribeLiveUploads, getFinishedUploads, getFinishedUploads);
  const serverHeld = !offline.online || !offline.serverReachable || SERVER_HOLD_STATES.includes(String(offline.serverState || "").toLowerCase());
  const view = useMemo(() => buildTransferView({ live, finished, queued: offline.uploads, downloads, native: state.native, serverHeld }, state.telemetry, Date.now()),
    [live, finished, offline.uploads, downloads, state.native, state.telemetry, serverHeld]);
  const queueStatus = state.queueStatus;
  return {
    ...view,
    points: state.telemetry.points,
    serverHeld,
    queueStatus,
    journalInvalid: queueStatus?.blockedReason === "journal-invalid",
    journalWriteFailed: queueStatus?.blockedReason === "journal-write-failed",
    standby: queueStatus?.blockedReason === "owned-by-another-window" || state.native.some((item) => item.ownedByAnotherWindow),
  };
}

export type TransferCenter = ReturnType<typeof useTransferCenter>;

export function transferCommandLabel(row: TransferRow, command: TransferCommand) {
  return row.labels?.[command] || { pause: "Pause", resume: "Resume", retry: "Retry", cancel: "Cancel", remove: "Remove", open: "Open" }[command];
}

/** Runs inside the user's click so OS actions (Open) keep their gesture. */
export function runTransferCommand(row: TransferRow, command: TransferCommand): unknown {
  const id = row.sourceId;
  switch (row.source) {
    case "upload":
      if (command === "pause") return pauseOfflineUpload(id);
      break;
    case "uploaded":
      if (command === "remove") return clearFinishedUploads(id);
      break;
    case "queued-upload":
      if (command === "pause") return pauseOfflineUpload(id);
      if (command === "resume") return resumeOfflineUpload(id);
      if (command === "retry") return retryOfflineUpload(id);
      if (command === "remove") return discardOfflineUpload(id);
      break;
    case "browser-download":
      if (command === "pause") return pauseBrowserDownload(id);
      if (command === "resume") return resumeBrowserDownload(id);
      if (command === "cancel") return cancelBrowserDownload(id);
      if (command === "remove") return removeBrowserDownloadHandoff(id);
      break;
    case "desktop":
      if (command === "pause") return pauseNativeTransfer(id);
      if (command === "resume") return resumeNativeTransfer(id);
      if (command === "retry") return retryNativeTransfer(id);
      if (command === "cancel") return cancelNativeTransfer(id);
      if (command === "remove") return removeNativeTransfer(id);
      if (command === "open") return openNativeTransferResult(id);
      break;
  }
  throw new Error(`${command} is not available for this transfer.`);
}

/** Each transport retries only its own failures; browser-only sessions never call Desktop. */
export async function retryAllTransfers(center: TransferCenter) {
  const attempts: Array<Promise<unknown>> = [];
  if (center.attention.some((row) => row.source === "queued-upload")) attempts.push(retryAllOfflineFailures());
  if (center.attention.some((row) => row.source === "desktop")) attempts.push(retryAllNativeTransfers());
  const results = await Promise.allSettled(attempts);
  const failures = results.filter((item): item is PromiseRejectedResult => item.status === "rejected");
  if (failures.length) throw new Error(failures.map((item) => item.reason instanceof Error ? item.reason.message : String(item.reason)).join(" · "));
}

export async function clearCompletedTransfers(center: TransferCenter) {
  await Promise.allSettled(center.done.filter((row) => row.commands.includes("remove")).map((row) => runTransferCommand(row, "remove")));
}

/** Take over a Desktop queue owned by another window, or reopen a journal after a write failure. */
export async function reclaimNativeQueue(reason: "standby" | "journal") {
  const result = await claimNativeTransferQueue();
  if (!result?.writable) {
    throw new Error(reason === "journal"
      ? "The journal still cannot be reopened safely. Check local storage before retrying."
      : result?.blockedReason === "journal-invalid"
        ? "The local transfer journal is invalid. Cluster has preserved the file for manual repair and will not overwrite it."
        : "Another Desktop process still owns this transfer queue. Its transfers have not been interrupted.");
  }
  refreshNativeTransfers();
}

/** Cluster's apps and plugins, beside what's moving. */
export function openDownloadsPage() {
  window.location.hash = navigationHash(createNavigationState("downloads"));
}
export function openTransfersPage() {
  window.location.hash = navigationHash(createNavigationState("transfers"));
}
