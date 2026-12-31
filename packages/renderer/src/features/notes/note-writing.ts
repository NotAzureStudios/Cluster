import type { Node as PMNode } from "prosemirror-model";
import { Plugin, PluginKey, TextSelection, type Command, type EditorState } from "prosemirror-state";
import { keymap } from "prosemirror-keymap";
import { Decoration, DecorationSet, type EditorView } from "prosemirror-view";
import { noteSchema as S } from "./note-schema";

/*
 * Notes laid out for writing. A scene shows "Mara: Where's the raft?" as dialogue and marks
 * the names it knows. A video script puts what's on screen (quotes) beside what's said
 * (paragraphs), and times each section. Both stay plain Markdown underneath, so everything
 * else about notes works on them.
 */
export type WritingFormat = "scene" | "video";
export type CastEntry = { id: string; kind: string; name: string; aliases: string[]; summary?: string | null; color?: string | null; pictureItemId?: string | null };
type Names = { entries: CastEntry[]; of: Map<string, CastEntry>; any: RegExp | null };

/** Speaking pace, in words a minute. */
export const SPOKEN_WPM = 150;
const key = new PluginKey<{ names: Names; set: DecorationSet }>("note-writing");
const words = (text: string) => (text.replace(/\u200b/g, "").match(/\S+/g) || []).length;
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A name, maybe a direction in brackets, then a colon. A line in capitals counts even for someone not in the cast yet. */
const CUE = /^\s*([^\s:([][^:(\n]{0,39}?)\s*(\([^)\n]{1,60}\))?\s*:/u;

function namesOf(entries: CastEntry[]): Names {
  const of = new Map<string, CastEntry>();
  for (const entry of entries) for (const name of [entry.name, ...entry.aliases]) if (name.trim().length > 1 && !of.has(name.trim().toLowerCase())) of.set(name.trim().toLowerCase(), entry);
  const list = [...of.keys()].sort((a, b) => b.length - a.length).map(escape).join("|");
  return { entries, of, any: list ? new RegExp(`(?<![\\p{L}\\p{N}])(${list})(?![\\p{L}\\p{N}])`, "giu") : null };
}

export function cueOf(text: string, of: Map<string, CastEntry>) {
  const match = CUE.exec(text);
  if (!match) return null;
  const name = match[1].trim(), entry = of.get(name.toLowerCase()) || null;
  if (!entry && !(name.length > 1 && name === name.toUpperCase() && /\p{L}/u.test(name))) return null;
  return { name, entry, from: match[0].length - match[0].trimStart().length, to: match[0].length };
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;
/** Words said out loud: everything but headings and what's on screen. */
export function spokenWords(doc: PMNode) {
  let total = 0;
  doc.forEach((node) => { if (node.type !== S.nodes.blockquote && node.type !== S.nodes.heading && !node.isAtom) total += words(node.textContent); });
  return total;
}
export const runtimeLabel = (count: number) => clock(count / SPOKEN_WPM * 60);

function decorate(doc: PMNode, format: WritingFormat, names: Names) {
  const found: Decoration[] = [];
  if (format === "video") {
    let said = 0;
    doc.forEach((node, offset) => {
      if (node.type === S.nodes.heading) found.push(Decoration.node(offset, offset + node.nodeSize, { "data-at": runtimeLabel(said) }));
      else if (node.type === S.nodes.blockquote) found.push(Decoration.node(offset, offset + node.nodeSize, { class: "scr-shown", ...(node.textContent.replace(/\u200b/g, "").trim() ? {} : { "data-empty": "" }) }));
      else { found.push(Decoration.node(offset, offset + node.nodeSize, { class: "scr-said" })); said += words(node.textContent); }
    });
    return DecorationSet.create(doc, found);
  }
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Text and position line up only when nothing but text is inside.
    const text = node.textBetween(0, node.content.size, "\n", "\n"), at = pos + 1;
    const cue = node.type === S.nodes.paragraph ? cueOf(text, names.of) : null;
    if (cue) {
      const color = cue.entry?.color || "var(--accent)";
      found.push(Decoration.node(pos, pos + node.nodeSize, { class: "scn-line", style: `--who:${color}` }), Decoration.inline(at + cue.from, at + cue.to, { class: "scn-cue", ...(cue.entry ? { "data-entry": cue.entry.id } : {}) }));
    }
    if (names.any && text) for (const match of text.matchAll(names.any)) {
      const from = match.index!; if (cue && from < cue.to) continue;
      const entry = names.of.get(match[1].toLowerCase())!;
      found.push(Decoration.inline(at + from, at + from + match[1].length, { class: "scn-name", "data-entry": entry.id, title: entry.summary ? `${entry.name}: ${entry.summary}` : entry.name }));
    }
    return false;
  });
  return DecorationSet.create(doc, found);
}

/** Tab finishes a character's name at the start of a line: "Ma" becomes "Mara: ". */
const completeName: Command = (state, dispatch) => {
  const { $from, empty } = state.selection, names = key.getState(state)?.names;
  if (!empty || !names || $from.parent.type !== S.nodes.paragraph || $from.parentOffset !== $from.parent.content.size) return false;
  const typed = $from.parent.textContent.replace(/\u200b/g, "");
  if (!typed.trim() || typed.includes(":")) return false;
  const cast = names.entries.filter((entry) => entry.kind === "character").sort((a, b) => a.name.length - b.name.length);
  // Their own name before anything else they're called.
  const name = [...cast.map((entry) => entry.name), ...cast.flatMap((entry) => entry.aliases)].find((entry) => entry.toLowerCase().startsWith(typed.trim().toLowerCase()));
  if (!name) return false;
  if (dispatch) dispatch(state.tr.insertText(`${name}: `, $from.start(), $from.end()).scrollIntoView());
  return true;
};

const topIndex = (state: EditorState) => state.selection.$from.depth === 1 ? state.selection.$from.index(0) : -1;
function caretIn(state: EditorState, index: number) { let at = 0; for (let i = 0; i < index; i += 1) at += state.doc.child(i).nodeSize; return at + 1; }
/** Tab goes between what's said and what's shown beside it, making the other side when it isn't there. */
const otherSide: Command = (state, dispatch) => {
  const index = topIndex(state);
  if (index < 0) return false;
  const here = state.doc.child(index), next = index + 1 < state.doc.childCount ? state.doc.child(index + 1) : null;
  const wanted = here.type === S.nodes.paragraph ? S.nodes.blockquote : here.type === S.nodes.blockquote ? S.nodes.paragraph : null;
  if (!wanted) return false;
  if (dispatch) {
    const after = caretIn(state, index) - 1 + here.nodeSize;
    if (next?.type === wanted) dispatch(state.tr.setSelection(TextSelection.create(state.doc, after + 1 + next.content.size)).scrollIntoView());
    else { const tr = state.tr.insert(after, wanted.create()); dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView()); }
  }
  return true;
};
/** Enter after what's shown starts the next line to say. */
const nextLine: Command = (state, dispatch) => {
  const index = topIndex(state), { $from, empty } = state.selection;
  if (index < 0 || !empty || state.doc.child(index).type !== S.nodes.blockquote || $from.parentOffset !== $from.parent.content.size) return false;
  if (dispatch) { const after = $from.after(1), tr = state.tr.insert(after, S.nodes.paragraph.create()); dispatch(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView()); }
  return true;
};

export function writingPlugins(format: WritingFormat, cast: CastEntry[], onEntry?: (id: string) => void) {
  return [
    keymap(format === "scene" ? { Tab: completeName } : { Tab: otherSide, Enter: nextLine }),
    new Plugin<{ names: Names; set: DecorationSet }>({
      key,
      state: {
        init: (_config, state) => { const names = namesOf(cast); return { names, set: decorate(state.doc, format, names) }; },
        apply(tr, value) {
          const next = tr.getMeta(key) as CastEntry[] | undefined, names = next ? namesOf(next) : value.names;
          return next || tr.docChanged ? { names, set: decorate(tr.doc, format, names) } : value;
        },
      },
      props: {
        decorations: (state) => key.getState(state)?.set,
        // Ctrl or ⌘ click opens whoever it is; a plain click still puts the caret there.
        handleClick: (_view, _pos, event) => { const id = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-entry]")?.dataset.entry; if (!id || !onEntry || !(event.ctrlKey || event.metaKey)) return false; onEntry(id); return true; },
      },
    }),
  ];
}

export function setCast(view: EditorView, cast: CastEntry[]) {
  if (key.getState(view.state)) view.dispatch(view.state.tr.setMeta(key, cast).setMeta("addToHistory", false));
}

export type ScriptRow = { said: string; shown: string; section: string };
/** A script as rows: what's said with what's shown beside it. */
export function scriptRows(doc: PMNode): ScriptRow[] {
  const rows: ScriptRow[] = [];
  let section = "";
  doc.forEach((node) => {
    const text = node.textContent.replace(/\u200b/g, "").trim();
    if (node.type === S.nodes.heading) section = text;
    else if (node.type === S.nodes.blockquote) { const last = rows[rows.length - 1]; if (last && !last.shown && last.section === section) last.shown = text; else rows.push({ said: "", shown: text, section }); }
    else rows.push({ said: text, shown: "", section });
  });
  return rows.filter((row) => row.said || row.shown);
}
