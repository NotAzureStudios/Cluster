import { applyTextOp, rebaseTextOp, type TextOp } from "@cluster/shared";
import { api, isApiNetworkFailure } from "../../core/api";
import { saveOfflineCopy } from "../../core/api/offline-copy";
import { getOfflineScope } from "../../core/offline-storage";

export type NoteStyle = { font: string; size: number };
/** Set when the note is a scene or a video script. */
export type NoteScript = { id: string; projectId: string; kind: "scene" | "video"; status: "draft" | "review" | "locked" };
export type NoteSnapshot = { text: string; title: string; style: NoteStyle; seq: number; script?: NoteScript | null };
/** Typing the server hasn't taken yet: `op` turns `base` (the last text it confirmed) into what's on screen. */
export type NoteDraft = { base: string; op: TextOp | null; title?: string; style?: NoteStyle };

const PREFIX = "cluster.note-draft:";
const keyOf = (id: string) => `${PREFIX}${getOfflineScope()}:${id}`;

export function readNoteDraft(id: string): NoteDraft | null {
  try { return JSON.parse(localStorage.getItem(keyOf(id)) || "null"); } catch { return null; }
}
/** False when this device has no room for it. */
export function saveNoteDraft(id: string, draft: NoteDraft) {
  try { localStorage.setItem(keyOf(id), JSON.stringify(draft)); return true; } catch { return false; }
}
export function dropNoteDraft(id: string) { try { localStorage.removeItem(keyOf(id)); } catch { /* blocked */ } }

// One window looks after a note's draft, so the same typing is never sent twice.
const held = new Set<string>();
export async function claimNote(id: string): Promise<(() => void) | null> {
  const name = keyOf(id);
  if (held.has(name)) return null;
  held.add(name);
  if (!navigator.locks) return () => { held.delete(name); };
  return new Promise((resolve) => {
    void navigator.locks.request(name, { ifAvailable: true }, (lock) => {
      if (!lock) { held.delete(name); resolve(null); return; }
      return new Promise<void>((release) => resolve(() => { held.delete(name); release(); }));
    }).catch(() => { held.delete(name); resolve(null); });
  });
}

/** Sends typing left over from notes that aren't open any more. */
export async function sendNoteDrafts() {
  const mine = `${PREFIX}${getOfflineScope()}:`;
  let ids: string[] = [];
  try { ids = Object.keys(localStorage).filter((key) => key.startsWith(mine)).map((key) => key.slice(mine.length)); } catch { return; }
  for (const id of ids) {
    const release = await claimNote(id);
    if (!release) continue;
    try {
      const draft = readNoteDraft(id);
      if (!draft) continue;
      const path = `/api/library/${id}/live`;
      const now = await api<NoteSnapshot>(path, { offlineCopy: false });
      const op = draft.op ? rebaseTextOp(draft.base, draft.op, now.text) : null;
      const saved = await api<{ seq: number }>(path, { method: "POST", body: JSON.stringify({ clientId: `draft-${crypto.randomUUID()}`, baseSeq: now.seq, ...(op ? { op } : {}), ...(draft.title !== undefined ? { title: draft.title } : {}), ...(draft.style ? { style: draft.style } : {}) }) });
      dropNoteDraft(id);
      saveOfflineCopy(path, { ...now, text: op ? applyTextOp(now.text, op) : now.text, title: draft.title ?? now.title, style: draft.style ?? now.style, seq: saved.seq });
    } catch (reason) {
      // Refused or gone: the draft stays here for when the note is opened again.
      if (isApiNetworkFailure(reason)) return;
    } finally { release(); }
  }
}
