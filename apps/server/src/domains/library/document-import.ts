/**
 * Word (.docx), Markdown and plain text into a Note. Pure: bytes in, Note
 * Markdown out. Keeps headings, lists, quotes, bold/italic/strike, links,
 * text colour, highlights and font sizes; tables become rows of a list;
 * images come along as files the caller stores (PNG, JPEG, GIF, WebP, BMP);
 * other image kinds (EMF, WMF…) are counted and left in the original.
 */
import { inflateRawSync } from "node:zlib";

const MAX_ENTRY_BYTES = 32 * 1024 * 1024;
const MAX_TOTAL_BYTES = 64 * 1024 * 1024;

/** The named entries of a zip, read through its central directory. */
export function readZipEntries(data: Buffer, wanted: (name: string) => boolean) {
  let eocd = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 65_535); at--) if (data.readUInt32LE(at) === 0x06054b50) { eocd = at; break; }
  if (eocd < 0) throw new Error("DOCUMENT_NOT_A_ZIP");
  const count = data.readUInt16LE(eocd + 10);
  let at = data.readUInt32LE(eocd + 16);
  const entries = new Map<string, Buffer>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== 0x02014b50) throw new Error("DOCUMENT_ZIP_INVALID");
    const method = data.readUInt16LE(at + 10);
    const compressed = data.readUInt32LE(at + 20), size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28), extraLength = data.readUInt16LE(at + 30), commentLength = data.readUInt16LE(at + 32);
    const localAt = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (!wanted(name)) continue;
    if (size > MAX_ENTRY_BYTES || (total += size) > MAX_TOTAL_BYTES || (compressed > 0 && size > compressed * 200)) throw new Error("DOCUMENT_TOO_LARGE");
    if (localAt + 30 > data.length || data.readUInt32LE(localAt) !== 0x04034b50) throw new Error("DOCUMENT_ZIP_INVALID");
    const start = localAt + 30 + data.readUInt16LE(localAt + 26) + data.readUInt16LE(localAt + 28);
    const body = data.subarray(start, start + compressed);
    if (method === 0) entries.set(name, Buffer.from(body));
    else if (method === 8) entries.set(name, inflateRawSync(body, { maxOutputLength: Math.max(1, size) }));
    else throw new Error("DOCUMENT_ZIP_UNSUPPORTED");
  }
  return entries;
}

// A small XML tree: enough for WordprocessingML, which is always well-formed.
type XmlNode = { name: string; attrs: Record<string, string>; children: XmlNode[]; text?: string };

function decodeEntities(value: string) {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code: string) => {
    const lower = code.toLowerCase();
    if (lower === "amp") return "&"; if (lower === "lt") return "<"; if (lower === "gt") return ">";
    if (lower === "quot") return "\""; if (lower === "apos") return "'";
    const point = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
  });
}

export function parseXml(source: string): XmlNode {
  const root: XmlNode = { name: "#root", attrs: {}, children: [] };
  const stack = [root];
  const pattern = /<(\/?)([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    const between = source.slice(last, match.index);
    if (between) stack[stack.length - 1].children.push({ name: "#text", attrs: {}, children: [], text: decodeEntities(between) });
    last = pattern.lastIndex;
    if (match[5] !== undefined) { stack[stack.length - 1].children.push({ name: "#text", attrs: {}, children: [], text: match[5] }); continue; }
    if (!match[2]) continue;
    if (match[1]) { if (stack.length > 1 && stack[stack.length - 1].name === match[2]) stack.pop(); continue; }
    const attrs: Record<string, string> = {};
    for (const attr of match[3].matchAll(/([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g)) attrs[attr[1]] = decodeEntities(attr[3] ?? attr[4] ?? "");
    const node: XmlNode = { name: match[2], attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!match[4]) stack.push(node);
  }
  return root;
}

const child = (node: XmlNode | undefined, name: string) => node?.children.find((entry) => entry.name === name);
const children = (node: XmlNode | undefined, name: string) => node?.children.filter((entry) => entry.name === name) || [];
const val = (node: XmlNode | undefined) => node?.attrs["w:val"];
const on = (node: XmlNode | undefined) => Boolean(node) && !["0", "false", "off"].includes(String(val(node) ?? "1").toLowerCase());
function find(node: XmlNode, name: string, out: XmlNode[] = []) {
  for (const entry of node.children) { if (entry.name === name) out.push(entry); else find(entry, name, out); }
  return out;
}

// Word's highlight names onto Note highlight colours.
const HIGHLIGHT: Record<string, string> = {
  yellow: "yellow", darkyellow: "yellow", green: "green", darkgreen: "green", brightgreen: "green", cyan: "blue", darkcyan: "blue",
  blue: "blue", darkblue: "blue", magenta: "purple", darkmagenta: "purple", red: "red", darkred: "red", lightgray: "gray", darkgray: "gray",
};

type RunStyle = { bold: boolean; italic: boolean; strike: boolean; color: string | null; highlight: string | null; sizePt: number | null };
type Segment = RunStyle & { text: string; link: string | null };

function runStyle(rPr: XmlNode | undefined): RunStyle {
  const color = child(rPr, "w:color")?.attrs["w:val"];
  const highlight = val(child(rPr, "w:highlight"))?.toLowerCase();
  const shading = child(rPr, "w:shd")?.attrs["w:fill"];
  const size = Number(val(child(rPr, "w:sz")));
  return {
    bold: on(child(rPr, "w:b")), italic: on(child(rPr, "w:i")), strike: on(child(rPr, "w:strike")) || on(child(rPr, "w:dstrike")),
    color: color && /^[0-9a-f]{6}$/i.test(color) && color.toLowerCase() !== "000000" ? `#${color.toLowerCase()}` : null,
    highlight: highlight && HIGHLIGHT[highlight] ? HIGHLIGHT[highlight] : shading && /^[0-9a-f]{6}$/i.test(shading) && !/^(ffffff|000000)$/i.test(shading) ? `#${shading.toLowerCase()}` : null,
    sizePt: Number.isFinite(size) && size > 0 ? size / 2 : null,
  };
}

const sameStyle = (a: Segment, b: Segment) => a.bold === b.bold && a.italic === b.italic && a.strike === b.strike && a.color === b.color && a.highlight === b.highlight && a.sizePt === b.sizePt && a.link === b.link;

function renderSegments(segments: Segment[], baseSizePt: number, keepSize: boolean) {
  const merged: Segment[] = [];
  for (const segment of segments) {
    const previous = merged[merged.length - 1];
    if (previous && sameStyle(previous, segment)) previous.text += segment.text; else merged.push({ ...segment });
  }
  return merged.map((segment) => {
    // Markers can't sit against spaces, so whitespace stays outside them.
    return segment.text.split("\n").map((piece) => {
      const [, lead, core, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(piece) || ["", "", piece, ""];
      if (!core) return piece;
      let text = core;
      if (segment.strike) text = `~~${text}~~`;
      if (segment.italic) text = `*${text}*`;
      if (segment.bold) text = `**${text}**`;
      const tokens: string[] = [];
      if (segment.color) tokens.push(segment.color);
      if (segment.highlight) tokens.push(`hl-${segment.highlight}`);
      if (keepSize && segment.sizePt && Math.abs(segment.sizePt - baseSizePt) >= 2) tokens.push(`${Math.min(72, Math.max(8, Math.round(segment.sizePt * 4 / 3)))}px`);
      if (tokens.length) text = `[${text}]{${tokens.join(" ")}}`;
      if (segment.link) text = `[${text}](${segment.link})`;
      return `${lead}${text}${trail}`;
    }).join("\n");
  }).join("");
}

export type NoteImage = { token: string; name: string; mime: string; data: Buffer };
/** images: pictures that couldn't come along. media: pictures to store; each `library:<token>` in the body is replaced with the stored item. */
export type ConvertedNote = { body: string; title: string | null; images: number; media: NoteImage[] };
const IMAGE_MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };

export function docxToNote(bytes: Buffer): ConvertedNote {
  const parts = readZipEntries(bytes, (name) => ["word/document.xml", "word/styles.xml", "word/numbering.xml", "word/_rels/document.xml.rels", "docProps/core.xml"].includes(name) || name.startsWith("word/media/"));
  const documentXml = parts.get("word/document.xml");
  if (!documentXml) throw new Error("DOCUMENT_NOT_DOCX");
  const xml = (name: string) => parts.has(name) ? parseXml(parts.get(name)!.toString("utf8")) : null;
  const styles = xml("word/styles.xml"), numbering = xml("word/numbering.xml"), rels = xml("word/_rels/document.xml.rels"), core = xml("docProps/core.xml");

  // Style id → lower-case style name ("heading 1", "title", "quote", "list bullet").
  const styleNames = new Map<string, string>();
  for (const style of styles ? find(styles, "w:style") : []) styleNames.set(style.attrs["w:styleId"], String(child(style, "w:name")?.attrs["w:val"] || style.attrs["w:styleId"]).toLowerCase());
  const defaultSize = Number(val(child(child(child(styles ? find(styles, "w:docDefaults")[0] : undefined, "w:rPrDefault"), "w:rPr"), "w:sz"))) / 2 || 11;
  // numId → level → ordered?
  const abstractFormats = new Map<string, Map<string, boolean>>();
  for (const abstract of numbering ? find(numbering, "w:abstractNum") : []) {
    abstractFormats.set(abstract.attrs["w:abstractNumId"], new Map(children(abstract, "w:lvl").map((level) => [level.attrs["w:ilvl"], val(child(level, "w:numFmt")) !== "bullet"])));
  }
  const listFormats = new Map<string, Map<string, boolean>>();
  for (const num of numbering ? find(numbering, "w:num") : []) listFormats.set(num.attrs["w:numId"], abstractFormats.get(String(val(child(num, "w:abstractNumId")))) || new Map());
  const links = new Map<string, string>();
  for (const rel of rels ? find(rels, "Relationship") : []) if (/hyperlink$/.test(rel.attrs.Type || "")) links.set(rel.attrs.Id, rel.attrs.Target);

  const pictures = new Map<string, string>();
  for (const rel of rels ? find(rels, "Relationship") : []) if (/\/image$/.test(rel.attrs.Type || "") && rel.attrs.TargetMode !== "External") pictures.set(rel.attrs.Id, `word/${String(rel.attrs.Target || "").replace(/^\/?word\//, "").replace(/^\.\//, "")}`);

  let images = 0;
  const media: NoteImage[] = [];
  const stored = new Map<string, string>();
  let pending: string[] = [];
  const blocks: string[] = [];
  /** A picture in the text: queued to follow its paragraph as a media block. */
  function picture(node: XmlNode) {
    const blip = find(node, "a:blip")[0]?.attrs["r:embed"] || find(node, "v:imagedata")[0]?.attrs["r:id"];
    const entry = blip ? pictures.get(blip) : undefined;
    const data = entry ? parts.get(entry) : undefined;
    const mime = entry ? IMAGE_MIME[entry.split(".").pop()!.toLowerCase()] : undefined;
    if (!entry || !data || !mime) { images += 1; return; }
    let token = stored.get(entry);
    if (!token) {
      token = `docximage${String(media.length + 1).padStart(4, "0")}`;
      stored.set(entry, token);
      media.push({ token, name: entry.split("/").pop()!, mime, data });
    }
    pending.push(`![](library:${token})`);
  }
  const counters = new Map<string, number>();

  function runsOf(node: XmlNode, link: string | null, segments: Segment[]) {
    for (const entry of node.children) {
      if (entry.name === "w:r") {
        const style = runStyle(child(entry, "w:rPr"));
        for (const part of entry.children) {
          if (part.name === "w:t") segments.push({ ...style, text: part.children.map((text) => text.text || "").join(""), link });
          else if (part.name === "w:tab") segments.push({ ...style, text: " ", link });
          else if (part.name === "w:br" && part.attrs["w:type"] !== "page") segments.push({ ...style, text: "\n", link });
          else if (part.name === "w:drawing" || part.name === "w:pict" || (part.name === "mc:AlternateContent" && find(part, "a:blip").length)) picture(part);
        }
      } else if (entry.name === "w:hyperlink") {
        const target = entry.attrs["r:id"] ? links.get(entry.attrs["r:id"]) : null;
        runsOf(entry, target && /^(https?:|mailto:)/i.test(target) ? target : null, segments);
      } else if (["w:ins", "w:smartTag", "w:sdt", "w:sdtContent", "w:fldSimple"].includes(entry.name)) runsOf(entry, link, segments);
    }
    return segments;
  }

  function paragraph(node: XmlNode) {
    const pPr = child(node, "w:pPr");
    const styleName = styleNames.get(String(val(child(pPr, "w:pStyle")))) || "";
    const outline = Number(val(child(pPr, "w:outlineLvl")));
    const heading = styleName === "title" ? 1 : /^heading (\d)/.exec(styleName) ? Number(/^heading (\d)/.exec(styleName)![1]) : Number.isFinite(outline) && outline < 9 ? outline + 1 : 0;
    const segments = runsOf(node, null, []);
    const text = renderSegments(segments, defaultSize, !heading).replace(/[ \t]+$/gm, "");
    if (!text.trim()) return null;
    if (heading) return `${"#".repeat(Math.min(3, heading))} ${text.replace(/\n/g, " ").replace(/^\*\*([\s\S]*)\*\*$/, "$1")}`;
    if (styleName === "subtitle") return `*${text.trim()}*`;
    if (/quote|block text/.test(styleName)) return text.split("\n").map((line) => `> ${line}`).join("\n");
    const numPr = child(pPr, "w:numPr");
    const numId = val(child(numPr, "w:numId"));
    if ((numId && numId !== "0") || /^list (bullet|number)/.test(styleName)) {
      const level = Number(val(child(numPr, "w:ilvl")) || 0);
      const ordered = numId ? listFormats.get(numId)?.get(String(level)) ?? false : /number/.test(styleName);
      const key = numId && numId !== "0" ? `${numId}:${level}` : `${styleName}:${level}`;
      const index = (counters.get(key) || 0) + 1;
      counters.set(key, index);
      return `${"  ".repeat(level)}${ordered ? `${index}.` : "-"} ${text.replace(/\n/g, " ")}`;
    }
    return text;
  }

  function table(node: XmlNode) {
    return children(node, "w:tr").map((row, index) => {
      const cells = children(row, "w:tc").map((cell) => find(cell, "w:p").map((p) => renderSegments(runsOf(p, null, []), defaultSize, false).replace(/\n/g, " ").trim()).filter(Boolean).join(" "));
      const line = cells.join(" · ");
      return line.trim() ? `- ${index === 0 ? `**${line}**` : line}` : null;
    }).filter(Boolean).join("\n");
  }

  const body = find(parseXml(documentXml.toString("utf8")), "w:body")[0];
  const walk = (node: XmlNode) => {
    for (const entry of node.children) {
      if (entry.name === "w:p") { const block = paragraph(entry); if (block !== null) blocks.push(block); }
      else if (entry.name === "w:tbl") { const block = table(entry); if (block) blocks.push(block); }
      else if (entry.name === "w:sdt" || entry.name === "w:sdtContent") walk(entry);
      blocks.push(...pending);
      pending = [];
    }
  };
  if (body) walk(body);

  // Consecutive list items stay together; everything else is its own paragraph.
  const isListLine = (block: string) => /^\s*(-|\d+\.)\s/.test(block);
  let markdown = "";
  blocks.forEach((block, index) => {
    if (index) markdown += isListLine(block) && isListLine(blocks[index - 1]) ? "\n" : "\n\n";
    markdown += block;
  });
  // The note carries the title; a matching first heading would repeat it.
  const lead = /^# (.+)$/.exec(blocks[0] || "")?.[1].trim() || null;
  const title = (core ? find(core, "dc:title")[0]?.children.map((text) => text.text || "").join("").trim() : "") || lead;
  if (lead && title === lead) markdown = markdown.slice(blocks[0].length);
  return { body: `${markdown.trim()}\n`, title: title || null, images, media };
}

/** Anything that converts into a Note, by extension. */
export const NOTE_IMPORT_EXTENSIONS = ["docx", "md", "markdown", "txt"] as const;

export function documentToNote(bytes: Buffer, extension: string): ConvertedNote {
  const ext = extension.toLowerCase();
  if (ext === "docx") return docxToNote(bytes);
  if (ext === "md" || ext === "markdown" || ext === "txt") return { body: bytes.toString("utf8").replace(/^﻿/, ""), title: null, images: 0, media: [] };
  throw new Error("DOCUMENT_NOT_CONVERTIBLE");
}

/** The document id of a Google Docs link. */
export function googleDocId(url: string) {
  const match = /^https:\/\/docs\.google\.com\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{20,100})/.exec(url.trim());
  return match ? match[1] : null;
}
