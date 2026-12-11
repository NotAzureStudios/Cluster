// Finds links, email addresses, phone numbers and dates in message text, so
// chat can offer the obvious next step (add to calendar, save as contact).

export type Detected =
  | { kind: "url"; text: string; start: number; end: number; url: string }
  | { kind: "email"; text: string; start: number; end: number; email: string }
  | { kind: "phone"; text: string; start: number; end: number; phone: string }
  | { kind: "date"; text: string; start: number; end: number; date: Date; hasTime: boolean };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DAY = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const TIME = "(\\d{1,2})(?::(\\d{2}))?\\s?(am|pm|a\\.m\\.|p\\.m\\.)|(\\d{1,2}):(\\d{2})|(noon|midnight)";
const WHEN = new RegExp([
  `\\b(today|tonight|tomorrow)(?:\\s+(?:at\\s+)?(?:${TIME}))?`,
  `\\b(?:next\\s+)?${DAY}\\b(?:\\s+(?:at\\s+)?(?:${TIME}))?`,
  `\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?(?:\\s+(?:at\\s+)?(?:${TIME}))?`,
  `\\b(\\d{1,2})/(\\d{1,2})(?:/(\\d{2,4}))?(?:\\s+(?:at\\s+)?(?:${TIME}))?`,
  `\\bat\\s+(?:${TIME})`,
].map((part) => `(?:${part})`).join("|"), "gi");

/** Hours and minutes from a TIME match's six groups, or null. */
function clock(groups: (string | undefined)[]): [number, number] | null {
  const [h12, m12, meridiem, h24, m24, word] = groups;
  if (word) return word.toLowerCase() === "noon" ? [12, 0] : [0, 0];
  if (h12 && meridiem) {
    const hour = Number(h12);
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase().startsWith("p");
    return [(hour % 12) + (pm ? 12 : 0), Number(m12 || 0)];
  }
  if (h24 && m24 !== undefined) {
    const hour = Number(h24), minute = Number(m24);
    return hour < 24 && minute < 60 ? [hour, minute] : null;
  }
  return null;
}

function dayStart(date: Date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }

/** The date a phrase means, read relative to `now`. */
function resolveDate(match: RegExpExecArray, now: Date): { date: Date; hasTime: boolean } | null {
  const g = match.slice(1);
  const at = (base: Date, time: (string | undefined)[]) => {
    const hm = clock(time);
    const date = new Date(base);
    if (hm) date.setHours(hm[0], hm[1], 0, 0);
    return { date, hasTime: Boolean(hm) };
  };
  if (g[0]) { // today / tonight / tomorrow
    const base = dayStart(now);
    if (g[0].toLowerCase() === "tomorrow") base.setDate(base.getDate() + 1);
    const result = at(base, g.slice(1, 7));
    if (g[0].toLowerCase() === "tonight" && !result.hasTime) { result.date.setHours(19, 0, 0, 0); result.hasTime = true; }
    return result;
  }
  if (g[7]) { // weekday: the next one; today's name means today only for a time still ahead
    const target = DAYS.indexOf(g[7].slice(0, 3).toLowerCase());
    const base = dayStart(now);
    base.setDate(base.getDate() + ((target - base.getDay()) + 7) % 7);
    const result = at(base, g.slice(8, 14));
    if (result.date.getTime() === base.getTime() && base.getTime() === dayStart(now).getTime() || result.date <= now) result.date.setDate(result.date.getDate() + 7);
    return result;
  }
  if (g[14]) { // month name and day
    const month = MONTHS.indexOf(g[14].slice(0, 3).toLowerCase());
    const day = Number(g[15]);
    let year = g[16] ? Number(g[16]) : now.getFullYear();
    if (!g[16] && new Date(year, month, day) < dayStart(now)) year += 1;
    const base = new Date(year, month, day);
    if (base.getMonth() !== month) return null;
    return at(base, g.slice(17, 23));
  }
  if (g[23]) { // m/d(/y)
    const month = Number(g[23]) - 1, day = Number(g[24]);
    let year = g[25] ? Number(g[25].length === 2 ? `20${g[25]}` : g[25]) : now.getFullYear();
    if (!g[25] && new Date(year, month, day) < dayStart(now)) year += 1;
    const base = new Date(year, month, day);
    if (month > 11 || base.getMonth() !== month || base.getDate() !== day) return null;
    return at(base, g.slice(26, 32));
  }
  // "at 3pm": today, or tomorrow once it's passed.
  const result = at(dayStart(now), g.slice(32, 38));
  if (!result.hasTime) return null;
  if (result.date <= now) result.date.setDate(result.date.getDate() + 1);
  return result;
}

export function detectData(text: string, now = new Date()): Detected[] {
  const found: Detected[] = [];
  const taken = (start: number, end: number) => found.some((item) => start < item.end && end > item.start);
  const add = (item: Detected) => { if (!taken(item.start, item.end)) found.push(item); };

  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'"]/gi)) {
    add({ kind: "url", text: match[0], start: match.index!, end: match.index! + match[0].length, url: match[0] });
  }
  for (const match of text.matchAll(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}\b/gi)) {
    add({ kind: "email", text: match[0], start: match.index!, end: match.index! + match[0].length, email: match[0] });
  }
  for (const match of text.matchAll(/(?<![\w/])\+?\(?\d[\d\s().-]{6,18}\d(?![\w/])/g)) {
    const digits = match[0].replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15 || /^\d{1,2}[./-]\d{1,2}([./-]\d{2,4})?$/.test(match[0].trim())) continue;
    add({ kind: "phone", text: match[0], start: match.index!, end: match.index! + match[0].length, phone: match[0].replace(/[^\d+]/g, "") });
  }
  for (const match of text.matchAll(WHEN)) {
    const resolved = resolveDate(match as RegExpExecArray, now);
    if (resolved) add({ kind: "date", text: match[0], start: match.index!, end: match.index! + match[0].length, ...resolved });
  }
  return found.sort((a, b) => a.start - b.start);
}
