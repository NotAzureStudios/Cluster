import exifr from "exifr";
import sharp from "sharp";
import { lookUpPlace } from "./place-lookup.js";

// When, where and with what a picture or video was taken. Pictures keep this in
// EXIF, phone videos in QuickTime tags. Screenshots and game captures have
// neither, but nearly every capture tool puts the time in the file name.

/** Raise this when what's read changes, and existing files are read again. */
export const MEDIA_INFO_VERSION = 1;

export type MediaInfo = {
  takenAt: Date | null; takenMinute: number | null; takenSource: "camera" | "file-name" | "video" | null;
  latitude: number | null; longitude: number | null; place: string | null; placeSearch: string;
  camera: string | null; lens: string | null; exposure: string | null;
};
type Taken = { at: Date; minute: number | null };

function wallClock(year: number, month: number, day: number, hour: number | null = null, minute = 0, second = 0): Taken | null {
  const at = new Date(Date.UTC(year, month - 1, day, hour ?? 0, minute, second));
  // Refuses dates like February 31, and cameras whose clock was never set.
  if (year < 1826 || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day || (hour ?? 0) > 23 || minute > 59 || second > 60 || at.getTime() > Date.now() + 2 * 86_400_000) return null;
  return { at, minute: hour === null ? null : hour * 60 + minute };
}

/** "2026:06:01 18:30:00" in EXIF, "2026-06-01T18:30:00-0700" in QuickTime. The clock as written, whatever its time zone. */
export function parseCameraDate(value: unknown): Taken | null {
  const match = String(value ?? "").match(/^(\d{4})[:\-/](\d{2})[:\-/](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => part === undefined ? undefined : Number(part));
  return wallClock(year!, month!, day!, hour ?? null, minute, second);
}

/** "Screenshot 2026-06-01 183000", "20260601183000_1", "Game 2026.06.01 - 18.30.00.04.DVR", "Screenshot 2026-06-01 at 6.30.00 PM". */
export function parseFileNameDate(name: string): Taken | null {
  const pattern = /(?<!\d)((?:19[89]|20\d)\d)([-_. ]?)(0[1-9]|1[0-2])\2(0[1-9]|[12]\d|3[01])(?:(?:[ T_-]|\s-\s|\sat\s|\.)?(\d{1,2})([-_.:h]?)([0-5]\d)(?:\6([0-5]\d))?(?:[.]?\d{1,3})?\s?(am|pm)?)?(?!\d)/i;
  const match = String(name || "").replace(/[\u00a0\u202f]/g, " ").match(pattern);
  if (!match) return null;
  let hour = match[5] === undefined ? null : Number(match[5]);
  if (hour !== null && match[9]) hour = hour % 12 + (match[9].toLowerCase() === "pm" ? 12 : 0);
  const date = [Number(match[1]), Number(match[3]), Number(match[4])] as const;
  return wallClock(...date, hour, Number(match[7] || 0), Number(match[8] || 0)) || wallClock(...date);
}

const words = (value: unknown, limit = 80) => String(value ?? "").replace(/[\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);

function cameraName(make: unknown, model: unknown) {
  const brand = words(make).replace(/\b(corporation|corp|co|ltd|inc|electronics|imaging|camera)\b\.?,?/gi, "").replace(/[\s,.]+$/, "").trim();
  const name = words(model);
  if (!name) return brand || null;
  return brand && !name.toLowerCase().includes(brand.toLowerCase().split(" ")[0]) ? `${brand} ${name}` : name;
}

function exposureText(exif: any) {
  const number = (value: unknown) => { const parsed = Number(value); return Number.isFinite(parsed) && parsed > 0 ? parsed : null; };
  const seconds = number(exif.ExposureTime); const aperture = number(exif.FNumber); const iso = number(exif.ISO); const focal = number(exif.FocalLength);
  return [
    aperture ? `f/${Math.round(aperture * 10) / 10}` : "",
    seconds ? seconds < 0.4 ? `1/${Math.round(1 / seconds)} s` : `${Math.round(seconds * 10) / 10} s` : "",
    iso ? `ISO ${iso}` : "",
    focal ? `${Math.round(focal)} mm` : "",
  ].filter(Boolean).join(" · ") || null;
}

function coordinates(latitude: unknown, longitude: unknown) {
  const lat = Number(latitude); const lng = Number(longitude);
  // 0,0 is what a phone writes when it had no fix.
  return latitude != null && longitude != null && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)
    ? { latitude: lat, longitude: lng } : null;
}

const EXIF_OPTIONS = { tiff: true, exif: true, gps: true, ifd1: false, interop: false, xmp: false, icc: false, iptc: false, jfif: false, ihdr: false, reviveValues: false, mergeOutput: true } as const;

async function readExif(filePath: string): Promise<any> {
  // Neither reader throws anything useful: the file has no EXIF, or a damaged block.
  const direct = await exifr.parse(filePath, EXIF_OPTIONS as any).catch(() => null);
  if (direct) return direct;
  // WebP and AVIF: sharp finds the block, exifr reads it.
  const block = await sharp(filePath, { failOn: "none" }).metadata().then((metadata) => metadata.exif).catch(() => null);
  return block && await exifr.parse(block.subarray(0, 4).toString("latin1") === "Exif" ? block.subarray(6) : block, EXIF_OPTIONS as any).catch(() => null) || {};
}

export async function readMediaInfo(input: { filePath: string | null; mimeType: string; fileName: string; probe?: () => Promise<any> }): Promise<MediaInfo> {
  const { filePath, mimeType } = input;
  let camera: string | null = null; let lens: string | null = null; let exposure: string | null = null;
  let position: ReturnType<typeof coordinates> = null;
  let taken: Taken | null = null; let takenSource: MediaInfo["takenSource"] = null;
  let written: Taken | null = null;
  if (filePath && mimeType.startsWith("image/")) {
    const exif = await readExif(filePath);
    taken = parseCameraDate(exif.DateTimeOriginal) || parseCameraDate(exif.CreateDate) || parseCameraDate(exif.DateTimeDigitized);
    camera = cameraName(exif.Make, exif.Model); lens = words(exif.LensModel) || null; exposure = exposureText(exif);
    position = coordinates(exif.latitude, exif.longitude);
  } else if (filePath && mimeType.startsWith("video/")) {
    const probe = await input.probe?.().catch(() => null);
    const tags = Object.fromEntries(Object.entries({ ...probe?.streams?.[0]?.tags, ...probe?.format?.tags }).map(([key, value]) => [key.toLowerCase(), value])) as Record<string, any>;
    taken = parseCameraDate(tags["com.apple.quicktime.creationdate"]);
    camera = cameraName(tags["com.apple.quicktime.make"] || tags.make, tags["com.apple.quicktime.model"] || tags.model);
    const point = String(tags["com.apple.quicktime.location.iso6709"] || tags.location || tags["location-eng"] || "").match(/^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)/);
    if (point) position = coordinates(point[1], point[2]);
    // creation_time is UTC, so show it on this server's clock. Zeroed clocks read 1904 or 1970.
    const created = tags.creation_time ? new Date(String(tags.creation_time)) : null;
    if (created && created.getFullYear() >= 1990) written = wallClock(created.getFullYear(), created.getMonth() + 1, created.getDate(), created.getHours(), created.getMinutes(), created.getSeconds());
  }
  if (taken) takenSource = "camera";
  else if ((taken = parseFileNameDate(input.fileName))) takenSource = "file-name";
  else if ((taken = written)) takenSource = "video";
  const place = position ? lookUpPlace(position.latitude, position.longitude) : null;
  return {
    takenAt: taken?.at || null, takenMinute: taken?.minute ?? null, takenSource,
    latitude: position?.latitude ?? null, longitude: position?.longitude ?? null, place: place?.place || null, placeSearch: place?.placeSearch || "",
    camera, lens, exposure,
  };
}
