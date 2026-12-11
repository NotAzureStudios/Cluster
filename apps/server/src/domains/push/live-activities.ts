import { calendarOccurrencesInWindow, isCancelledCalendarOccurrence, movedCalendarOccurrence } from "../planning/calendar-reminder-occurrences.js";
import { apnsTokenGone, type ApnsEnvironment, type createApnsSender } from "./apns.js";
import type { PushConfig } from "./push-routes.js";

/**
 * Meeting countdowns on the lock screen and in the Dynamic Island. Fifteen
 * minutes before an event the server starts a Live Activity on each invited
 * person's iPhone (push-to-start), switches it to "now" at the start time and
 * ends it when the event is over or cancelled. Times in the content state are
 * seconds since 2001, which is how Swift decodes a `Date`.
 */
export const LIVE_ACTIVITY_LEAD_MS = 15 * 60 * 1000;
const REFERENCE_DATE_MS = Date.UTC(2001, 0, 1);
const swiftDate = (date: Date) => (date.getTime() - REFERENCE_DATE_MS) / 1000;
const DEFAULT_LENGTH_MS = 60 * 60 * 1000;

export type MeetingOccurrence = { event: any; occurrence: Date; startsAt: Date; endsAt: Date };

/** Events (and recurring occurrences) that start within the lead window. */
export function upcomingOccurrences(events: any[], now: Date, lead = LIVE_ACTIVITY_LEAD_MS): MeetingOccurrence[] {
  const until = new Date(now.getTime() + lead);
  const found: MeetingOccurrence[] = [];
  for (const event of events) {
    if (event.allDay || event.status === "cancelled") continue;
    const length = event.endsAt ? new Date(event.endsAt).getTime() - new Date(event.startsAt).getTime() : DEFAULT_LENGTH_MS;
    const candidates = event.recurrenceRule
      ? calendarOccurrencesInWindow(event, new Date(now.getTime() - 24 * 60 * 60 * 1000), new Date(until.getTime() + 24 * 60 * 60 * 1000))
      : [new Date(event.startsAt)];
    for (const occurrence of candidates) {
      if (event.recurrenceRule && isCancelledCalendarOccurrence(event, occurrence)) continue;
      const moved = event.recurrenceRule ? movedCalendarOccurrence(event, occurrence) : null;
      const startsAt = moved?.startsAt || occurrence;
      const endsAt = moved?.endsAt || new Date(occurrence.getTime() + Math.max(length, 5 * 60 * 1000));
      if (startsAt.getTime() > now.getTime() && startsAt.getTime() <= until.getTime()) found.push({ event, occurrence, startsAt, endsAt });
    }
  }
  return found;
}

/** The URL people tap to join: the event's link, or a location that is a link. */
export function meetingJoinUrl(event: any) {
  const candidates = [event.externalUrl, event.location].map((value) => String(value || "").trim());
  return candidates.find((value) => /^https:\/\/\S+$/i.test(value)) || null;
}

export function meetingContentState(row: { startsAt: Date; endsAt: Date; phase: string }) {
  return { startsAt: swiftDate(new Date(row.startsAt)), endsAt: swiftDate(new Date(row.endsAt)), phase: row.phase };
}

export function startPayload(row: any, event: any, hidden: boolean, now: Date) {
  const title = hidden ? "Meeting" : String(event.title || "Meeting").slice(0, 120);
  return {
    aps: {
      timestamp: Math.floor(now.getTime() / 1000),
      event: "start",
      "content-state": meetingContentState(row),
      "attributes-type": "MeetingAttributes",
      attributes: {
        key: row.id,
        title,
        location: hidden ? null : (event.location && !/^https?:\/\//i.test(event.location) ? String(event.location).slice(0, 120) : null),
        joinURL: hidden ? null : meetingJoinUrl(event),
        project: hidden ? null : event.project?.name ?? null,
      },
      "stale-date": Math.floor(new Date(row.endsAt).getTime() / 1000),
      alert: { title, body: "Starting soon" },
    },
  };
}

export function updatePayload(row: any, event: "update" | "end", now: Date) {
  return {
    aps: {
      timestamp: Math.floor(now.getTime() / 1000),
      event,
      "content-state": meetingContentState(row),
      ...(event === "end" ? { "dismissal-date": Math.floor(now.getTime() / 1000) + 5 * 60 } : { "stale-date": Math.floor(new Date(row.endsAt).getTime() / 1000) }),
    },
  };
}

function parseIds(raw: unknown) {
  try { const value = JSON.parse(String(raw || "[]")); return Array.isArray(value) ? value.filter((id) => typeof id === "string") : []; } catch { return []; }
}

function declinedIds(event: any) {
  try {
    const states = JSON.parse(event.meeting?.rsvpState || "{}");
    return new Set(Object.entries(states || {}).filter(([, state]) => state === "declined").map(([id]) => id));
  } catch { return new Set<string>(); }
}

export function createLiveActivityRunner(deps: {
  prisma: any;
  sender: ReturnType<typeof createApnsSender>;
  readConfig: () => Promise<PushConfig | null>;
  sessionActive: (sessionId: string | null) => Promise<boolean>;
  wantsMeetings: (preferences: Record<string, unknown>) => boolean;
  logger?: { warn: (data: unknown, message: string) => void };
}) {
  const { prisma, sender } = deps;

  async function push(config: PushConfig, environment: string, token: string, payload: unknown, priority: 5 | 10 = 10) {
    try { return await sender.send(config, environment as ApnsEnvironment, token, payload, { pushType: "liveactivity", priority, expiresInSeconds: 60 * 60 }); }
    catch (error) { deps.logger?.warn(error, "Live Activity push failed"); return { status: 0, reason: "UNREACHABLE" }; }
  }

  async function startDue(config: PushConfig, now: Date) {
    const horizon = new Date(now.getTime() + LIVE_ACTIVITY_LEAD_MS);
    const events = await prisma.calendarEvent.findMany({
      where: { status: { not: "cancelled" }, allDay: false, OR: [{ startsAt: { gt: now, lte: horizon } }, { recurrenceRule: { not: null }, startsAt: { lte: horizon } }] },
      include: { project: { select: { name: true } }, meeting: { select: { rsvpState: true } }, occurrenceExceptions: true },
      take: 500,
    });
    let started = 0;
    for (const item of upcomingOccurrences(events, now)) {
      const declined = declinedIds(item.event);
      const people = [...new Set([item.event.ownerId, ...parseIds(item.event.attendeeIds)].filter(Boolean))].filter((id) => !declined.has(id));
      if (!people.length) continue;
      const devices = await prisma.pushDevice.findMany({ where: { userId: { in: people }, disabledAt: null, liveActivityToken: { not: null } }, include: { user: { select: { preferences: true, archived: true, accountState: true } } } });
      for (const device of devices) {
        if (device.user?.archived || device.user?.accountState !== "ACTIVE") continue;
        let preferences: Record<string, unknown> = {};
        try { preferences = JSON.parse(device.user?.preferences || "{}") || {}; } catch {}
        if (!deps.wantsMeetings(preferences) || !(await deps.sessionActive(device.sessionId))) continue;
        const existing = await prisma.liveActivity.findUnique({ where: { pushDeviceId_calendarEventId_occurrenceStartsAt: { pushDeviceId: device.id, calendarEventId: item.event.id, occurrenceStartsAt: item.occurrence } } });
        if (existing) continue;
        const row = await prisma.liveActivity.create({ data: { userId: device.userId, pushDeviceId: device.id, calendarEventId: item.event.id, occurrenceStartsAt: item.occurrence, startsAt: item.startsAt, endsAt: item.endsAt, phase: "upcoming" } });
        const result = await push(config, device.environment, device.liveActivityToken, startPayload(row, item.event, config.previews === "hidden", now));
        if (result.status === 200) started += 1;
        else if (apnsTokenGone(result)) await prisma.pushDevice.update({ where: { id: device.id }, data: { liveActivityToken: null } });
      }
    }
    return started;
  }

  async function advance(config: PushConfig, now: Date) {
    const rows = await prisma.liveActivity.findMany({ where: { phase: { in: ["upcoming", "live"] } }, include: { device: true, event: { select: { status: true, occurrenceExceptions: true, recurrenceRule: true } } }, take: 1000 });
    let changed = 0;
    for (const row of rows) {
      const cancelled = !row.event || row.event.status === "cancelled" || (row.event.recurrenceRule && isCancelledCalendarOccurrence(row.event, new Date(row.occurrenceStartsAt)));
      const next = cancelled || new Date(row.endsAt) <= now ? "ended" : new Date(row.startsAt) <= now ? "live" : row.phase;
      if (next === row.phase) continue;
      await prisma.liveActivity.update({ where: { id: row.id }, data: { phase: next } });
      changed += 1;
      if (!row.updateToken || !row.device || row.device.disabledAt) continue;
      const result = await push(config, row.device.environment, row.updateToken, updatePayload({ ...row, phase: next }, next === "ended" ? "end" : "update", now), next === "ended" ? 10 : 5);
      if (apnsTokenGone(result)) await prisma.liveActivity.update({ where: { id: row.id }, data: { updateToken: null } });
    }
    await prisma.liveActivity.deleteMany({ where: { phase: "ended", updatedAt: { lt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) } } });
    return changed;
  }

  return {
    async run(now = new Date()) {
      const config = await deps.readConfig();
      if (!config) return { started: 0, changed: 0 };
      return { started: await startDue(config, now), changed: await advance(config, now) };
    },
  };
}
