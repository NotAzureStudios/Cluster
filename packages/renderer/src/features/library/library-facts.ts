import type { LibraryFacts, LibraryItem } from "./library-types";

export function formatDuration(seconds: number) {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600), m = Math.floor((total % 3600) / 60), s = total % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}
const compact = (value: number) => value >= 1e6 ? `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M` : value >= 1e3 ? `${(value / 1e3).toFixed(value >= 1e4 ? 0 : 1)}k` : String(value);

function facts(item: LibraryItem): LibraryFacts { return item.facts || (item.metadata?.facts as LibraryFacts | undefined) || {}; }

/** The one number that matters most on a card: a length, page count, triangle count or size in pixels. */
export function libraryCardFact(item: LibraryItem) {
  const f = facts(item);
  if (item.matchSeconds !== undefined) return `At ${formatDuration(item.matchSeconds)}`;
  if (f.durationSeconds) return formatDuration(f.durationSeconds);
  if (f.pages) return `${f.pages} ${f.pages === 1 ? "page" : "pages"}`;
  if (f.triangles) return `${compact(f.triangles)} tris`;
  if (f.width && f.height) return `${f.width}×${f.height}`;
  return "";
}

/** Every known fact, labelled, for the inspector. */
export function libraryFactRows(item: LibraryItem): Array<[string, string]> {
  const f = facts(item);
  const rows: Array<[string, string]> = [];
  const media = item.media;
  if (media?.takenAt) {
    // Read as local so the clock shows as it was where the picture was taken.
    const dateOnly = media.takenAt.length === 10;
    rows.push(["Taken", new Date(dateOnly ? `${media.takenAt}T00:00:00` : media.takenAt).toLocaleString(undefined, dateOnly ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" })]);
  }
  if (media?.place) rows.push(["Place", media.place]);
  if (media?.camera) rows.push(["Camera", media.camera]);
  if (media?.lens && media.lens !== media.camera) rows.push(["Lens", media.lens]);
  if (media?.exposure) rows.push(["Exposure", media.exposure]);
  if (f.width && f.height) rows.push(["Dimensions", `${f.width} × ${f.height}`]);
  if (f.durationSeconds) rows.push(["Length", formatDuration(f.durationSeconds)]);
  if (f.frameRate) rows.push(["Frame rate", `${f.frameRate} fps`]);
  if (f.videoCodec) rows.push(["Video", f.videoCodec.toUpperCase()]);
  if (f.audioCodec) rows.push(["Audio", `${f.audioCodec.toUpperCase()}${f.sampleRate ? ` · ${Math.round(f.sampleRate / 100) / 10} kHz` : ""}${f.channels ? ` · ${f.channels === 1 ? "mono" : f.channels === 2 ? "stereo" : `${f.channels} ch`}` : ""}`]);
  if (f.pages) rows.push(["Pages", String(f.pages)]);
  if (f.triangles) rows.push(["Triangles", f.triangles.toLocaleString()]);
  if (f.vertices) rows.push(["Vertices", f.vertices.toLocaleString()]);
  if (f.meshes) rows.push(["Meshes", String(f.meshes)]);
  if (f.materials) rows.push(["Materials", String(f.materials)]);
  if (f.animations) rows.push(["Animations", String(f.animations)]);
  return rows;
}
