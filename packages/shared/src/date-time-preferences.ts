/**
 * The one definition of a person's clock and week-start choices. The server's
 * preference validation, server-written times and the web/Desktop app all read
 * from here, so the choices and what "Automatic" means live in one place.
 */
export const CLOCK_FORMATS = ["auto", "12h", "24h"] as const;
export type ClockFormat = (typeof CLOCK_FORMATS)[number];

export const CLOCK_FORMAT_LABELS: Readonly<Record<ClockFormat, string>> = {
  auto: "Automatic",
  "12h": "12-hour",
  "24h": "24-hour",
};

/** Day indexes use Date#getDay(): 0 is Sunday, 1 is Monday, 6 is Saturday. */
export const WEEK_START_PREFERENCES = ["auto", "sunday", "monday", "saturday"] as const;
export type WeekStartPreference = (typeof WEEK_START_PREFERENCES)[number];
export type WeekStartDay = 0 | 1 | 6;

export const WEEK_START_LABELS: Readonly<Record<WeekStartPreference, string>> = {
  auto: "Automatic",
  sunday: "Sunday",
  monday: "Monday",
  saturday: "Saturday",
};

export function normalizeClockFormat(value: unknown): ClockFormat {
  return (CLOCK_FORMATS as readonly unknown[]).includes(value) ? (value as ClockFormat) : "auto";
}

export function normalizeWeekStartPreference(value: unknown): WeekStartPreference {
  return (WEEK_START_PREFERENCES as readonly unknown[]).includes(value) ? (value as WeekStartPreference) : "auto";
}

/** `hour12` for Intl options. Undefined means "use the locale's own clock". */
export function clockFormatHour12(format: unknown): boolean | undefined {
  const normalized = normalizeClockFormat(format);
  return normalized === "auto" ? undefined : normalized === "12h";
}

/** The locale's first day of the week, or Sunday when the runtime cannot say. */
export function localeFirstDayOfWeek(locale?: string): WeekStartDay {
  try {
    const value = new Intl.Locale(locale || Intl.DateTimeFormat().resolvedOptions().locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay?: number };
      weekInfo?: { firstDay?: number };
    };
    const firstDay = (typeof value.getWeekInfo === "function" ? value.getWeekInfo() : value.weekInfo)?.firstDay;
    // Intl numbers days 1 (Monday) to 7 (Sunday).
    if (firstDay === 1) return 1;
    if (firstDay === 6) return 6;
    return 0;
  } catch {
    return 0;
  }
}

/**
 * Resolve the first day of the week. "Automatic" follows the studio's Calendar
 * setting when an administrator has set it, otherwise the locale.
 */
export function resolveFirstDayOfWeek(
  preference: unknown,
  studioWeekStartsMonday?: boolean | null,
  locale?: string,
): WeekStartDay {
  const normalized = normalizeWeekStartPreference(preference);
  if (normalized === "sunday") return 0;
  if (normalized === "monday") return 1;
  if (normalized === "saturday") return 6;
  if (studioWeekStartsMonday === true) return 1;
  if (studioWeekStartsMonday === false) return 0;
  return localeFirstDayOfWeek(locale);
}
