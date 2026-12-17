import { useSyncExternalStore } from "react";
import { PRESENCE_ONLINE_WINDOW_MS, type ClusterPersonPresenceState, type ClusterPresenceSnapshot } from "@cluster/shared";

/**
 * Holds the server's latest presence answer, delivered with each heartbeat. Every
 * activity indicator reads from here first, so a person's dot is the same on every
 * screen and moves without waiting for the people lists to be fetched again.
 * When no fresh answer is held (signed out, offline, first load), indicators fall
 * back to the shared presence policy over whatever person data they were given.
 */

let entries = new Map<string, ClusterPersonPresenceState>();
let receivedAt = 0;
let version = 0;
let expiryTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

function notify() {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function scheduleExpiry() {
  if (expiryTimer) clearTimeout(expiryTimer);
  // A held answer older than the connection window no longer proves anything,
  // so indicators re-render and fall back instead of showing an old state.
  expiryTimer = setTimeout(() => { expiryTimer = null; notify(); }, PRESENCE_ONLINE_WINDOW_MS + 50);
}

export function applyPresenceSnapshot(snapshot: ClusterPresenceSnapshot | null | undefined) {
  if (!snapshot || !Array.isArray(snapshot.people)) return;
  const next = new Map<string, ClusterPersonPresenceState>();
  for (const person of snapshot.people) if (person?.id) next.set(String(person.id), person.presence);
  entries = next;
  receivedAt = Date.now();
  scheduleExpiry();
  notify();
}

export function clearPresenceSnapshot() {
  if (!receivedAt && !entries.size) return;
  entries = new Map();
  receivedAt = 0;
  if (expiryTimer) clearTimeout(expiryTimer);
  expiryTimer = null;
  notify();
}

/** The server's current state for this person, or null when no fresh answer is held. */
export function livePresence(userId: string | null | undefined, now = Date.now()): ClusterPersonPresenceState | null {
  if (!userId || !receivedAt || now - receivedAt > PRESENCE_ONLINE_WINDOW_MS) return null;
  return entries.get(String(userId)) ?? null;
}

export function subscribePresence(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function presenceVersion() {
  return version;
}

/** Re-renders the calling component whenever the held presence answer changes or expires. */
export function usePresenceUpdates() {
  return useSyncExternalStore(subscribePresence, presenceVersion, presenceVersion);
}
