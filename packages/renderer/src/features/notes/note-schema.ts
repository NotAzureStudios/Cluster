import { Fragment, Schema, type Mark, type MarkSpec, type Node as PMNode, type NodeSpec } from "prosemirror-model";
import { tableNodes } from "prosemirror-tables";
import { NOTE_SUGGESTION } from "@cluster/shared";

// The live Notes editor works on a ProseMirror document, but a note is stored,
// synced and exported as Markdown. This file is the one place that maps
// between the two: parseNote(markdown) → document, serializeNote(document) →
// markdown. Round trips are exact for anything the editor writes.
//
// Dialect (also read by core/markdown.tsx):
//   # / ## / ### headings, paragraphs (a newline inside one is a line break),
//   - bullets, 1. numbers, - [ ] / - [x] tasks (two spaces per nesting level),
//   > quotes, ``` code ```, --- divider,
//   ![caption](library:ID){video 60% left} media on its own line,
//   **bold** *italic* ~~strike~~ `code` [text](https://…) ==highlight==,
//   [text]{red hl-#223344 18px font-serif} styled spans,
//   {+sID:added+} {-sID:removed-} suggested edits (see shared/note-suggestions).
// An empty paragraph (or empty line inside one) is a lone zero-width space,
// so blank lines survive the trip through Markdown.

export const NOTE_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
export const EMPTY_LINE = "​";
const NAMED = new Set<string>(NOTE_COLORS);
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const FONT_KEY = /^(sans|serif|mono|rounded|lib-[a-z0-9]{8,40})$/;
const SAFE_LINK = /^(https?:|mailto:)/i;
export const MEDIA_REF = /^library:([A-Za-z0-9_-]{8,128})$/;
export const MEDIA_LINE = /^!\[([^\]]*)\]\((library:[A-Za-z0-9_-]{8,128})\)(?:\{([a-z0-9% ]*)\})?\s*$/;
export const MEDIA_WIDTHS = [25, 33, 50, 66, 75, 100] as const;

export type MediaAttrs = { ref: string; caption: string; kind: "image" | "video"; width: number; align: "left" | "center" | "right" };

const nodes: Record<string, NodeSpec> = {
  doc: { content: "block+" },
  paragraph: { group: "block", content: "inline*", parseDOM: [{ tag: "p" }], toDOM: () => ["p", 0] },
  heading: {
    group: "block", content: "inline*", defining: true, attrs: { level: { default: 1 } },
    parseDOM: [{ tag: "h1", attrs: { level: 1 } }, { tag: "h2", attrs: { level: 1 } }, { tag: "h3", attrs: { level: 2 } }, { tag: "h4", attrs: { level: 3 } }, { tag: "h5", attrs: { level: 3 } }, { tag: "h6", attrs: { level: 3 } }],
    // Level 1 renders as h2 so a note's headings sit under its title.
    toDOM: (node) => [`h${Number(node.attrs.level) + 1}`, 0],
  },
  blockquote: { group: "block", content: "inline*", defining: true, parseDOM: [{ tag: "blockquote" }], toDOM: () => ["blockquote", 0] },
  code_block: { group: "block", content: "text*", marks: "", code: true, defining: true, parseDOM: [{ tag: "pre", preserveWhitespace: "full" }], toDOM: () => ["pre", ["code", 0]] },
  horizontal_rule: { group: "block", parseDOM: [{ tag: "hr" }], toDOM: () => ["hr"] },
  bullet_list: { group: "block", content: "list_item+", parseDOM: [{ tag: "ul" }], toDOM: () => ["ul", 0] },
  ordered_list: {
    group: "block", content: "list_item+", attrs: { start: { default: 1 } },
    parseDOM: [{ tag: "ol", getAttrs: (dom) => ({ start: Number((dom as HTMLElement).getAttribute("start") || 1) }) }],
    toDOM: (node) => ["ol", node.attrs.start === 1 ? {} : { start: node.attrs.start }, 0],
  },
  list_item: {
    content: "paragraph (bullet_list | ordered_list)?", defining: true, attrs: { checked: { default: null } },
    parseDOM: [{ tag: "li", getAttrs: (dom) => { const box = (dom as HTMLElement).querySelector(":scope > input[type=checkbox]") as HTMLInputElement | null; return { checked: box ? box.checked : null }; } }],
    toDOM: (node) => ["li", node.attrs.checked === null ? {} : { "data-checked": String(node.attrs.checked) }, 0],
  },
  media: {
    group: "block", atom: true, draggable: true, selectable: true,
    attrs: { ref: {}, caption: { default: "" }, kind: { default: "image" }, width: { default: 100 }, align: { default: "center" } },
    toDOM: (node) => ["figure", { "data-media": node.attrs.ref, "data-kind": node.attrs.kind }],
  },
  // Tables are Markdown pipe tables: one header row, then plain rows; cells hold one line of text.
  ...tableNodes({ tableGroup: "block", cellContent: "inline*", cellAttributes: {} }),
  text: { group: "inline" },
  hard_break: { inline: true, group: "inline", selectable: false, parseDOM: [{ tag: "br" }], toDOM: () => ["br"] },
};

const marks: Record<string, MarkSpec> = {
  // Suggested edits wrap everything else, so they come first.
  removed: { attrs: { id: {} }, inclusive: false, excludes: "removed", toDOM: (mark) => ["del", { "data-suggestion": mark.attrs.id }, 0] },
  added: { attrs: { id: {} }, inclusive: false, excludes: "added", toDOM: (mark) => ["ins", { "data-suggestion": mark.attrs.id }, 0] },
  // Styled-span marks first: they serialize outermost.
  font: { attrs: { font: {} }, toDOM: (mark) => ["span", { "data-font": "", "data-font-key": mark.attrs.font }, 0] },
  size: { attrs: { size: {} }, toDOM: (mark) => ["span", { style: `font-size:${mark.attrs.size}px` }, 0] },
  color: { attrs: { color: {} }, toDOM: (mark) => ["span", NAMED.has(mark.attrs.color) ? { class: "md-color", "data-color": mark.attrs.color } : { class: "md-color", style: `color:${mark.attrs.color}` }, 0] },
  highlight: {
    attrs: { color: { default: "yellow" } },
    parseDOM: [{ tag: "mark", getAttrs: (dom) => ({ color: (dom as HTMLElement).getAttribute("data-color") || "yellow" }) }],
    toDOM: (mark) => ["mark", NAMED.has(mark.attrs.color) ? { "data-color": mark.attrs.color } : { "data-color": "custom", style: `background-color:color-mix(in srgb, ${mark.attrs.color} 32%, transparent)` }, 0],
  },
  link: {
    attrs: { href: {} }, inclusive: false,
    parseDOM: [{ tag: "a[href]", getAttrs: (dom) => { const href = (dom as HTMLElement).getAttribute("href") || ""; return SAFE_LINK.test(href) ? { href } : false; } }],
    toDOM: (mark) => ["a", { href: mark.attrs.href, target: "_blank", rel: "noreferrer" }, 0],
  },
  strong: { parseDOM: [{ tag: "strong" }, { tag: "b", getAttrs: (dom) => (dom as HTMLElement).style.fontWeight !== "normal" && null }, { style: "font-weight", getAttrs: (value) => /^(bold(er)?|[6-9]\d\d)$/.test(String(value)) && null }], toDOM: () => ["strong", 0] },
  em: { parseDOM: [{ tag: "i" }, { tag: "em" }, { style: "font-style=italic" }], toDOM: () => ["em", 0] },
  strike: { parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }, { style: "text-decoration=line-through" }], toDOM: () => ["s", 0] },
  code: { excludes: "font size color highlight link strong em strike code", parseDOM: [{ tag: "code" }], toDOM: () => ["code", 0] },
};

export const noteSchema = new Schema({ nodes, marks });
const S = noteSchema;

// ---------- Markdown → document ----------

/** Style tokens of a [text]{…} span as marks; null if any token is unknown. */
function spanMarks(tokens: string): Mark[] | null {
  const out: Mark[] = [];
  for (const token of tokens.trim().split(/\s+/)) {
    if (!token) continue;
    const highlight = token.startsWith("hl-") ? token.slice(3) : null;
    const value = highlight ?? token;
    if (NAMED.has(value) || HEX.test(value)) out.push(highlight === null ? S.marks.color.create({ color: value.toLowerCase() }) : S.marks.highlight.create({ color: value.toLowerCase() }));
    else if (/^\d{1,2}px$/.test(token)) out.push(S.marks.size.create({ size: Math.min(96, Math.max(8, Number.parseInt(token, 10))) }));
    else if (token.startsWith("font-") && FONT_KEY.test(token.slice(5))) out.push(S.marks.font.create({ font: token.slice(5) }));
    else return null;
  }
  return out;
}

// Bold may hold italics and italics may hold bold, so either nesting order reads back.
const INLINE = /(`[^`]+`)|\*\*((?:[^*]|\*[^*]+\*)+)\*\*|~~([^~]+)~~|\*((?:[^*\s]|\*\*[^*]+\*\*)(?:[^*]|\*\*[^*]+\*\*)*)\*|\[([^\]]+)\]\(([^)\s]+)\)|==([^=]+)==|\[([^\]]+)\]\{([a-zA-Z0-9#\- ]+)\}/g;
const INLINE_ALL = `${INLINE.source}|${NOTE_SUGGESTION.source}`;

function parseInline(text: string, active: readonly Mark[] = []): PMNode[] {
  const out: PMNode[] = [];
  const push = (value: string, marks: readonly Mark[]) => { if (value) out.push(S.text(value, marks)); };
  const pattern = new RegExp(INLINE_ALL, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    push(text.slice(last, match.index), active);
    const add = (mark: Mark) => mark.addToSet(active);
    if (match[1]) push(match[1].slice(1, -1), S.marks.code.create().addToSet(active));
    else if (match[2]) out.push(...parseInline(match[2], add(S.marks.strong.create())));
    else if (match[3]) out.push(...parseInline(match[3], add(S.marks.strike.create())));
    else if (match[4]) out.push(...parseInline(match[4], add(S.marks.em.create())));
    else if (match[5]) {
      if (SAFE_LINK.test(match[6])) out.push(...parseInline(match[5], add(S.marks.link.create({ href: match[6] }))));
      else push(match[0], active);
    } else if (match[7]) out.push(...parseInline(match[7], add(S.marks.highlight.create({ color: "yellow" }))));
    else if (match[8]) {
      const found = spanMarks(match[9]);
      if (!found) push(match[0], active);
      else out.push(...parseInline(match[8], found.reduce((set, mark) => mark.addToSet(set), active)));
    } else if (match[10]) out.push(...parseInline(match[11], add(S.marks.added.create({ id: match[10] }))));
    else if (match[12]) out.push(...parseInline(match[13], add(S.marks.removed.create({ id: match[12] }))));
    last = pattern.lastIndex;
  }
  push(text.slice(last), active);
  return out;
}

/** Lines of a paragraph-like block → inline content with line breaks. */
function inlineLines(lines: string[]) {
  const content: PMNode[] = [];
  lines.forEach((line, index) => {
    if (index) content.push(S.nodes.hard_break.create());
    content.push(...parseInline(line === EMPTY_LINE ? "" : line));
  });
  return content;
}

function mediaFrom(match: RegExpExecArray) {
  const attrs: MediaAttrs = { ref: match[2], caption: match[1], kind: "image", width: 100, align: "center" };
  for (const token of String(match[3] || "").split(/\s+/)) {
    if (token === "video" || token === "image") attrs.kind = token;
    else if (/^\d{2,3}%$/.test(token)) attrs.width = Math.min(100, Math.max(20, Number.parseInt(token, 10)));
    else if (token === "left" || token === "right" || token === "center") attrs.align = token;
  }
  return S.nodes.media.create(attrs);
}

const BULLET = /^(\s*)[-*+]\s+(.*)$/;
const ORDERED = /^(\s*)(\d+)[.)]\s+(.*)$/;
const BLOCK_START = /^(#{1,3}\s|```|>|\s*[-*+]\s|\s*\d+[.)]\s|(-{3,}|\*{3,})\s*$|!\[[^\]]*\]\(library:)/;
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** A pipe-table row's cells, with `\|` kept as a literal bar. */
function tableCells(line: string) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}
const tableStart = (lines: string[], at: number) => Boolean(lines[at]?.includes("|") && lines[at + 1]?.includes("|") && lines[at + 1].includes("-") && TABLE_RULE.test(lines[at + 1]));

type ListLine = { depth: number; ordered: boolean; start: number; checked: boolean | null; text: string };

function listLine(line: string): ListLine | null {
  const bullet = BULLET.exec(line);
  const ordered = bullet ? null : ORDERED.exec(line);
  if (!bullet && !ordered) return null;
  const indent = (bullet || ordered)![1].replace(/\t/g, "  ").length;
  let text = bullet ? bullet[2] : ordered![3];
  let checked: boolean | null = null;
  const box = /^\[( |x|X)\](?:\s+(.*))?$/.exec(text);
  if (box) { checked = box[1] !== " "; text = box[2] || ""; }
  return { depth: Math.floor(indent / 2), ordered: Boolean(ordered), start: ordered ? Number(ordered[2]) : 1, checked, text };
}

/** Consecutive list lines → one list node, nesting by indent. */
function buildList(items: ListLine[], from: number, depth: number): [PMNode, number] {
  const ordered = items[from].ordered;
  const children: PMNode[] = [];
  let i = from;
  while (i < items.length && items[i].depth >= depth) {
    const item = items[i];
    if (item.depth > depth) {
      // Deeper than expected with no parent item: treat as this level.
      items[i] = { ...item, depth };
      continue;
    }
    if (item.ordered !== ordered) break;
    const paragraph = S.nodes.paragraph.create(null, parseInline(item.text));
    i += 1;
    let nested: PMNode | null = null;
    if (i < items.length && items[i].depth > depth) [nested, i] = buildList(items, i, depth + 1);
    children.push(S.nodes.list_item.create({ checked: item.checked }, nested ? [paragraph, nested] : [paragraph]));
  }
  const list = ordered ? S.nodes.ordered_list.create({ start: items[from].start }, children) : S.nodes.bullet_list.create(null, children);
  return [list, i];
}

export function parseNote(markdown: string): PMNode {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: PMNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim() && line !== EMPTY_LINE) { i += 1; continue; }
    if (/^```/.test(line)) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i += 1;
      const text = body.join("\n");
      blocks.push(S.nodes.code_block.create(null, text ? S.text(text) : null));
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line) || /^(#{1,3})$/.exec(line);
    if (heading) { blocks.push(S.nodes.heading.create({ level: heading[1].length }, parseInline(heading[2] || ""))); i += 1; continue; }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push(S.nodes.horizontal_rule.create()); i += 1; continue; }
    const media = MEDIA_LINE.exec(line);
    if (media) { blocks.push(mediaFrom(media)); i += 1; continue; }
    if (tableStart(lines, i)) {
      const header = tableCells(line);
      const width = header.length;
      const rows: PMNode[] = [];
      const row = (cells: string[], type: "table_header" | "table_cell") => S.nodes.table_row.create(null,
        Array.from({ length: width }, (_, index) => S.nodes[type].create(null, parseInline(cells[index] || ""))));
      rows.push(row(header, "table_header"));
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(row(tableCells(lines[i++]), "table_cell"));
      blocks.push(S.nodes.table.create(null, rows));
      continue;
    }
    if (/^>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push(S.nodes.blockquote.create(null, inlineLines(body)));
      continue;
    }
    if (listLine(line)) {
      const items: ListLine[] = [];
      while (i < lines.length) {
        const item = listLine(lines[i]);
        if (!item) break;
        items.push(item);
        i += 1;
      }
      let at = 0;
      while (at < items.length) {
        items[at] = { ...items[at], depth: 0 };
        const [list, next] = buildList(items, at, 0);
        blocks.push(list);
        at = next;
      }
      continue;
    }
    const body: string[] = [];
    while (i < lines.length && (lines[i].trim() || lines[i] === EMPTY_LINE) && (!body.length || (!BLOCK_START.test(lines[i]) && !tableStart(lines, i)))) body.push(lines[i++]);
    blocks.push(S.nodes.paragraph.create(null, inlineLines(body)));
  }
  if (!blocks.length) blocks.push(S.nodes.paragraph.create());
  return S.nodes.doc.create(null, blocks);
}

// ---------- Document → Markdown ----------

const SPAN_ORDER = ["font", "size", "color"] as const;
const PLAIN_ORDER = ["link", "strong", "em", "strike", "highlight", "code"] as const;

/** The [text]{…} tokens a run carries, or "" when it has none. */
function spanTokens(marks: readonly Mark[]) {
  const tokens: string[] = [];
  for (const mark of marks) {
    if (mark.type === S.marks.color) tokens.push(mark.attrs.color);
    else if (mark.type === S.marks.size) tokens.push(`${mark.attrs.size}px`);
    else if (mark.type === S.marks.font) tokens.push(`font-${mark.attrs.font}`);
  }
  const highlight = marks.find((mark) => mark.type === S.marks.highlight);
  // A plain yellow highlight on its own is ==…==; otherwise it joins the span.
  if (highlight && (tokens.length || highlight.attrs.color !== "yellow")) tokens.push(`hl-${highlight.attrs.color}`);
  return tokens.join(" ");
}

type Run = { text: string; span: string; marks: Mark[]; edits: Mark[] } | { br: true };
type Open = { key: string; close: string };

function openMark(mark: Mark): [string, string] {
  switch (mark.type.name) {
    case "link": return ["[", `](${mark.attrs.href})`];
    case "strong": return ["**", "**"];
    case "em": return ["*", "*"];
    case "strike": return ["~~", "~~"];
    case "highlight": return ["==", "=="];
    default: return ["`", "`"];
  }
}

function plainMarks(marks: readonly Mark[], span: string) {
  return PLAIN_ORDER.flatMap((name) => marks.filter((mark) => mark.type.name === name && !(name === "highlight" && span)));
}
const markKey = (mark: Mark) => `${mark.type.name}:${mark.type.name === "link" ? mark.attrs.href : ""}`;

/** Inline content → one Markdown line set, nesting marks consistently. */
function serializeInline(node: PMNode): string {
  const runs: Run[] = [];
  node.forEach((child) => {
    if (child.type === S.nodes.hard_break) runs.push({ br: true });
    else if (child.isText) runs.push({ text: child.text || "", edits: child.marks.filter((mark) => mark.type === S.marks.removed || mark.type === S.marks.added), span: spanTokens(child.marks), marks: plainMarks(child.marks, spanTokens(child.marks)) });
  });
  // Whitespace at a mark's edge moves outside it, so *word * stays parseable.
  const pieces: Run[] = [];
  runs.forEach((run, index) => {
    if ("br" in run) { pieces.push(run); return; }
    const prev = runs[index - 1], next = runs[index + 1];
    const shared = (other: Run | undefined) => other && !("br" in other) && other.edits.length === run.edits.length && other.edits.every((mark, at) => mark.eq(run.edits[at]))
      ? { span: other.span === run.span ? run.span : "", marks: run.marks.filter((mark) => other.marks.some((item) => item.eq(mark))) }
      : { span: "", marks: [] as Mark[] };
    const lead = /^\s+/.exec(run.text)?.[0] || "";
    const trail = run.text.length > lead.length ? /\s+$/.exec(run.text)?.[0] || "" : "";
    const core = run.text.slice(lead.length, run.text.length - trail.length);
    if (run.marks.some((mark) => mark.type === S.marks.code)) { pieces.push(run); return; }
    if (lead) pieces.push({ text: lead, edits: run.edits, ...shared(prev) });
    if (core) pieces.push({ ...run, text: core });
    if (trail) pieces.push({ text: trail, edits: run.edits, ...shared(next) });
  });

  let out = "";
  let span = "";
  let stack: Open[] = [];
  let buffer = "";
  let edits: Mark[] = [];
  const sameEdits = (next: Mark[]) => next.length === edits.length && next.every((mark, index) => mark.eq(edits[index]));
  // A suggestion closes and reopens around everything else, so it never crosses a span or a line.
  const setEdits = (next: Mark[]) => {
    if (sameEdits(next)) return;
    flushSpan();
    for (const mark of [...edits].reverse()) out += mark.type === S.marks.added ? "+}" : "-}";
    for (const mark of next) out += `{${mark.type === S.marks.added ? "+" : "-"}${mark.attrs.id}:`;
    edits = next;
  };
  const closeTo = (depth: number) => { while (stack.length > depth) buffer += stack.pop()!.close; };
  const flushSpan = () => {
    closeTo(0);
    out += span ? `[${buffer}]{${span}}` : buffer;
    buffer = "";
    span = "";
  };
  for (const piece of pieces) {
    if ("br" in piece) { flushSpan(); setEdits([]); out += "\n"; continue; }
    setEdits(piece.edits);
    if (piece.span !== span) { flushSpan(); span = piece.span; }
    // Marks still wanted stay open; the first one that isn't closes it and everything inside it.
    let keep = 0;
    while (keep < stack.length && piece.marks.some((mark) => markKey(mark) === stack[keep].key)) keep += 1;
    closeTo(keep);
    for (const mark of piece.marks) {
      if (stack.some((open) => open.key === markKey(mark))) continue;
      const [open, close] = openMark(mark);
      buffer += open;
      stack.push({ key: markKey(mark), close });
    }
    buffer += piece.text;
  }
  flushSpan();
  setEdits([]);
  // Lines a break leaves empty are written as a zero-width space.
  return out.split("\n").map((line) => line || EMPTY_LINE).join("\n");
}

function serializeList(list: PMNode, depth: number): string[] {
  const lines: string[] = [];
  let number = Number(list.attrs.start || 1);
  list.forEach((item) => {
    const indent = "  ".repeat(depth);
    const marker = list.type === S.nodes.ordered_list ? `${number++}.` : "-";
    const box = item.attrs.checked === null ? "" : item.attrs.checked ? "[x] " : "[ ] ";
    const text = item.firstChild ? serializeInline(item.firstChild).replace(/\n/g, " ") : "";
    lines.push(`${indent}${marker} ${box}${text === EMPTY_LINE ? "" : text}`.replace(/\s+$/, (space) => box ? " " : space ? " " : ""));
    item.forEach((child, _offset, index) => { if (index > 0) lines.push(...serializeList(child, depth + 1)); });
  });
  return lines;
}

export function mediaMarkdown(attrs: MediaAttrs) {
  const tokens = [attrs.kind === "video" ? "video" : "", attrs.width !== 100 ? `${attrs.width}%` : "", attrs.align !== "center" ? attrs.align : ""].filter(Boolean).join(" ");
  return `![${attrs.caption.replace(/[\]\n]/g, " ")}](${attrs.ref})${tokens ? `{${tokens}}` : ""}`;
}

function serializeBlock(node: PMNode): string {
  switch (node.type.name) {
    case "heading": return `${"#".repeat(node.attrs.level)} ${serializeInline(node).replace(/\n/g, " ").replace(EMPTY_LINE, "")}`;
    case "blockquote": return serializeInline(node).split("\n").map((line) => `> ${line}`).join("\n");
    case "code_block": return `\`\`\`\n${node.textContent}\n\`\`\``;
    case "horizontal_rule": return "---";
    case "bullet_list": case "ordered_list": return serializeList(node, 0).join("\n");
    case "media": return mediaMarkdown(node.attrs as MediaAttrs);
    case "table": return serializeTable(node);
    default: {
      const text = serializeInline(node);
      // A paragraph that would read as another block keeps its first line plain text.
      return text;
    }
  }
}

function serializeTable(table: PMNode) {
  const rows: string[][] = [];
  table.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => cells.push(serializeInline(cell).replace(/\n/g, " ").replace(EMPTY_LINE, "").replace(/\|/g, "\\|").trim()));
    rows.push(cells);
  });
  const width = Math.max(1, ...rows.map((cells) => cells.length));
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] || "").join(" | ")} |`;
  return [line(rows[0] || []), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
}

export function serializeNote(doc: PMNode): string {
  const parts: string[] = [];
  let previous: PMNode | null = null;
  doc.forEach((node) => {
    const text = serializeBlock(node);
    // Two lists in a row need a paragraph break or they'd merge; everything is separated by a blank line.
    if (previous) parts.push("\n\n");
    parts.push(text);
    previous = node;
  });
  const body = parts.join("");
  return body === EMPTY_LINE ? "" : body;
}

/** Plain text of a document, as find-in-note and comment anchors see it. */
export function noteText(doc: PMNode) {
  return doc.textBetween(0, doc.content.size, "\n", "\n");
}

export { Fragment };

/** Headings in order, for the outline. */
export function documentOutline(doc: PMNode) {
  const headings: Array<{ level: number; text: string; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (node.type === noteSchema.nodes.heading) { headings.push({ level: Number(node.attrs.level), text: node.textContent.trim(), pos }); return false; }
    return node.isBlock;
  });
  return headings.filter((heading) => heading.text);
}

/** Words and characters as a word processor counts them. */
export function documentCounts(doc: PMNode) {
  const text = doc.textBetween(0, doc.content.size, " ", " ").replace(/\u200b/g, "");
  return { words: (text.match(/\S+/g) || []).length, characters: text.replace(/\s/g, "").length };
}
