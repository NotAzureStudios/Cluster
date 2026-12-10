// Tabler icons and Simple Icons brand logos, fetched on demand from the
// chunks tools/scripts/generate-icon-library.mjs writes into the web build.
// Stored resource icons use "icon:<set>:<name>".
export const ICON_LIBRARY_SETS = { tabler: "Icons", "simple-icons": "Brands" } as const;
export type IconLibrarySet = keyof typeof ICON_LIBRARY_SETS;
export type LibraryGlyph = { body: string; width: number; height: number };
type SetIndex = { prefix: string; width: number; height: number; chunk: number; names: string[]; positions: Map<string, number> };

const ICON_ID = /^icon:(tabler|simple-icons):([a-z0-9-]{1,80})$/;
const indexes = new Map<string, Promise<SetIndex>>();
const chunks = new Map<string, Promise<Record<string, string | { body: string; width?: number; height?: number }>>>();

export function parseLibraryIconId(id?: string | null): { set: IconLibrarySet; name: string } | null {
  const match = ICON_ID.exec(String(id || ""));
  return match ? { set: match[1] as IconLibrarySet, name: match[2] } : null;
}

export function libraryIconId(set: IconLibrarySet, name: string) { return `icon:${set}:${name}`; }

export function loadIconIndex(set: IconLibrarySet) {
  let pending = indexes.get(set);
  if (!pending) {
    pending = fetch(`/icon-library/${set}/index.json`).then((response) => {
      if (!response.ok) throw new Error("Icon library unavailable");
      return response.json();
    }).then((index) => ({ ...index, positions: new Map(index.names.map((name: string, position: number) => [name, position])) }));
    pending.catch(() => indexes.delete(set));
    indexes.set(set, pending);
  }
  return pending;
}

export async function loadLibraryGlyph(set: IconLibrarySet, name: string): Promise<LibraryGlyph | null> {
  const index = await loadIconIndex(set);
  const position = index.positions.get(name);
  if (position == null) return null;
  const key = `${set}/${Math.floor(position / index.chunk)}`;
  let pending = chunks.get(key);
  if (!pending) {
    pending = fetch(`/icon-library/${key}.json`).then((response) => { if (!response.ok) throw new Error("Icon chunk unavailable"); return response.json(); });
    pending.catch(() => chunks.delete(key));
    chunks.set(key, pending);
  }
  const entry = (await pending)[name];
  if (!entry) return null;
  return typeof entry === "string" ? { body: entry, width: index.width, height: index.height } : { body: entry.body, width: entry.width || index.width, height: entry.height || index.height };
}

export const DEFAULT_FOLDER_ICON = "icon:tabler:folder";
/** The studio's own Git mark: an image, not a library icon. */
export const STUDIO_BRAND_IMAGES: Record<string, { label: string; image: string }> = {
  "brand:as-git": { label: "Azure Studios Git", image: "/brand/as-git.webp" },
};

/** What the icon picker shows before you search: the icons studios reach for most. */
export const SUGGESTED_ICONS: ReadonlyArray<{ id: string; label: string }> = [
  ["folder", "Folder"], ["stack-2", "Project"], ["device-gamepad-2", "Game"], ["photo", "Images"], ["video", "Video"], ["movie", "Film"],
  ["music", "Audio"], ["microphone", "Voice"], ["cube", "3D"], ["brush", "Art"], ["palette", "Creative"], ["code", "Code"],
  ["bug", "Bugs"], ["notes", "Notes"], ["file-text", "Documents"], ["file-invoice", "Invoices"], ["receipt", "Receipts"], ["archive", "Archive"],
  ["books", "Library"], ["files", "Packet"], ["briefcase", "Work"], ["calendar", "Calendar"], ["users", "People"], ["building", "Studio"],
  ["speakerphone", "Marketing"], ["rocket", "Launch"], ["trophy", "Milestones"], ["checks", "Done"], ["star", "Favorite"], ["heart", "Loved"],
  ["bulb", "Ideas"], ["sparkles", "Highlights"], ["world", "Web"], ["map", "World"], ["lock", "Private"], ["box", "Assets"],
].map(([name, label]) => ({ id: `icon:tabler:${name}`, label }))
  .concat([["discord", "Discord"], ["steam", "Steam"], ["epicgames", "Epic Games"], ["unrealengine", "Unreal Engine"], ["unity", "Unity"],
    ["blender", "Blender"], ["youtube", "YouTube"], ["github", "GitHub"], ["figma", "Figma"], ["itchdotio", "itch.io"], ["curseforge", "CurseForge"], ["minecraft", "Minecraft"],
  ].map(([name, label]) => ({ id: `icon:simple-icons:${name}`, label })))
  .concat(Object.entries(STUDIO_BRAND_IMAGES).map(([id, brand]) => ({ id, label: brand.label })));

/** A readable name for any icon id: "file-invoice" → "File invoice". */
export function iconLabel(id?: string | null) {
  const suggested = SUGGESTED_ICONS.find((icon) => icon.id === id);
  if (suggested) return suggested.label;
  const name = parseLibraryIconId(id)?.name || "";
  return name ? name.charAt(0).toUpperCase() + name.slice(1).replaceAll("-", " ") : "Icon";
}
