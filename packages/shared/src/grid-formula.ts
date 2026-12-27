/**
 * Formulas for Grids, the Create suite's spreadsheets.
 *
 * A cell's raw text is what the person typed. Text that starts with "=" is a
 * formula: it is tokenized, parsed and evaluated against a resolver that
 * reads other cells. The same tokenizer rewrites references when rows,
 * columns or sheets change, and when a formula is copied somewhere else, so
 * the server and every client move references the same way.
 */

// ----- Addresses -----

export const GRID_MAX_ROWS = 100_000;
export const GRID_MAX_COLS = 702; // A to ZZ

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function gridColumnName(col: number) {
  let name = "";
  let n = Math.floor(col) + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/** "A" → 0, "AA" → 26. -1 when it isn't a column name. */
export function gridColumnIndex(name: string) {
  const text = name.toUpperCase();
  if (!/^[A-Z]{1,3}$/.test(text)) return -1;
  let n = 0;
  for (const char of text) n = n * 26 + (char.charCodeAt(0) - 64);
  return n - 1;
}

/** "B3" for row 2, column 1. */
export function gridAddress(row: number, col: number) {
  return `${gridColumnName(col)}${row + 1}`;
}

/** { row, col } from "B3" (with or without $), or null. */
export function parseGridAddress(text: string) {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(text.trim());
  if (!match) return null;
  const col = gridColumnIndex(match[1]);
  const row = Number(match[2]) - 1;
  if (col < 0 || col >= GRID_MAX_COLS || row < 0 || row >= GRID_MAX_ROWS) return null;
  return { row, col };
}

/** A sheet name as a formula writes it: bare when it can be, quoted otherwise. */
export function gridSheetPrefix(name: string) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^(TRUE|FALSE)$/i.test(name) ? `${name}!` : `'${name.replace(/'/g, "''")}'!`;
}

// ----- Values -----

export const GRID_ERRORS = ["#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#N/A", "#NUM!", "#CYCLE!", "#NULL!"] as const;
export type GridErrorCode = (typeof GRID_ERRORS)[number];
export type GridError = { error: GridErrorCode };
export type GridScalar = number | string | boolean | null | GridError;

export const gridError = (code: GridErrorCode): GridError => ({ error: code });
export const isGridError = (value: unknown): value is GridError => Boolean(value && typeof value === "object" && "error" in (value as object));

/** A rectangle of cells. rows/cols of -1 run to the end of the sheet. */
export type GridRange = { sheet: string | null; r1: number; c1: number; r2: number; c2: number };
type RangeValue = { range: GridRange };
type Value = GridScalar | RangeValue;
const isRange = (value: unknown): value is RangeValue => Boolean(value && typeof value === "object" && "range" in (value as object));

/** What a formula needs from its spreadsheet. A null sheet is the formula's own. */
export interface GridResolver {
  /** A cell's value, or an error when the sheet doesn't exist. */
  cell(sheet: string | null, row: number, col: number): GridScalar;
  /** The non-blank cells of a range, in row then column order. */
  cells(range: GridRange): Iterable<{ row: number; col: number; value: GridScalar }>;
  /** The sheet's size, used to end whole-column and whole-row ranges. Null when it doesn't exist. */
  bounds(sheet: string | null): { rows: number; cols: number } | null;
  /** Today, as a serial date, so every cell in one calculation agrees. */
  now(): number;
}

// ----- Dates (serial days since 1899-12-30, as spreadsheets count them) -----

const DAY_MS = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);
export function gridDateSerial(year: number, month: number, day: number) {
  return Math.round((Date.UTC(year, month - 1, day) - EPOCH) / DAY_MS);
}
export function gridSerialToDate(serial: number) {
  return new Date(EPOCH + Math.floor(serial) * DAY_MS);
}
export function gridSerialNow(date = new Date()) {
  return (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()) - EPOCH) / DAY_MS;
}

// ----- What someone typed -----

export type GridInputFormat = "percent" | "currency" | "date" | null;
export type GridParsedInput =
  | { kind: "blank" }
  | { kind: "formula"; formula: string }
  | { kind: "number"; value: number; format: GridInputFormat }
  | { kind: "boolean"; value: boolean }
  | { kind: "text"; value: string };

/** Read raw cell text the way a spreadsheet does: numbers, dates, percents, TRUE/FALSE, formulas. */
export function parseGridInput(raw: string | null | undefined): GridParsedInput {
  const text = String(raw ?? "");
  if (!text.trim()) return { kind: "blank" };
  if (text.startsWith("'")) return { kind: "text", value: text.slice(1) };
  if (text.startsWith("=") && text.length > 1) return { kind: "formula", formula: text.slice(1) };
  const trimmed = text.trim();
  if (/^(true|false)$/i.test(trimmed)) return { kind: "boolean", value: trimmed.toLowerCase() === "true" };
  const number = /^([-+])?(\$)?\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(?:[eE]([-+]?\d+))?\s*(%)?$/.exec(trimmed);
  if (number) {
    let value = Number(number[3].replace(/,/g, "")) * (number[4] ? 10 ** Number(number[4]) : 1);
    if (number[1] === "-") value = -value;
    if (number[5]) value /= 100;
    if (Number.isFinite(value)) return { kind: "number", value, format: number[5] ? "percent" : number[2] ? "currency" : null };
  }
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  const [year, month, day] = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : us ? [Number(us[3]), Number(us[1]), Number(us[2])] : [0, 0, 0];
  if (year && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCMonth() === month - 1) return { kind: "number", value: gridDateSerial(year, month, day), format: "date" };
  }
  return { kind: "text", value: text };
}

// ----- Tokens -----

export type GridRefPart = { index: number; abs: boolean };
export type GridToken =
  | { t: "ws"; text: string }
  | { t: "num"; text: string; value: number }
  | { t: "str"; text: string; value: string }
  | { t: "bool"; text: string; value: boolean }
  | { t: "err"; text: string; value: GridErrorCode }
  | { t: "name"; text: string; value: string }
  | { t: "op"; text: string }
  | { t: "cell"; text: string; sheet: string | null; row: GridRefPart; col: GridRefPart }
  | { t: "area"; text: string; sheet: string | null; r1: GridRefPart; c1: GridRefPart; r2: GridRefPart; c2: GridRefPart }
  | { t: "cols"; text: string; sheet: string | null; c1: GridRefPart; c2: GridRefPart }
  | { t: "rows"; text: string; sheet: string | null; r1: GridRefPart; r2: GridRefPart }
  | { t: "bad"; text: string };

const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/;
const COLS = /^(\$?)([A-Za-z]{1,3}):(\$?)([A-Za-z]{1,3})(?![A-Za-z0-9_(])/;
const ROWS = /^(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![A-Za-z0-9_(.])/;

function cellPart(text: string): { row: GridRefPart; col: GridRefPart; length: number } | null {
  const match = CELL.exec(text);
  if (!match) return null;
  const col = gridColumnIndex(match[2]);
  const row = Number(match[4]) - 1;
  if (col < 0 || col >= GRID_MAX_COLS || row < 0 || row >= GRID_MAX_ROWS) return null;
  return { col: { index: col, abs: Boolean(match[1]) }, row: { index: row, abs: Boolean(match[3]) }, length: match[0].length };
}

/** Split a formula (without its "=") into tokens. Joining every token's text gives the formula back. */
export function tokenizeGridFormula(formula: string): GridToken[] {
  const tokens: GridToken[] = [];
  let at = 0;
  const rest = () => formula.slice(at);
  while (at < formula.length) {
    const tail = rest();
    const ws = /^\s+/.exec(tail);
    if (ws) { tokens.push({ t: "ws", text: ws[0] }); at += ws[0].length; continue; }
    if (tail[0] === "\"") {
      let end = 1, value = "";
      for (; end < tail.length; end += 1) {
        if (tail[end] === "\"") { if (tail[end + 1] === "\"") { value += "\""; end += 1; continue; } break; }
        value += tail[end];
      }
      if (end >= tail.length) { tokens.push({ t: "bad", text: tail }); break; }
      tokens.push({ t: "str", text: tail.slice(0, end + 1), value });
      at += end + 1;
      continue;
    }
    const error = /^#(DIV\/0!|VALUE!|REF!|NAME\?|N\/A|NUM!|CYCLE!|NULL!)/i.exec(tail);
    if (error) { const code = `#${error[1].toUpperCase()}` as GridErrorCode; tokens.push({ t: "err", text: error[0], value: code }); at += error[0].length; continue; }
    // A sheet prefix belongs to the reference after it.
    let sheet: string | null = null;
    let prefix = "";
    const quoted = /^'((?:[^']|'')+)'!/.exec(tail);
    const bare = quoted ? null : /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(tail);
    if (quoted || bare) {
      prefix = (quoted || bare)![0];
      sheet = quoted ? quoted[1].replace(/''/g, "'") : bare![1];
    }
    const body = tail.slice(prefix.length);
    const area = (() => {
      const first = cellPart(body);
      if (!first || body[first.length] !== ":") return null;
      const second = cellPart(body.slice(first.length + 1));
      return second ? { first, second, length: first.length + 1 + second.length } : null;
    })();
    if (area) {
      tokens.push({ t: "area", text: prefix + body.slice(0, area.length), sheet, r1: area.first.row, c1: area.first.col, r2: area.second.row, c2: area.second.col });
      at += prefix.length + area.length;
      continue;
    }
    const cols = COLS.exec(body);
    if (cols && gridColumnIndex(cols[2]) >= 0 && gridColumnIndex(cols[4]) >= 0) {
      tokens.push({ t: "cols", text: prefix + cols[0], sheet, c1: { index: gridColumnIndex(cols[2]), abs: Boolean(cols[1]) }, c2: { index: gridColumnIndex(cols[4]), abs: Boolean(cols[3]) } });
      at += prefix.length + cols[0].length;
      continue;
    }
    const rows = ROWS.exec(body);
    if (rows && (prefix || !tokens.length || !/^(num|cell|area|cols|rows|str)$/.test(lastSolid(tokens)?.t || ""))) {
      tokens.push({ t: "rows", text: prefix + rows[0], sheet, r1: { index: Number(rows[2]) - 1, abs: Boolean(rows[1]) }, r2: { index: Number(rows[4]) - 1, abs: Boolean(rows[3]) } });
      at += prefix.length + rows[0].length;
      continue;
    }
    const cell = cellPart(body);
    if (cell && !/^\(/.test(body.slice(cell.length).trimStart())) {
      tokens.push({ t: "cell", text: prefix + body.slice(0, cell.length), sheet, row: cell.row, col: cell.col });
      at += prefix.length + cell.length;
      continue;
    }
    if (prefix) { tokens.push({ t: "bad", text: prefix }); at += prefix.length; continue; }
    const number = /^(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?/.exec(tail);
    if (number) { tokens.push({ t: "num", text: number[0], value: Number(number[0]) }); at += number[0].length; continue; }
    const name = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(tail);
    if (name) {
      if (/^(TRUE|FALSE)$/i.test(name[0]) && !/^\s*\(/.test(tail.slice(name[0].length))) tokens.push({ t: "bool", text: name[0], value: name[0].toUpperCase() === "TRUE" });
      else tokens.push({ t: "name", text: name[0], value: name[0].toUpperCase() });
      at += name[0].length;
      continue;
    }
    const op = /^(<>|<=|>=|[-+*/^&=<>%(),;:{}])/.exec(tail);
    if (op) { tokens.push({ t: "op", text: op[0] }); at += op[0].length; continue; }
    tokens.push({ t: "bad", text: tail[0] });
    at += 1;
  }
  return tokens;
}

function lastSolid(tokens: GridToken[]) {
  for (let index = tokens.length - 1; index >= 0; index -= 1) if (tokens[index].t !== "ws") return tokens[index];
  return null;
}

// ----- Writing references back -----

function partText(part: GridRefPart, kind: "row" | "col") {
  return `${part.abs ? "$" : ""}${kind === "col" ? gridColumnName(part.index) : String(part.index + 1)}`;
}
function prefixText(sheet: string | null) { return sheet === null ? "" : gridSheetPrefix(sheet); }

/** The text of a reference token from its parts. */
export function gridRefText(token: GridToken): string {
  switch (token.t) {
    case "cell": return prefixText(token.sheet) + partText(token.col, "col") + partText(token.row, "row");
    case "area": return prefixText(token.sheet) + partText(token.c1, "col") + partText(token.r1, "row") + ":" + partText(token.c2, "col") + partText(token.r2, "row");
    case "cols": return prefixText(token.sheet) + partText(token.c1, "col") + ":" + partText(token.c2, "col");
    case "rows": return prefixText(token.sheet) + partText(token.r1, "row") + ":" + partText(token.r2, "row");
    default: return token.text;
  }
}

type RefToken = Extract<GridToken, { t: "cell" | "area" | "cols" | "rows" }>;
const isRefToken = (token: GridToken): token is RefToken => token.t === "cell" || token.t === "area" || token.t === "cols" || token.t === "rows";

/** Rewrite each reference in a formula; return null from `change` to leave one alone, "#REF!" to break it. */
function rewriteRefs(formula: string, change: (token: RefToken) => RefToken | "#REF!" | null) {
  const tokens = tokenizeGridFormula(formula);
  let changed = false;
  const out = tokens.map((token) => {
    if (!isRefToken(token)) return token.text;
    const next = change(token);
    if (next === null) return token.text;
    changed = true;
    return next === "#REF!" ? "#REF!" : gridRefText(next);
  }).join("");
  return changed ? out : formula;
}

const sameSheet = (written: string | null, target: string, own: string) => (written ?? own).toLowerCase() === target.toLowerCase();

/** How rows or columns of a sheet moved: inserted (count > 0) or deleted (count < 0) at an index. */
export type GridShift = { sheet: string; axis: "row" | "col"; at: number; count: number };

function shiftIndex(index: number, shift: GridShift): number | null {
  if (shift.count > 0) return index >= shift.at ? index + shift.count : index;
  const removed = -shift.count;
  if (index < shift.at) return index;
  if (index >= shift.at + removed) return index - removed;
  return null;
}
function shiftSpan(start: number, end: number, shift: GridShift): [number, number] | null {
  if (shift.count > 0) return [start >= shift.at ? start + shift.count : start, end >= shift.at ? end + shift.count : end];
  const removed = -shift.count;
  const nextStart = start < shift.at ? start : start >= shift.at + removed ? start - removed : shift.at;
  const nextEnd = end < shift.at ? end : end >= shift.at + removed ? end - removed : shift.at - 1;
  return nextEnd < nextStart ? null : [nextStart, nextEnd];
}

/** Move a formula's references when rows or columns are inserted or deleted. `own` is the formula's sheet name. */
export function shiftGridFormula(formula: string, own: string, shift: GridShift) {
  const limit = shift.axis === "row" ? GRID_MAX_ROWS : GRID_MAX_COLS;
  return rewriteRefs(formula, (token) => {
    if (!sameSheet(token.sheet, shift.sheet, own)) return null;
    if (token.t === "cell") {
      const part = shift.axis === "row" ? token.row : token.col;
      const moved = shiftIndex(part.index, shift);
      if (moved === null || moved >= limit) return "#REF!";
      if (moved === part.index) return null;
      return shift.axis === "row" ? { ...token, row: { ...token.row, index: moved } } : { ...token, col: { ...token.col, index: moved } };
    }
    if (token.t === "area" || (token.t === "rows" && shift.axis === "row") || (token.t === "cols" && shift.axis === "col")) {
      const [a, b] = token.t === "area" ? (shift.axis === "row" ? [token.r1, token.r2] : [token.c1, token.c2]) : token.t === "rows" ? [token.r1, token.r2] : [token.c1, token.c2];
      const low = Math.min(a.index, b.index), high = Math.max(a.index, b.index);
      const span = shiftSpan(low, high, shift);
      if (!span) return "#REF!";
      if (span[1] >= limit) span[1] = limit - 1;
      if (span[0] === low && span[1] === high) return null;
      const first = { ...(a.index <= b.index ? a : b), index: span[0] }, second = { ...(a.index <= b.index ? b : a), index: span[1] };
      if (token.t === "area") return shift.axis === "row" ? { ...token, r1: first, r2: second } : { ...token, c1: first, c2: second };
      if (token.t === "rows") return { ...token, r1: first, r2: second };
      return { ...token, c1: first, c2: second };
    }
    return null;
  });
}

/** Point references at a sheet's new name. */
export function renameGridSheetInFormula(formula: string, own: string, from: string, to: string) {
  return rewriteRefs(formula, (token) => token.sheet !== null && token.sheet.toLowerCase() === from.toLowerCase() ? { ...token, sheet: to } : null);
}

/** Break references to a sheet that is gone. */
export function dropGridSheetFromFormula(formula: string, own: string, name: string) {
  return rewriteRefs(formula, (token) => token.sheet !== null && token.sheet.toLowerCase() === name.toLowerCase() ? "#REF!" : null);
}

/** A formula copied from one cell to another: relative references move with it. */
export function offsetGridFormula(formula: string, rows: number, cols: number) {
  if (!rows && !cols) return formula;
  const move = (part: GridRefPart, by: number, limit: number) => part.abs ? part : { ...part, index: part.index + by, abs: false, bad: part.index + by < 0 || part.index + by >= limit } as GridRefPart & { bad?: boolean };
  const bad = (...parts: Array<GridRefPart & { bad?: boolean }>) => parts.some((part) => part.bad);
  const clean = (part: GridRefPart & { bad?: boolean }): GridRefPart => ({ index: part.index, abs: part.abs });
  return rewriteRefs(formula, (token) => {
    if (token.t === "cell") {
      const row = move(token.row, rows, GRID_MAX_ROWS), col = move(token.col, cols, GRID_MAX_COLS);
      return bad(row, col) ? "#REF!" : { ...token, row: clean(row), col: clean(col) };
    }
    if (token.t === "area") {
      const r1 = move(token.r1, rows, GRID_MAX_ROWS), r2 = move(token.r2, rows, GRID_MAX_ROWS), c1 = move(token.c1, cols, GRID_MAX_COLS), c2 = move(token.c2, cols, GRID_MAX_COLS);
      return bad(r1, r2, c1, c2) ? "#REF!" : { ...token, r1: clean(r1), r2: clean(r2), c1: clean(c1), c2: clean(c2) };
    }
    if (token.t === "cols") {
      const c1 = move(token.c1, cols, GRID_MAX_COLS), c2 = move(token.c2, cols, GRID_MAX_COLS);
      return bad(c1, c2) ? "#REF!" : { ...token, c1: clean(c1), c2: clean(c2) };
    }
    const r1 = move(token.r1, rows, GRID_MAX_ROWS), r2 = move(token.r2, rows, GRID_MAX_ROWS);
    return bad(r1, r2) ? "#REF!" : { ...token, r1: clean(r1), r2: clean(r2) };
  });
}

/** Every reference in a formula, for highlighting while it's typed. */
export function gridFormulaReferences(formula: string): Array<GridRange & { text: string }> {
  return tokenizeGridFormula(formula).filter(isRefToken).map((token) => {
    if (token.t === "cell") return { sheet: token.sheet, r1: token.row.index, c1: token.col.index, r2: token.row.index, c2: token.col.index, text: token.text };
    if (token.t === "area") return { sheet: token.sheet, r1: Math.min(token.r1.index, token.r2.index), c1: Math.min(token.c1.index, token.c2.index), r2: Math.max(token.r1.index, token.r2.index), c2: Math.max(token.c1.index, token.c2.index), text: token.text };
    if (token.t === "cols") return { sheet: token.sheet, r1: 0, c1: Math.min(token.c1.index, token.c2.index), r2: -1, c2: Math.max(token.c1.index, token.c2.index), text: token.text };
    return { sheet: token.sheet, r1: Math.min(token.r1.index, token.r2.index), c1: 0, r2: Math.max(token.r1.index, token.r2.index), c2: -1, text: token.text };
  });
}

// ----- Parsing -----

export type GridNode =
  | { k: "num"; v: number }
  | { k: "str"; v: string }
  | { k: "bool"; v: boolean }
  | { k: "err"; v: GridErrorCode }
  | { k: "ref"; sheet: string | null; row: number; col: number }
  | { k: "range"; range: GridRange }
  | { k: "un"; op: "-" | "+"; a: GridNode }
  | { k: "pct"; a: GridNode }
  | { k: "bin"; op: string; a: GridNode; b: GridNode }
  | { k: "call"; name: string; args: GridNode[] };

class ParseFailure extends Error {}

const BINARY: Record<string, number> = { "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1, "&": 2, "+": 3, "-": 3, "*": 4, "/": 4, "^": 5 };

/** Parse a formula (without its "="). Throws on malformed formulas; evaluateGridFormula turns that into an error value. */
export function parseGridFormula(formula: string): GridNode {
  const tokens = tokenizeGridFormula(formula).filter((token) => token.t !== "ws");
  let at = 0;
  const peek = () => tokens[at];
  const isOp = (text: string) => peek()?.t === "op" && peek()!.text === text;
  const expect = (text: string) => { if (!isOp(text)) throw new ParseFailure(`Expected ${text}`); at += 1; };

  function primary(): GridNode {
    const token = tokens[at++];
    if (!token) throw new ParseFailure("Unexpected end");
    switch (token.t) {
      case "num": return { k: "num", v: token.value };
      case "str": return { k: "str", v: token.value };
      case "bool": return { k: "bool", v: token.value };
      case "err": return { k: "err", v: token.value };
      case "cell": return { k: "ref", sheet: token.sheet, row: token.row.index, col: token.col.index };
      case "area": return { k: "range", range: { sheet: token.sheet, r1: Math.min(token.r1.index, token.r2.index), c1: Math.min(token.c1.index, token.c2.index), r2: Math.max(token.r1.index, token.r2.index), c2: Math.max(token.c1.index, token.c2.index) } };
      case "cols": return { k: "range", range: { sheet: token.sheet, r1: 0, c1: Math.min(token.c1.index, token.c2.index), r2: -1, c2: Math.max(token.c1.index, token.c2.index) } };
      case "rows": return { k: "range", range: { sheet: token.sheet, r1: Math.min(token.r1.index, token.r2.index), c1: 0, r2: Math.max(token.r1.index, token.r2.index), c2: -1 } };
      case "name": {
        if (!isOp("(")) return { k: "err", v: "#NAME?" };
        at += 1;
        const args: GridNode[] = [];
        if (!isOp(")")) {
          for (;;) {
            // An empty argument, as in IF(A1,,2), counts as blank.
            if (isOp(",") || isOp(";") || isOp(")")) args.push({ k: "str", v: "" });
            else args.push(expression(0));
            if (isOp(",") || isOp(";")) { at += 1; continue; }
            break;
          }
        }
        expect(")");
        return { k: "call", name: token.value, args };
      }
      case "op":
        if (token.text === "(") { const inner = expression(0); expect(")"); return inner; }
        if (token.text === "-" || token.text === "+") return { k: "un", op: token.text, a: unary() };
        throw new ParseFailure(`Unexpected ${token.text}`);
      default: throw new ParseFailure("Unexpected text");
    }
  }
  // Negation binds tighter than ^, as in spreadsheets: -2^2 is 4.
  function unary(): GridNode {
    let node = primary();
    while (isOp("%")) { at += 1; node = { k: "pct", a: node }; }
    return node;
  }
  function expression(minimum: number): GridNode {
    let left = unary();
    for (;;) {
      const token = peek();
      if (!token || token.t !== "op" || !(token.text in BINARY)) break;
      const precedence = BINARY[token.text];
      // Every operator, ^ included, is left-associative in spreadsheets: 2^3^2 is 64.
      if (precedence <= minimum) break;
      at += 1;
      const right = expression(precedence);
      left = { k: "bin", op: token.text, a: left, b: right };
    }
    return left;
  }
  if (!tokens.length) throw new ParseFailure("Empty formula");
  const node = expression(0);
  if (at < tokens.length) throw new ParseFailure("Unexpected text after the formula");
  return node;
}

const parseCache = new Map<string, GridNode | null>();
function cachedParse(formula: string) {
  if (parseCache.has(formula)) return parseCache.get(formula)!;
  let node: GridNode | null = null;
  try { node = parseGridFormula(formula); } catch { node = null; }
  if (parseCache.size > 20_000) parseCache.clear();
  parseCache.set(formula, node);
  return node;
}

// ----- Evaluation -----

class Fault extends Error {
  readonly code: GridErrorCode;
  constructor(code: GridErrorCode) { super(code); this.code = code; }
}
const fail = (code: GridErrorCode): never => { throw new Fault(code); };

function resolveRange(range: GridRange, resolver: GridResolver): GridRange {
  if (range.r2 >= 0 && range.c2 >= 0) return range;
  const bounds = resolver.bounds(range.sheet);
  if (!bounds) fail("#REF!");
  return { ...range, r2: range.r2 < 0 ? bounds!.rows - 1 : range.r2, c2: range.c2 < 0 ? bounds!.cols - 1 : range.c2 };
}

function toNumber(value: GridScalar): number {
  if (isGridError(value)) throw new Fault(value.error);
  if (value === null || value === "") return 0;
  if (typeof value === "number") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  const parsed = parseGridInput(value);
  if (parsed.kind === "number") return parsed.value;
  return fail("#VALUE!");
}
function toText(value: GridScalar): string {
  if (isGridError(value)) throw new Fault(value.error);
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "number") return formatGeneralNumber(value);
  return value;
}
function toBool(value: GridScalar): boolean {
  if (isGridError(value)) throw new Fault(value.error);
  if (value === null || value === "") return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  return fail("#VALUE!");
}

/** A number as a spreadsheet's General format shows it. */
export function formatGeneralNumber(value: number) {
  if (!Number.isFinite(value)) return "#NUM!";
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return String(value);
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e15 || abs < 1e-9)) return value.toExponential(5).replace(/\.?0+e/, "e");
  return String(Number(value.toPrecision(12)));
}

type Context = { resolver: GridResolver; depth: number };

function scalar(value: Value, context: Context): GridScalar {
  if (!isRange(value)) return value;
  // A range used where one value belongs: its top-left cell.
  const range = resolveRange(value.range, context.resolver);
  if (range.r1 === range.r2 && range.c1 === range.c2) return context.resolver.cell(range.sheet, range.r1, range.c1);
  return fail("#VALUE!");
}

function evaluate(node: GridNode, context: Context): Value {
  switch (node.k) {
    case "num": return node.v;
    case "str": return node.v;
    case "bool": return node.v;
    case "err": return gridError(node.v);
    case "ref": {
      const value = context.resolver.cell(node.sheet, node.row, node.col);
      return value;
    }
    case "range": return { range: node.range };
    case "un": {
      const value = toNumber(scalar(evaluate(node.a, context), context));
      return node.op === "-" ? -value : value;
    }
    case "pct": return toNumber(scalar(evaluate(node.a, context), context)) / 100;
    case "bin": {
      const a = scalar(evaluate(node.a, context), context);
      const b = scalar(evaluate(node.b, context), context);
      if (isGridError(a)) return a;
      if (isGridError(b)) return b;
      switch (node.op) {
        case "+": return finite(toNumber(a) + toNumber(b));
        case "-": return finite(toNumber(a) - toNumber(b));
        case "*": return finite(toNumber(a) * toNumber(b));
        case "/": { const divisor = toNumber(b); if (divisor === 0) return gridError("#DIV/0!"); return finite(toNumber(a) / divisor); }
        case "^": return finite(Math.pow(toNumber(a), toNumber(b)));
        case "&": return toText(a) + toText(b);
        default: {
          const order = compareValues(a, b);
          switch (node.op) {
            case "=": return order === 0;
            case "<>": return order !== 0;
            case "<": return order < 0;
            case ">": return order > 0;
            case "<=": return order <= 0;
            default: return order >= 0;
          }
        }
      }
    }
    case "call": return call(node.name, node.args, context);
  }
}

function finite(value: number): GridScalar {
  return Number.isFinite(value) ? value : gridError("#NUM!");
}

/** Spreadsheet order: numbers, then text (ignoring case), then booleans. Blank matches 0 and "". */
function compareValues(a: GridScalar, b: GridScalar): number {
  const rank = (value: GridScalar) => typeof value === "number" ? 0 : typeof value === "string" ? 1 : typeof value === "boolean" ? 2 : 0;
  if (a === null) a = typeof b === "string" ? "" : typeof b === "boolean" ? false : 0;
  if (b === null) b = typeof a === "string" ? "" : typeof a === "boolean" ? false : 0;
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1;
  if (typeof a === "string" && typeof b === "string") { const x = a.toLowerCase(), y = b.toLowerCase(); return x === y ? 0 : x < y ? -1 : 1; }
  return Number(a) - Number(b);
}

// Arguments, flattened: ranges give their cells, scalars themselves.
function* each(args: Value[], context: Context): Iterable<{ value: GridScalar; fromRange: boolean }> {
  for (const arg of args) {
    if (isRange(arg)) {
      const range = resolveRange(arg.range, context.resolver);
      for (const cell of context.resolver.cells(range)) yield { value: cell.value, fromRange: true };
    } else yield { value: arg, fromRange: false };
  }
}
/** Numbers for SUM-like functions: text and booleans in ranges are skipped, typed ones count. */
function numbers(args: Value[], context: Context): number[] {
  const out: number[] = [];
  for (const { value, fromRange } of each(args, context)) {
    if (isGridError(value)) throw new Fault(value.error);
    if (fromRange) { if (typeof value === "number") out.push(value); continue; }
    if (value === null) continue;
    out.push(toNumber(value));
  }
  return out;
}

/** A range as rows of values, for lookups. */
function grid(arg: Value, context: Context): { range: GridRange; at: (row: number, col: number) => GridScalar; rows: number; cols: number } {
  if (!isRange(arg)) {
    const value = arg;
    return { range: { sheet: null, r1: 0, c1: 0, r2: 0, c2: 0 }, at: () => value, rows: 1, cols: 1 };
  }
  const range = resolveRange(arg.range, context.resolver);
  return { range, at: (row, col) => context.resolver.cell(range.sheet, range.r1 + row, range.c1 + col), rows: range.r2 - range.r1 + 1, cols: range.c2 - range.c1 + 1 };
}

/** COUNTIF-style criteria: 5, ">5", "<>done", "a*", "=". */
function criterion(value: GridScalar): (cell: GridScalar) => boolean {
  if (isGridError(value)) throw new Fault(value.error);
  if (typeof value === "number" || typeof value === "boolean") return (cell) => cell !== null && compareValues(cell, value) === 0;
  const text = String(value ?? "");
  const match = /^(<>|<=|>=|=|<|>)?(.*)$/s.exec(text)!;
  const op = match[1] || "=";
  const operand = match[2];
  const parsed = parseGridInput(operand);
  const target: GridScalar = parsed.kind === "number" ? parsed.value : parsed.kind === "boolean" ? parsed.value : operand;
  if (typeof target === "string" && (op === "=" || op === "<>") && /[*?]/.test(target)) {
    const pattern = new RegExp(`^${target.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/~\*/g, "\u0000").replace(/~\?/g, "\u0001").replace(/\*/g, ".*").replace(/\?/g, ".").replace(/\u0000/g, "\\*").replace(/\u0001/g, "\\?")}$`, "is");
    return op === "=" ? (cell) => typeof cell === "string" && pattern.test(cell) : (cell) => !(typeof cell === "string" && pattern.test(cell));
  }
  if (operand === "" && (op === "=" || op === "<>")) return op === "=" ? (cell) => cell === null || cell === "" : (cell) => !(cell === null || cell === "");
  return (cell) => {
    if (cell === null || isGridError(cell)) return op === "<>";
    if (typeof target === "number" && typeof cell !== "number") return op === "<>";
    const order = compareValues(cell, target);
    switch (op) {
      case "=": return order === 0;
      case "<>": return order !== 0;
      case "<": return order < 0;
      case ">": return order > 0;
      case "<=": return order <= 0;
      default: return order >= 0;
    }
  };
}

function roundTo(value: number, digits: number, mode: "round" | "up" | "down") {
  const factor = 10 ** Math.trunc(digits);
  const scaled = value * factor;
  // Nudge past binary noise so 2.675 rounds to 2.68 as people expect.
  const nudged = Math.abs(scaled) * (1 + 1e-15);
  const magnitude = mode === "round" ? Math.round(nudged) : mode === "up" ? Math.ceil(nudged - 1e-9) : Math.floor(nudged + 1e-9);
  return (Math.sign(scaled) * magnitude) / factor;
}

function textFormat(value: GridScalar, pattern: string): string {
  const n = typeof value === "number" ? value : toNumber(value);
  const lower = pattern.toLowerCase();
  if (/[ymd]/.test(lower) && !/[0#]/.test(lower)) {
    const date = gridSerialToDate(n);
    const pad = (x: number, size = 2) => String(x).padStart(size, "0");
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    return pattern.replace(/yyyy|yy|mmmm|mmm|mm|m|dddd|ddd|dd|d/gi, (token) => {
      switch (token.toLowerCase()) {
        case "yyyy": return String(date.getUTCFullYear());
        case "yy": return pad(date.getUTCFullYear() % 100);
        case "mmmm": return months[date.getUTCMonth()];
        case "mmm": return months[date.getUTCMonth()].slice(0, 3);
        case "mm": return pad(date.getUTCMonth() + 1);
        case "m": return String(date.getUTCMonth() + 1);
        case "dddd": return days[date.getUTCDay()];
        case "ddd": return days[date.getUTCDay()].slice(0, 3);
        case "dd": return pad(date.getUTCDate());
        default: return String(date.getUTCDate());
      }
    });
  }
  const percent = pattern.includes("%");
  const decimals = (/\.([0#]+)/.exec(pattern)?.[1].length) || 0;
  const grouped = /#,##|0,0/.test(pattern);
  const shown = percent ? n * 100 : n;
  const body = Math.abs(shown).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: grouped });
  const prefix = /^[^0#]*/.exec(pattern)?.[0].replace(/%/g, "") || "";
  return `${shown < 0 ? "-" : ""}${prefix}${body}${percent ? "%" : ""}`;
}

type Fn = (args: Value[], context: Context, raw: GridNode[]) => Value;
const s = (args: Value[], index: number, context: Context): GridScalar => index < args.length ? scalar(args[index], context) : null;
const n = (args: Value[], index: number, context: Context, fallback?: number) => index < args.length ? toNumber(s(args, index, context)) : fallback ?? fail("#VALUE!");
const t = (args: Value[], index: number, context: Context, fallback?: string) => index < args.length ? toText(s(args, index, context)) : fallback ?? fail("#VALUE!");
const arity = (args: unknown[], min: number, max = min) => { if (args.length < min || args.length > max) fail("#VALUE!"); };

function lookupExact(needle: GridScalar, at: (index: number) => GridScalar, length: number) {
  const matches = criterion(typeof needle === "string" ? needle.replace(/^([<>=])/, "=$1") : needle);
  for (let index = 0; index < length; index += 1) {
    const value = at(index);
    if (typeof needle === "string" ? typeof value === "string" && (needle.includes("*") || needle.includes("?") ? matches(value) : value.toLowerCase() === needle.toLowerCase()) : value !== null && compareValues(value, needle) === 0) return index;
  }
  return -1;
}
/** The last position whose value is at most the needle, in a list sorted ascending. */
function lookupApprox(needle: GridScalar, at: (index: number) => GridScalar, length: number) {
  let found = -1;
  for (let index = 0; index < length; index += 1) {
    const value = at(index);
    if (value === null || isGridError(value)) continue;
    if ((typeof value === "number") !== (typeof needle === "number")) continue;
    if (compareValues(value, needle) <= 0) found = index; else break;
  }
  return found;
}

const FUNCTIONS: Record<string, Fn> = {
  SUM: (args, c) => numbers(args, c).reduce((a, b) => a + b, 0),
  PRODUCT: (args, c) => { const list = numbers(args, c); return list.length ? list.reduce((a, b) => a * b, 1) : 0; },
  AVERAGE: (args, c) => { const list = numbers(args, c); return list.length ? list.reduce((a, b) => a + b, 0) / list.length : gridError("#DIV/0!"); },
  MIN: (args, c) => { const list = numbers(args, c); return list.length ? Math.min(...list) : 0; },
  MAX: (args, c) => { const list = numbers(args, c); return list.length ? Math.max(...list) : 0; },
  MEDIAN: (args, c) => {
    const list = numbers(args, c).sort((a, b) => a - b);
    if (!list.length) return gridError("#NUM!");
    const mid = Math.floor(list.length / 2);
    return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
  },
  COUNT: (args, c) => { let count = 0; for (const { value, fromRange } of each(args, c)) if (typeof value === "number" || (!fromRange && value !== null && !isGridError(value) && parseGridInput(String(value)).kind === "number")) count += 1; return count; },
  COUNTA: (args, c) => { let count = 0; for (const { value } of each(args, c)) if (value !== null && value !== "") count += 1; return count; },
  COUNTBLANK: (args, c) => {
    arity(args, 1);
    const area = grid(args[0], c);
    let filled = 0;
    if (isRange(args[0])) for (const cell of c.resolver.cells(area.range)) if (cell.value !== null && cell.value !== "") filled += 1;
    return area.rows * area.cols - filled;
  },
  COUNTIF: (args, c) => {
    arity(args, 2);
    const test = criterion(s(args, 1, c));
    const area = grid(args[0], c);
    let count = 0;
    for (let row = 0; row < area.rows; row += 1) for (let col = 0; col < area.cols; col += 1) if (test(area.at(row, col))) count += 1;
    return count;
  },
  SUMIF: (args, c) => {
    arity(args, 2, 3);
    const test = criterion(s(args, 1, c));
    const area = grid(args[0], c), sums = args.length > 2 ? grid(args[2], c) : area;
    let total = 0;
    for (let row = 0; row < area.rows; row += 1) for (let col = 0; col < area.cols; col += 1) {
      if (!test(area.at(row, col))) continue;
      const value = sums.at(row, col);
      if (isGridError(value)) throw new Fault(value.error);
      if (typeof value === "number") total += value;
    }
    return total;
  },
  AVERAGEIF: (args, c) => {
    arity(args, 2, 3);
    const test = criterion(s(args, 1, c));
    const area = grid(args[0], c), sums = args.length > 2 ? grid(args[2], c) : area;
    let total = 0, count = 0;
    for (let row = 0; row < area.rows; row += 1) for (let col = 0; col < area.cols; col += 1) {
      if (!test(area.at(row, col))) continue;
      const value = sums.at(row, col);
      if (typeof value === "number") { total += value; count += 1; }
    }
    return count ? total / count : gridError("#DIV/0!");
  },
  ROUND: (args, c) => { arity(args, 1, 2); return roundTo(n(args, 0, c), n(args, 1, c, 0), "round"); },
  ROUNDUP: (args, c) => { arity(args, 1, 2); return roundTo(n(args, 0, c), n(args, 1, c, 0), "up"); },
  ROUNDDOWN: (args, c) => { arity(args, 1, 2); return roundTo(n(args, 0, c), n(args, 1, c, 0), "down"); },
  INT: (args, c) => { arity(args, 1); return Math.floor(n(args, 0, c)); },
  ABS: (args, c) => { arity(args, 1); return Math.abs(n(args, 0, c)); },
  SIGN: (args, c) => { arity(args, 1); return Math.sign(n(args, 0, c)); },
  SQRT: (args, c) => { arity(args, 1); const value = n(args, 0, c); return value < 0 ? gridError("#NUM!") : Math.sqrt(value); },
  POWER: (args, c) => { arity(args, 2); return finite(Math.pow(n(args, 0, c), n(args, 1, c))); },
  EXP: (args, c) => { arity(args, 1); return finite(Math.exp(n(args, 0, c))); },
  LN: (args, c) => { arity(args, 1); const value = n(args, 0, c); return value <= 0 ? gridError("#NUM!") : Math.log(value); },
  LOG10: (args, c) => { arity(args, 1); const value = n(args, 0, c); return value <= 0 ? gridError("#NUM!") : Math.log10(value); },
  MOD: (args, c) => { arity(args, 2); const a = n(args, 0, c), b = n(args, 1, c); if (b === 0) return gridError("#DIV/0!"); return a - b * Math.floor(a / b); },
  CEILING: (args, c) => { arity(args, 1, 2); const value = n(args, 0, c), step = n(args, 1, c, 1); return step === 0 ? 0 : Math.ceil(value / step - 1e-12) * step; },
  FLOOR: (args, c) => { arity(args, 1, 2); const value = n(args, 0, c), step = n(args, 1, c, 1); return step === 0 ? gridError("#DIV/0!") : Math.floor(value / step + 1e-12) * step; },
  PI: (args) => { arity(args, 0); return Math.PI; },
  IF: () => fail("#VALUE!"), // handled lazily in call()
  IFERROR: () => fail("#VALUE!"),
  IFNA: () => fail("#VALUE!"),
  IFS: () => fail("#VALUE!"),
  AND: (args, c) => { let any = false; for (const { value } of each(args, c)) { if (value === null) continue; any = true; if (!toBool(value)) return false; } return any ? true : gridError("#VALUE!"); },
  OR: (args, c) => { let any = false; for (const { value } of each(args, c)) { if (value === null) continue; any = true; if (toBool(value)) return true; } return any ? false : gridError("#VALUE!"); },
  NOT: (args, c) => { arity(args, 1); return !toBool(s(args, 0, c)); },
  TRUE: (args) => { arity(args, 0); return true; },
  FALSE: (args) => { arity(args, 0); return false; },
  ISBLANK: (args, c) => { arity(args, 1); const value = s(args, 0, c); return value === null; },
  ISNUMBER: (args, c) => { arity(args, 1); return typeof s(args, 0, c) === "number"; },
  ISTEXT: (args, c) => { arity(args, 1); return typeof s(args, 0, c) === "string"; },
  ISERROR: (args, c) => { arity(args, 1); try { return isGridError(s(args, 0, c)); } catch (error) { if (error instanceof Fault) return true; throw error; } },
  LEN: (args, c) => { arity(args, 1); return t(args, 0, c).length; },
  UPPER: (args, c) => { arity(args, 1); return t(args, 0, c).toUpperCase(); },
  LOWER: (args, c) => { arity(args, 1); return t(args, 0, c).toLowerCase(); },
  PROPER: (args, c) => { arity(args, 1); return t(args, 0, c).toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()); },
  TRIM: (args, c) => { arity(args, 1); return t(args, 0, c).trim().replace(/ {2,}/g, " "); },
  LEFT: (args, c) => { arity(args, 1, 2); const count = n(args, 1, c, 1); return count < 0 ? gridError("#VALUE!") : t(args, 0, c).slice(0, count); },
  RIGHT: (args, c) => { arity(args, 1, 2); const count = n(args, 1, c, 1); const text = t(args, 0, c); return count < 0 ? gridError("#VALUE!") : count === 0 ? "" : text.slice(-count); },
  MID: (args, c) => { arity(args, 3); const start = n(args, 1, c), count = n(args, 2, c); return start < 1 || count < 0 ? gridError("#VALUE!") : t(args, 0, c).slice(start - 1, start - 1 + count); },
  CONCAT: (args, c) => { let out = ""; for (const { value } of each(args, c)) out += toText(value); return out; },
  CONCATENATE: (args, c) => args.map((_, index) => t(args, index, c)).join(""),
  TEXTJOIN: (args, c) => {
    if (args.length < 3) fail("#VALUE!");
    const separator = t(args, 0, c), skip = toBool(s(args, 1, c));
    const parts: string[] = [];
    for (const { value } of each(args.slice(2), c)) { const text = toText(value); if (skip && text === "") continue; parts.push(text); }
    return parts.join(separator);
  },
  SUBSTITUTE: (args, c) => {
    arity(args, 3, 4);
    const text = t(args, 0, c), from = t(args, 1, c), to = t(args, 2, c);
    if (!from) return text;
    if (args.length < 4) return text.split(from).join(to);
    const which = n(args, 3, c);
    let seen = 0;
    return text.replace(new RegExp(from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), (match) => (++seen === which ? to : match));
  },
  FIND: (args, c) => { arity(args, 2, 3); const found = t(args, 1, c).indexOf(t(args, 0, c), n(args, 2, c, 1) - 1); return found < 0 ? gridError("#VALUE!") : found + 1; },
  SEARCH: (args, c) => { arity(args, 2, 3); const found = t(args, 1, c).toLowerCase().indexOf(t(args, 0, c).toLowerCase(), n(args, 2, c, 1) - 1); return found < 0 ? gridError("#VALUE!") : found + 1; },
  REPT: (args, c) => { arity(args, 2); const count = n(args, 1, c); return count < 0 || count > 10_000 ? gridError("#VALUE!") : t(args, 0, c).repeat(Math.floor(count)); },
  VALUE: (args, c) => { arity(args, 1); return toNumber(s(args, 0, c)); },
  TEXT: (args, c) => { arity(args, 2); return textFormat(s(args, 0, c), t(args, 1, c)); },
  TODAY: (args, c) => { arity(args, 0); return Math.floor(c.resolver.now()); },
  NOW: (args, c) => { arity(args, 0); return c.resolver.now(); },
  DATE: (args, c) => {
    arity(args, 3);
    const year = Math.trunc(n(args, 0, c)), month = Math.trunc(n(args, 1, c)), day = Math.trunc(n(args, 2, c));
    return Math.round((Date.UTC(year < 1900 ? year + 1900 : year, month - 1, day) - EPOCH) / DAY_MS);
  },
  YEAR: (args, c) => { arity(args, 1); return gridSerialToDate(n(args, 0, c)).getUTCFullYear(); },
  MONTH: (args, c) => { arity(args, 1); return gridSerialToDate(n(args, 0, c)).getUTCMonth() + 1; },
  DAY: (args, c) => { arity(args, 1); return gridSerialToDate(n(args, 0, c)).getUTCDate(); },
  WEEKDAY: (args, c) => { arity(args, 1, 2); const day = gridSerialToDate(n(args, 0, c)).getUTCDay(); const type = n(args, 1, c, 1); return type === 2 ? (day + 6) % 7 + 1 : type === 3 ? (day + 6) % 7 : day + 1; },
  DAYS: (args, c) => { arity(args, 2); return Math.floor(n(args, 0, c)) - Math.floor(n(args, 1, c)); },
  ROWS: (args, c) => { arity(args, 1); return grid(args[0], c).rows; },
  COLUMNS: (args, c) => { arity(args, 1); return grid(args[0], c).cols; },
  INDEX: (args, c) => {
    arity(args, 2, 3);
    const area = grid(args[0], c);
    let row = n(args, 1, c), col = n(args, 2, c, area.cols === 1 ? 1 : 0);
    if (area.rows === 1 && args.length === 2) { col = row; row = 1; }
    if (row < 1 || col < 1 || row > area.rows || col > area.cols) return gridError("#REF!");
    return area.at(row - 1, col - 1);
  },
  MATCH: (args, c) => {
    arity(args, 2, 3);
    const needle = s(args, 0, c);
    const area = grid(args[1], c);
    const type = n(args, 2, c, 1);
    const vertical = area.cols === 1;
    const length = vertical ? area.rows : area.cols;
    const at = (index: number) => vertical ? area.at(index, 0) : area.at(0, index);
    const found = type === 0 ? lookupExact(needle, at, length) : lookupApprox(needle, at, length);
    return found < 0 ? gridError("#N/A") : found + 1;
  },
  VLOOKUP: (args, c) => {
    arity(args, 3, 4);
    const needle = s(args, 0, c);
    const area = grid(args[1], c);
    const col = n(args, 2, c);
    const approx = args.length > 3 ? toBool(s(args, 3, c)) : true;
    if (col < 1 || col > area.cols) return gridError("#REF!");
    const found = approx ? lookupApprox(needle, (index) => area.at(index, 0), area.rows) : lookupExact(needle, (index) => area.at(index, 0), area.rows);
    return found < 0 ? gridError("#N/A") : area.at(found, col - 1);
  },
  HLOOKUP: (args, c) => {
    arity(args, 3, 4);
    const needle = s(args, 0, c);
    const area = grid(args[1], c);
    const row = n(args, 2, c);
    const approx = args.length > 3 ? toBool(s(args, 3, c)) : true;
    if (row < 1 || row > area.rows) return gridError("#REF!");
    const found = approx ? lookupApprox(needle, (index) => area.at(0, index), area.cols) : lookupExact(needle, (index) => area.at(0, index), area.cols);
    return found < 0 ? gridError("#N/A") : area.at(row - 1, found);
  },
  XLOOKUP: (args, c) => {
    arity(args, 3, 4);
    const needle = s(args, 0, c);
    const look = grid(args[1], c), back = grid(args[2], c);
    const vertical = look.cols === 1;
    const length = vertical ? look.rows : look.cols;
    const found = lookupExact(needle, (index) => vertical ? look.at(index, 0) : look.at(0, index), length);
    if (found < 0) return args.length > 3 ? s(args, 3, c) : gridError("#N/A");
    return vertical ? back.at(found, 0) : back.at(0, found);
  },
};

function call(name: string, raw: GridNode[], context: Context): Value {
  const lazy = (index: number) => index < raw.length ? scalar(evaluate(raw[index], context), context) : null;
  const catching = (index: number): GridScalar => { try { return lazy(index); } catch (error) { if (error instanceof Fault) return gridError(error.code); throw error; } };
  switch (name) {
    case "IF": {
      arity(raw, 2, 3);
      const test = lazy(0);
      if (isGridError(test)) return test;
      if (toBool(test)) return evaluate(raw[1], context);
      return raw.length > 2 ? evaluate(raw[2], context) : false;
    }
    case "IFS": {
      if (raw.length < 2 || raw.length % 2) fail("#VALUE!");
      for (let index = 0; index < raw.length; index += 2) {
        const test = lazy(index);
        if (isGridError(test)) return test;
        if (toBool(test)) return evaluate(raw[index + 1], context);
      }
      return gridError("#N/A");
    }
    case "IFERROR": { arity(raw, 2); const value = catching(0); return isGridError(value) ? lazy(1) : value; }
    case "IFNA": { arity(raw, 2); const value = catching(0); return isGridError(value) && value.error === "#N/A" ? lazy(1) : value; }
    case "ISERROR": { arity(raw, 1); return isGridError(catching(0)); }
    case "ISNA": { arity(raw, 1); const value = catching(0); return isGridError(value) && value.error === "#N/A"; }
  }
  const fn = FUNCTIONS[name];
  if (!fn) return gridError("#NAME?");
  const args = raw.map((node) => evaluate(node, context));
  return fn(args, context, raw);
}

/** A formula's value. Never throws: problems come back as error values. */
export function evaluateGridFormula(formula: string, resolver: GridResolver): GridScalar {
  const node = cachedParse(formula);
  if (!node) return gridError("#NAME?");
  const context: Context = { resolver, depth: 0 };
  try {
    const value = evaluate(node, context);
    if (isRange(value)) {
      // A whole range in one cell shows its top-left value, like a spill would start.
      const range = resolveRange(value.range, resolver);
      return resolver.cell(range.sheet, range.r1, range.c1);
    }
    return typeof value === "number" && !Number.isFinite(value) ? gridError("#NUM!") : value;
  } catch (error) {
    if (error instanceof Fault) return gridError(error.code);
    if (error instanceof RangeError) return gridError("#CYCLE!");
    throw error;
  }
}

/** Functions people can type, for the formula bar's suggestions. */
export const GRID_FUNCTION_HELP: Array<{ name: string; args: string; about: string }> = [
  { name: "SUM", args: "number1, [number2], …", about: "Adds numbers" },
  { name: "AVERAGE", args: "number1, [number2], …", about: "The mean of numbers" },
  { name: "COUNT", args: "value1, [value2], …", about: "How many numbers" },
  { name: "COUNTA", args: "value1, [value2], …", about: "How many cells aren't empty" },
  { name: "COUNTBLANK", args: "range", about: "How many cells are empty" },
  { name: "COUNTIF", args: "range, criterion", about: "How many cells match" },
  { name: "SUMIF", args: "range, criterion, [sum_range]", about: "Adds the cells that match" },
  { name: "AVERAGEIF", args: "range, criterion, [average_range]", about: "The mean of the cells that match" },
  { name: "MIN", args: "number1, [number2], …", about: "The smallest number" },
  { name: "MAX", args: "number1, [number2], …", about: "The largest number" },
  { name: "MEDIAN", args: "number1, [number2], …", about: "The middle number" },
  { name: "PRODUCT", args: "number1, [number2], …", about: "Multiplies numbers" },
  { name: "ROUND", args: "number, [digits]", about: "Rounds to a number of digits" },
  { name: "ROUNDUP", args: "number, [digits]", about: "Rounds away from zero" },
  { name: "ROUNDDOWN", args: "number, [digits]", about: "Rounds toward zero" },
  { name: "INT", args: "number", about: "Rounds down to a whole number" },
  { name: "ABS", args: "number", about: "The number without its sign" },
  { name: "SQRT", args: "number", about: "Square root" },
  { name: "POWER", args: "number, power", about: "A number raised to a power" },
  { name: "MOD", args: "number, divisor", about: "The remainder after dividing" },
  { name: "CEILING", args: "number, [step]", about: "Rounds up to a multiple" },
  { name: "FLOOR", args: "number, [step]", about: "Rounds down to a multiple" },
  { name: "IF", args: "test, value_if_true, [value_if_false]", about: "One value or another" },
  { name: "IFS", args: "test1, value1, [test2, value2], …", about: "The value of the first test that's true" },
  { name: "IFERROR", args: "value, value_if_error", about: "A fallback when there's an error" },
  { name: "AND", args: "test1, [test2], …", about: "True when all are true" },
  { name: "OR", args: "test1, [test2], …", about: "True when any is true" },
  { name: "NOT", args: "test", about: "The opposite" },
  { name: "ISBLANK", args: "value", about: "True when the cell is empty" },
  { name: "ISNUMBER", args: "value", about: "True for numbers" },
  { name: "ISTEXT", args: "value", about: "True for text" },
  { name: "ISERROR", args: "value", about: "True for errors" },
  { name: "CONCAT", args: "text1, [text2], …", about: "Joins text" },
  { name: "TEXTJOIN", args: "separator, skip_empty, text1, …", about: "Joins text with a separator" },
  { name: "LEN", args: "text", about: "How many characters" },
  { name: "LEFT", args: "text, [count]", about: "The first characters" },
  { name: "RIGHT", args: "text, [count]", about: "The last characters" },
  { name: "MID", args: "text, start, count", about: "Characters from the middle" },
  { name: "UPPER", args: "text", about: "Capital letters" },
  { name: "LOWER", args: "text", about: "Small letters" },
  { name: "PROPER", args: "text", about: "Capitalizes each word" },
  { name: "TRIM", args: "text", about: "Removes extra spaces" },
  { name: "SUBSTITUTE", args: "text, old, new, [which]", about: "Replaces text" },
  { name: "FIND", args: "find, within, [start]", about: "Where text is, matching case" },
  { name: "SEARCH", args: "find, within, [start]", about: "Where text is, ignoring case" },
  { name: "REPT", args: "text, times", about: "Repeats text" },
  { name: "TEXT", args: "value, format", about: "A number written as text, like \"0.00\" or \"yyyy-mm-dd\"" },
  { name: "VALUE", args: "text", about: "Text read as a number" },
  { name: "TODAY", args: "", about: "Today's date" },
  { name: "NOW", args: "", about: "The date and time now" },
  { name: "DATE", args: "year, month, day", about: "A date" },
  { name: "YEAR", args: "date", about: "The year of a date" },
  { name: "MONTH", args: "date", about: "The month of a date" },
  { name: "DAY", args: "date", about: "The day of a date" },
  { name: "WEEKDAY", args: "date, [type]", about: "The day of the week" },
  { name: "DAYS", args: "end, start", about: "Days between two dates" },
  { name: "VLOOKUP", args: "value, range, column, [approximate]", about: "Finds a row and returns a column" },
  { name: "HLOOKUP", args: "value, range, row, [approximate]", about: "Finds a column and returns a row" },
  { name: "XLOOKUP", args: "value, look_in, return_from, [if_not_found]", about: "Finds a value and returns the one beside it" },
  { name: "INDEX", args: "range, row, [column]", about: "The value at a position" },
  { name: "MATCH", args: "value, range, [type]", about: "The position of a value" },
  { name: "ROWS", args: "range", about: "How many rows" },
  { name: "COLUMNS", args: "range", about: "How many columns" },
  { name: "PI", args: "", about: "π" },
];
