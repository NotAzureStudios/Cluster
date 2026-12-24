import { z } from "zod";

/**
 * Trends: rows with a time, a group and an amount, as chart-ready lines plus
 * the same stretch before it to compare with. Days are the viewer's own.
 */
const DAY = 86_400_000;
/** Lines a chart shows by name; the rest are one "Other". */
const NAMED_LINES = 6;

export type TrendUnit = "day" | "week" | "month";
export type TrendLine = { key: string; label: string; color: string | null; slot: number | null; values: number[] };
export type Trend = { unit: TrendUnit; days: string[]; lines: TrendLine[]; total: number; previous: number };
export type TrendRow = { at: Date; key: string | null; value: number };
export type TrendGroup = { label: string; color?: string | null; slot?: number | null };

const validZone = (value: string) => { try { new Intl.DateTimeFormat("en-CA", { timeZone: value }); return true; } catch { return false; } };
export const trendQuery = z.object({
  days: z.coerce.number().int().refine((value) => [7, 28, 90, 365].includes(value), "Pick 7, 28, 90 or 365 days.").default(28),
  tz: z.string().max(64).refine(validZone, "Unknown time zone.").default("UTC"),
});

const formats = new Map<string, Intl.DateTimeFormat>();
/** The calendar day a moment falls on in a time zone, as YYYY-MM-DD. */
export function dayIn(at: Date, tz: string) {
  let format = formats.get(tz);
  if (!format) { format = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }); formats.set(tz, format); }
  return format.format(at);
}
const shift = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY).toISOString().slice(0, 10);

export function trendUnit(days: number): TrendUnit { return days <= 31 ? "day" : days <= 120 ? "week" : "month"; }

/** The first day of the bucket a day belongs to; weeks start on Monday. */
export function bucketOf(day: string, unit: TrendUnit) {
  if (unit === "day") return day;
  if (unit === "month") return `${day.slice(0, 7)}-01`;
  return shift(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));
}

/** The days covered, and when to start reading so the stretch before is included (with a day's slack for time zones). */
export function trendWindow(days: number, tz: string, now = new Date()) {
  const last = dayIn(now, tz), first = shift(last, -(days - 1)), before = shift(first, -days);
  const unit = trendUnit(days);
  const buckets = [...new Set(Array.from({ length: days }, (_, index) => bucketOf(shift(first, index), unit)))];
  return { first, last, before, unit, buckets, since: new Date(Date.parse(`${before}T00:00:00Z`) - DAY) };
}

export function buildTrend(rows: TrendRow[], groups: Map<string, TrendGroup>, window: ReturnType<typeof trendWindow>, tz: string): Trend {
  const at = new Map(window.buckets.map((bucket, index) => [bucket, index]));
  const lines = new Map<string, number[]>();
  let total = 0, previous = 0;
  for (const row of rows) {
    const day = dayIn(row.at, tz);
    if (day > window.last || day < window.before) continue;
    if (day < window.first) { previous += row.value; continue; }
    total += row.value;
    const key = row.key && groups.has(row.key) ? row.key : "other";
    const values = lines.get(key) || new Array<number>(window.buckets.length).fill(0);
    values[at.get(bucketOf(day, window.unit))!] += row.value;
    lines.set(key, values);
  }
  const sum = (values: number[]) => values.reduce((all, value) => all + value, 0);
  const named = [...lines].filter(([key]) => key !== "other").sort((a, b) => sum(b[1]) - sum(a[1]));
  const shown = named.length > NAMED_LINES ? named.slice(0, NAMED_LINES - 1) : named;
  const rest = [...named.slice(shown.length).map(([, values]) => values), ...(lines.has("other") ? [lines.get("other")!] : [])];
  // A line keeps its color between charts; only when two on this one share it does the later take a free one.
  const taken = new Set<number>();
  const drawn = shown.map(([key, values]) => {
    const group = groups.get(key)!;
    let slot = group.color ? null : group.slot ?? 1;
    if (slot != null) { while (taken.has(slot)) slot = (slot % 8) + 1; taken.add(slot); }
    return { key, label: group.label, color: group.color || null, slot, values };
  }).sort((a, b) => (a.slot ?? 9) - (b.slot ?? 9));
  if (rest.length) drawn.push({ key: "other", label: groups.get("other")?.label || "Other", color: null, slot: null, values: window.buckets.map((_, index) => rest.reduce((all, values) => all + values[index], 0)) });
  return { unit: window.unit, days: window.buckets, lines: drawn, total, previous };
}

/** Each project's color: its own when it has one, otherwise a fixed place in the palette by age. */
export async function projectGroups(prisma: any, ids?: string[]): Promise<Map<string, TrendGroup>> {
  const projects = await prisma.project.findMany({ select: { id: true, name: true, color: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const wanted = ids ? new Set(ids) : null;
  return new Map(projects.map((project: any, index: number) => [String(project.id), { label: project.name, color: project.color || null, slot: (index % 8) + 1 }] as [string, TrendGroup]).filter(([id]: [string, TrendGroup]) => !wanted || wanted.has(id)));
}

export function median(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
