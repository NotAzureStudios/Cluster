import { useSyncExternalStore } from "react";
import {
  clockFormatHour12,
  normalizeClockFormat,
  normalizeWeekStartPreference,
  resolveFirstDayOfWeek,
  type ClockFormat,
  type WeekStartDay,
  type WeekStartPreference,
} from "@cluster/shared";

/*
 * The one place the app reads a person's clock (12 or 24-hour) and first day
 * of the week. ClusterApplication sets both from the signed-in person's
 * preferences; everything else reads them from here.
 *
 * Clock: installClockPreference() makes every Intl.DateTimeFormat and every
 * Date#toLocale*String call use the chosen clock, unless the caller already
 * picked one with hour12 or hourCycle (internal parsing pins "h23", so it is
 * never changed). That is how the choice reaches every time shown without each
 * screen having to remember it. Native <input type="time"> fields follow the
 * operating system, which browsers do not let a page change.
 *
 * Week: firstDayOfWeek(), startOfWeek() and weekdayOrder() are what calendars,
 * week ranges and pickers use to lay out a week.
 */

let clockFormat: ClockFormat = "auto";
let hour12: boolean | undefined;
let weekStartPreference: WeekStartPreference = "auto";
let studioWeekStartsMonday: boolean | undefined;
let weekStartDay: WeekStartDay = resolveFirstDayOfWeek("auto");
let version = 0;
let notifyQueued = false;
const listeners = new Set<() => void>();

type DateTimePreferenceSource = {
  userClockFormat?: unknown;
  userWeekStart?: unknown;
  calendarWeekStartsMonday?: unknown;
} | null | undefined;

function queueNotify() {
  version += 1;
  if (notifyQueued) return;
  notifyQueued = true;
  // Settings can be applied while React renders; listeners run afterwards.
  queueMicrotask(() => {
    notifyQueued = false;
    for (const listener of listeners) listener();
  });
}

/** Apply the signed-in person's choices. Safe to call on every render. */
export function configureDateTimePreferences(settings: DateTimePreferenceSource) {
  const nextClock = normalizeClockFormat(settings?.userClockFormat);
  const nextWeek = normalizeWeekStartPreference(settings?.userWeekStart);
  const nextStudio = typeof settings?.calendarWeekStartsMonday === "boolean" ? settings.calendarWeekStartsMonday : undefined;
  if (nextClock === clockFormat && nextWeek === weekStartPreference && nextStudio === studioWeekStartsMonday) return;
  clockFormat = nextClock;
  hour12 = clockFormatHour12(nextClock);
  weekStartPreference = nextWeek;
  studioWeekStartsMonday = nextStudio;
  weekStartDay = resolveFirstDayOfWeek(nextWeek, nextStudio);
  queueNotify();
}

export function currentClockFormat(): ClockFormat {
  return clockFormat;
}

/** `hour12` for Intl options; undefined follows the locale. */
export function clockHour12(): boolean | undefined {
  return hour12;
}

/** Add the person's clock to Intl options unless the caller chose one already. */
export function withClockPreference(options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions | undefined {
  if (hour12 === undefined) return options;
  if (options && typeof options === "object" && (options.hour12 !== undefined || options.hourCycle !== undefined)) return options;
  return { ...(options && typeof options === "object" ? options : {}), hour12 };
}

/** Show a stored "HH:MM" wall-clock value (like working hours) in the person's clock. */
export function formatClockTime(value: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return value;
  const date = new Date(2000, 0, 1, Number(match[1]), Number(match[2]));
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleTimeString(undefined, withClockPreference({ hour: "numeric", minute: "2-digit" }));
}

const INSTALLED = Symbol.for("cluster.clockPreference.installed");

/** Route all date formatting through the clock preference. Runs once per page. */
export function installClockPreference() {
  const host = globalThis as typeof globalThis & { [INSTALLED]?: boolean };
  if (host[INSTALLED] || typeof Intl === "undefined" || typeof Intl.DateTimeFormat !== "function") return;
  host[INSTALLED] = true;

  const NativeDateTimeFormat = Intl.DateTimeFormat;
  const DateTimeFormat = function DateTimeFormat(locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    return new NativeDateTimeFormat(locales, withClockPreference(options));
  } as unknown as typeof Intl.DateTimeFormat;
  Object.defineProperty(DateTimeFormat, "prototype", { value: NativeDateTimeFormat.prototype });
  Object.defineProperty(DateTimeFormat, "supportedLocalesOf", {
    value: NativeDateTimeFormat.supportedLocalesOf.bind(NativeDateTimeFormat),
    writable: true,
    configurable: true,
  });
  Object.defineProperty(Intl, "DateTimeFormat", { value: DateTimeFormat, writable: true, configurable: true });

  for (const key of ["toLocaleString", "toLocaleTimeString", "toLocaleDateString"] as const) {
    const native = Date.prototype[key] as (this: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) => string;
    Object.defineProperty(Date.prototype, key, {
      value: function (this: Date, locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
        return native.call(this, locales, withClockPreference(options));
      },
      writable: true,
      configurable: true,
    });
  }
}

export function currentWeekStartPreference(): WeekStartPreference {
  return weekStartPreference;
}

/** First day of the week as a Date#getDay() index (0 Sunday, 1 Monday, 6 Saturday). */
export function firstDayOfWeek(): WeekStartDay {
  return weekStartDay;
}

/** Position of a date within its week, 0 to 6, counted from the first day of the week. */
export function dayOfWeekPosition(value: Date): number {
  return (value.getDay() - weekStartDay + 7) % 7;
}

/** Midnight on the first day of the week that holds `value`. */
export function startOfWeek(value: Date = new Date()): Date {
  const date = new Date(value);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - dayOfWeekPosition(date), 0, 0, 0, 0);
}

/** Date#getDay() indexes in display order, starting with the first day of the week. */
export function weekdayOrder(): number[] {
  return Array.from({ length: 7 }, (_, offset) => (weekStartDay + offset) % 7);
}

/** Weekday names in display order. 2023-01-01 was a Sunday. */
export function weekdayLabels(width: "long" | "short" | "narrow" = "short"): string[] {
  return weekdayOrder().map((day) => new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: width }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function snapshot() {
  return version;
}

/** Re-render when the clock or week start changes. Returns a change counter for memo keys. */
export function useDateTimePreferences(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
