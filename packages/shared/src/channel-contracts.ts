/** What a new upload starts with. A channel has one, and a series can change any part of it. */
export type ClusterPublishTemplate = {
  title: string; description: string; tags: string[]; categoryId: string;
  visibility: "private" | "unlisted" | "public" | "scheduled";
  /** Days of the week it goes out, 0 for Sunday, at this time in this time zone. */
  days: number[]; time: string; timeZone: string;
  madeForKids: boolean; paidPromotion: boolean; notifySubscribers: boolean;
  /** Left as the channel once the video is public. */
  firstComment: string;
};
export const CLUSTER_PUBLISH_TEMPLATE: ClusterPublishTemplate = { title: "{title}", description: "", tags: [], categoryId: "", visibility: "private", days: [], time: "17:00", timeZone: "UTC", madeForKids: false, paidPromotion: false, notifySubscribers: true, firstComment: "" };
/** Words a template can hold; names of link blocks work the same way. */
export const CLUSTER_TEMPLATE_WORDS = ["title", "series", "episode", "game", "project", "channel", "date", "year"] as const;

const zone = (value: unknown) => { try { new Intl.DateTimeFormat("en", { timeZone: String(value || "") }); return String(value || "") || null; } catch { return null; } };
const line = (value: unknown, max: number) => String(value ?? "").replace(/[<>]/g, "").slice(0, max);

/** Only the parts that were set, so the rest keeps following the channel. */
export function normalizePublishTemplate(input: unknown): Partial<ClusterPublishTemplate> {
  let value: any = input;
  if (typeof input === "string") { try { value = JSON.parse(input); } catch { value = null; } }
  if (!value || typeof value !== "object") return {};
  const out: Partial<ClusterPublishTemplate> = {};
  if (typeof value.title === "string") out.title = line(value.title, 200);
  if (typeof value.description === "string") out.description = line(value.description, 5000);
  if (Array.isArray(value.tags)) out.tags = [...new Set<string>(value.tags.map((tag: unknown) => line(tag, 100).trim()).filter(Boolean))].slice(0, 100);
  if (/^\d{0,4}$/.test(String(value.categoryId ?? "x"))) out.categoryId = String(value.categoryId);
  if (["private", "unlisted", "public", "scheduled"].includes(value.visibility)) out.visibility = value.visibility;
  if (Array.isArray(value.days)) out.days = [...new Set<number>(value.days.map(Number).filter((day: number) => Number.isInteger(day) && day >= 0 && day <= 6))].sort();
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(value.time))) out.time = value.time;
  if (value.timeZone && zone(value.timeZone)) out.timeZone = String(value.timeZone);
  for (const key of ["madeForKids", "paidPromotion", "notifySubscribers"] as const) if (typeof value[key] === "boolean") out[key] = value[key];
  if (typeof value.firstComment === "string") out.firstComment = line(value.firstComment, 2000);
  return out;
}

export function resolvePublishTemplate(...parts: unknown[]): ClusterPublishTemplate {
  return Object.assign({}, CLUSTER_PUBLISH_TEMPLATE, ...parts.map(normalizePublishTemplate));
}

/** Put the real words in. A word nobody knows stays as it is, so it gets noticed before it goes out. */
export function fillPublishTemplate(text: string, words: Record<string, string | number | null | undefined>, blocks: Array<{ name: string; text: string }> = []) {
  const known = new Map<string, string>([...blocks.map((block) => [block.name.toLowerCase(), block.text] as const), ...Object.entries(words).map(([key, value]) => [key.toLowerCase(), value == null ? "" : String(value)] as const)]);
  // A word with nothing behind it takes its "#" or "Ep." and the colon after it along.
  const empty = [...known].filter(([, value]) => !value).map(([name]) => `\\{\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\}`).join("|"), gone = `(?:#|\\bep\\.?[ \\t]*|\\bepisode[ \\t]*|\\bpart[ \\t]*)?(?:${empty})`;
  const kept = empty ? text.replace(new RegExp(`^(?:[ \\t]*${gone})+[ \\t]*[:|·–—-]?[ \\t]*`, "gim"), "").replace(new RegExp(`[ \\t]*${gone}`, "gi"), "") : text;
  return kept.replace(/\{([^{}\n]{1,60})\}/g, (whole, name: string) => known.get(name.trim().toLowerCase()) ?? whole).replace(/[ \t]+$/gm, "").replace(/\n{4,}/g, "\n\n\n").trim();
}
/** Words in braces that nothing fills. */
export function unfilledWords(text: string) { return [...new Set([...text.matchAll(/\{([^{}\n]{1,60})\}/g)].map((match) => match[1]!.trim()))]; }

/** What the clock in a time zone says, as UTC parts. */
function clockAt(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(at)).map((part) => [part.type, part.value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
}
/** The moment it's this wall-clock time in a time zone. */
export function zonedTime(year: number, month: number, day: number, time: string, timeZone: string) {
  const [hour, minute] = time.split(":").map(Number), wall = Date.UTC(year, month, day, hour, minute);
  let at = wall - (clockAt(wall, timeZone) - wall);
  at = wall - (clockAt(at, timeZone) - at);
  return new Date(at);
}

/** The next upload day after this moment that nothing else has taken. */
export function nextPublishSlot(template: Pick<ClusterPublishTemplate, "days" | "time" | "timeZone">, after: Date, taken: Date[] = []): Date | null {
  if (!template.days.length) return null;
  const local = new Date(clockAt(after.getTime(), template.timeZone)), busy = new Set(taken.map((date) => new Date(clockAt(date.getTime(), template.timeZone)).toISOString().slice(0, 10)));
  for (let ahead = 0; ahead < 400; ahead += 1) {
    const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + ahead));
    if (!template.days.includes(day.getUTCDay()) || busy.has(day.toISOString().slice(0, 10))) continue;
    const at = zonedTime(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), template.time, template.timeZone);
    if (at.getTime() > after.getTime()) return at;
  }
  return null;
}

/** Titles and thumbnails being tried for a video, and the search they're looked at next to. */
export type ClusterVideoOptions = { term: string; titles: string[]; title: string; thumbnails: string[]; thumbnail: string };
export function normalizeVideoOptions(input: unknown): ClusterVideoOptions {
  let value: any = input;
  if (typeof input === "string") { try { value = JSON.parse(input); } catch { value = null; } }
  const strings = (list: unknown, max: number, count: number) => Array.isArray(list) ? [...new Set(list.map((entry) => line(entry, max).trim()).filter(Boolean))].slice(0, count) : [];
  const titles = strings(value?.titles, 120, 12), thumbnails = strings(value?.thumbnails, 160, 8).filter((id) => /^[A-Za-z0-9_-]+$/.test(id));
  return { term: line(value?.term, 100).trim(), titles, title: titles.includes(value?.title) ? value.title : titles[0] || "", thumbnails, thumbnail: thumbnails.includes(value?.thumbnail) ? value.thumbnail : thumbnails[0] || "" };
}
