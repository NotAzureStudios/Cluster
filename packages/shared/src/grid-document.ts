/**
 * Grids: the Create suite's spreadsheets.
 *
 * A grid is a Library item of type "grid" whose body is a GridDocument in
 * JSON. People change it with GridOps. The server puts every op in order,
 * applies it and sends it to everyone with the grid open; an op made against
 * an older version is first moved over the ones that came before it, so
 * inserted rows, deleted sheets and renames land where they should. Clients
 * and the server use these same functions, so they end up with the same grid.
 */
import {
  dropGridSheetFromFormula, evaluateGridFormula, formatGeneralNumber, gridAddress, gridError, gridSerialNow, gridSerialToDate,
  isGridError, parseGridInput, renameGridSheetInFormula, shiftGridFormula, GRID_MAX_COLS, GRID_MAX_ROWS,
  type GridRange, type GridResolver, type GridScalar, type GridShift,
} from "./grid-formula.js";

export const GRID_TYPE = "grid";
export const GRID_DEFAULT_ROWS = 200;
export const GRID_DEFAULT_COLS = 26;
export const GRID_MAX_SHEETS = 50;
export const GRID_MAX_CELLS = 250_000;
export const GRID_MAX_CELL_TEXT = 32_767;
export const GRID_MAX_OPS_PER_EDIT = 200;
export const GRID_MIN_SIZE = 16;
export const GRID_MAX_SIZE = 1200;
export const GRID_DEFAULT_COL_WIDTH = 104;
export const GRID_DEFAULT_ROW_HEIGHT = 26;

export type GridNumberFormat = "general" | "number" | "currency" | "percent" | "date" | "text";
export type GridCellStyle = {
  b?: boolean; i?: boolean; u?: boolean; s?: boolean;
  h?: "left" | "center" | "right";
  v?: "top" | "middle" | "bottom";
  color?: string; fill?: string; wrap?: boolean;
  fmt?: GridNumberFormat; dp?: number; size?: number;
  /** Borders on the cell's edges: any of "t", "r", "b", "l". */
  bd?: string;
};
export type GridCell = { v?: string; s?: GridCellStyle };
export type GridSheet = {
  id: string; name: string; rows: number; cols: number;
  cells: Record<string, GridCell>;
  colWidths?: Record<string, number>; rowHeights?: Record<string, number>;
  freeze?: { rows: number; cols: number };
  color?: string;
};
export type GridDocument = { version: 1; sheets: GridSheet[] };

export type GridStylePatch = { [K in keyof GridCellStyle]?: GridCellStyle[K] | null };
export type GridCellPatch = { v?: string | null; s?: GridStylePatch | null };
export type GridAxis = "row" | "col";
export type GridOp =
  | { op: "cells"; sheet: string; cells: Record<string, GridCellPatch> }
  | { op: "insert"; sheet: string; axis: GridAxis; at: number; count: number; name?: string }
  | { op: "delete"; sheet: string; axis: GridAxis; at: number; count: number; name?: string }
  | { op: "size"; sheet: string; axis: GridAxis; sizes: Record<string, number | null> }
  | { op: "freeze"; sheet: string; rows: number; cols: number }
  | { op: "addSheet"; id: string; name: string; at?: number; copyOf?: string }
  | { op: "renameSheet"; sheet: string; name: string; from?: string }
  | { op: "deleteSheet"; sheet: string; name?: string }
  | { op: "moveSheet"; sheet: string; to: number }
  | { op: "sheetColor"; sheet: string; color: string | null };

export const gridCellKey = (row: number, col: number) => `${row}:${col}`;
export function parseGridCellKey(key: string): [number, number] | null {
  const match = /^(\d{1,6}):(\d{1,4})$/.exec(key);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

const COLOR = /^#[0-9a-f]{6}$/i;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const FORMATS = new Set<GridNumberFormat>(["general", "number", "currency", "percent", "date", "text"]);
const clampInt = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Math.trunc(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};

export function newGridSheetId() {
  return `s${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}

export function emptyGridSheet(name = "Sheet 1", id = newGridSheetId()): GridSheet {
  return { id, name, rows: GRID_DEFAULT_ROWS, cols: GRID_DEFAULT_COLS, cells: {} };
}
export function emptyGridDocument(): GridDocument {
  return { version: 1, sheets: [emptyGridSheet("Sheet 1", "s1")] };
}

/** A sheet name that's tidy and not taken. */
export function uniqueGridSheetName(doc: GridDocument, wanted: string, except?: string) {
  const base = cleanSheetName(wanted) || "Sheet";
  const taken = new Set(doc.sheets.filter((sheet) => sheet.id !== except).map((sheet) => sheet.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 1000; n += 1) {
    const next = `${base.slice(0, 90)} ${n}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return `${base.slice(0, 80)} ${Date.now().toString(36)}`;
}
function cleanSheetName(value: unknown) {
  return String(value ?? "").normalize("NFC").replace(/[\u0000-\u001f\\/?*[\]:!]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
}

function cleanStyle(raw: any): GridCellStyle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const style: GridCellStyle = {};
  for (const key of ["b", "i", "u", "s", "wrap"] as const) if (raw[key] === true) style[key] = true;
  if (["left", "center", "right"].includes(raw.h)) style.h = raw.h;
  if (["top", "middle", "bottom"].includes(raw.v)) style.v = raw.v;
  if (typeof raw.color === "string" && COLOR.test(raw.color)) style.color = raw.color.toLowerCase();
  if (typeof raw.fill === "string" && COLOR.test(raw.fill)) style.fill = raw.fill.toLowerCase();
  if (FORMATS.has(raw.fmt) && raw.fmt !== "general") style.fmt = raw.fmt;
  if (raw.dp !== undefined && raw.dp !== null) style.dp = clampInt(raw.dp, 0, 10, 2);
  if (raw.size !== undefined && raw.size !== null) style.size = clampInt(raw.size, 8, 48, 13);
  if (typeof raw.bd === "string") { const edges = ["t", "r", "b", "l"].filter((edge) => raw.bd.includes(edge)).join(""); if (edges) style.bd = edges; }
  return Object.keys(style).length ? style : undefined;
}
function cleanCell(raw: any): GridCell | null {
  if (!raw || typeof raw !== "object") return null;
  const cell: GridCell = {};
  if (typeof raw.v === "string" && raw.v !== "") cell.v = raw.v.slice(0, GRID_MAX_CELL_TEXT);
  const style = cleanStyle(raw.s);
  if (style) cell.s = style;
  return cell.v !== undefined || cell.s ? cell : null;
}
function cleanSizes(raw: any, limit: number) {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return undefined;
  for (const [key, value] of Object.entries(raw)) {
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= limit) continue;
    out[String(index)] = clampInt(value, GRID_MIN_SIZE, GRID_MAX_SIZE, GRID_DEFAULT_COL_WIDTH);
  }
  return Object.keys(out).length ? out : undefined;
}

/** A grid document from stored JSON, keeping what's well formed. Never throws. */
export function parseGridDocument(body: unknown): GridDocument {
  let raw: any = null;
  try { raw = typeof body === "string" ? (body.trim() ? JSON.parse(body) : null) : body; } catch { raw = null; }
  const doc: GridDocument = { version: 1, sheets: [] };
  let cellCount = 0;
  for (const entry of Array.isArray(raw?.sheets) ? raw.sheets : []) {
    if (doc.sheets.length >= GRID_MAX_SHEETS || !entry || typeof entry !== "object") continue;
    const id = typeof entry.id === "string" && ID.test(entry.id) && !doc.sheets.some((sheet) => sheet.id === entry.id) ? entry.id : newGridSheetId();
    const sheet: GridSheet = {
      id, name: uniqueGridSheetName(doc, entry.name || `Sheet ${doc.sheets.length + 1}`),
      rows: clampInt(entry.rows, 1, GRID_MAX_ROWS, GRID_DEFAULT_ROWS), cols: clampInt(entry.cols, 1, GRID_MAX_COLS, GRID_DEFAULT_COLS), cells: {},
    };
    for (const [key, value] of Object.entries(entry.cells && typeof entry.cells === "object" ? entry.cells : {})) {
      const at = parseGridCellKey(key);
      if (!at || at[0] >= sheet.rows || at[1] >= sheet.cols || cellCount >= GRID_MAX_CELLS) continue;
      const cell = cleanCell(value);
      if (cell) { sheet.cells[gridCellKey(at[0], at[1])] = cell; cellCount += 1; }
    }
    const colWidths = cleanSizes(entry.colWidths, sheet.cols), rowHeights = cleanSizes(entry.rowHeights, sheet.rows);
    if (colWidths) sheet.colWidths = colWidths;
    if (rowHeights) sheet.rowHeights = rowHeights;
    if (entry.freeze && typeof entry.freeze === "object") {
      const freeze = { rows: clampInt(entry.freeze.rows, 0, Math.min(50, sheet.rows - 1), 0), cols: clampInt(entry.freeze.cols, 0, Math.min(20, sheet.cols - 1), 0) };
      if (freeze.rows || freeze.cols) sheet.freeze = freeze;
    }
    if (typeof entry.color === "string" && COLOR.test(entry.color)) sheet.color = entry.color.toLowerCase();
    doc.sheets.push(sheet);
  }
  if (!doc.sheets.length) doc.sheets.push(emptyGridSheet("Sheet 1", "s1"));
  return doc;
}

export function serializeGridDocument(doc: GridDocument) {
  return JSON.stringify(doc);
}

export function gridCellCount(doc: GridDocument) {
  return doc.sheets.reduce((total, sheet) => total + Object.keys(sheet.cells).length, 0);
}

// ----- Checking ops that arrive over the network -----

/** An op from outside, cleaned, or null when it's malformed. */
export function cleanGridOp(raw: any): GridOp | null {
  if (!raw || typeof raw !== "object" || typeof raw.op !== "string") return null;
  const sheet = typeof raw.sheet === "string" && ID.test(raw.sheet) ? raw.sheet : null;
  const axis = raw.axis === "row" || raw.axis === "col" ? raw.axis as GridAxis : null;
  switch (raw.op) {
    case "cells": {
      if (!sheet || !raw.cells || typeof raw.cells !== "object") return null;
      const cells: Record<string, GridCellPatch> = {};
      let count = 0;
      for (const [key, value] of Object.entries(raw.cells as Record<string, any>)) {
        if (!parseGridCellKey(key) || !value || typeof value !== "object") continue;
        if (++count > 20_000) return null;
        const patch: GridCellPatch = {};
        if (value.v === null || typeof value.v === "string") patch.v = value.v === null ? null : value.v.slice(0, GRID_MAX_CELL_TEXT);
        if (value.s === null) patch.s = null;
        else if (value.s && typeof value.s === "object") {
          const style: GridStylePatch = {};
          for (const [name, setting] of Object.entries(value.s as Record<string, unknown>)) {
            if (!["b", "i", "u", "s", "wrap", "h", "v", "color", "fill", "fmt", "dp", "size", "bd"].includes(name)) continue;
            if (setting === null) { (style as any)[name] = null; continue; }
            const one = cleanStyle({ [name]: setting }) as any;
            if (one && name in one) (style as any)[name] = one[name];
            else if (name === "fmt" && setting === "general") style.fmt = null;
            else if (["b", "i", "u", "s", "wrap"].includes(name) && setting === false) (style as any)[name] = null;
            else if (name === "bd" && setting === "") style.bd = null;
          }
          patch.s = style;
        }
        cells[key] = patch;
      }
      return { op: "cells", sheet, cells };
    }
    case "insert": case "delete":
      if (!sheet || !axis) return null;
      return { op: raw.op, sheet, axis, at: clampInt(raw.at, 0, GRID_MAX_ROWS, 0), count: clampInt(raw.count, 1, axis === "row" ? 10_000 : 500, 1) };
    case "size": {
      if (!sheet || !axis || !raw.sizes || typeof raw.sizes !== "object") return null;
      const sizes: Record<string, number | null> = {};
      for (const [key, value] of Object.entries(raw.sizes as Record<string, unknown>)) {
        const index = Number(key);
        if (!Number.isInteger(index) || index < 0 || index >= (axis === "row" ? GRID_MAX_ROWS : GRID_MAX_COLS)) continue;
        sizes[String(index)] = value === null ? null : clampInt(value, GRID_MIN_SIZE, GRID_MAX_SIZE, GRID_DEFAULT_COL_WIDTH);
      }
      return { op: "size", sheet, axis, sizes };
    }
    case "freeze":
      return sheet ? { op: "freeze", sheet, rows: clampInt(raw.rows, 0, 50, 0), cols: clampInt(raw.cols, 0, 20, 0) } : null;
    case "addSheet": {
      const id = typeof raw.id === "string" && ID.test(raw.id) ? raw.id : null;
      const copyOf = typeof raw.copyOf === "string" && ID.test(raw.copyOf) ? raw.copyOf : undefined;
      return id ? { op: "addSheet", id, name: cleanSheetName(raw.name) || "Sheet", ...(raw.at !== undefined ? { at: clampInt(raw.at, 0, GRID_MAX_SHEETS, 0) } : {}), ...(copyOf ? { copyOf } : {}) } : null;
    }
    case "renameSheet": { const name = cleanSheetName(raw.name); return sheet && name ? { op: "renameSheet", sheet, name } : null; }
    case "deleteSheet": return sheet ? { op: "deleteSheet", sheet } : null;
    case "moveSheet": return sheet ? { op: "moveSheet", sheet, to: clampInt(raw.to, 0, GRID_MAX_SHEETS, 0) } : null;
    case "sheetColor": return sheet ? { op: "sheetColor", sheet, color: typeof raw.color === "string" && COLOR.test(raw.color) ? raw.color.toLowerCase() : null } : null;
    default: return null;
  }
}

// ----- Applying ops -----

function rewriteFormulas(doc: GridDocument, rewrite: (formula: string, own: string) => string): GridDocument {
  return {
    ...doc,
    sheets: doc.sheets.map((sheet) => {
      let cells: Record<string, GridCell> | null = null;
      for (const [key, cell] of Object.entries(sheet.cells)) {
        if (!cell.v || cell.v[0] !== "=" || cell.v.length < 2) continue;
        const next = `=${rewrite(cell.v.slice(1), sheet.name)}`;
        if (next === cell.v) continue;
        cells ??= { ...sheet.cells };
        cells[key] = { ...cell, v: next };
      }
      return cells ? { ...sheet, cells } : sheet;
    }),
  };
}

function shiftSizes(sizes: Record<string, number> | undefined, at: number, count: number) {
  if (!sizes) return undefined;
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(sizes)) {
    const index = Number(key);
    if (count > 0) out[String(index >= at ? index + count : index)] = value;
    else if (index < at) out[key] = value;
    else if (index >= at - count) out[String(index + count)] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

function mergeCell(cell: GridCell | undefined, patch: GridCellPatch): GridCell | null {
  const next: GridCell = { ...(cell || {}) };
  if (patch.v !== undefined) { if (patch.v === null || patch.v === "") delete next.v; else next.v = patch.v.slice(0, GRID_MAX_CELL_TEXT); }
  if (patch.s === null) delete next.s;
  else if (patch.s) {
    const style: Record<string, unknown> = { ...(next.s || {}) };
    for (const [key, value] of Object.entries(patch.s)) { if (value === null || value === undefined || value === false) delete style[key]; else style[key] = value; }
    const cleaned = cleanStyle(style);
    if (cleaned) next.s = cleaned; else delete next.s;
  }
  return next.v !== undefined || next.s ? next : null;
}

const sheetIndex = (doc: GridDocument, id: string) => doc.sheets.findIndex((sheet) => sheet.id === id);

/**
 * Apply one op. Returns the new document and the op as applied, which carries
 * what others need to move their own ops over it (the old sheet name of a
 * rename, the name of a deleted sheet). Returns null for an op that can't
 * apply, such as one on a sheet that's gone.
 */
export function applyGridOp(doc: GridDocument, op: GridOp): { doc: GridDocument; applied: GridOp } | null {
  const index = "sheet" in op ? sheetIndex(doc, op.sheet) : -1;
  const sheet = index >= 0 ? doc.sheets[index] : null;
  const replace = (next: GridSheet, base = doc) => ({ ...base, sheets: base.sheets.map((entry) => entry.id === next.id ? next : entry) });
  switch (op.op) {
    case "cells": {
      if (!sheet) return null;
      const cells = { ...sheet.cells };
      let added = 0;
      const total = gridCellCount(doc);
      for (const [key, patch] of Object.entries(op.cells)) {
        const at = parseGridCellKey(key);
        if (!at || at[0] >= sheet.rows || at[1] >= sheet.cols) continue;
        const existing = cells[key];
        const next = mergeCell(existing, patch);
        if (!existing && next && total + added >= GRID_MAX_CELLS) continue;
        if (next) { if (!existing) added += 1; cells[key] = next; } else delete cells[key];
      }
      return { doc: replace({ ...sheet, cells }), applied: op };
    }
    case "insert": case "delete": {
      if (!sheet) return null;
      const limit = op.axis === "row" ? GRID_MAX_ROWS : GRID_MAX_COLS;
      const length = op.axis === "row" ? sheet.rows : sheet.cols;
      const at = Math.min(op.at, length);
      let count = op.op === "insert" ? Math.min(op.count, limit - length) : -Math.min(op.count, length - at, length - 1);
      if (!count) return null;
      const cells: Record<string, GridCell> = {};
      for (const [key, cell] of Object.entries(sheet.cells)) {
        const [row, col] = parseGridCellKey(key)!;
        const position = op.axis === "row" ? row : col;
        let moved = position;
        if (count > 0 && position >= at) moved = position + count;
        if (count < 0) { if (position >= at && position < at - count) continue; if (position >= at - count) moved = position + count; }
        cells[op.axis === "row" ? gridCellKey(moved, col) : gridCellKey(row, moved)] = cell;
      }
      const next: GridSheet = { ...sheet, cells };
      if (op.axis === "row") { next.rows = sheet.rows + count; next.rowHeights = shiftSizes(sheet.rowHeights, at, count); if (!next.rowHeights) delete next.rowHeights; }
      else { next.cols = sheet.cols + count; next.colWidths = shiftSizes(sheet.colWidths, at, count); if (!next.colWidths) delete next.colWidths; }
      if (sheet.freeze) {
        const frozen = op.axis === "row" ? sheet.freeze.rows : sheet.freeze.cols;
        const moved = at < frozen ? Math.max(Math.min(at, frozen), frozen + count) : frozen;
        next.freeze = op.axis === "row" ? { ...sheet.freeze, rows: moved } : { ...sheet.freeze, cols: moved };
        if (!next.freeze.rows && !next.freeze.cols) delete next.freeze;
      }
      const shift: GridShift = { sheet: sheet.name, axis: op.axis, at, count };
      const shifted = rewriteFormulas(replace(next), (formula, own) => shiftGridFormula(formula, own, shift));
      return { doc: shifted, applied: { ...op, at, count: Math.abs(count), name: sheet.name } };
    }
    case "size": {
      if (!sheet) return null;
      const field = op.axis === "row" ? "rowHeights" : "colWidths";
      const sizes: Record<string, number> = { ...(sheet[field] || {}) };
      const limit = op.axis === "row" ? sheet.rows : sheet.cols;
      for (const [key, value] of Object.entries(op.sizes)) {
        if (Number(key) >= limit) continue;
        if (value === null) delete sizes[key]; else sizes[key] = clampInt(value, GRID_MIN_SIZE, GRID_MAX_SIZE, GRID_DEFAULT_COL_WIDTH);
      }
      const next: GridSheet = { ...sheet, [field]: sizes };
      if (!Object.keys(sizes).length) delete next[field];
      return { doc: replace(next), applied: op };
    }
    case "freeze": {
      if (!sheet) return null;
      const freeze = { rows: Math.min(op.rows, sheet.rows - 1, 50), cols: Math.min(op.cols, sheet.cols - 1, 20) };
      const next: GridSheet = { ...sheet, freeze };
      if (!freeze.rows && !freeze.cols) delete next.freeze;
      return { doc: replace(next), applied: op };
    }
    case "addSheet": {
      if (doc.sheets.length >= GRID_MAX_SHEETS || doc.sheets.some((entry) => entry.id === op.id)) return null;
      const source = op.copyOf ? doc.sheets.find((entry) => entry.id === op.copyOf) : null;
      const name = uniqueGridSheetName(doc, op.name);
      const added: GridSheet = source
        ? { ...structuredCloneSheet(source), id: op.id, name }
        : { ...emptyGridSheet(name, op.id) };
      if (source && gridCellCount(doc) + Object.keys(source.cells).length > GRID_MAX_CELLS) return null;
      const at = op.at === undefined ? doc.sheets.length : Math.min(op.at, doc.sheets.length);
      const sheets = [...doc.sheets];
      sheets.splice(at, 0, added);
      return { doc: { ...doc, sheets }, applied: { ...op, name, at } };
    }
    case "renameSheet": {
      if (!sheet) return null;
      const name = uniqueGridSheetName(doc, op.name, sheet.id);
      if (name === sheet.name) return { doc, applied: { ...op, name, from: sheet.name } };
      const renamed = replace({ ...sheet, name });
      return { doc: rewriteFormulas(renamed, (formula, own) => renameGridSheetInFormula(formula, own, sheet.name, name)), applied: { ...op, name, from: sheet.name } };
    }
    case "deleteSheet": {
      if (!sheet || doc.sheets.length <= 1) return null;
      const rest = { ...doc, sheets: doc.sheets.filter((entry) => entry.id !== sheet.id) };
      return { doc: rewriteFormulas(rest, (formula, own) => dropGridSheetFromFormula(formula, own, sheet.name)), applied: { ...op, name: sheet.name } };
    }
    case "moveSheet": {
      if (!sheet) return null;
      const sheets = doc.sheets.filter((entry) => entry.id !== sheet.id);
      const to = Math.min(op.to, sheets.length);
      sheets.splice(to, 0, sheet);
      return { doc: { ...doc, sheets }, applied: { ...op, to } };
    }
    case "sheetColor": {
      if (!sheet) return null;
      const next: GridSheet = { ...sheet };
      if (op.color) next.color = op.color; else delete next.color;
      return { doc: replace(next), applied: op };
    }
  }
}

function structuredCloneSheet(sheet: GridSheet): GridSheet {
  return JSON.parse(JSON.stringify(sheet)) as GridSheet;
}

/** Apply ops in order, skipping any that can't apply. */
export function applyGridOps(doc: GridDocument, ops: GridOp[]) {
  const applied: GridOp[] = [];
  let next = doc;
  for (const op of ops) {
    const result = applyGridOp(next, op);
    if (!result) continue;
    next = result.doc;
    applied.push(result.applied);
  }
  return { doc: next, applied };
}

// ----- Moving an op over one that came first -----

function moveIndex(index: number, prior: { at: number; count: number; op: "insert" | "delete" }) {
  if (prior.op === "insert") return index >= prior.at ? index + prior.count : index;
  if (index < prior.at) return index;
  if (index >= prior.at + prior.count) return index - prior.count;
  return null;
}

/**
 * `op` was made without knowing about `prior`, which has been applied already.
 * Returns `op` rewritten to mean the same thing after `prior`, or null when
 * there's nothing left of it (its sheet or rows were deleted).
 */
export function transformGridOp(op: GridOp, prior: GridOp): GridOp | null {
  if (prior.op === "deleteSheet") {
    if ("sheet" in op && op.sheet === prior.sheet) return null;
    if (op.op === "addSheet" && op.copyOf === prior.sheet) return { ...op, copyOf: undefined };
    if (op.op === "cells" && prior.name) return { ...op, cells: mapPatchFormulas(op.cells, (formula) => dropGridSheetFromFormula(formula, "", prior.name!)) };
    return op;
  }
  if (prior.op === "renameSheet" && prior.from && prior.from !== prior.name) {
    if (op.op === "cells") return { ...op, cells: mapPatchFormulas(op.cells, (formula) => renameGridSheetInFormula(formula, "", prior.from!, prior.name)) };
    return op;
  }
  if (prior.op === "moveSheet" && op.op === "moveSheet") return op;
  if ((prior.op === "insert" || prior.op === "delete") && "sheet" in op) {
    const sameSheet = op.sheet === prior.sheet;
    if (op.op === "cells") {
      const cells: Record<string, GridCellPatch> = {};
      const target = prior.name ?? "\u0000target";
      const shift: GridShift = { sheet: target, axis: prior.axis, at: prior.at, count: prior.op === "insert" ? prior.count : -prior.count };
      for (const [key, patch] of Object.entries(op.cells)) {
        let target = key;
        if (sameSheet) {
          const [row, col] = parseGridCellKey(key)!;
          const moved = moveIndex(prior.axis === "row" ? row : col, prior);
          if (moved === null) continue;
          target = prior.axis === "row" ? gridCellKey(moved, col) : gridCellKey(row, moved);
        }
        cells[target] = patch;
      }
      // Formulas typed against the old layout point where their author meant.
      const own = sameSheet ? target : "\u0000other";
      return { ...op, cells: mapPatchFormulas(cells, (formula) => shiftGridFormula(formula, own, shift)) };
    }
    if (!sameSheet) return op;
    if ((op.op === "insert" || op.op === "delete") && op.axis === prior.axis) {
      if (op.op === "insert") {
        const at = prior.op === "insert" ? (op.at >= prior.at ? op.at + prior.count : op.at) : (op.at >= prior.at + prior.count ? op.at - prior.count : op.at > prior.at ? prior.at : op.at);
        return { ...op, at };
      }
      const start = op.at, end = op.at + op.count - 1;
      if (prior.op === "insert") {
        if (prior.at <= start) return { ...op, at: start + prior.count };
        if (prior.at <= end) return { ...op, count: op.count + prior.count };
        return op;
      }
      const priorEnd = prior.at + prior.count - 1;
      const nextStart = start < prior.at ? start : start > priorEnd ? start - prior.count : prior.at;
      const nextEnd = end < prior.at ? end : end > priorEnd ? end - prior.count : prior.at - 1;
      return nextEnd < nextStart ? null : { ...op, at: nextStart, count: nextEnd - nextStart + 1 };
    }
    if (op.op === "size" && op.axis === prior.axis) {
      const sizes: Record<string, number | null> = {};
      for (const [key, value] of Object.entries(op.sizes)) { const moved = moveIndex(Number(key), prior); if (moved !== null) sizes[String(moved)] = value; }
      return { ...op, sizes };
    }
    return op;
  }
  return op;
}

function mapPatchFormulas(cells: Record<string, GridCellPatch>, rewrite: (formula: string) => string) {
  let out: Record<string, GridCellPatch> | null = null;
  for (const [key, patch] of Object.entries(cells)) {
    if (typeof patch.v !== "string" || patch.v[0] !== "=" || patch.v.length < 2) continue;
    const next = `=${rewrite(patch.v.slice(1))}`;
    if (next === patch.v) continue;
    out ??= { ...cells };
    out[key] = { ...patch, v: next };
  }
  return out || cells;
}

/** Move each of `ops` over every op in `prior`, in order. */
export function transformGridOps(ops: GridOp[], prior: GridOp[]): GridOp[] {
  let current = ops;
  for (const done of prior) current = current.map((op) => transformGridOp(op, done)).filter((op): op is GridOp => op !== null);
  return current;
}

// ----- Calculating -----

class TooDeep extends Error {}
const DEPTH_LIMIT = 700;

/**
 * Values for every cell of a document, worked out on demand and remembered
 * until the document changes. Make a new one for each version of the grid.
 */
export class GridCalculator {
  private readonly cache = new Map<string, GridScalar>();
  private readonly active = new Set<string>();
  private readonly byId = new Map<string, GridSheet>();
  private readonly byName = new Map<string, GridSheet>();
  private readonly sorted = new Map<string, Array<[number, number]>>();
  private readonly warmed = new Set<string>();
  private depth = 0;
  private readonly today: number;

  readonly doc: GridDocument;

  constructor(doc: GridDocument, now = new Date()) {
    this.doc = doc;
    for (const sheet of doc.sheets) { this.byId.set(sheet.id, sheet); this.byName.set(sheet.name.toLowerCase(), sheet); }
    this.today = gridSerialNow(now);
  }

  sheet(id: string) { return this.byId.get(id) || null; }

  /** The value of one cell. */
  value(sheetId: string, row: number, col: number): GridScalar {
    const sheet = this.byId.get(sheetId);
    if (!sheet) return gridError("#REF!");
    if (this.depth === 0) {
      try { return this.compute(sheet, row, col); }
      catch (error) {
        if (!(error instanceof TooDeep)) throw error;
        this.active.clear();
        this.depth = 0;
        this.warm(sheet);
        try { return this.compute(sheet, row, col); }
        catch (again) { if (again instanceof TooDeep) { this.active.clear(); this.depth = 0; return gridError("#CYCLE!"); } throw again; }
      }
    }
    return this.compute(sheet, row, col);
  }

  /** Long chains (A2 = A1 + 1, all the way down) are worked out in order, so no chain runs too deep. */
  private warm(sheet: GridSheet) {
    if (this.warmed.has(sheet.id)) return;
    this.warmed.add(sheet.id);
    const formulas = this.positions(sheet).filter(([row, col]) => sheet.cells[gridCellKey(row, col)]?.v?.startsWith("="));
    for (const order of [formulas, [...formulas].reverse()]) {
      for (const [row, col] of order) {
        try { this.compute(sheet, row, col); } catch (error) { if (!(error instanceof TooDeep)) throw error; this.active.clear(); this.depth = 0; }
      }
    }
  }

  private compute(sheet: GridSheet, row: number, col: number): GridScalar {
    const key = `${sheet.id}|${row}:${col}`;
    const known = this.cache.get(key);
    if (known !== undefined) return known;
    const cell = sheet.cells[gridCellKey(row, col)];
    const raw = cell?.v;
    if (!raw) return null;
    if (cell?.s?.fmt === "text") return raw.startsWith("'") ? raw.slice(1) : raw;
    const parsed = parseGridInput(raw);
    let value: GridScalar;
    if (parsed.kind === "blank") value = null;
    else if (parsed.kind === "number" || parsed.kind === "boolean") value = parsed.value;
    else if (parsed.kind === "text") value = parsed.value;
    else {
      if (this.active.has(key)) return gridError("#CYCLE!");
      if (this.depth > DEPTH_LIMIT) throw new TooDeep();
      this.active.add(key);
      this.depth += 1;
      try { value = evaluateGridFormula(parsed.formula, this.resolver(sheet)); }
      finally { this.depth -= 1; this.active.delete(key); }
    }
    this.cache.set(key, value);
    return value;
  }

  private resolver(own: GridSheet): GridResolver {
    const find = (name: string | null) => name === null ? own : this.byName.get(name.toLowerCase()) || null;
    return {
      cell: (name, row, col) => {
        const sheet = find(name);
        if (!sheet) return gridError("#REF!");
        if (row < 0 || col < 0 || row >= sheet.rows || col >= sheet.cols) return null;
        return this.compute(sheet, row, col);
      },
      cells: (range) => this.cellsIn(find(range.sheet), range),
      bounds: (name) => { const sheet = find(name); return sheet ? { rows: sheet.rows, cols: sheet.cols } : null; },
      now: () => this.today,
    };
  }

  private positions(sheet: GridSheet) {
    let list = this.sorted.get(sheet.id);
    if (!list) {
      list = Object.keys(sheet.cells).map((key) => parseGridCellKey(key)!).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      this.sorted.set(sheet.id, list);
    }
    return list;
  }

  private *cellsIn(sheet: GridSheet | null, range: GridRange): Iterable<{ row: number; col: number; value: GridScalar }> {
    if (!sheet) { yield { row: 0, col: 0, value: gridError("#REF!") }; return; }
    const r2 = Math.min(range.r2 < 0 ? sheet.rows - 1 : range.r2, sheet.rows - 1), c2 = Math.min(range.c2 < 0 ? sheet.cols - 1 : range.c2, sheet.cols - 1);
    const area = (r2 - range.r1 + 1) * (c2 - range.c1 + 1);
    const filled = Object.keys(sheet.cells).length;
    if (area <= filled) {
      for (let row = range.r1; row <= r2; row += 1) for (let col = range.c1; col <= c2; col += 1) {
        if (!sheet.cells[gridCellKey(row, col)]) continue;
        const value = this.compute(sheet, row, col);
        if (value !== null) yield { row, col, value };
      }
      return;
    }
    for (const [row, col] of this.positions(sheet)) {
      if (row < range.r1 || row > r2 || col < range.c1 || col > c2) continue;
      const value = this.compute(sheet, row, col);
      if (value !== null) yield { row, col, value };
    }
  }

  /** What a cell shows. */
  display(sheetId: string, row: number, col: number) {
    const sheet = this.byId.get(sheetId);
    const cell = sheet?.cells[gridCellKey(row, col)];
    if (!cell?.v) return "";
    return formatGridValue(this.value(sheetId, row, col), cell.s, cell.v);
  }
}

// ----- Showing values -----

/** The format a typed value gets when its cell has none: 50% stays a percent, $5 money, 2026-01-02 a date. */
export function impliedGridFormat(raw: string | undefined): GridNumberFormat | null {
  if (!raw) return null;
  if (raw.startsWith("=")) return /^=\s*(TODAY|DATE|NOW)\s*\(/i.test(raw) ? "date" : null;
  const parsed = parseGridInput(raw);
  return parsed.kind === "number" ? parsed.format : null;
}

/** A value as its cell shows it. */
export function formatGridValue(value: GridScalar, style?: GridCellStyle, raw?: string): string {
  if (value === null) return "";
  if (isGridError(value)) return value.error;
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  if (typeof value === "string") return value;
  const format = style?.fmt || impliedGridFormat(raw) || "general";
  const decimals = style?.dp;
  const fixed = (number: number, digits: number) => number.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  switch (format) {
    case "number": return fixed(value, decimals ?? 2);
    case "currency": return `${value < 0 ? "-" : ""}$${fixed(Math.abs(value), decimals ?? 2)}`;
    case "percent": {
      const digits = decimals ?? (raw && !raw.startsWith("=") ? Math.max(0, (/\.(\d+)\s*%/.exec(raw)?.[1].length ?? 0)) : 0);
      return `${fixed(value * 100, digits)}%`;
    }
    case "date": {
      if (value < -657434 || value > 2958465) return "#NUM!";
      const date = gridSerialToDate(value);
      return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
    }
    case "text": return raw ?? formatGeneralNumber(value);
    default: return decimals !== undefined ? fixed(value, decimals) : formatGeneralNumber(value);
  }
}

/** Numbers line up on the right, text on the left, unless the cell says otherwise. */
export function gridValueAlignment(value: GridScalar, style?: GridCellStyle): "left" | "center" | "right" {
  if (style?.h) return style.h;
  if (typeof value === "number" && style?.fmt !== "text") return "right";
  if (typeof value === "boolean" || isGridError(value)) return "center";
  return "left";
}

// ----- Text out -----

/** The words in a grid, for search and Library previews. Formulas are left out. */
export function gridPlainText(doc: GridDocument, limit = 20_000) {
  const parts: string[] = [];
  let length = 0;
  for (const sheet of doc.sheets) {
    const add = (text: string) => { if (length >= limit) return; parts.push(text); length += text.length + 1; };
    add(sheet.name);
    const keys = Object.keys(sheet.cells).map((key) => parseGridCellKey(key)!).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [row, col] of keys) {
      const raw = sheet.cells[gridCellKey(row, col)].v;
      if (raw && !raw.startsWith("=")) add(raw.startsWith("'") ? raw.slice(1) : raw);
      if (length >= limit) break;
    }
  }
  return parts.join(" ").slice(0, limit);
}

/** The used part of a sheet: rows and columns up to the last filled cell. */
export function gridUsedBounds(sheet: GridSheet) {
  let rows = 0, cols = 0;
  for (const key of Object.keys(sheet.cells)) {
    if (!sheet.cells[key].v) continue;
    const [row, col] = parseGridCellKey(key)!;
    if (row + 1 > rows) rows = row + 1;
    if (col + 1 > cols) cols = col + 1;
  }
  return { rows, cols };
}

function csvField(text: string, separator: string) {
  return /["\r\n]/.test(text) || text.includes(separator) || /^\s|\s$/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
}

/** A sheet as CSV (or TSV with a tab), with each cell as it shows. */
export function gridSheetToDelimited(calc: GridCalculator, sheetId: string, separator = ",", range?: { r1: number; c1: number; r2: number; c2: number }) {
  const sheet = calc.sheet(sheetId);
  if (!sheet) return "";
  const bounds = range || { r1: 0, c1: 0, ...(() => { const used = gridUsedBounds(sheet); return { r2: used.rows - 1, c2: used.cols - 1 }; })() };
  const lines: string[] = [];
  for (let row = bounds.r1; row <= bounds.r2; row += 1) {
    const fields: string[] = [];
    for (let col = bounds.c1; col <= bounds.c2; col += 1) fields.push(csvField(calc.display(sheetId, row, col), separator));
    lines.push(fields.join(separator));
  }
  return lines.join("\r\n");
}

/** Rows of fields from CSV or TSV text. Guesses the separator when none is given. */
export function parseDelimitedText(text: string, separator?: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const firstLine = source.split(/\r?\n/, 1)[0] || "";
  const sep = separator || (firstLine.includes("\t") ? "\t" : (firstLine.match(/;/g)?.length || 0) > (firstLine.match(/,/g)?.length || 0) ? ";" : ",");
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === "\"") { if (source[index + 1] === "\"") { field += "\""; index += 1; } else quoted = false; }
      else field += char;
      continue;
    }
    if (char === "\"" && field === "") { quoted = true; continue; }
    if (char === sep) { row.push(field); field = ""; continue; }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(field); rows.push(row); row = []; field = "";
      continue;
    }
    field += char;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** A short description of a selection: "A1", "A1:C4", "B:B". */
export function gridRangeLabel(r1: number, c1: number, r2: number, c2: number) {
  const top = Math.min(r1, r2), left = Math.min(c1, c2), bottom = Math.max(r1, r2), right = Math.max(c1, c2);
  if (top === bottom && left === right) return gridAddress(top, left);
  return `${gridAddress(top, left)}:${gridAddress(bottom, right)}`;
}

