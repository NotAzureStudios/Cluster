// The filters people can type into a search: taken:2026-06, time:night,
// place:paris, camera:iphone, tag:beach, text:"out of memory", has:location. Library search, smart
// collections and command search all read them through this file.
//
// A picture's date is the wall clock where it was taken, so "night" means night
// there. Dates here are that wall clock written as if it were UTC.

export type MediaWindow = { start: number; end: number };
/** Minutes after midnight, end excluded. When end is before start it runs past midnight. */
export type MediaTimeWindow = { start: number; end: number };
export const MEDIA_QUERY_KEYS = ["taken", "time", "place", "camera", "tag", "text", "has", "missing"] as const;
export type MediaQueryKey = typeof MEDIA_QUERY_KEYS[number];
export type MediaQuery = { text: string; words: string[]; filters: Partial<Record<MediaQueryKey, string[]>> };

const ALIASES: Record<string, MediaQueryKey> = {
  taken: "taken", date: "taken", shot: "taken", captured: "taken",
  time: "time", timeofday: "time",
  place: "place", location: "place", near: "place", where: "place", city: "place", country: "place",
  camera: "camera", device: "camera", lens: "camera",
  tag: "tag", label: "tag",
  text: "text", says: "text",
  has: "has", with: "has",
  missing: "missing", without: "missing",
};
const OPERATOR = /(^|\s)([a-z]+):(?:"([^"]*)"|'([^']*)'|([^\s"']+))/gi;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAY = 86_400_000;

export const MEDIA_TIMES_OF_DAY: Record<string, MediaTimeWindow> = {
  morning: { start: 5 * 60, end: 12 * 60 },
  afternoon: { start: 12 * 60, end: 17 * 60 },
  evening: { start: 17 * 60, end: 21 * 60 },
  night: { start: 21 * 60, end: 5 * 60 },
};

/** Lower case, no accents or punctuation, so "São Paulo" and "sao paulo" match. */
export function normalizeSearchText(value: unknown) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/**
 * Text read from a picture mixes up 0 and O, or 1, l and I, and can lose the
 * spaces between words. Folded this way, both sides of a search agree.
 */
export function foldPictureText(value: unknown) {
  return String(value ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/o/g, "0").replace(/[il|]/g, "1").replace(/[^\p{L}\p{N}]+/gu, "");
}

export function parseMediaQuery(raw: string): MediaQuery {
  const filters: MediaQuery["filters"] = {};
  const text = String(raw || "").replace(OPERATOR, (match, _space, key: string, double?: string, single?: string, bare?: string) => {
    const name = ALIASES[key.toLowerCase()];
    const value = (double ?? single ?? bare ?? "").trim();
    if (!name) return match;
    if (value) (filters[name] ||= []).push(value);
    return " ";
  }).replace(/\s+/g, " ").trim();
  const words = [...text.matchAll(/"([^"]+)"|(\S+)/g)].map((match) => (match[1] ?? match[2]).trim()).filter((word) => word && word !== '"').slice(0, 12);
  return { text: text.replace(/"/g, "").trim(), words, filters };
}

/** The search with one filter set, or removed when value is empty. */
export function setMediaQueryFilter(raw: string, key: MediaQueryKey, value: string) {
  const rest = String(raw || "").replace(OPERATOR, (match, _space, name: string) => ALIASES[name.toLowerCase()] === key ? " " : match).replace(/\s+/g, " ").trim();
  const clean = value.replace(/"/g, "").trim();
  return clean ? `${rest} ${key}:${/\s/.test(clean) ? `"${clean}"` : clean}`.trim() : rest;
}

const span = (start: number, end: number): MediaWindow => ({ start, end: end - 1 });
const month = (year: number, index: number) => span(Date.UTC(year, index, 1), Date.UTC(year, index + 1, 1));

function singleWindow(value: string, now: Date): MediaWindow | null {
  const name = value.toLowerCase().replace(/[\s_]+/g, "");
  // Today on this clock, written the same way as the stored dates.
  const year = now.getFullYear();
  const today = Date.UTC(year, now.getMonth(), now.getDate());
  const week = today - ((now.getDay() + 6) % 7) * DAY;
  if (name === "today") return span(today, today + DAY);
  if (name === "yesterday") return span(today - DAY, today);
  if (name === "thisweek") return span(week, week + 7 * DAY);
  if (name === "lastweek") return span(week - 7 * DAY, week);
  if (name === "thismonth") return month(year, now.getMonth());
  if (name === "lastmonth") return month(year, now.getMonth() - 1);
  if (name === "thisyear") return span(Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1));
  if (name === "lastyear") return span(Date.UTC(year - 1, 0, 1), Date.UTC(year, 0, 1));
  const recent = name.match(/^(\d{1,4})(d|w|m|y)$/);
  if (recent) return span(today + DAY - Number(recent[1]) * { d: 1, w: 7, m: 30, y: 365 }[recent[2] as "d" | "w" | "m" | "y"] * DAY, today + DAY);
  const numeric = name.match(/^(\d{4})(?:[-/.](\d{1,2})(?:[-/.](\d{1,2}))?)?$/);
  if (numeric) {
    const y = Number(numeric[1]);
    if (y < 1826 || y > 2200) return null;
    if (!numeric[2]) return span(Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1));
    const m = Number(numeric[2]) - 1;
    if (m < 0 || m > 11) return null;
    if (!numeric[3]) return month(y, m);
    const start = Date.UTC(y, m, Number(numeric[3]));
    return new Date(start).getUTCDate() === Number(numeric[3]) ? span(start, start + DAY) : null;
  }
  // "december", "dec 2025", "2025-dec". A month alone is its latest one.
  const named = name.match(/^(\d{4})?[-/.]?([a-z]{3,9})[-/.]?(\d{4})?$/);
  if (named) {
    const index = MONTHS.findIndex((entry) => entry === named[2] || entry.slice(0, 3) === named[2] || (named[2] === "sept" && entry === "september"));
    if (index < 0) return null;
    return month(Number(named[1] || named[3]) || (index > now.getMonth() ? year - 1 : year), index);
  }
  return null;
}

/** A date, month, year, name like lastweek, or a range such as 2026-01..2026-03 (either end can be left open). */
export function parseTakenWindow(value: string, now = new Date()): MediaWindow | null {
  const text = String(value || "").trim();
  if (!text.includes("..")) return singleWindow(text, now);
  const [from, to] = text.split("..", 2).map((part) => part.trim());
  if (!from && !to) return null;
  const start = from ? singleWindow(from, now) : { start: Date.UTC(1826, 0, 1), end: 0 };
  const end = to ? singleWindow(to, now) : { start: 0, end: Date.UTC(2200, 0, 1) };
  return start && end && end.end >= start.start ? { start: start.start, end: end.end } : null;
}

function clock(value: string) {
  const match = value.trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (minute > 59 || hour > 24 || (match[3] && (hour < 1 || hour > 12))) return null;
  if (match[3]) hour = hour % 12 + (match[3] === "pm" ? 12 : 0);
  return { minute: (hour * 60 + minute) % 1440, exact: match[2] !== undefined };
}

/** morning, afternoon, evening, night, an hour (6pm) or a range (18:00-22:30, 10pm-2am). */
export function parseTimeOfDay(value: string): MediaTimeWindow | null {
  const text = String(value || "").trim().toLowerCase();
  if (Object.hasOwn(MEDIA_TIMES_OF_DAY, text)) return MEDIA_TIMES_OF_DAY[text];
  const range = text.split(/\.\.|-/);
  if (range.length === 2) {
    const from = clock(range[0]); const to = clock(range[1]);
    return from && to && from.minute !== to.minute ? { start: from.minute, end: to.minute } : null;
  }
  const at = clock(text);
  return at ? { start: at.minute, end: (at.minute + (at.exact ? 1 : 60)) % 1440 } : null;
}

export function inTimeOfDay(minute: number | null | undefined, window: MediaTimeWindow) {
  if (minute === null || minute === undefined) return false;
  return window.start < window.end ? minute >= window.start && minute < window.end : minute >= window.start || minute < window.end;
}
