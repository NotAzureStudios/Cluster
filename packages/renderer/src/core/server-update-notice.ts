import { useSyncExternalStore } from "react";
import { api } from "./api";
import { APP_VERSION } from "./version";

/**
 * Where a Server update stands, polled once for the whole app: the sidebar
 * footer, the restart banner and the "updating" screen all read this.
 * Admins hear about every state; everyone else only about Cluster going
 * offline (a restart in the next day, or one under way).
 */
export type ServerUpdateNotice = {
  admin: boolean;
  state: "none" | "current" | "available" | "downloading" | "ready" | "scheduled" | "installing" | "attention";
  release: string | null;
  installAt: string | null;
  step: string | null;
  progress: number | null;
  message: string | null;
};

type Snapshot = {
  notice: ServerUpdateNotice | null;
  /** The server went away while an update was due: it's installing. */
  updating: boolean;
};

const MINUTE = 60_000;
let snapshot: Snapshot = { notice: null, updating: false };
const listeners = new Set<() => void>();
let timer: number | null = null;
let started = false;

function publish(next: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of [...listeners]) listener();
}

/** An outage now is the update itself: installing, or a restart due within five minutes. */
function outageExpected(notice: ServerUpdateNotice | null, now = Date.now()) {
  if (!notice) return false;
  if (notice.state === "installing") return true;
  return notice.state === "scheduled" && notice.installAt != null && Date.parse(notice.installAt) - now < 5 * MINUTE;
}

function nextDelay() {
  if (snapshot.updating) return 5_000;
  const notice = snapshot.notice;
  if (!notice) return MINUTE;
  if (notice.state === "installing" || notice.state === "downloading") return 10_000;
  if (notice.state === "scheduled" && notice.installAt && Date.parse(notice.installAt) - Date.now() < 30 * MINUTE) return 20_000;
  return MINUTE;
}

async function poll() {
  if (snapshot.updating) {
    // Wait for the server to come back; a new version means a new web app to load.
    try {
      const health = await api<{ ok?: boolean; version?: string }>("/health");
      if (health?.ok) {
        if (health.version && health.version !== APP_VERSION) { window.location.reload(); return; }
        publish({ updating: false });
      }
    } catch { /* still updating */ }
  } else {
    try {
      publish({ notice: await api<ServerUpdateNotice>("/api/server/update-notice") });
    } catch (error) {
      const status = (error as { status?: number })?.status;
      // No answer at all while an update was due: show the updating screen.
      if ((!status || status >= 500) && outageExpected(snapshot.notice)) publish({ updating: true });
    }
  }
  schedule();
}

function schedule() {
  if (timer != null) window.clearTimeout(timer);
  timer = window.setTimeout(() => void poll(), nextDelay());
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  void poll();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") void poll(); });
  window.addEventListener("online", () => void poll());
}

/** Check now, e.g. after an admin starts a download or an install. */
export function refreshServerUpdateNotice() {
  if (started) void poll();
}

export function useServerUpdateNotice(): Snapshot {
  start();
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => snapshot, () => snapshot);
}

/** "3:00 AM", "tomorrow 3:00 AM", "Sun 3:00 AM", or "in 12 min" when it's close. */
export function describeInstallTime(installAt: string, now = Date.now()) {
  const at = new Date(installAt);
  const minutes = Math.round((at.getTime() - now) / MINUTE);
  if (minutes <= 1) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const today = new Date(now);
  const tomorrow = new Date(now + 24 * 60 * MINUTE);
  if (at.toDateString() === today.toDateString()) return `at ${time}`;
  if (at.toDateString() === tomorrow.toDateString()) return `tomorrow at ${time}`;
  return `${at.toLocaleDateString([], { weekday: "short" })} at ${time}`;
}
