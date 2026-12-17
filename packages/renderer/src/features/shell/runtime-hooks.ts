import { useEffect, useMemo, type RefObject } from "react";
import { CLUSTER_PERSON_CHANGED_EVENT, PRESENCE_HEARTBEAT_INTERVAL_MS, type ClusterPresenceSnapshot } from "@cluster/shared";
import { api } from "../../core/api";
import { subscribeClusterCohesionEvent } from "../../core/cohesion-events";
import { applyPresenceSnapshot, clearPresenceSnapshot } from "../../core/presence-store";
import { recordPerformanceMetric } from "../../core/performance";
import { useClusterShortcuts, type ClusterShortcutDefinition } from "../../components/cluster-shortcuts";

const SCROLL_STORAGE_PREFIX = "cluster-route-scroll:";

/** Minimum gap between heartbeats sent early because the window regained focus or the network returned. */
const HEARTBEAT_RECOVERY_GAP_MS = 5_000;

/**
 * Keeps the signed-in person connected and every activity indicator current.
 * The heartbeat runs on the shared presence interval while the app is open,
 * including in the background, because an open app is a live connection.
 * Each heartbeat answers with the server's presence for the workspace.
 */
export function useUserHeartbeat(userId?: string | null) {
  useEffect(() => {
    clearPresenceSnapshot();
    if (!userId || typeof window === "undefined") return;
    let cancelled = false;
    let inFlight = false;
    let lastSentAt = 0;
    let followUpTimer = 0;
    const beat = async () => {
      if (cancelled || inFlight) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      inFlight = true;
      lastSentAt = Date.now();
      try {
        // Heartbeats change nothing the client caches, so they must not invalidate /api/me reads.
        const result = await api<{ ok?: boolean; presence?: ClusterPresenceSnapshot }>("/api/me/heartbeat", { method: "POST", skipCacheInvalidation: true });
        if (!cancelled) applyPresenceSnapshot(result?.presence);
      } catch {
        // A missed heartbeat is covered by the connection window; the next interval retries.
      } finally {
        inFlight = false;
      }
    };
    const recover = () => {
      if (document.visibilityState === "visible" && Date.now() - lastSentAt >= HEARTBEAT_RECOVERY_GAP_MS) void beat();
    };
    const refreshSoon = () => {
      // Someone's declared status changed; show it without waiting a full interval.
      if (followUpTimer) window.clearTimeout(followUpTimer);
      followUpTimer = window.setTimeout(() => { followUpTimer = 0; void beat(); }, 250);
    };
    void beat();
    const interval = window.setInterval(() => void beat(), PRESENCE_HEARTBEAT_INTERVAL_MS);
    document.addEventListener("visibilitychange", recover);
    window.addEventListener("focus", recover);
    window.addEventListener("online", recover);
    const unsubscribePersonChanges = subscribeClusterCohesionEvent(CLUSTER_PERSON_CHANGED_EVENT, refreshSoon);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      if (followUpTimer) window.clearTimeout(followUpTimer);
      document.removeEventListener("visibilitychange", recover);
      window.removeEventListener("focus", recover);
      window.removeEventListener("online", recover);
      unsubscribePersonChanges();
      clearPresenceSnapshot();
    };
  }, [userId]);
}

export function useRouteScrollRestoration(
  containerRef: RefObject<HTMLElement | null>,
  routeKey: string,
) {
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const storageKey = `${SCROLL_STORAGE_PREFIX}${routeKey}`;
    const stored = Number(window.sessionStorage.getItem(storageKey) || "0");
    const frame = window.requestAnimationFrame(() => {
      container.focus({ preventScroll: true });
      container.scrollTo({ top: Number.isFinite(stored) ? stored : 0, behavior: "auto" });
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.sessionStorage.setItem(storageKey, String(container.scrollTop));
    };
  }, [containerRef, routeKey]);
}


export function useRoutePerformance(routeKey: string) {
  useEffect(() => {
    const startedAt = performance.now();
    let secondFrame = 0;
    const markName = `cluster-route-start:${routeKey}`;
    performance.mark(markName);
    const firstFrame = window.requestAnimationFrame(() => {
      secondFrame = window.requestAnimationFrame(() => {
        const durationMs = performance.now() - startedAt;
        recordPerformanceMetric({
          name: `route ${routeKey}`,
          category: "navigation",
          durationMs,
          startedAt: Date.now() - durationMs,
          detail: { route: routeKey },
        });
        performance.clearMarks(markName);
      });
    });
    return () => {
      window.cancelAnimationFrame(firstFrame);
      if (secondFrame) window.cancelAnimationFrame(secondFrame);
      performance.clearMarks(markName);
    };
  }, [routeKey]);
}

export function useShellKeyboardShortcuts(input: {
  commandHotkey?: string;
  toggleCommand: () => void;
  closeCommand: () => void;
  closeSidebar: () => void;
  openShortcutHelp?: () => void;
  openPinnedTool?: (index: number) => void;
}) {
  const definitions = useMemo<ClusterShortcutDefinition[]>(() => {
    const shortcuts: ClusterShortcutDefinition[] = [
      { id: "shell.command-palette", label: "Open Search / Commands", shortcut: input.commandHotkey || "Ctrl+K", group: "Navigation", priority: 100, allowInEditable: true, handler: () => input.toggleCommand() },
      { id: "shell.shortcut-help", label: "Show keyboard shortcuts", shortcut: "Ctrl+/", group: "Navigation", priority: 90, handler: () => input.openShortcutHelp?.() },
      { id: "shell.escape", label: "Close the active command surface or sidebar", shortcut: "Escape", group: "Navigation", priority: 200, allowInEditable: true, handler: () => { input.closeCommand(); input.closeSidebar(); } },
    ];
    for (let index = 0; index < 9; index += 1) shortcuts.push({ id: `shell.pinned-tool-${index + 1}`, label: `Open pinned tool ${index + 1}`, shortcut: `Alt+${index + 1}`, group: "Navigation", priority: 50, handler: () => input.openPinnedTool?.(index) });
    return shortcuts;
  }, [input.commandHotkey, input.toggleCommand, input.closeCommand, input.closeSidebar, input.openShortcutHelp, input.openPinnedTool]);
  const conflicts = useClusterShortcuts(definitions);
  return { definitions, conflicts };
}
