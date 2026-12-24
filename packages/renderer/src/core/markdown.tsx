import { Fragment, type CSSProperties, type ReactNode } from "react";
import { NOTE_SUGGESTION } from "@cluster/shared";
import { NOTE_FONT_KEY, noteFontFamily } from "./note-fonts";
import "./markdown.css";

// A small Markdown renderer that builds React elements (never HTML strings):
// headings, paragraphs, lists, checklists, quotes, code, rules, and inline
// bold / italic / strike / code / links, ==highlight== and styled spans
// written [text]{...} with any of: a color (red, #ff8800), a highlight
// (hl-green, hl-#223344), a size (22px) and a font (font-serif, font-lib-<id>).
// Checklist boxes report the source line so callers can toggle them.
// Note media lines (![caption](library:ID){video 60% left}) render when the
// caller says where media comes from; a lone zero-width space is a blank line.

const SAFE_LINK = /^(https?:|mailto:)/i;
export const NOTE_COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "gray"] as const;
const NAMED = new Set<string>(NOTE_COLORS);
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** Read a span's style tokens; null if any token isn't one we know. */
function spanStyle(tokens: string) {
  const out: { color?: string; highlight?: string; size?: number; font?: string } = {};
  for (const token of tokens.trim().split(/\s+/)) {
    const highlight = token.startsWith("hl-") ? token.slice(3) : null;
    const value = highlight ?? token;
    if (NAMED.has(value) || HEX.test(value)) { if (highlight === null) out.color = value; else out.highlight = value; }
    else if (/^\d{1,2}px$/.test(token)) out.size = Math.min(96, Math.max(8, Number.parseInt(token, 10)));
    else if (token.startsWith("font-") && NOTE_FONT_KEY.test(token.slice(5))) out.font = token.slice(5);
    else return null;
  }
  return out;
}

const INLINE = /(`[^`]+`)|\*\*((?:[^*]|\*[^*]+\*)+)\*\*|~~([^~]+)~~|\*((?:[^*\s]|\*\*[^*]+\*\*)(?:[^*]|\*\*[^*]+\*\*)*)\*|_([^_\s][^_]*)_|\[([^\]]+)\]\(([^)\s]+)\)|==([^=]+)==|\[([^\]]+)\]\{([a-zA-Z0-9#\- ]+)\}/g;
function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const pattern = new RegExp(`${INLINE.source}|${NOTE_SUGGESTION.source}`, "g");
  let last = 0;
  let match: RegExpExecArray | null;
  let n = 0;
  while ((match = pattern.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const k = `${key}-${n++}`;
    if (match[1]) out.push(<code key={k}>{match[1].slice(1, -1)}</code>);
    else if (match[2]) out.push(<strong key={k}>{inline(match[2], k)}</strong>);
    else if (match[3]) out.push(<s key={k}>{inline(match[3], k)}</s>);
    else if (match[4] || match[5]) out.push(<em key={k}>{inline(match[4] || match[5], k)}</em>);
    else if (match[6]) out.push(SAFE_LINK.test(match[7]) ? <a key={k} href={match[7]} target="_blank" rel="noreferrer">{inline(match[6], k)}</a> : match[0]);
    else if (match[8]) out.push(<mark key={k} data-color="yellow">{inline(match[8], k)}</mark>);
    else if (match[9]) {
      const style = spanStyle(match[10]);
      if (!style) { out.push(match[0]); }
      else {
        const text: CSSProperties = {};
        if (style.color && !NAMED.has(style.color)) text.color = style.color;
        if (style.size) text.fontSize = `${style.size}px`;
        if (style.font) (text as Record<string, string>)["--md-font"] = noteFontFamily(style.font);
        const styled = style.color || style.size || style.font
          ? <span key={k} className="md-color" data-color={style.color && NAMED.has(style.color) ? style.color : undefined} data-font={style.font ? "" : undefined} style={text}>{inline(match[9], k)}</span>
          : inline(match[9], k);
        if (!style.highlight) out.push(styled);
        else if (NAMED.has(style.highlight)) out.push(<mark key={k} data-color={style.highlight}>{styled}</mark>);
        else out.push(<mark key={k} data-color="custom" style={{ backgroundColor: `color-mix(in srgb, ${style.highlight} 32%, transparent)` }}>{styled}</mark>);
      }
    }
    else if (match[11]) out.push(<ins key={k} className="note-added">{inline(match[12], k)}</ins>);
    else if (match[13]) out.push(<del key={k} className="note-removed">{inline(match[14], k)}</del>);
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

type ListItem = { line: number; text: string; checked: boolean | null };

// Pipe tables: a header row, a `| --- |` rule, then rows. `\|` is a literal bar.
const TABLE_RULE = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const isTableStart = (lines: string[], at: number) => Boolean(lines[at]?.includes("|") && lines[at + 1]?.includes("|") && lines[at + 1].includes("-") && TABLE_RULE.test(lines[at + 1]));
function tableCells(line: string) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

const MEDIA_LINE = /^!\[([^\]]*)\]\(library:([A-Za-z0-9_-]{8,128})\)(?:\{([a-z0-9% ]*)\})?\s*$/;

function mediaBlock(match: RegExpExecArray, key: string, mediaUrl?: (itemId: string) => string) {
  const tokens = String(match[3] || "").split(/\s+/);
  const video = tokens.includes("video");
  const width = Number((tokens.find((token) => /^\d{2,3}%$/.test(token)) || "100%").slice(0, -1));
  const align = tokens.find((token) => token === "left" || token === "right") || "center";
  if (!mediaUrl) return <p key={key} className="md-media-placeholder">{video ? "Video" : "Image"}{match[1] ? ` · ${match[1]}` : ""}</p>;
  const url = mediaUrl(match[2]);
  return <figure key={key} className="note-media" data-align={align} style={{ "--note-media-width": `${Math.min(100, Math.max(20, width))}%` } as CSSProperties}>
    <div className="note-media__frame">{video ? <video src={`${url}#t=0.1`} controls preload="metadata" playsInline crossOrigin="use-credentials" /> : <img src={url} alt={match[1]} loading="lazy" decoding="async" crossOrigin="use-credentials" />}</div>
    {match[1] ? <figcaption className="note-media__caption">{match[1]}</figcaption> : null}
  </figure>;
}

export function renderMarkdown(source: string, onToggle?: (line: number) => void, options: { mediaUrl?: (itemId: string) => string } = {}): ReactNode {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const key = `b${i}`;
    if (!line.trim()) { i += 1; continue; }
    if (/^```/.test(line)) {
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i])) body.push(lines[i++]);
      i += 1;
      blocks.push(<pre key={key}><code>{body.join("\n")}</code></pre>);
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const Tag = (["h2", "h3", "h4"] as const)[heading[1].length - 1];
      blocks.push(<Tag key={key}>{inline(heading[2], key)}</Tag>);
      i += 1;
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(line)) { blocks.push(<hr key={key} />); i += 1; continue; }
    const media = MEDIA_LINE.exec(line);
    if (media) { blocks.push(mediaBlock(media, key, options.mediaUrl)); i += 1; continue; }
    if (isTableStart(lines, i)) {
      const header = tableCells(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(tableCells(lines[i++]));
      blocks.push(<div key={key} className="md-table"><table>
        <thead><tr>{header.map((cell, index) => <th key={index}>{inline(cell, `${key}-h${index}`)}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{header.map((_, index) => <td key={index}>{inline(row[index] || "", `${key}-${rowIndex}-${index}`)}</td>)}</tr>)}</tbody>
      </table></div>);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) body.push(lines[i++].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={key}>{inline(body.join(" "), key)}</blockquote>);
      continue;
    }
    const bullet = /^\s*[-*+]\s+/;
    const ordered = /^\s*\d+[.)]\s+/;
    if (bullet.test(line) || ordered.test(line)) {
      const isOrdered = ordered.test(line);
      const items: ListItem[] = [];
      while (i < lines.length && (isOrdered ? ordered : bullet).test(lines[i])) {
        const text = lines[i].replace(isOrdered ? ordered : bullet, "");
        const box = /^\[( |x|X)\]\s+(.*)$/.exec(text);
        items.push({ line: i, text: box ? box[2] : text, checked: box ? box[1] !== " " : null });
        i += 1;
      }
      const children = items.map((item) => <li key={item.line} data-checked={item.checked === null ? undefined : item.checked}>
        {item.checked !== null ? <input type="checkbox" checked={item.checked} disabled={!onToggle} onChange={() => onToggle?.(item.line)} aria-label={item.text} /> : null}
        <span>{inline(item.text, `${key}-${item.line}`)}</span>
      </li>);
      blocks.push(isOrdered ? <ol key={key}>{children}</ol> : <ul key={key} data-checklist={items.some((item) => item.checked !== null) || undefined}>{children}</ul>);
      continue;
    }
    const body: string[] = [];
    while (i < lines.length && lines[i].trim() && (!body.length || (!/^(#{1,3}\s|```|>|\s*[-*+]\s|\s*\d+[.)]\s|-{3,}\s*$|!\[[^\]]*\]\(library:)/.test(lines[i]) && !isTableStart(lines, i)))) body.push(lines[i++]);
    blocks.push(<p key={key}>{body.map((text, index) => <Fragment key={index}>{index ? <br /> : null}{inline(text, `${key}-${index}`)}</Fragment>)}</p>);
  }
  return blocks;
}

/** Flip the checklist box on a source line. */
export function toggleMarkdownCheck(source: string, line: number) {
  const lines = source.split("\n");
  lines[line] = lines[line].replace(/\[( |x|X)\]/, (box) => (box === "[ ]" ? "[x]" : "[ ]"));
  return lines.join("\n");
}

/** Markdown as one line of plain text, for list subtitles and excerpts. */
export function markdownToPlain(source: string) {
  return source
    .replace(/^!\[([^\]]*)\]\(library:[^)]*\)(\{[^}]*\})?\s*$/gm, "$1")
    .replace(/\u200b/g, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/gm, " ")
    .replace(/^\s*\|(.*)\|\s*$/gm, (_, cells: string) => cells.split(/(?<!\\)\|/).map((cell) => cell.trim()).join(" · "))
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\{[a-zA-Z0-9#\- ]+\}/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/\*\*|__|~~|==/g, "")
    .replace(/(^|[^*\w])[*_]([^*_\s][^*_]*)[*_]/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}
