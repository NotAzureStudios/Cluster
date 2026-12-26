/** Who was signed in here last, so Cluster opens when the server can't be reached.
 *  Signing out, or the server ending the session, removes it. */
const SESSION = "cluster.offline.session";
const PLACE = "cluster.offline.place";
const KEEP_MS = 14 * 24 * 60 * 60_000;

function remember(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), value })); } catch { /* storage full or blocked */ }
}
function remembered<T>(key: string): T | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null") as { at: number; value: T } | null;
    return saved && Date.now() - saved.at < KEEP_MS ? saved.value : null;
  } catch { return null; }
}

export const rememberSession = (startup: unknown) => remember(SESSION, startup);
export const rememberedSession = <T>() => remembered<T>(SESSION);
/** Which studio this address is, for a Library item opened in its own tab. */
export const rememberPlace = (context: unknown) => remember(PLACE, context);
export const rememberedPlace = <T>() => rememberedSession() ? remembered<T>(PLACE) : null;
export function forgetSession() {
  try { localStorage.removeItem(SESSION); localStorage.removeItem(PLACE); } catch { /* blocked */ }
}
