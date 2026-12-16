import type { ClusterPersonPresenceState } from "./people-contracts.js";

/**
 * The one presence policy. The server uses it to decide each person's state and
 * the renderer uses the same rules when it has no fresh server answer yet, so
 * the activity indicator cannot disagree between screens.
 */

/** How often a signed-in client confirms it is still connected. */
export const PRESENCE_HEARTBEAT_INTERVAL_MS = 60_000;
/** A person counts as connected while their last heartbeat is newer than this.
 * Two and a half intervals tolerate one late or dropped heartbeat. */
export const PRESENCE_ONLINE_WINDOW_MS = 150_000;
/** A person who disconnected within this window shows as recently active. */
export const PRESENCE_RECENT_WINDOW_MS = 24 * 60 * 60_000;

const FOCUS_STATUSES = new Set(["focus", "busy", "dnd", "do_not_disturb"]);
const AWAY_STATUSES = new Set(["away", "idle"]);

export type ClusterPresenceSignals = {
  /** Declared availability (available, busy, focus, do_not_disturb, away) or offline. */
  status?: string | null;
  archived?: boolean | null;
  /** Invisible people read as offline to whoever receives these signals. */
  connectionVisibility?: string | null;
  /** Last heartbeat from a connected client. The only proof of a live connection. */
  lastSeenAt?: string | Date | null;
  /** Last recorded activity. It can only make someone recently active, never connected,
   * because activity can be recorded by integrations or automation on their behalf. */
  lastActivityAt?: string | Date | null;
};

export type ClusterPresenceEntry = {
  id: string;
  presence: ClusterPersonPresenceState;
  lastSeenAt: string | null;
};

export type ClusterPresenceSnapshot = {
  serverTime: string;
  heartbeatIntervalMs: number;
  people: ClusterPresenceEntry[];
};

export function presenceTimestamp(value: string | Date | null | undefined) {
  if (!value) return 0;
  const time = value instanceof Date ? value.getTime() : new Date(value).getTime();
  return Number.isFinite(time) && time > 0 ? time : 0;
}

export function isPresenceConnected(lastSeenAt: string | Date | null | undefined, now = Date.now()) {
  const seen = presenceTimestamp(lastSeenAt);
  return seen > 0 && now - seen <= PRESENCE_ONLINE_WINDOW_MS;
}

export function derivePersonPresence(signals: ClusterPresenceSignals | null | undefined, now = Date.now()): ClusterPersonPresenceState {
  if (!signals || signals.archived) return "offline";
  if (String(signals.connectionVisibility || "").toLowerCase() === "invisible") return "offline";
  const declared = String(signals.status || "").trim().toLowerCase();
  if (declared === "offline") return "offline";
  if (isPresenceConnected(signals.lastSeenAt, now)) {
    if (FOCUS_STATUSES.has(declared)) return "focus";
    if (AWAY_STATUSES.has(declared)) return "away";
    return "available";
  }
  // A declared status only describes someone who is connected. Once they leave,
  // the indicator follows their last signal instead of a stale Focus or Away.
  const lastSignal = Math.max(presenceTimestamp(signals.lastSeenAt), presenceTimestamp(signals.lastActivityAt));
  if (lastSignal > 0 && now - lastSignal <= PRESENCE_RECENT_WINDOW_MS) return "recent";
  return "offline";
}

export function personPresenceStateLabel(state: ClusterPersonPresenceState, status?: string | null) {
  const declared = String(status || "").trim().toLowerCase();
  if (state === "available") return "Available now";
  if (state === "recent") return "Recently active";
  if (state === "focus") return declared === "do_not_disturb" || declared === "dnd" ? "Do not disturb" : declared === "busy" ? "Busy" : "Focus mode";
  if (state === "away") return "Away";
  return "Offline";
}
