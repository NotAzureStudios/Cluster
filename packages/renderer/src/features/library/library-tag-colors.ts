import { useEffect, useState } from "react";
import { api, invalidateApiQueryTags, queryApi } from "../../core/api";

export const TAG_SWATCHES = ["#ff5f57", "#ff9f0a", "#ffd60a", "#30c060", "#57c1ff", "#5e8bff", "#bf7af0", "#ff6fae", "#8e8e93"];
const EVENT = "cluster:library-tag-colors";
let cache: Record<string, string> = {};

/** Studio-wide tag colors, shared by every tag chip and card on the page. */
export function useLibraryTagColors() {
  const [colors, setColors] = useState<Record<string, string>>(cache);
  useEffect(() => {
    let cancelled = false;
    const load = () => queryApi<{ colors: Record<string, string> }>("/api/library/tag-colors", { staleMs: 30_000, maxAgeMs: 10 * 60_000, tags: ["library-tag-colors"] })
      .then((result) => { cache = result.colors || {}; if (!cancelled) setColors(cache); }).catch(() => undefined);
    void load();
    const changed = () => { if (!cancelled) setColors({ ...cache }); };
    window.addEventListener(EVENT, changed);
    return () => { cancelled = true; window.removeEventListener(EVENT, changed); };
  }, []);
  return colors;
}

export async function setLibraryTagColor(name: string, color: string | null) {
  await api("/api/library/tag-colors", { method: "PUT", body: JSON.stringify({ name, color }) });
  cache = { ...cache };
  if (color) cache[name] = color; else delete cache[name];
  invalidateApiQueryTags(["library-tag-colors"]);
  window.dispatchEvent(new Event(EVENT));
}
