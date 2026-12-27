import {
  GRID_MAX_CELLS, GRID_MAX_COLS, GRID_MAX_ROWS, GRID_MAX_SHEETS, gridSerialToDate, parseGridInput, newGridSheetId, offsetGridFormula, parseDelimitedText,
  parseGridAddress, parseGridDocument, uniqueGridSheetName, type GridCell, type GridCellStyle, type GridDocument, type GridNumberFormat, type GridSheet,
} from "@cluster/shared";
import { parseXml, readZipEntries } from "./document-import.js";

// Excel workbooks and CSV files as Grids. Values, formulas, the common
// formatting, column widths, row heights and frozen panes come across;
// charts, pictures, comments and conditional formatting stay in the file.

export const GRID_IMPORT_EXTENSIONS = ["xlsx", "csv", "tsv"] as const;

type Node = ReturnType<typeof parseXml>;
const kids = (node: Node | undefined, name: string) => node?.children.filter((entry) => entry.name === name) || [];
const kid = (node: Node | undefined, name: string) => node?.children.find((entry) => entry.name === name);
function text(node: Node | undefined): string {
  if (!node) return "";
  if (node.name === "#text") return node.text || "";
  // Phonetic hints (rPh) aren't part of the value.
  return node.children.filter((entry) => entry.name !== "rPh").map(text).join("");
}
/** Elements may come with a namespace prefix ("x:c") in some writers. */
function strip(node: Node): Node {
  return { ...node, name: node.name.includes(":") && node.name !== "#text" ? node.name.split(":").pop()! : node.name, children: node.children.map(strip) };
}
const rgb = (value?: string) => value && /^[0-9a-f]{8}$/i.test(value) ? `#${value.slice(2).toLowerCase()}` : value && /^[0-9a-f]{6}$/i.test(value) ? `#${value.toLowerCase()}` : undefined;

const BUILTIN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);
function formatFromCode(id: number, code: string | undefined): { fmt?: GridNumberFormat; dp?: number } {
  if (id === 49 || code === "@") return { fmt: "text" };
  if (id === 9) return { fmt: "percent", dp: 0 };
  if (id === 10) return { fmt: "percent", dp: 2 };
  if (BUILTIN_DATES.has(id)) return { fmt: "date" };
  if (id === 1) return { dp: 0 };
  if (id === 2) return { dp: 2 };
  if (id === 3) return { fmt: "number", dp: 0 };
  if (id === 4) return { fmt: "number", dp: 2 };
  if (id >= 5 && id <= 8) return { fmt: "currency", dp: 2 };
  if (!code) return {};
  const clean = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, (part) => part.startsWith("[$") || part.includes("$") ? "$" : "");
  const decimals = /\.(0+)/.exec(clean)?.[1].length ?? 0;
  if (clean.includes("%")) return { fmt: "percent", dp: decimals };
  if (/[$€£¥]/.test(code)) return { fmt: "currency", dp: decimals };
  if (/[yd]/i.test(clean) || (/m/i.test(clean) && !/[0#]/.test(clean))) return { fmt: "date" };
  if (/[0#]/.test(clean)) return { fmt: /,/.test(clean) ? "number" : undefined, dp: decimals };
  return {};
}

type XlsxStyle = { style?: GridCellStyle; date: boolean };
function readStyles(xml: string | undefined): XlsxStyle[] {
  if (!xml) return [];
  const root = strip(parseXml(xml));
  const sheet = kid(root, "styleSheet");
  const codes = new Map<number, string>();
  for (const entry of kids(kid(sheet, "numFmts"), "numFmt")) codes.set(Number(entry.attrs.numFmtId), entry.attrs.formatCode || "");
  const fonts = kids(kid(sheet, "fonts"), "font").map((font) => {
    const on = (name: string) => { const node = kid(font, name); return Boolean(node) && !["0", "false"].includes(String(node!.attrs.val ?? "1")); };
    const color = rgb(kid(font, "color")?.attrs.rgb);
    const size = Number(kid(font, "sz")?.attrs.val);
    return { b: on("b"), i: on("i"), u: Boolean(kid(font, "u")) && kid(font, "u")!.attrs.val !== "none", s: on("strike"), color: color && color !== "#000000" ? color : undefined, size: Number.isFinite(size) && Math.abs(size - 11) >= 1 ? Math.round(size / 0.85) : undefined };
  });
  const fills = kids(kid(sheet, "fills"), "fill").map((fill) => {
    const pattern = kid(fill, "patternFill");
    return pattern?.attrs.patternType === "solid" ? rgb(kid(pattern, "fgColor")?.attrs.rgb) : undefined;
  });
  const borders = kids(kid(sheet, "borders"), "border").map((border) => ["top", "right", "bottom", "left"].filter((edge) => kid(border, edge)?.attrs.style).map((edge) => edge[0]).join(""));
  return kids(kid(sheet, "cellXfs"), "xf").map((xf) => {
    const numFmt = Number(xf.attrs.numFmtId || 0);
    const format = formatFromCode(numFmt, codes.get(numFmt));
    const font = fonts[Number(xf.attrs.fontId || 0)];
    const fill = fills[Number(xf.attrs.fillId || 0)];
    const border = borders[Number(xf.attrs.borderId || 0)];
    const align = kid(xf, "alignment");
    const style: GridCellStyle = {};
    if (font?.b) style.b = true;
    if (font?.i) style.i = true;
    if (font?.u) style.u = true;
    if (font?.s) style.s = true;
    if (font?.color) style.color = font.color;
    if (font?.size) style.size = font.size;
    if (fill && fill !== "#ffffff") style.fill = fill;
    if (border) style.bd = border;
    if (format.fmt) style.fmt = format.fmt;
    if (format.dp !== undefined && format.fmt !== "date" && format.fmt !== "text") style.dp = format.dp;
    const horizontal = align?.attrs.horizontal;
    if (horizontal === "left" || horizontal === "center" || horizontal === "right") style.h = horizontal;
    const vertical = align?.attrs.vertical;
    if (vertical === "top" || vertical === "bottom") style.v = vertical; else if (vertical === "center") style.v = "middle";
    if (align?.attrs.wrapText === "1" || align?.attrs.wrapText === "true") style.wrap = true;
    return { style: Object.keys(style).length ? style : undefined, date: format.fmt === "date" };
  });
}

function isoDate(serial: number) {
  const date = gridSerialToDate(serial);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

/** An Excel workbook as a grid document. Throws when the file isn't a workbook. */
export function xlsxToGrid(bytes: Buffer): { doc: GridDocument; skipped: string[] } {
  const entries = readZipEntries(bytes, (name) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(name));
  const workbookXml = entries.get("xl/workbook.xml")?.toString("utf8");
  if (!workbookXml) throw new Error("NOT_A_WORKBOOK");
  const workbook = strip(parseXml(workbookXml));
  const relsXml = entries.get("xl/_rels/workbook.xml.rels")?.toString("utf8") || "";
  const targets = new Map<string, string>();
  for (const rel of kids(kid(strip(parseXml(relsXml)), "Relationships"), "Relationship")) {
    const target = (rel.attrs.Target || "").replace(/^\/?xl\//, "").replace(/^\//, "");
    targets.set(rel.attrs.Id, `xl/${target}`);
  }
  const shared = kids(kid(strip(parseXml(entries.get("xl/sharedStrings.xml")?.toString("utf8") || "<sst/>")), "sst"), "si").map(text);
  const styles = readStyles(entries.get("xl/styles.xml")?.toString("utf8"));
  const doc: GridDocument = { version: 1, sheets: [] };
  const skipped: string[] = [];
  let total = 0;
  for (const entry of kids(kid(kid(workbook, "workbook"), "sheets"), "sheet")) {
    if (doc.sheets.length >= GRID_MAX_SHEETS) { skipped.push(entry.attrs.name); continue; }
    const relId = entry.attrs["r:id"] || Object.entries(entry.attrs).find(([key]) => key.endsWith(":id"))?.[1] || "";
    const sheetXml = entries.get(targets.get(relId) || "")?.toString("utf8");
    if (!sheetXml) { skipped.push(entry.attrs.name); continue; }
    const root = kid(strip(parseXml(sheetXml)), "worksheet");
    const sheet: GridSheet = { id: newGridSheetId(), name: uniqueGridSheetName(doc, entry.attrs.name || `Sheet ${doc.sheets.length + 1}`), rows: 200, cols: 26, cells: {} };
    let lastRow = 0, lastCol = 0;
    const masters = new Map<string, { formula: string; row: number; col: number }>();
    for (const row of kids(kid(root, "sheetData"), "row")) {
      const rowIndex = Number(row.attrs.r || 0) - 1;
      if (row.attrs.customHeight === "1" && row.attrs.ht && rowIndex >= 0 && rowIndex < GRID_MAX_ROWS) (sheet.rowHeights ??= {})[String(rowIndex)] = Math.round(Number(row.attrs.ht) / 0.75);
      for (const cell of kids(row, "c")) {
        const at = parseGridAddress(cell.attrs.r || "");
        if (!at) continue;
        if (total >= GRID_MAX_CELLS) break;
        const style = styles[Number(cell.attrs.s || 0)];
        const type = cell.attrs.t || "n";
        const valueNode = kid(cell, "v");
        const formulaNode = kid(cell, "f");
        let raw: string | undefined;
        let formula = formulaNode ? text(formulaNode) : "";
        if (formulaNode?.attrs.t === "shared" && formulaNode.attrs.si !== undefined) {
          const master = masters.get(formulaNode.attrs.si);
          if (formula) masters.set(formulaNode.attrs.si, { formula, row: at.row, col: at.col });
          else if (master) formula = offsetGridFormula(master.formula, at.row - master.row, at.col - master.col);
        }
        if (formula && formulaNode?.attrs.t !== "array") raw = `=${formula.replace(/_xlfn\.|_xlws\./g, "")}`;
        else if (type === "s") raw = shared[Number(text(valueNode))] ?? "";
        else if (type === "inlineStr") raw = text(kid(cell, "is"));
        else if (type === "str") raw = text(valueNode);
        else if (type === "b") raw = text(valueNode) === "1" ? "TRUE" : "FALSE";
        else if (type === "e") raw = text(valueNode);
        else if (valueNode) {
          const number = Number(text(valueNode));
          raw = style?.date && Number.isFinite(number) && number > 0 && number < 2958466 ? (Number.isInteger(number) ? isoDate(number) : String(number)) : text(valueNode);
        }
        // Text that would read as a number or formula stays text.
        if (raw !== undefined && (type === "s" || type === "inlineStr" || type === "str") && !formula && style?.style?.fmt !== "text" && (/^[=']/.test(raw) || parseGridInput(raw).kind !== "text")) raw = `'${raw}`;
        const value: GridCell = {};
        if (raw) value.v = raw.slice(0, 32_767);
        if (style?.style) value.s = style.style;
        if (!value.v && !value.s) continue;
        if (at.row >= GRID_MAX_ROWS || at.col >= GRID_MAX_COLS) continue;
        sheet.cells[`${at.row}:${at.col}`] = value;
        total += 1;
        if (value.v) { lastRow = Math.max(lastRow, at.row); lastCol = Math.max(lastCol, at.col); }
      }
    }
    for (const col of kids(kid(root, "cols"), "col")) {
      const width = Number(col.attrs.width);
      if (!Number.isFinite(width) || col.attrs.customWidth === "0") continue;
      const min = Number(col.attrs.min) - 1, max = Math.min(Number(col.attrs.max) - 1, min + 100);
      for (let index = Math.max(0, min); index <= max && index < GRID_MAX_COLS; index += 1) (sheet.colWidths ??= {})[String(index)] = Math.round(width * 7);
    }
    const pane = kid(kid(kid(root, "sheetViews"), "sheetView"), "pane");
    if (pane?.attrs.state === "frozen") sheet.freeze = { rows: Math.min(50, Number(pane.attrs.ySplit || 0)), cols: Math.min(20, Number(pane.attrs.xSplit || 0)) };
    const tab = rgb(kid(kid(root, "sheetPr"), "tabColor")?.attrs.rgb);
    if (tab) sheet.color = tab;
    sheet.rows = Math.min(GRID_MAX_ROWS, Math.max(200, lastRow + 51));
    sheet.cols = Math.min(GRID_MAX_COLS, Math.max(26, lastCol + 6));
    doc.sheets.push(sheet);
  }
  // Clean it the way any stored grid is cleaned.
  return { doc: parseGridDocument(JSON.stringify(doc)), skipped };
}

/** A CSV or TSV file as a one-sheet grid. */
export function delimitedToGrid(content: string, name: string, separator?: string): GridDocument {
  const rows = parseDelimitedText(content, separator);
  const sheet: GridSheet = { id: "s1", name: name.slice(0, 100) || "Sheet 1", rows: 200, cols: 26, cells: {} };
  let total = 0, width = 0;
  rows.slice(0, GRID_MAX_ROWS).forEach((line, row) => line.slice(0, GRID_MAX_COLS).forEach((value, col) => {
    if (value === "" || total >= GRID_MAX_CELLS) return;
    sheet.cells[`${row}:${col}`] = { v: value };
    total += 1;
    width = Math.max(width, col + 1);
  }));
  sheet.rows = Math.min(GRID_MAX_ROWS, Math.max(200, rows.length + 50));
  sheet.cols = Math.min(GRID_MAX_COLS, Math.max(26, width + 5));
  if (rows.length > 1) sheet.freeze = { rows: 1, cols: 0 };
  return parseGridDocument(JSON.stringify({ version: 1, sheets: [sheet] }));
}

