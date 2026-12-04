import { API_URL } from "./api";

// Note fonts: four built-in families plus font files from the Library's
// "Fonts" folder, referenced as "lib-<item id>" and loaded on demand.
export const BUILTIN_NOTE_FONTS: Array<[string, string, string]> = [
  ["sans", "Sans", `-apple-system, "Segoe UI", Inter, system-ui, sans-serif`],
  ["serif", "Serif", `"New York", Charter, Georgia, "Times New Roman", serif`],
  ["mono", "Mono", `"SF Mono", ui-monospace, Menlo, Consolas, monospace`],
  ["rounded", "Rounded", `Comfortaa, "SF Pro Rounded", ui-rounded, sans-serif`],
];
export const NOTE_FONT_KEY = /^(sans|serif|mono|rounded|lib-[a-z0-9]{8,40})$/;

const loading = new Map<string, Promise<void>>();

/** The CSS font-family for a font key; Library fonts start loading if needed. */
export function noteFontFamily(key: string) {
  const builtin = BUILTIN_NOTE_FONTS.find(([value]) => value === key);
  if (builtin) return builtin[2];
  if (!key.startsWith("lib-")) return BUILTIN_NOTE_FONTS[0][2];
  void loadLibraryFont(key.slice(4));
  return `"cluster-font-${key.slice(4)}", ${BUILTIN_NOTE_FONTS[0][2]}`;
}

export function loadLibraryFont(id: string) {
  if (typeof document === "undefined" || typeof FontFace === "undefined") return Promise.resolve();
  let pending = loading.get(id);
  if (!pending) {
    pending = fetch(`${API_URL}/api/library/${encodeURIComponent(id)}/file`, { credentials: "include" })
      .then((response) => { if (!response.ok) throw new Error(`Font ${id} is unavailable.`); return response.arrayBuffer(); })
      .then((data) => new FontFace(`cluster-font-${id}`, data).load())
      .then((face) => { document.fonts.add(face); })
      .catch(() => { loading.delete(id); });
    loading.set(id, pending);
  }
  return pending;
}
