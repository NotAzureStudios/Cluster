import type { LibraryItem } from "../features/library/library-types";

// Matching Library files to what an upload accepts.

/** The accept list as patterns: ".pdf", "image/*", "image/png". */
export function acceptPatterns(accept: string | null | undefined) {
  return String(accept || "").split(",").map((part) => part.trim().toLowerCase()).filter(Boolean);
}

/** Whether a Library file fits an input's accept list. */
export function acceptsLibraryFile(item: Pick<LibraryItem, "mimeType" | "extension" | "title" | "originalName">, patterns: string[]) {
  if (!patterns.length) return true;
  const mime = String(item.mimeType || "").toLowerCase();
  const name = String(item.originalName || item.title || "").toLowerCase();
  const extension = item.extension ? `.${String(item.extension).replace(/^\./, "").toLowerCase()}` : (name.match(/\.[a-z0-9]+$/)?.[0] || "");
  return patterns.some((pattern) => {
    if (pattern.startsWith(".")) return extension === pattern || name.endsWith(pattern);
    if (pattern.endsWith("/*")) return mime.startsWith(pattern.slice(0, -1));
    return mime === pattern;
  });
}

/** One Library mime group when the accept list asks for only that kind, so search can filter on the server. */
export function libraryGroupFor(patterns: string[]) {
  const groups = new Set(patterns.map((pattern) => pattern.match(/^(image|video|audio)\//)?.[1] || (pattern === ".pdf" || pattern === "application/pdf" ? "pdf" : "other")));
  return groups.size === 1 && !groups.has("other") ? [...groups][0] : "all";
}

