import { Fragment, Slice, type Mark, type MarkType, type Node as PMNode, type NodeType } from "prosemirror-model";
import { EditorState, NodeSelection, Plugin, PluginKey, TextSelection, type Command, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet, EditorView, type NodeView } from "prosemirror-view";
import { findWrapping, ReplaceStep } from "prosemirror-transform";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark } from "prosemirror-commands";
import { history, redo, undo } from "prosemirror-history";
import { InputRule, inputRules, textblockTypeInputRule, wrappingInputRule } from "prosemirror-inputrules";
import { liftListItem, sinkListItem, splitListItem, wrapInList } from "prosemirror-schema-list";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { addColumnAfter, addRowAfter, deleteColumn, deleteRow, deleteTable, goToNextCell, isInTable, tableEditing } from "prosemirror-tables";
import { MEDIA_WIDTHS, noteSchema as S, parseNote, serializeNote, type MediaAttrs } from "./note-schema";
import { SUGGESTED_BREAK } from "@cluster/shared";
import { noteFontFamily } from "../../core/note-fonts";
import { notePages } from "./note-pages";
import { writingPlugins, type CastEntry, type WritingFormat } from "./note-writing";
import "prosemirror-view/style/prosemirror.css";
import "prosemirror-gapcursor/style/gapcursor.css";
import "prosemirror-tables/style/tables.css";

// The live Notes editor: ProseMirror with Markdown shortcuts, a slash menu,
// media you can paste, drop, resize and caption, and remote edits merged in
// place so the cursor stays put while others type.

export type SlashState = { from: number; to: number; query: string; left: number; top: number } | null;
export type NoteEditorOptions = {
  noteId: string;
  editable: boolean;
  mediaUrl: (ref: string) => string;
  upload: (file: File) => Promise<{ ref: string; kind: "image" | "video" }>;
  onMarkdown: (markdown: string) => void;
  onUpdate: (view: EditorView) => void;
  onSlash: (state: SlashState) => void;
  onError: (message: string) => void;
  onFocus?: (focused: boolean) => void;
  slashKey?: (key: string) => boolean;
  /** Edits become suggestions while this says so. */
  suggesting?: () => boolean;
  /** Suggestion ids made here, so typing on continues the same one. */
  mySuggestions?: Set<string>;
  onCommentClick?: (id: string | null) => void;
  onContextMenu?: (event: MouseEvent) => void;
  /** Laid out as a scene or a video script instead of pages. */
  writing?: { format: WritingFormat; cast: CastEntry[]; onEntry?: (id: string) => void };
};

const REMOTE = "cluster-remote";

// ---------- Commands ----------

export function markActive(state: EditorState, type: MarkType) {
  const { from, $from, to, empty } = state.selection;
  return empty ? Boolean(type.isInSet(state.storedMarks || $from.marks())) : state.doc.rangeHasMark(from, to, type);
}

/** Set (or clear, with null) one styled-span mark on the selection. */
export function setStyleMark(type: MarkType, attrs: Record<string, unknown> | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (!dispatch) return true;
    const tr = state.tr;
    if (empty) {
      const marks = type.removeFromSet(state.storedMarks || state.selection.$from.marks());
      tr.setStoredMarks(attrs ? type.create(attrs).addToSet(marks) : marks);
    } else {
      tr.removeMark(from, to, type);
      if (attrs) tr.addMark(from, to, type.create(attrs));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

export function setLink(href: string | null): Command {
  return (state, dispatch) => {
    const { from, to, empty } = state.selection;
    if (dispatch) {
      const tr = state.tr;
      if (!href) { tr.removeMark(from, to, S.marks.link); dispatch(tr); return true; }
      if (empty) tr.insert(from, S.text(href, [S.marks.link.create({ href })]));
      else tr.addMark(from, to, S.marks.link.create({ href }));
      dispatch(tr);
    }
    return true;
  };
}

function listItemAt(state: EditorState) {
  const { $from } = state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type === S.nodes.list_item) return { node: $from.node(depth), pos: $from.before(depth), list: $from.node(depth - 1), listPos: $from.before(depth - 1) };
  }
  return null;
}

/** Bullets, numbers or tasks: wraps, switches or unwraps the current block. */
export function toggleList(kind: "bullet" | "ordered" | "task"): Command {
  return (state, dispatch) => {
    const type = kind === "ordered" ? S.nodes.ordered_list : S.nodes.bullet_list;
    const found = listItemAt(state);
    if (found) {
      const isTask = found.node.attrs.checked !== null;
      const same = found.list.type === type && (kind === "task") === isTask;
      if (same) return liftListItem(S.nodes.list_item)(state, dispatch);
      if (!dispatch) return true;
      const tr = state.tr;
      if (found.list.type !== type) tr.setNodeMarkup(found.listPos, type, kind === "ordered" ? { start: 1 } : null);
      found.list.forEach((item, offset) => {
        const pos = found.listPos + 1 + offset;
        if (kind === "task" && item.attrs.checked === null) tr.setNodeMarkup(pos, null, { checked: false });
        if (kind !== "task" && item.attrs.checked !== null) tr.setNodeMarkup(pos, null, { checked: null });
      });
      dispatch(tr);
      return true;
    }
    if (kind !== "task") return wrapInList(type)(state, dispatch);
    return wrapInList(type)(state, dispatch && ((tr: Transaction) => {
      tr.doc.nodesBetween(tr.mapping.map(state.selection.from), tr.mapping.map(state.selection.to), (node, pos) => {
        if (node.type === S.nodes.list_item && node.attrs.checked === null) tr.setNodeMarkup(pos, null, { checked: false });
      });
      dispatch(tr);
    }));
  };
}

export function setBlock(kind: "paragraph" | "h1" | "h2" | "h3" | "quote" | "code"): Command {
  if (kind === "paragraph") return setBlockType(S.nodes.paragraph);
  if (kind === "quote") return setBlockType(S.nodes.blockquote);
  if (kind === "code") return setBlockType(S.nodes.code_block);
  return (state, dispatch) => {
    const level = Number(kind.slice(1));
    const { $from } = state.selection;
    if ($from.parent.type === S.nodes.heading && $from.parent.attrs.level === level) return setBlockType(S.nodes.paragraph)(state, dispatch);
    return setBlockType(S.nodes.heading, { level })(state, dispatch);
  };
}

/** Put a block node (divider, media) after the current block; typing continues below it. */
// ---------- Tables ----------

/** A new table: a header row and two empty rows. */
export function newTable(columns = 3, bodyRows = 2) {
  const row = (type: "table_header" | "table_cell") => S.nodes.table_row.create(null, Array.from({ length: columns }, () => S.nodes[type].create()));
  return S.nodes.table.create(null, [row("table_header"), ...Array.from({ length: bodyRows }, () => row("table_cell"))]);
}

/** Tab and Enter walk the cells; past the last cell they add a row. */
const nextCell: Command = (state, dispatch, view) => {
  if (!isInTable(state)) return false;
  if (goToNextCell(1)(state, dispatch)) return true;
  if (!dispatch || !view) return true;
  addRowAfter(state, dispatch);
  return goToNextCell(1)(view.state, view.dispatch);
};
const previousCell: Command = (state, dispatch) => isInTable(state) && (goToNextCell(-1)(state, dispatch) || true);

export { addColumnAfter, addRowAfter, deleteColumn, deleteRow, deleteTable, isInTable };

export function insertBlock(node: PMNode): Command {
  return (state, dispatch) => {
    if (!dispatch) return true;
    const tr = state.tr;
    const pos = placeBlock(tr, state.selection.from, node);
    const after = pos + node.nodeSize;
    if (!tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, S.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Insert a block at a position: it replaces an empty paragraph, else goes after the top-level block. */
function placeBlock(tr: Transaction, at: number, node: PMNode) {
  const $at = tr.doc.resolve(Math.min(at, tr.doc.content.size));
  if ($at.depth === 0) { tr.insert($at.pos, node); return $at.pos; }
  const block = $at.node(1);
  if (block.type === S.nodes.paragraph && !block.content.size) { tr.replaceWith($at.before(1), $at.after(1), node); return $at.before(1); }
  tr.insert($at.after(1), node);
  return $at.after(1);
}

export function toggleTaskAtCursor(state: EditorState, dispatch?: (tr: Transaction) => void) {
  const found = listItemAt(state);
  if (!found || found.node.attrs.checked === null) return false;
  dispatch?.(state.tr.setNodeMarkup(found.pos, null, { checked: !found.node.attrs.checked }));
  return true;
}

const splitItem: Command = (state, dispatch) => {
  const found = listItemAt(state);
  return splitListItem(S.nodes.list_item, found && found.node.attrs.checked !== null ? { checked: false } : undefined)(state, dispatch);
};

// Backspace at the start of a heading, quote or code block turns it back into text.
const resetBlock: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || $from.parent.type === S.nodes.paragraph || !$from.parent.isTextblock) return false;
  if ($from.depth > 1 && $from.node(-1).type === S.nodes.list_item) return false;
  return setBlockType(S.nodes.paragraph)(state, dispatch);
};

const hardBreak: Command = chainCommands(exitCode, (state, dispatch) => {
  dispatch?.(state.tr.replaceSelectionWith(S.nodes.hard_break.create()).scrollIntoView());
  return true;
});

// ---------- Input rules ----------

function markRule(pattern: RegExp, type: MarkType, attrs?: Record<string, unknown>) {
  // Groups: 1 before, 2 open, 3 text, 4 close. The last character of the close
  // hasn't been inserted yet when the rule runs.
  return new InputRule(pattern, (state, match, start, end) => {
    const from = start + match[1].length;
    const textStart = from + match[2].length;
    const textEnd = textStart + match[3].length;
    const tr = state.tr.delete(textEnd, end).delete(from, textStart);
    tr.addMark(from, from + match[3].length, type.create(attrs)).removeStoredMark(type);
    return tr;
  });
}

function taskRule() {
  return new InputRule(/^\[( |x|X)?\]\s$/, (state, match, start, end) => {
    const checked = (match[1] || " ").toLowerCase() === "x";
    const $start = state.doc.resolve(start);
    if ($start.depth >= 2 && $start.node(-1).type === S.nodes.list_item) return state.tr.delete(start, end).setNodeMarkup($start.before(-1), null, { checked });
    const tr = state.tr.delete(start, end);
    const range = tr.doc.resolve(start).blockRange();
    const wrapping = range && findWrapping(range, S.nodes.bullet_list);
    if (!range || !wrapping) return null;
    tr.wrap(range, wrapping);
    tr.setNodeMarkup(range.start + 1, null, { checked });
    return tr;
  });
}

function dividerRule() {
  return new InputRule(/^(?:---|\*\*\*)$/, (state, _match, start) => {
    const $start = state.doc.resolve(start);
    if ($start.depth !== 1 || $start.parent.type !== S.nodes.paragraph) return null;
    const tr = state.tr.replaceWith($start.before(), $start.after(), [S.nodes.horizontal_rule.create(), S.nodes.paragraph.create()]);
    return tr.setSelection(TextSelection.near(tr.doc.resolve($start.before() + 2)));
  });
}

const rules = inputRules({
  rules: [
    textblockTypeInputRule(/^(#{1,3})\s$/, S.nodes.heading, (match) => ({ level: match[1].length })),
    textblockTypeInputRule(/^>\s$/, S.nodes.blockquote),
    textblockTypeInputRule(/^```$/, S.nodes.code_block),
    wrappingInputRule(/^\s*([-+*])\s$/, S.nodes.bullet_list),
    wrappingInputRule(/^(\d+)\.\s$/, S.nodes.ordered_list, (match) => ({ start: Number(match[1]) }), (match, node) => node.childCount + Number(node.attrs.start) === Number(match[1])),
    taskRule(),
    dividerRule(),
    markRule(/(^|[^*\w])(\*\*)([^*\s](?:[^*]*[^*\s])?)(\*\*)$/, S.marks.strong),
    markRule(/(^|[^*\w])(\*)([^*\s](?:[^*]*[^*\s])?)(\*)$/, S.marks.em),
    markRule(/(^|[^~\w])(~~)([^~\s](?:[^~]*[^~\s])?)(~~)$/, S.marks.strike),
    markRule(/(^|[^=\w])(==)([^=\s](?:[^=]*[^=\s])?)(==)$/, S.marks.highlight, { color: "yellow" }),
    markRule(/(^|[^`\w])(`)([^`]+)(`)$/, S.marks.code),
  ],
});

// ---------- Plugins ----------

const placeholderKey = new PluginKey("note-placeholder");
function placeholder(editable: boolean) {
  return new Plugin({
    key: placeholderKey,
    props: {
      decorations(state) {
        const { doc, selection } = state;
        const decorations: Decoration[] = [];
        const only = doc.childCount === 1 && doc.firstChild!.type === S.nodes.paragraph && !doc.firstChild!.content.size;
        if (only) decorations.push(Decoration.node(0, doc.firstChild!.nodeSize, { class: "is-empty", "data-placeholder": editable ? "Write, or type / for blocks" : "Empty note." }));
        else if (editable && selection.empty) {
          const { $from } = selection;
          if ($from.parent.type === S.nodes.paragraph && !$from.parent.content.size && $from.depth === 1) decorations.push(Decoration.node($from.before(), $from.after(), { class: "is-empty", "data-placeholder": "Type / for blocks" }));
        }
        return DecorationSet.create(doc, decorations);
      },
    },
  });
}

// Passages with open comment threads, highlighted.
export const commentKey = new PluginKey<{ set: DecorationSet; active: string | null }>("note-comments");
export type CommentRange = { id: string; from: number; to: number };
const commentMark = (range: CommentRange, active: string | null) => Decoration.inline(range.from, range.to, { class: range.id === active ? "note-comment-mark is-active" : "note-comment-mark", "data-comment": range.id }, { id: range.id });
function comments() {
  return new Plugin({
    key: commentKey,
    state: {
      init: () => ({ set: DecorationSet.empty, active: null as string | null }),
      apply(tr, value) {
        const next = tr.getMeta(commentKey) as { ranges?: CommentRange[]; active?: string | null } | undefined;
        const active = next && "active" in next ? next.active ?? null : value.active;
        if (!next) return { set: value.set.map(tr.mapping, tr.doc), active };
        const ranges = next.ranges || value.set.map(tr.mapping, tr.doc).find().map((mark) => ({ id: mark.spec.id as string, from: mark.from, to: mark.to }));
        return { set: DecorationSet.create(tr.doc, ranges.filter((range) => range.to > range.from).map((range) => commentMark(range, active))), active };
      },
    },
    props: { decorations: (state) => commentKey.getState(state)?.set },
  });
}
/** Mark the passages with open threads. They follow the text from here on. */
export function setCommentRanges(view: EditorView, ranges: CommentRange[]) { view.dispatch(view.state.tr.setMeta(commentKey, { ranges }).setMeta("addToHistory", false)); }
export function setActiveComment(view: EditorView, active: string | null) {
  if (commentKey.getState(view.state)?.active !== active) view.dispatch(view.state.tr.setMeta(commentKey, { active }).setMeta("addToHistory", false));
}
export function commentRanges(view: EditorView): CommentRange[] {
  return (commentKey.getState(view.state)?.set.find() || []).map((mark) => ({ id: mark.spec.id as string, from: mark.from, to: mark.to }));
}

// Comments are placed by where their passage is in the note's Markdown, which
// the server keeps in step with every edit. A stand-in character carries a
// spot from one form to the other.
const SPOT = "\ue000";
/** Markdown positions as document positions; null when a spot fell inside formatting. */
export function markdownSpots(markdown: string, offsets: number[]): Array<number | null> {
  const order = offsets.map((offset, index) => ({ offset: Math.max(0, Math.min(markdown.length, offset)), index })).sort((a, b) => a.offset - b.offset || a.index - b.index);
  let text = "", last = 0;
  for (const { offset } of order) { text += markdown.slice(last, offset) + SPOT; last = offset; }
  const found: number[] = [];
  parseNote(text + markdown.slice(last)).descendants((node, pos) => {
    if (node.isText) for (let at = node.text!.indexOf(SPOT); at >= 0; at = node.text!.indexOf(SPOT, at + 1)) found.push(pos + at - found.length);
    return true;
  });
  const out = new Array<number | null>(offsets.length).fill(null);
  if (found.length === order.length) order.forEach(({ index }, at) => { out[index] = found[at]; });
  return out;
}
/** A selection as Markdown positions, or null when they can't be told exactly. */
export function selectionInMarkdown(state: EditorState, markdown: string): { start: number; end: number } | null {
  const { from, to } = state.selection;
  const text = serializeNote(state.tr.insertText(SPOT, to).insertText(SPOT, from).doc);
  const start = text.indexOf(SPOT), second = text.indexOf(SPOT, start + 1);
  if (start < 0 || second < 0 || text.replaceAll(SPOT, "") !== markdown) return null;
  return { start, end: second - 1 };
}

// ---------- Suggested edits ----------

export type NoteSuggestion = { id: string; from: number; to: number; added: string; removed: string };
/** The suggestions in a note, in order, each with what it adds and takes out. */
export function noteSuggestions(doc: PMNode): NoteSuggestion[] {
  const found = new Map<string, NoteSuggestion>();
  doc.descendants((node, pos) => {
    if (!node.isText) return true;
    for (const mark of node.marks) if (mark.type === S.marks.added || mark.type === S.marks.removed) {
      const id = String(mark.attrs.id), entry = found.get(id) || { id, from: pos, to: pos, added: "", removed: "" };
      entry.to = pos + node.nodeSize;
      entry[mark.type === S.marks.added ? "added" : "removed"] += node.text;
      found.set(id, entry);
    }
    return true;
  });
  return [...found.values()];
}

/** Take or turn down one suggestion (or every one). */
export function settleSuggestion(id: string | null, accept: boolean): Command {
  return (state, dispatch) => {
    const tr = state.tr;
    const spots: Array<{ from: number; to: number; mark: Mark }> = [];
    state.doc.descendants((node, pos) => {
      for (const mark of node.marks) if ((mark.type === S.marks.added || mark.type === S.marks.removed) && (id === null || mark.attrs.id === id)) spots.push({ from: pos, to: pos + node.nodeSize, mark });
      return true;
    });
    if (!spots.length) return false;
    if (!dispatch) return true;
    for (const { from, to, mark } of spots.reverse()) {
      if ((mark.type === S.marks.added) !== accept) { tr.delete(tr.mapping.map(from), tr.mapping.map(to)); continue; }
      const start = tr.mapping.map(from), end = tr.mapping.map(to, -1);
      tr.removeMark(start, end, mark);
      if (!accept) continue;
      // A suggested line break becomes a real one.
      const text = tr.doc.textBetween(start, end);
      for (let at = text.lastIndexOf(SUGGESTED_BREAK); at >= 0; at = at ? text.lastIndexOf(SUGGESTED_BREAK, at - 1) : -1) tr.replaceWith(start + at, start + at + 1, S.nodes.hard_break.create());
    }
    dispatch(tr.setMeta(SETTLE, true).scrollIntoView());
    return true;
  };
}
const SETTLE = "cluster-settle-suggestion";
const newSuggestionId = () => `s${Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => (byte % 36).toString(36)).join("")}`;

/**
 * An edit as a suggestion: what it would take out is struck through and what it
 * would put in is marked as new. Returns null for edits that can't be shown
 * that way (styles, moving blocks). Typing on carries on the same suggestion.
 */
function asSuggestion(state: EditorState, tr: Transaction, mine: Set<string>): Transaction | null {
  if (tr.steps.length !== 1 || !(tr.steps[0] instanceof ReplaceStep)) return null;
  const { from, to, slice } = tr.steps[0] as ReplaceStep;
  // New words as one line of text; where a block or line broke, a ↵.
  const pieces: PMNode[] = [];
  let broken = false;
  const add = (text: string, marks: readonly Mark[] = []) => { if (text) pieces.push(S.text(text, marks.filter((mark) => mark.type !== S.marks.added && mark.type !== S.marks.removed))); };
  slice.content.nodesBetween(0, slice.content.size, (node) => {
    if (node.isTextblock) { if (broken) add(SUGGESTED_BREAK); broken = true; }
    if (node.isText) add(node.text || "", node.marks);
    else if (node.type === S.nodes.hard_break) add(SUGGESTED_BREAK);
    return true;
  });
  if (!pieces.length && slice.size) add(SUGGESTED_BREAK);
  const next = state.tr;
  const near = [from, to].flatMap((pos) => { const $pos = state.doc.resolve(pos); return [$pos.nodeBefore, $pos.nodeAfter]; }).flatMap((node) => node?.marks || []);
  const id = String(near.find((mark) => (mark.type === S.marks.added || mark.type === S.marks.removed) && mine.has(mark.attrs.id))?.attrs.id || newSuggestionId());
  mine.add(id);
  const cuts: Array<[number, number, boolean]> = [];
  if (to > from) state.doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isText) return true;
    const own = node.marks.some((mark) => mark.type === S.marks.added && mine.has(mark.attrs.id));
    if (!node.marks.some((mark) => mark.type === S.marks.removed)) cuts.push([Math.max(from, pos), Math.min(to, pos + node.nodeSize), own]);
    return false;
  });
  // Words you suggested yourself simply go; everyone else's are struck through.
  for (const [start, end, own] of cuts.reverse()) if (own) next.delete(start, end); else next.addMark(start, end, S.marks.removed.create({ id }));
  let caret = next.mapping.map(from, -1);
  if (pieces.length) {
    const at = next.mapping.map(to), $at = next.doc.resolve(at);
    if (!$at.parent.isTextblock || $at.parent.type === S.nodes.code_block) return null;
    next.insert(at, pieces.map((node) => node.mark(S.marks.added.create({ id }).addToSet(node.marks))));
    caret = at + pieces.reduce((sum, node) => sum + node.nodeSize, 0);
  } else if (tr.selection.from === to && to > from) caret = next.mapping.map(to);
  next.setSelection(TextSelection.near(next.doc.resolve(caret), pieces.length ? -1 : 1));
  return next.docChanged || next.selectionSet ? next.scrollIntoView() : null;
}

// Other people's carets and selections. Positions are mapped through local
// edits until their next presence update arrives.
export type RemoteCursor = { id: string; name: string; color: string; from: number; to: number };
export const remoteCursorKey = new PluginKey<DecorationSet>("note-remote-cursors");
function remoteCursors() {
  return new Plugin<DecorationSet>({
    key: remoteCursorKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        const cursors = tr.getMeta(remoteCursorKey) as RemoteCursor[] | undefined;
        if (!cursors) return set.map(tr.mapping, tr.doc);
        const size = tr.doc.content.size;
        const decorations: Decoration[] = [];
        for (const cursor of cursors) {
          const from = Math.max(0, Math.min(size, cursor.from)), to = Math.max(0, Math.min(size, cursor.to));
          if (to > from) decorations.push(Decoration.inline(from, to, { class: "note-remote-selection", style: `background-color: color-mix(in srgb, ${cursor.color} 24%, transparent)` }));
          const caret = document.createElement("span");
          caret.className = "note-remote-caret";
          caret.style.setProperty("--caret", cursor.color);
          const label = document.createElement("span");
          label.textContent = cursor.name;
          caret.appendChild(label);
          decorations.push(Decoration.widget(to, caret, { key: `caret-${cursor.id}`, side: 1, ignoreSelection: true }));
        }
        return DecorationSet.create(tr.doc, decorations);
      },
    },
    props: { decorations: (state) => remoteCursorKey.getState(state) },
  });
}

export function setRemoteCursors(view: EditorView, cursors: RemoteCursor[]) {
  view.dispatch(view.state.tr.setMeta(remoteCursorKey, cursors).setMeta("addToHistory", false));
}

/** Replace the document as a local edit (undoable, sent to everyone), e.g. restoring a version. */
export function replaceDocument(view: EditorView, markdown: string) {
  const next = parseNote(markdown);
  view.dispatch(view.state.tr.replaceWith(0, view.state.doc.content.size, next.content).scrollIntoView());
}

/** Where a passage is in the document, for jumping to a comment. */
export function findText(doc: PMNode, needle: string): [number, number] | null {
  let found: [number, number] | null = null;
  const target = needle.trim();
  if (!target) return null;
  doc.descendants((node, pos) => {
    if (found) return false;
    if (!node.isTextblock) return true;
    let text = "";
    const offsets: number[] = [];
    node.forEach((child, offset) => {
      if (!child.isText) return;
      for (let i = 0; i < (child.text || "").length; i += 1) offsets.push(pos + 1 + offset + i);
      text += child.text;
    });
    const at = text.indexOf(target);
    if (at >= 0) found = [offsets[at], offsets[at + target.length - 1] + 1];
    return false;
  });
  return found;
}

// Uploads in flight show a placeholder where the media will land.
const uploadKey = new PluginKey<DecorationSet>("note-uploads");
function uploads() {
  return new Plugin<DecorationSet>({
    key: uploadKey,
    state: {
      init: () => DecorationSet.empty,
      apply(tr, set) {
        set = set.map(tr.mapping, tr.doc);
        const action = tr.getMeta(uploadKey) as { add?: { id: string; pos: number; name: string }; remove?: string } | undefined;
        if (action?.add) {
          const widget = document.createElement("div");
          widget.className = "note-upload";
          widget.textContent = `Uploading ${action.add.name}…`;
          set = set.add(tr.doc, [Decoration.widget(action.add.pos, widget, { id: action.add.id, side: -1 })]);
        }
        if (action?.remove) set = set.remove(set.find(undefined, undefined, (spec) => spec.id === action.remove));
        return set;
      },
    },
    props: { decorations: (state) => uploadKey.getState(state) },
  });
}

let uploadSeq = 0;
export function uploadFiles(view: EditorView, files: File[], pos: number, options: Pick<NoteEditorOptions, "upload" | "onError">) {
  const media = files.filter((file) => /^(image|video)\//.test(file.type));
  if (media.length < files.length) options.onError("Notes take images, GIFs and videos.");
  for (const file of media) {
    const id = `u${uploadSeq += 1}`;
    view.dispatch(view.state.tr.setMeta(uploadKey, { add: { id, pos, name: file.name || "media" } }));
    options.upload(file).then((result) => {
      const found = uploadKey.getState(view.state)?.find(undefined, undefined, (spec) => spec.id === id)[0];
      const at = found ? found.from : view.state.doc.content.size;
      const tr = view.state.tr.setMeta(uploadKey, { remove: id });
      placeBlock(tr, at, S.nodes.media.create({ ref: result.ref, kind: result.kind, caption: "", width: 100, align: "center" }));
      view.dispatch(tr);
    }).catch((reason) => {
      view.dispatch(view.state.tr.setMeta(uploadKey, { remove: id }));
      options.onError(reason instanceof Error ? reason.message : "The upload failed.");
    });
  }
}

// The slash menu: "/" at the start of an empty line opens it.
function slash(options: NoteEditorOptions) {
  let last = "";
  return new Plugin({
    view: () => ({
      update(view) {
        const { selection } = view.state;
        let state: SlashState = null;
        if (options.editable && selection.empty) {
          const { $from } = selection;
          const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
          const match = $from.parent.type === S.nodes.paragraph ? /^\/([\w ]{0,24})$/.exec(before) : null;
          if (match) {
            const coords = view.coordsAtPos($from.pos);
            state = { from: $from.pos - before.length, to: $from.pos, query: match[1].toLowerCase(), left: coords.left, top: coords.bottom };
          }
        }
        const key = state ? `${state.from}:${state.query}:${Math.round(state.left)}:${Math.round(state.top)}` : "";
        if (key !== last) { last = key; options.onSlash(state); }
      },
      destroy() { options.onSlash(null); },
    }),
    props: {
      handleKeyDown(view, event) {
        if (!last || !options.slashKey) return false;
        if (["ArrowUp", "ArrowDown", "Enter", "Escape", "Tab"].includes(event.key)) return options.slashKey(event.key);
        return false;
      },
    },
  });
}

// ---------- Node views ----------

const SVG = "http://www.w3.org/2000/svg";
function icon(path: string) {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(SVG, "path");
  shape.setAttribute("d", path);
  svg.appendChild(shape);
  return svg;
}
const ICONS = {
  left: "M4 6h16M4 10h10M4 14h16M4 18h10",
  center: "M4 6h16M7 10h10M4 14h16M7 18h10",
  right: "M4 6h16M10 10h10M4 14h16M10 18h10",
  trash: "M5 7h14M10 11v6M14 11v6M6 7l1 12h10l1-12M9 7V4h6v3",
};

class MediaView implements NodeView {
  dom: HTMLElement;
  private frame: HTMLElement;
  private media: HTMLImageElement | HTMLVideoElement | null = null;
  private caption: HTMLInputElement | HTMLElement;
  private bar: HTMLElement | null = null;
  constructor(private node: PMNode, private view: EditorView, private getPos: () => number | undefined, private options: NoteEditorOptions) {
    this.dom = document.createElement("figure");
    this.dom.className = "note-media";
    this.frame = document.createElement("div");
    this.frame.className = "note-media__frame";
    this.dom.appendChild(this.frame);
    if (options.editable) {
      const handle = document.createElement("span");
      handle.className = "note-media__handle";
      handle.title = "Drag to resize";
      handle.addEventListener("pointerdown", (event) => this.resize(event));
      this.frame.appendChild(handle);
      this.bar = this.toolbar();
      this.frame.appendChild(this.bar);
      const input = document.createElement("input");
      input.className = "note-media__caption";
      input.placeholder = "Add a caption";
      input.addEventListener("input", () => this.set({ caption: input.value.replace(/[\]\n]/g, " ") }));
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === "ArrowDown") { event.preventDefault(); this.leave(1); }
        if (event.key === "ArrowUp") { event.preventDefault(); this.leave(-1); }
      });
      this.caption = input;
    } else this.caption = document.createElement("figcaption");
    this.caption.classList.add("note-media__caption");
    this.dom.appendChild(this.caption);
    this.render(true);
  }

  private set(attrs: Partial<MediaAttrs>) {
    const pos = this.getPos();
    if (pos === undefined) return;
    this.view.dispatch(this.view.state.tr.setNodeMarkup(pos, null, { ...this.node.attrs, ...attrs }));
  }

  private leave(direction: 1 | -1) {
    const pos = this.getPos();
    if (pos === undefined) return;
    const target = direction > 0 ? pos + this.node.nodeSize : pos;
    const { state } = this.view;
    let tr = state.tr;
    if (direction > 0 && !(state.doc.resolve(target).nodeAfter?.isTextblock)) tr = tr.insert(target, S.nodes.paragraph.create());
    tr.setSelection(TextSelection.near(tr.doc.resolve(direction > 0 ? target + 1 : Math.max(0, target - 1)), direction));
    this.view.dispatch(tr);
    this.view.focus();
  }

  private toolbar() {
    const bar = document.createElement("div");
    bar.className = "note-media__bar";
    bar.contentEditable = "false";
    const button = (label: string | SVGElement, title: string, run: () => void, key?: string) => {
      const element = document.createElement("button");
      element.type = "button";
      element.title = title;
      if (key) element.dataset.key = key;
      if (typeof label === "string") element.textContent = label; else element.appendChild(label);
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", (event) => { event.preventDefault(); run(); });
      bar.appendChild(element);
      return element;
    };
    for (const [label, width] of [["S", 33], ["M", 50], ["L", 75], ["Full", 100]] as const) button(label, `${width}% wide`, () => this.set({ width }), `w${width}`);
    const gap = document.createElement("i");
    bar.appendChild(gap);
    for (const align of ["left", "center", "right"] as const) button(icon(ICONS[align]), `Align ${align}`, () => this.set({ align }), align);
    const gap2 = document.createElement("i");
    bar.appendChild(gap2);
    button(icon(ICONS.trash), "Remove", () => {
      const pos = this.getPos();
      if (pos !== undefined) this.view.dispatch(this.view.state.tr.delete(pos, pos + this.node.nodeSize));
    }, "remove");
    return bar;
  }

  private resize(event: PointerEvent) {
    event.preventDefault();
    const container = this.dom.parentElement?.getBoundingClientRect();
    const frame = this.frame.getBoundingClientRect();
    if (!container) return;
    const align = this.node.attrs.align;
    let width = Number(this.node.attrs.width);
    const move = (next: PointerEvent) => {
      const pixels = align === "right" ? frame.right - next.clientX : align === "center" ? (next.clientX - (frame.left + frame.width / 2)) * 2 : next.clientX - frame.left;
      width = Math.round(Math.min(100, Math.max(20, (pixels / container.width) * 100)) / 5) * 5;
      this.dom.style.setProperty("--note-media-width", `${width}%`);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      this.dom.classList.remove("is-resizing");
      this.set({ width });
    };
    this.dom.classList.add("is-resizing");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  private render(first = false) {
    const attrs = this.node.attrs as MediaAttrs;
    this.dom.dataset.align = attrs.align;
    this.dom.dataset.kind = attrs.kind;
    this.dom.style.setProperty("--note-media-width", `${attrs.width}%`);
    const url = this.options.mediaUrl(attrs.ref);
    const want = attrs.kind === "video" ? "VIDEO" : "IMG";
    if (first || !this.media || this.media.tagName !== want || this.media.dataset.ref !== attrs.ref) {
      this.media?.remove();
      const element = attrs.kind === "video" ? document.createElement("video") : document.createElement("img");
      element.dataset.ref = attrs.ref;
      element.crossOrigin = "use-credentials";
      if (element instanceof HTMLVideoElement) {
        element.controls = true;
        element.preload = "metadata";
        element.playsInline = true;
        element.src = `${url}#t=0.1`;
      } else {
        element.decoding = "async";
        element.loading = "lazy";
        element.draggable = false;
        element.src = url;
        element.alt = attrs.caption;
      }
      element.addEventListener("error", () => this.dom.classList.add("is-missing"));
      element.addEventListener(element instanceof HTMLVideoElement ? "loadedmetadata" : "load", () => this.dom.classList.remove("is-missing"));
      this.frame.insertBefore(element, this.frame.firstChild);
      this.media = element;
    }
    if (this.media instanceof HTMLImageElement) this.media.alt = attrs.caption;
    if (this.caption instanceof HTMLInputElement) { if (document.activeElement !== this.caption) this.caption.value = attrs.caption; }
    else { this.caption.textContent = attrs.caption; this.caption.hidden = !attrs.caption; }
    this.bar?.querySelectorAll<HTMLButtonElement>("button[data-key]").forEach((element) => {
      const key = element.dataset.key || "";
      element.setAttribute("aria-pressed", String(key === attrs.align || key === `w${attrs.width}`));
    });
  }

  update(node: PMNode) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.render();
    return true;
  }
  selectNode() { this.dom.classList.add("is-selected"); }
  deselectNode() { this.dom.classList.remove("is-selected"); }
  stopEvent(event: Event) {
    const target = event.target as HTMLElement | null;
    if (!target) return false;
    if (target.closest(".note-media__bar, .note-media__handle")) return true;
    if (target === this.caption) return true;
    // Let the video's own controls work.
    return target.tagName === "VIDEO" && event.type !== "dragstart";
  }
  ignoreMutation() { return true; }
}

class ListItemView implements NodeView {
  dom: HTMLElement;
  contentDOM: HTMLElement;
  private box: HTMLInputElement | null = null;
  constructor(private node: PMNode, view: EditorView, getPos: () => number | undefined, editable: boolean) {
    this.dom = document.createElement("li");
    if (node.attrs.checked !== null) {
      this.dom.dataset.task = "";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.contentEditable = "false";
      box.disabled = !editable;
      box.addEventListener("mousedown", (event) => event.preventDefault());
      box.addEventListener("change", () => {
        const pos = getPos();
        if (pos !== undefined) view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...this.node.attrs, checked: box.checked }));
      });
      this.dom.appendChild(box);
      this.box = box;
    }
    this.contentDOM = document.createElement("div");
    this.dom.appendChild(this.contentDOM);
    this.sync();
  }
  private sync() {
    if (this.box) { this.box.checked = Boolean(this.node.attrs.checked); this.dom.dataset.checked = String(Boolean(this.node.attrs.checked)); }
  }
  update(node: PMNode) {
    if (node.type !== this.node.type || (node.attrs.checked === null) !== (this.node.attrs.checked === null)) return false;
    this.node = node;
    this.sync();
    return true;
  }
  stopEvent(event: Event) { return event.target === this.box; }
  ignoreMutation(mutation: { type: string; target: Node }) { return mutation.target === this.box || mutation.type === "attributes" && mutation.target === this.dom; }
}

// ---------- Clipboard ----------

function sliceMarkdown(slice: Slice) {
  try { return serializeNote(S.nodes.doc.createChecked(null, slice.content)); }
  catch {
    try { return serializeNote(S.nodes.doc.create(null, S.nodes.paragraph.create(null, slice.content))); }
    catch { return slice.content.textBetween(0, slice.content.size, "\n\n"); }
  }
}

// ---------- The view ----------

export function createNoteEditor(host: HTMLElement, markdown: string, options: NoteEditorOptions) {
  const state = EditorState.create({
    doc: parseNote(markdown),
    plugins: [
      // First, so Enter, Tab and arrows go to an open slash menu before the editing keys.
      slash(options),
      ...(options.writing ? writingPlugins(options.writing.format, options.writing.cast, options.writing.onEntry) : []),
      rules,
      keymap({
        "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo,
        "Mod-b": toggleMark(S.marks.strong), "Mod-i": toggleMark(S.marks.em), "Mod-Shift-x": toggleMark(S.marks.strike),
        "Mod-e": toggleMark(S.marks.code), "Mod-Shift-h": toggleMark(S.marks.highlight, { color: "yellow" }),
        "Mod-Alt-0": setBlock("paragraph"), "Mod-Alt-1": setBlock("h1"), "Mod-Alt-2": setBlock("h2"), "Mod-Alt-3": setBlock("h3"),
        "Mod-Shift-7": toggleList("ordered"), "Mod-Shift-8": toggleList("bullet"), "Mod-Shift-9": toggleList("task"),
        "Mod-Enter": toggleTaskAtCursor,
        Enter: chainCommands(nextCell, splitItem), "Shift-Enter": hardBreak,
        Tab: chainCommands(nextCell, sinkListItem(S.nodes.list_item)), "Shift-Tab": chainCommands(previousCell, liftListItem(S.nodes.list_item)),
        Backspace: resetBlock,
      }),
      keymap(baseKeymap),
      history(),
      dropCursor({ color: "var(--accent)", width: 2 }),
      gapCursor(),
      placeholder(options.editable),
      comments(),
      remoteCursors(),
      uploads(),
      tableEditing(),
      ...(options.writing ? [] : [notePages()]),
    ],
  });
  const view: EditorView = new EditorView(host, {
    state,
    editable: () => options.editable,
    attributes: { class: "pj-notes__read pj-notes__live", spellcheck: "true", "aria-label": "Note text", role: "textbox", "aria-multiline": "true" },
    nodeViews: {
      media: (node, nodeView, getPos) => new MediaView(node, nodeView, getPos, options),
      list_item: (node, nodeView, getPos) => new ListItemView(node, nodeView, getPos, options.editable),
    },
    markViews: {
      font: (mark: Mark) => {
        const dom = document.createElement("span");
        dom.dataset.font = "";
        dom.style.setProperty("--md-font", noteFontFamily(String(mark.attrs.font)));
        return { dom };
      },
    },
    dispatchTransaction(original) {
      let tr = original;
      if (original.docChanged && options.suggesting?.() && ![REMOTE, SETTLE, "history$"].some((key) => original.getMeta(key))) {
        const suggested = asSuggestion(view.state, original, options.mySuggestions || new Set());
        if (!suggested) { options.onError("That can't be a suggestion. Switch to Editing to change it."); view.updateState(view.state); return; }
        tr = suggested;
      }
      const next = view.state.apply(tr);
      view.updateState(next);
      if (tr.docChanged && !tr.getMeta(REMOTE)) options.onMarkdown(serializeNote(next.doc));
      options.onUpdate(view);
    },
    handleClick(_view, _pos, event) {
      const target = event.target as HTMLElement | null;
      options.onCommentClick?.(target?.closest<HTMLElement>("[data-comment]")?.dataset.comment || target?.closest<HTMLElement>("[data-suggestion]")?.dataset.suggestion || null);
      return false;
    },
    handleDOMEvents: {
      // Shift+right-click still gets the browser's own menu (spelling, look up).
      contextmenu: (_view, event) => { if (event.shiftKey || !options.onContextMenu) return false; options.onContextMenu(event); return true; },
      focus: () => { options.onFocus?.(true); return false; },
      blur: () => { options.onFocus?.(false); return false; },
    },
    handlePaste(pasteView, event) {
      const files = Array.from(event.clipboardData?.files || []);
      if (!files.length || !options.editable) return false;
      event.preventDefault();
      uploadFiles(pasteView, files, pasteView.state.selection.from, options);
      return true;
    },
    handleDrop(dropView, event, _slice, moved) {
      const files = Array.from((event as DragEvent).dataTransfer?.files || []);
      if (moved || !files.length || !options.editable) return false;
      event.preventDefault();
      const at = dropView.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY });
      uploadFiles(dropView, files, at ? at.pos : dropView.state.selection.from, options);
      return true;
    },
    clipboardTextSerializer: (slice) => sliceMarkdown(slice),
    clipboardTextParser(text) {
      const doc = parseNote(text);
      return Slice.maxOpen(doc.content);
    },
    handleClickOn(clickView, _pos, node, nodePos, event) {
      // Links open on Cmd/Ctrl-click while editing, on a plain click when reading.
      const anchor = (event.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (anchor && (!options.editable || event.metaKey || event.ctrlKey)) { window.open(anchor.href, "_blank", "noopener,noreferrer"); return true; }
      if (node.type === S.nodes.media && options.editable) { clickView.dispatch(clickView.state.tr.setSelection(NodeSelection.create(clickView.state.doc, nodePos))); return true; }
      return false;
    },
  });
  return view;
}

/** Node types and sizes, ignoring marks: two documents with the same shape share positions. */
function sameShape(a: PMNode, b: PMNode): boolean {
  if (a.type !== b.type || a.nodeSize !== b.nodeSize || a.childCount !== b.childCount) return false;
  if (a.isText) return a.text === b.text;
  for (let i = 0; i < a.childCount; i += 1) if (!sameShape(a.child(i), b.child(i))) return false;
  return true;
}

/** Bring the editor in line with new Markdown from someone else, touching only what changed. */
export function applyRemoteMarkdown(view: EditorView, markdown: string) {
  const next = parseNote(markdown);
  const current = view.state.doc;
  // Compare against how this document reads back from Markdown, so local
  // details Markdown can't hold (a space just typed in italics) aren't undone.
  const canonical = parseNote(serializeNote(current));
  const base = sameShape(canonical, current) ? canonical : current;
  const start = base.content.findDiffStart(next.content);
  if (start == null) return;
  let { a: endA, b: endB } = base.content.findDiffEnd(next.content)!;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) { endA += overlap; endB += overlap; }
  const tr = view.state.tr.replace(start, endA, next.slice(start, endB)).setMeta(REMOTE, true).setMeta("addToHistory", false);
  view.dispatch(tr);
}

/** Replace the whole document (a fresh load), without undo history of it. */
export function resetMarkdown(view: EditorView, markdown: string) {
  applyRemoteMarkdown(view, markdown);
}

export function mediaNode(attrs: Partial<MediaAttrs> & { ref: string }) {
  return S.nodes.media.create({ caption: "", kind: "image", width: 100, align: "center", ...attrs });
}

export { MEDIA_WIDTHS, S as noteSchema, Fragment };
export type { NodeType };
