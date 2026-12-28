import { useEffect, useRef, useState } from "react";
import type { NotificationItem, NotificationSummary } from "@cluster/shared";
import { api, API_URL, queryApi } from "../../core/api";
import { emitLive } from "../../core/live-events";
import { reconnectBackoffDelay } from "../../core/reconnect-backoff";
import { clearToasts } from "../../core/toasts";
import type { NotificationSeverity } from "../application/application-models";
import { CLUSTER_LIVE_NOTIFICATION_EVENT, CLUSTER_NOTIFICATION_READ_STATE_EVENT } from "./notification-events";

/** Focus, waking and coming back online often happen together. */
const MIN_CATCH_UP_GAP_MS = 10_000;

/** The app's one live connection: the bell's count, and each new notification as it happens.
 *  If the connection drops, the list catches it up; nothing old is announced twice. */
export function useNotificationBell({ enabled, background, userId, onAnnounce }: { enabled: boolean; /** Keep listening while the window is hidden. */ background: boolean; userId: string; onAnnounce: (item: NotificationItem) => void }) {
  const [count, setCount] = useState(0);
  const [severity, setSeverity] = useState<NotificationSeverity>("info");
  const announceRef = useRef(onAnnounce);
  announceRef.current = onAnnounce;

  useEffect(() => {
    if (!enabled) { setCount(0); setSeverity("info"); clearToasts(); return; }
    let alive = true, source: EventSource | null = null, live = false, attempts = 0;
    let countRequest = 0, primed = false, caughtUpAt = 0;
    const timers = { reconnect: 0, catchUp: 0, count: 0 };
    const seen = new Set<string>();
    const awake = () => alive && navigator.onLine && (background || document.visibilityState === "visible");
    const later = (name: keyof typeof timers, work: () => void, delay: number) => { window.clearTimeout(timers[name]); timers[name] = window.setTimeout(work, delay); };
    // A reminder is the same notification coming back, so when it came is part of which one it is.
    const token = (item: NotificationItem) => `${item.id}:${item.escalationLevel || 0}:${item.createdAt}`;

    function announce(item: NotificationItem) {
      if (!item?.id || seen.has(token(item))) return;
      seen.add(token(item));
      window.dispatchEvent(new CustomEvent(CLUSTER_LIVE_NOTIFICATION_EVENT, { detail: item }));
      announceRef.current(item);
    }
    async function recount() {
      const ticket = ++countRequest;
      const { summary } = await queryApi<{ ok: true; summary: NotificationSummary }>("/api/notifications/summary", { force: true, staleMs: 5_000, maxAgeMs: 60_000, persist: false, tags: ["inbox", "notifications"] });
      if (!alive || ticket !== countRequest) return;
      setCount(Math.max(0, Number(summary?.unread) || 0));
      setSeverity(summary?.critical ? "critical" : summary?.high ? "important" : "info");
    }
    async function catchUp() {
      if (!awake() || Date.now() - caughtUpAt < MIN_CATCH_UP_GAP_MS) return;
      caughtUpAt = Date.now();
      void recount().catch(() => undefined);
      const page = await api<{ items: NotificationItem[] }>("/api/notifications?limit=40&includeRead=true").catch(() => null);
      if (!alive || !page) return;
      // The first look only learns what's already there.
      if (primed) [...page.items].reverse().forEach(announce); else page.items.forEach((item) => seen.add(token(item)));
      primed = true;
    }
    /** While connected this is only a safety net. */
    const schedule = () => later("catchUp", () => { void catchUp(); schedule(); }, live ? 5 * 60_000 : 60_000);

    function connect() {
      if (!awake() || source || typeof EventSource === "undefined") return;
      const stream = new EventSource(new URL(`${API_URL}/api/notifications/stream`, window.location.origin).toString(), { withCredentials: true });
      source = stream;
      const frame = (event: Event) => { try { return JSON.parse((event as MessageEvent).data); } catch { return null; } };
      stream.addEventListener("ready", () => { attempts = 0; live = true; schedule(); });
      // Chat messages and ticket changes go to whichever page or badge is listening.
      for (const type of ["chat", "tickets"] as const) stream.addEventListener(type, (event) => { const payload = frame(event); if (alive && payload) emitLive(type, payload); });
      stream.addEventListener("notification", (event) => {
        const item = frame(event) as NotificationItem | null;
        if (!alive || !item) return;
        emitLive("notification", item);
        announce(item);
        later("count", () => { void recount().catch(() => undefined); }, 250);
      });
      stream.onerror = () => {
        stream.close();
        if (source === stream) source = null;
        live = false;
        schedule();
        if (awake()) later("reconnect", connect, reconnectBackoffDelay(attempts += 1, { baseMs: 2_000, maxMs: 60_000 }));
      };
    }
    function wake() {
      if (!awake()) return;
      attempts = 0;
      void catchUp();
      schedule();
      connect();
    }
    const offline = () => { live = false; source?.close(); source = null; };
    const recountSoon = () => later("count", () => { void recount().catch(() => undefined); }, 100);

    wake();
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener(CLUSTER_NOTIFICATION_READ_STATE_EVENT, recountSoon);
    return () => {
      alive = false;
      source?.close();
      for (const timer of Object.values(timers)) window.clearTimeout(timer);
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener(CLUSTER_NOTIFICATION_READ_STATE_EVENT, recountSoon);
    };
  }, [enabled, background, userId]);
  return { count, severity };
}
