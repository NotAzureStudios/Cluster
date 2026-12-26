import { invalidateCachedResponses, readCachedResponse, writeCachedResponse } from "../offline-storage";

/** What people read on the go. Admin, security, vault, personnel and search answers are never kept. */
const READABLE = /^\/api\/(?:activity|announcements|boards|calendar|cards|chat|client-state|contacts|entity-comments|labels|my-knowledge|library|notifications|packets|people|project-types|projects|onboarding|schedule|studio-policies\/required|studio\/tickets|team|teams|tickets|time|timeline|trends|users|whiteboards|widgets|work|youtube\/overview)(?:[/?]|$)/;
const PRIVATE = /\/(?:admin|management|governance|permissions|reveal|secrets?|access|sharing|audit)(?:[/?]|$)/;
// Kept apart from the short-lived query cache, which edits and live events clear.
const keyOf = (path: string) => `offline:${path}`;
const KEEP_MS = 14 * 24 * 60 * 60_000;

export const keepsOfflineCopy = (path: string) => (READABLE.test(path) || path === "/api/me/preferences") && !PRIVATE.test(path);

export function saveOfflineCopy(path: string, value: unknown) {
  const now = Date.now();
  void writeCachedResponse({ path: keyOf(path), value, cachedAt: now, staleAt: now, expiresAt: now + KEEP_MS, tags: ["copy"] }).catch(() => undefined);
}

export async function readOfflineCopy(path: string) {
  const copy = await readCachedResponse(keyOf(path)).catch(() => null);
  return copy && copy.expiresAt > Date.now() ? copy : null;
}

/** The server says this can't be opened any more. */
export function dropOfflineCopy(path: string) {
  void invalidateCachedResponses((record) => record.path === keyOf(path)).catch(() => undefined);
}
