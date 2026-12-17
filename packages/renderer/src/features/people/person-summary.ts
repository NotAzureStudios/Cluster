import { derivePersonPresence, personPresenceStateLabel, type ClusterPersonPresenceState, type ClusterPersonStatusSummary, type ClusterPersonSummary } from "@cluster/shared";
import { livePresence } from "../../core/presence-store";

export function personDisplayName(person?: Partial<Pick<ClusterPersonSummary, "preferredName" | "displayName" | "username">> | null) {
  return String(person?.preferredName || person?.displayName || person?.username || "Unassigned");
}

export function personInitial(person?: Partial<Pick<ClusterPersonSummary, "preferredName" | "displayName" | "username">> | null) {
  return personDisplayName(person).slice(0, 1).toUpperCase();
}

export function personLocalTime(timezone?: string | null, now = new Date()) {
  const zone = String(timezone || "").trim();
  if (!zone) return null;
  try {
    return new Intl.DateTimeFormat(undefined, { timeZone: zone, weekday: "short", hour: "numeric", minute: "2-digit" }).format(now);
  } catch {
    return null;
  }
}

type PersonPresenceInput = Partial<Pick<ClusterPersonSummary, "id" | "status" | "archived" | "lastSeenAt" | "lastActivityAt">> & { connectionVisibility?: string | null };

/**
 * One answer for every activity indicator: the server's live presence when this
 * client holds a fresh one, otherwise the shared presence policy applied to the
 * person data the caller has.
 */
export function personPresence(person?: PersonPresenceInput | null, now = Date.now()): ClusterPersonPresenceState {
  if (!person || person.archived) return "offline";
  const live = livePresence(person.id, now);
  if (live) return live;
  return derivePersonPresence(person, now);
}

export function personPresenceLabel(person?: PersonPresenceInput | null, now = Date.now()) {
  return personPresenceStateLabel(personPresence(person, now), person?.status);
}

export function personCapacityLabel(hours?: number | null) {
  if (hours == null) return "Capacity unset";
  if (hours >= 36) return `${hours}h/week`;
  if (hours >= 20) return `${hours}h/week · part-time`;
  return `${hours}h/week · limited`;
}

function workingHoursState(person?: Partial<ClusterPersonSummary> | null, now = new Date()): "inside" | "outside" | "unknown" {
  const hours = person?.workingHours;
  if (!hours || typeof hours !== "object") return "unknown";
  const days = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
  const configured = days.some((day) => Array.isArray(hours[day]) && (hours[day] || []).length > 0);
  if (!configured) return "unknown";
  const timeZone = String(hours.timezone || person?.timezone || "").trim();
  if (!timeZone) return "unknown";
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const weekday = String(parts.find((part) => part.type === "weekday")?.value || "").toLowerCase() as typeof days[number];
    const hour = String(parts.find((part) => part.type === "hour")?.value || "00").padStart(2, "0");
    const minute = String(parts.find((part) => part.type === "minute")?.value || "00").padStart(2, "0");
    const localClock = `${hour}:${minute}`;
    const intervals = Array.isArray(hours[weekday]) ? hours[weekday] || [] : [];
    return intervals.some((interval) => interval && interval.start <= localClock && localClock < interval.end) ? "inside" : "outside";
  } catch {
    return "unknown";
  }
}

export function personStatusSummary(person?: Partial<ClusterPersonSummary> | null, now = new Date()): ClusterPersonStatusSummary {
  const presence = personPresence(person, now.getTime());
  const capacityHours = person?.capacityHours ?? null;
  const workingState = workingHoursState(person, now);
  const availability = person?.archived || presence === "offline"
    ? "unavailable"
    : presence === "focus"
      ? "focus"
      : presence === "away" || presence === "recent"
        ? "away"
        : workingState === "outside"
          ? "limited"
        : capacityHours != null && capacityHours < 20
          ? "limited"
          : "available";
  const availabilityLabel = availability === "available"
    ? "Available"
    : availability === "focus"
      ? "Focus mode"
      : availability === "away"
        ? presence === "recent" ? "Recently active" : "Away"
        : availability === "limited"
          ? workingState === "outside" ? "Outside working hours" : "Limited capacity"
          : "Unavailable";
  return {
    presence,
    presenceLabel: personPresenceLabel(person, now.getTime()),
    availability,
    availabilityLabel,
    localTimeLabel: personLocalTime(person?.timezone, now),
    capacityLabel: personCapacityLabel(capacityHours),
  };
}

export function personMetaLabel(person: ClusterPersonSummary, options: { localTime?: boolean; capacity?: boolean; role?: boolean } = {}) {
  const summary = personStatusSummary(person);
  return [
    options.role !== false ? person.title || person.department || person.teamName || null : null,
    summary.availabilityLabel,
    options.localTime !== false ? summary.localTimeLabel : null,
    // Unset fields are left out, never shown as "unset".
    options.capacity && person.capacityHours != null ? summary.capacityLabel : null,
  ].filter(Boolean).join(" · ");
}
