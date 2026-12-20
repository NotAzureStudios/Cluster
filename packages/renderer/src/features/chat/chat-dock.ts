import { useSyncExternalStore } from "react";

/* Popped-out chats, docked bottom-right. Remembered per browser so they come
   back after a reload; the newest is on the right and at most three stay open. */
export type DockedChat = { id: string; minimized: boolean };

const KEY = "cluster.chatDock";
const MAX = 3;
const listeners = new Set<() => void>();
let docked: DockedChat[] = read();

function read(): DockedChat[] {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(value) ? value.filter((item) => typeof item?.id === "string").slice(-MAX).map((item) => ({ id: item.id, minimized: Boolean(item.minimized) })) : [];
  } catch {
    return [];
  }
}

function set(next: DockedChat[]) {
  docked = next.slice(-MAX);
  try { localStorage.setItem(KEY, JSON.stringify(docked)); } catch { /* storage unavailable: keep it for this visit */ }
  for (const listener of [...listeners]) listener();
}

export function popOutChat(id: string) {
  set([...docked.filter((item) => item.id !== id), { id, minimized: false }]);
}

export function closeDockedChat(id: string) {
  set(docked.filter((item) => item.id !== id));
}

export function toggleDockedChat(id: string) {
  set(docked.map((item) => item.id === id ? { ...item, minimized: !item.minimized } : item));
}

export function clearChatDock() {
  set([]);
}

export function useChatDock() {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => docked, () => docked);
}
