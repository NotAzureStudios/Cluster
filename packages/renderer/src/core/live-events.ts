import { useEffect, useRef, useState } from "react";
import { api } from "./api";

/**
 * Live events from the server's notification stream (chat messages, ticket
 * changes, new notifications), passed around the app as window events so any
 * page or badge can react without its own connection.
 */
export type LiveEventType = "chat" | "tickets" | "notification" | "chat-read";
type LiveDetail = { type: LiveEventType; payload: any };

export function emitLive(type: LiveEventType, payload: unknown) {
  window.dispatchEvent(new CustomEvent<LiveDetail>("cluster:live", { detail: { type, payload } }));
}

export function useLiveEvent(types: LiveEventType[], handler: (type: LiveEventType, payload: any) => void) {
  const latest = useRef(handler);
  latest.current = handler;
  const key = types.join(",");
  useEffect(() => {
    const listener = (event: Event) => {
      const detail = (event as CustomEvent<LiveDetail>).detail;
      if (detail && key.split(",").includes(detail.type)) latest.current(detail.type, detail.payload);
    };
    window.addEventListener("cluster:live", listener);
    return () => window.removeEventListener("cluster:live", listener);
  }, [key]);
}

/** A badge count read from a summary endpoint's `total`, kept current by live events. */
export function useLiveCount(path: string, types: LiveEventType[], enabled = true) {
  const [count, setCount] = useState(0);
  const timer = useRef(0);
  const refresh = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void api<{ total: number }>(path).then((value) => setCount(Number(value.total) || 0)).catch(() => undefined); }, 250);
  };
  useEffect(() => {
    if (!enabled) { setCount(0); return; }
    refresh();
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    const poll = window.setInterval(onVisible, 120_000);
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(poll); window.clearTimeout(timer.current); document.removeEventListener("visibilitychange", onVisible); };
  }, [path, enabled]);
  useLiveEvent(types, () => { if (enabled) refresh(); });
  return count;
}
