/**
 * Suggested edits inside a note. They live in the text itself, so they move
 * with it and reach everyone live:
 *   {+s1a2b3c4d:new words+}   someone suggests adding this
 *   {-s1a2b3c4d:old words-}   someone suggests taking this out
 * The id ties both halves of a replacement, and its comment thread, together.
 * A suggested line break is written as ↵ until it's accepted.
 */
export const NOTE_SUGGESTION = /\{\+(s[a-z0-9]{8}):([\s\S]+?)\+\}|\{-(s[a-z0-9]{8}):([\s\S]+?)-\}/g;
export const SUGGESTED_BREAK = "\u21b5";

const settle = (text: string, keep: "added" | "removed", id?: string): string => {
  let out = text;
  // A suggestion can sit inside someone else's, so settle until nothing changes.
  for (let pass = 0; pass < 4; pass += 1) {
    const next = out.replace(NOTE_SUGGESTION, (whole, addId, added, cutId, removed) => {
      if (id && (addId || cutId) !== id) return whole;
      if (addId) return keep === "added" ? added.replaceAll(SUGGESTED_BREAK, "\n") : "";
      return keep === "removed" ? removed : "";
    });
    if (next === out) break;
    out = next;
  }
  return out;
};
/** The note as if every suggestion (or just one) were turned down. */
export const rejectNoteSuggestions = (text: string, id?: string) => settle(text, "removed", id);
/** The note as if every suggestion (or just one) were taken. */
export const acceptNoteSuggestions = (text: string, id?: string) => settle(text, "added", id);

const words = (text: string) => text.replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
/** True when the only difference between two versions is suggestions: what someone who may only suggest is allowed to send. */
export const onlySuggestionsChanged = (before: string, after: string) => words(rejectNoteSuggestions(before)) === words(rejectNoteSuggestions(after));
