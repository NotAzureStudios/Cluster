/** An employee start date is a calendar day, not a moment. The server keeps
 *  it as midnight UTC, so it is read and shown in UTC; reading it in local
 *  time would show the day (or month) before for anyone west of UTC. */
export function employeeStartDate(value?: string | Date | null): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "March 2024", for the line of facts at the top of a profile. */
export function formatEmployeeStartMonth(value?: string | Date | null, locales?: string | string[]): string | null {
  const date = employeeStartDate(value);
  return date ? date.toLocaleDateString(locales, { month: "long", year: "numeric", timeZone: "UTC" }) : null;
}

/** The full day, for the profile's overview facts. */
export function formatEmployeeStartDay(value?: string | Date | null, locales?: string | string[]): string | null {
  const date = employeeStartDate(value);
  return date ? date.toLocaleDateString(locales, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : null;
}
