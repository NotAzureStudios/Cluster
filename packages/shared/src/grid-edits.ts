import {
  GRID_MAX_OPS_PER_EDIT, GridCalculator, applyGridOps, gridCellKey, gridSheetToDelimited, gridUsedBounds, parseDelimitedText, parseGridCellKey, transformGridOps,
  type GridCell, type GridCellPatch, type GridCellStyle, type GridDocument, type GridOp, type GridSheet, type GridStylePatch,
} from "./grid-document.js";
import { GRID_MAX_COLS, GRID_MAX_ROWS, gridAddress, isGridError, offsetGridFormula, parseGridInput } from "./grid-formula.js";

/** What people do to a grid, as ops, and the live session those ops go through. Used by the web editor and the iPhone app. */

export type GridRect = { r1: number; c1: number; r2: number; c2: number };
export type GridClip = { text: string; sheet: string; rect: GridRect; cells: Record<string, GridCell>; cut: boolean };

/** What it takes to undo `ops`, worked out against the grid before they apply. */
export function inverseGridOps(doc: GridDocument, ops: GridOp[]): GridOp[] {
  const inverse: GridOp[] = [];
  let current = doc;
  for (const op of ops) {
    const before = current;
    const sheet = "sheet" in op ? before.sheets.find((entry) => entry.id === op.sheet) : undefined;
    const result = applyGridOps(before, [op]);
    if (!result.applied.length) continue;
    const applied = result.applied[0];
    current = result.doc;
    switch (applied.op) {
      case "cells": {
        if (!sheet) break;
        const cells: Record<string, GridCellPatch> = {};
        for (const [key, patch] of Object.entries(applied.cells)) {
          const old = sheet.cells[key];
          const restore: GridCellPatch = {};
          if (patch.v !== undefined) restore.v = old?.v ?? null;
          if (patch.s === null) restore.s = old?.s ? { ...old.s } : null;
          else if (patch.s) {
            const style: GridStylePatch = {};
            for (const name of Object.keys(patch.s) as Array<keyof GridStylePatch>) (style as Record<string, unknown>)[name] = old?.s?.[name] ?? null;
            restore.s = style;
          }
          cells[key] = restore;
        }
        inverse.unshift({ op: "cells", sheet: applied.sheet, cells });
        break;
      }
      case "insert":
        inverse.unshift({ op: "delete", sheet: applied.sheet, axis: applied.axis, at: applied.at, count: applied.count });
        break;
      case "delete": {
        if (!sheet) break;
        const restore: GridOp[] = [{ op: "insert", sheet: applied.sheet, axis: applied.axis, at: applied.at, count: applied.count }];
        const cells: Record<string, GridCellPatch> = {};
        for (const [key, cell] of Object.entries(sheet.cells)) {
          const [row, col] = parseGridCellKey(key)!;
          const position = applied.axis === "row" ? row : col;
          if (position >= applied.at && position < applied.at + applied.count) cells[key] = { v: cell.v ?? null, s: cell.s ? { ...cell.s } : null };
        }
        if (Object.keys(cells).length) restore.push({ op: "cells", sheet: applied.sheet, cells });
        const sizes = applied.axis === "row" ? sheet.rowHeights : sheet.colWidths;
        const kept: Record<string, number> = {};
        for (const [key, value] of Object.entries(sizes || {})) if (Number(key) >= applied.at && Number(key) < applied.at + applied.count) kept[key] = value;
        if (Object.keys(kept).length) restore.push({ op: "size", sheet: applied.sheet, axis: applied.axis, sizes: kept });
        inverse.unshift(...restore);
        break;
      }
      case "size": {
        if (!sheet) break;
        const sizes = applied.axis === "row" ? sheet.rowHeights : sheet.colWidths;
        inverse.unshift({ op: "size", sheet: applied.sheet, axis: applied.axis, sizes: Object.fromEntries(Object.keys(applied.sizes).map((key) => [key, sizes?.[key] ?? null])) });
        break;
      }
      case "freeze":
        if (sheet) inverse.unshift({ op: "freeze", sheet: applied.sheet, rows: sheet.freeze?.rows || 0, cols: sheet.freeze?.cols || 0 });
        break;
      case "addSheet":
        inverse.unshift({ op: "deleteSheet", sheet: applied.id });
        break;
      case "deleteSheet": {
        if (!sheet) break;
        const at = before.sheets.findIndex((entry) => entry.id === sheet.id);
        inverse.unshift(...restoreSheet(sheet, at));
        break;
      }
      case "renameSheet":
        if (sheet) inverse.unshift({ op: "renameSheet", sheet: applied.sheet, name: sheet.name });
        break;
      case "moveSheet":
        inverse.unshift({ op: "moveSheet", sheet: applied.sheet, to: before.sheets.findIndex((entry) => entry.id === applied.sheet) });
        break;
      case "sheetColor":
        if (sheet) inverse.unshift({ op: "sheetColor", sheet: applied.sheet, color: sheet.color || null });
        break;
    }
  }
  return inverse;
}

/** Ops that put back a deleted sheet. */
function restoreSheet(sheet: GridSheet, at: number): GridOp[] {
  const ops: GridOp[] = [{ op: "addSheet", id: sheet.id, name: sheet.name, at }];
  if (sheet.rows !== 200) ops.push(sheet.rows > 200 ? { op: "insert", sheet: sheet.id, axis: "row", at: 200, count: sheet.rows - 200 } : { op: "delete", sheet: sheet.id, axis: "row", at: sheet.rows, count: 200 - sheet.rows });
  if (sheet.cols !== 26) ops.push(sheet.cols > 26 ? { op: "insert", sheet: sheet.id, axis: "col", at: 26, count: sheet.cols - 26 } : { op: "delete", sheet: sheet.id, axis: "col", at: sheet.cols, count: 26 - sheet.cols });
  const cells: Record<string, GridCellPatch> = {};
  for (const [key, cell] of Object.entries(sheet.cells)) cells[key] = { v: cell.v ?? null, s: cell.s ? { ...cell.s } : null };
  ops.push(...gridCellOps(sheet.id, cells));
  if (sheet.colWidths) ops.push({ op: "size", sheet: sheet.id, axis: "col", sizes: { ...sheet.colWidths } });
  if (sheet.rowHeights) ops.push({ op: "size", sheet: sheet.id, axis: "row", sizes: { ...sheet.rowHeights } });
  if (sheet.freeze) ops.push({ op: "freeze", sheet: sheet.id, ...sheet.freeze });
  if (sheet.color) ops.push({ op: "sheetColor", sheet: sheet.id, color: sheet.color });
  return ops;
}

/** One big change as ops of at most 20,000 cells each. */
export function gridCellOps(sheet: string, cells: Record<string, GridCellPatch>): GridOp[] {
  const keys = Object.keys(cells);
  const ops: GridOp[] = [];
  for (let start = 0; start < keys.length; start += 20_000) {
    ops.push({ op: "cells", sheet, cells: Object.fromEntries(keys.slice(start, start + 20_000).map((key) => [key, cells[key]])) });
  }
  return ops;
}

/** Every style setting turned off, so a pasted cell's look replaces the old one. */
export function clearedGridStyle(style?: GridCellStyle): GridStylePatch {
  const out: GridStylePatch = {};
  for (const key of ["b", "i", "u", "s", "h", "v", "color", "fill", "wrap", "fmt", "dp", "size", "bd"] as const) if (!style || style[key] === undefined) (out as Record<string, null>)[key] = null;
  return out;
}

/** What was typed, ready to store: an unfinished formula gets its closing brackets. */
export function finishGridInput(text: string) {
  if (!text.startsWith("=")) return text;
  const open = (text.match(/\(/g) || []).length - (text.match(/\)/g) || []).length;
  return open > 0 && open < 10 ? text + ")".repeat(open) : text;
}

export function clearGridCells(sheet: GridSheet, rect: GridRect, what: "values" | "formats" | "all" = "values"): GridOp[] {
  const cells: Record<string, GridCellPatch> = {};
  for (const key of Object.keys(sheet.cells)) {
    const [row, col] = parseGridCellKey(key)!;
    if (row < rect.r1 || row > rect.r2 || col < rect.c1 || col > rect.c2) continue;
    cells[key] = what === "values" ? { v: null } : what === "formats" ? { s: null } : { v: null, s: null };
  }
  return gridCellOps(sheet.id, cells);
}

/** A selection as it's remembered for pasting: the text anyone can use, and the cells themselves. */
export function copyGridCells(calc: GridCalculator, sheet: GridSheet, rect: GridRect, cut = false): GridClip {
  const used = gridUsedBounds(sheet), target = { ...rect, r2: Math.min(rect.r2, Math.max(rect.r1, used.rows - 1)), c2: Math.min(rect.c2, Math.max(rect.c1, used.cols - 1)) };
  const cells: GridClip["cells"] = {};
  for (let row = target.r1; row <= target.r2; row += 1) for (let col = target.c1; col <= target.c2; col += 1) {
    const cell = sheet.cells[gridCellKey(row, col)];
    if (cell) cells[`${row - target.r1}:${col - target.c1}`] = cell;
  }
  return { text: gridSheetToDelimited(calc, sheet.id, "\t", target), sheet: sheet.id, rect: target, cells, cut };
}

const plain = (text: string) => text.replace(/\r\n/g, "\n").trimEnd();
/**
 * Pastes text over a selection. Text we copied ourselves brings its formulas and looks along;
 * a table from elsewhere makes the sheet bigger when it has to. `covers` is what was filled.
 */
export function pasteGridCells(doc: GridDocument, sheet: GridSheet, rect: GridRect, text: string, clip: GridClip | null, table?: string[][] | null): { ops: GridOp[]; covers: GridRect; moved: boolean } | null {
  const cells: Record<string, GridCellPatch> = {}, ops: GridOp[] = [];
  const spot = (row: number, col: number) => ({ row: rect.r1 + row, col: rect.c1 + col });
  if (clip && plain(clip.text) === plain(text)) {
    const height = clip.rect.r2 - clip.rect.r1 + 1, width = clip.rect.c2 - clip.rect.c1 + 1, one = height === 1 && width === 1;
    // One copied cell pasted over a bigger selection fills all of it.
    const fillH = one ? rect.r2 - rect.r1 + 1 : height, fillW = one ? rect.c2 - rect.c1 + 1 : width;
    const source = clip.cut ? doc.sheets.find((entry) => entry.id === clip.sheet) : null;
    if (source) ops.push(...clearGridCells(source, clip.rect, "all"));
    for (let row = 0; row < fillH; row += 1) for (let col = 0; col < fillW; col += 1) {
      const at = spot(row, col);
      if (at.row >= sheet.rows || at.col >= sheet.cols) continue;
      const cell = clip.cells[`${row % height}:${col % width}`];
      let value = cell?.v ?? null;
      if (value && value.startsWith("=") && !clip.cut) value = `=${offsetGridFormula(value.slice(1), at.row - (clip.rect.r1 + (row % height)), at.col - (clip.rect.c1 + (col % width)))}`;
      cells[gridCellKey(at.row, at.col)] = { v: value, s: cell?.s ? { ...cell.s, ...clearedGridStyle(cell.s) } : null };
    }
    return { ops: [...ops, ...gridCellOps(sheet.id, cells)], covers: { r1: rect.r1, c1: rect.c1, r2: rect.r1 + fillH - 1, c2: rect.c1 + fillW - 1 }, moved: clip.cut };
  }
  const grid = table || parseDelimitedText(text, "\t");
  if (!grid.length) return null;
  const single = grid.length === 1 && grid[0]!.length === 1;
  const fillH = single ? rect.r2 - rect.r1 + 1 : grid.length, fillW = single ? rect.c2 - rect.c1 + 1 : Math.max(...grid.map((line) => line.length));
  const needRows = Math.min(rect.r1 + fillH - sheet.rows, GRID_MAX_ROWS - sheet.rows), needCols = Math.min(rect.c1 + fillW - sheet.cols, GRID_MAX_COLS - sheet.cols);
  if (needRows > 0) ops.push({ op: "insert", sheet: sheet.id, axis: "row", at: sheet.rows, count: needRows });
  if (needCols > 0) ops.push({ op: "insert", sheet: sheet.id, axis: "col", at: sheet.cols, count: needCols });
  for (let row = 0; row < fillH; row += 1) for (let col = 0; col < fillW; col += 1) {
    const at = spot(row, col), inside = at.row < sheet.rows && at.col < sheet.cols, value = single ? grid[0]![0]! : grid[row]?.[col] ?? "";
    if (inside) cells[gridCellKey(at.row, at.col)] = { v: value === "" ? null : value };
    else if (value !== "") cells[gridCellKey(at.row, at.col)] = { v: value };
  }
  return { ops: [...ops, ...gridCellOps(sheet.id, cells)], covers: { r1: rect.r1, c1: rect.c1, r2: rect.r1 + fillH - 1, c2: rect.c1 + fillW - 1 }, moved: false };
}

/** Sorts a selection by one column; a single row selected sorts the whole sheet under its frozen rows. */
export function sortGridRows(calc: GridCalculator, sheet: GridSheet, rect: GridRect, key: number, descending: boolean): GridOp[] {
  const used = gridUsedBounds(sheet), whole = rect.r1 === rect.r2;
  const top = whole ? sheet.freeze?.rows || 0 : rect.r1, bottom = whole ? used.rows - 1 : Math.min(rect.r2, used.rows - 1);
  const left = whole ? 0 : rect.c1, right = whole ? Math.max(0, used.cols - 1) : rect.c2;
  if (bottom <= top) return [];
  const order: number[] = [];
  for (let row = top; row <= bottom; row += 1) order.push(row);
  const value = (row: number) => calc.value(sheet.id, row, key);
  order.sort((a, b) => {
    const x = value(a), y = value(b);
    if (x === null && y === null) return a - b;
    if (x === null) return 1;
    if (y === null) return -1;
    const result = typeof x === "number" && typeof y === "number" ? x - y : String(isGridError(x) ? x.error : x).localeCompare(String(isGridError(y) ? y.error : y), undefined, { numeric: true, sensitivity: "base" });
    return (descending ? -result : result) || a - b;
  });
  const cells: Record<string, GridCellPatch> = {};
  order.forEach((from, index) => {
    const to = top + index;
    for (let col = left; col <= right; col += 1) {
      const source = sheet.cells[gridCellKey(from, col)], existing = sheet.cells[gridCellKey(to, col)];
      if (!source && !existing) continue;
      let raw = source?.v ?? null;
      if (raw && raw.startsWith("=") && from !== to) raw = `=${offsetGridFormula(raw.slice(1), to - from, 0)}`;
      cells[gridCellKey(to, col)] = { v: raw, s: source?.s ? { ...clearedGridStyle(existing?.s), ...source.s } : null };
    }
  });
  return gridCellOps(sheet.id, cells);
}

/** Drags a selection further: two or more numbers in a row continue their series, anything else repeats. */
export function fillGridCells(sheet: GridSheet, from: GridRect, to: GridRect): GridOp[] {
  const cells: Record<string, GridCellPatch> = {};
  const down = to.r2 > from.r2 || to.r1 < from.r1;
  const span = down ? from.r2 - from.r1 + 1 : from.c2 - from.c1 + 1, lines = down ? from.c2 - from.c1 + 1 : from.r2 - from.r1 + 1;
  for (let line = 0; line < lines; line += 1) {
    const sourceAt = (index: number) => down ? { row: from.r1 + index, col: from.c1 + line } : { row: from.r1 + line, col: from.c1 + index };
    const sources = Array.from({ length: span }, (_, index) => sheet.cells[gridCellKey(sourceAt(index).row, sourceAt(index).col)]);
    const numbers = sources.map((cell) => { const parsed = parseGridInput(cell?.v); return parsed.kind === "number" && !cell?.v?.startsWith("=") ? parsed.value : null; });
    const series = span >= 2 && numbers.every((value) => value !== null) ? (numbers[span - 1]! - numbers[0]!) / (span - 1) : null;
    const targets: Array<{ row: number; col: number }> = [];
    if (down) { for (let row = to.r1; row <= to.r2; row += 1) if (row < from.r1 || row > from.r2) targets.push({ row, col: from.c1 + line }); }
    else { for (let col = to.c1; col <= to.c2; col += 1) if (col < from.c1 || col > from.c2) targets.push({ row: from.r1 + line, col }); }
    for (const target of targets) {
      const offset = down ? target.row - from.r1 : target.col - from.c1, index = ((offset % span) + span) % span, source = sources[index];
      let raw = source?.v ?? null;
      if (series !== null && numbers[0] !== null) raw = String(Number((numbers[0]! + series * offset).toPrecision(12)));
      else if (raw && raw.startsWith("=")) { const origin = sourceAt(index); raw = `=${offsetGridFormula(raw.slice(1), target.row - origin.row, target.col - origin.col)}`; }
      cells[gridCellKey(target.row, target.col)] = { v: raw, s: source?.s ? { ...source.s } : null };
    }
  }
  return gridCellOps(sheet.id, cells);
}

/** The total of the numbers above a cell, or else to its left. Null when there are none. */
export function gridTotalFormula(calc: GridCalculator, sheetId: string, row: number, col: number, name = "SUM"): { formula: string; down: boolean } | null {
  const number = (r: number, c: number) => typeof calc.value(sheetId, r, c) === "number";
  let start = row - 1;
  while (start >= 0 && number(start, col)) start -= 1;
  if (start < row - 1) return { formula: `=${name}(${gridAddress(start + 1, col)}:${gridAddress(row - 1, col)})`, down: true };
  let left = col - 1;
  while (left >= 0 && number(row, left)) left -= 1;
  return left < col - 1 ? { formula: `=${name}(${gridAddress(row, left + 1)}:${gridAddress(row, col - 1)})`, down: false } : null;
}

// ----- Live -----

export type GridSnapshot = { doc: GridDocument; title: string; seq: number; epoch: string };
export type GridPending = { editId: string; ops: GridOp[]; title?: string };
const newEditId = () => `e${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/**
 * One open grid: what the server has confirmed, and our own edits on top, on their way or waiting.
 * Everyone's edits go in strictly in the order the server numbered them. It sends nothing itself.
 */
export class GridSession {
  confirmed: GridDocument | null = null;
  title = ""; seq = 0; epoch = "";
  inflight: GridPending | null = null;
  private buffer: GridOp[] = [];
  private bufferTitle: string | undefined;
  private early = new Map<number, { ops: GridOp[]; title?: string; mine: boolean }>();
  private undone: GridOp[][] = [];
  private done: GridOp[][] = [];

  get loaded() { return Boolean(this.confirmed); }
  get canUndo() { return this.done.length > 0; }
  get canRedo() { return this.undone.length > 0; }
  /** True while something is still on its way to the server. */
  get pending() { return Boolean(this.inflight || this.buffer.length || this.bufferTitle !== undefined); }
  /** True when edits arrived ahead of one that hasn't. */
  get missing() { return this.early.size > 0; }
  get shownTitle() { return this.bufferTitle ?? this.inflight?.title ?? this.title; }
  /** The grid with our own edits on it. */
  get shown(): GridDocument | null {
    let doc = this.confirmed;
    if (doc && this.inflight) doc = applyGridOps(doc, this.inflight.ops).doc;
    if (doc && this.buffer.length) doc = applyGridOps(doc, this.buffer).doc;
    return doc;
  }

  load(snapshot: GridSnapshot) {
    this.confirmed = snapshot.doc; this.title = snapshot.title; this.seq = snapshot.seq; this.epoch = snapshot.epoch;
    this.early.clear(); this.done = []; this.undone = [];
  }
  change(ops: GridOp[], undoable = true) {
    const doc = this.shown;
    if (!doc || !ops.length) return;
    const inverse = undoable ? inverseGridOps(doc, ops) : [];
    if (inverse.length) { this.done.push(inverse); if (this.done.length > 200) this.done.shift(); this.undone = []; }
    this.buffer.push(...ops);
  }
  step(direction: "undo" | "redo") {
    const doc = this.shown, entry = doc && (direction === "undo" ? this.done : this.undone).pop();
    if (!doc || !entry) return false;
    (direction === "undo" ? this.undone : this.done).push(inverseGridOps(doc, entry));
    this.buffer.push(...entry);
    return true;
  }
  rename(title: string) { this.bufferTitle = title; }

  /** The next edit to send; nothing while one is on its way. */
  next(): GridPending | null {
    if (!this.confirmed || this.inflight || (!this.buffer.length && this.bufferTitle === undefined)) return null;
    const ops = this.buffer.slice(0, GRID_MAX_OPS_PER_EDIT);
    this.buffer = this.buffer.slice(ops.length);
    this.inflight = { editId: newEditId(), ops, ...(this.bufferTitle !== undefined && !this.buffer.length ? { title: this.bufferTitle } : {}) };
    if (this.inflight.title !== undefined) this.bufferTitle = undefined;
    return this.inflight;
  }
  /** The server took the edit on its way. */
  accept(reply: { seq: number; ops: GridOp[]; title?: string }) {
    const renamed = this.inflight?.title !== undefined;
    this.inflight = null;
    this.absorb(reply.seq, reply.ops, renamed ? reply.title : undefined, true);
  }
  /** The server moved on without us: the edit waits again, to go on top of a fresh copy. */
  giveBack() {
    if (!this.inflight) return;
    this.buffer = [...this.inflight.ops, ...this.buffer];
    if (this.inflight.title !== undefined && this.bufferTitle === undefined) this.bufferTitle = this.inflight.title;
    this.inflight = null;
  }
  /** Lets go of the edit on its way, or of everything not saved. */
  discard(all = false) {
    this.inflight = null;
    if (all) { this.buffer = []; this.bufferTitle = undefined; }
  }
  /** An edit the server numbered, ours or someone else's. Ones that come early wait for the ones before them. */
  absorb(seq: number, ops: GridOp[], title: string | undefined, mine: boolean) {
    if (!this.confirmed || seq <= this.seq) return;
    this.early.set(seq, { ops, title, mine });
    while (this.early.has(this.seq + 1)) {
      const next = this.early.get(this.seq + 1)!;
      this.early.delete(this.seq + 1);
      this.confirmed = applyGridOps(this.confirmed, next.ops).doc;
      this.seq += 1;
      if (next.title !== undefined) this.title = next.title;
      if (next.mine) continue;
      // Our edits not yet confirmed move over theirs, as the server will move them.
      const over = (entry: GridOp[]) => transformGridOps(entry, next.ops);
      if (this.inflight) this.inflight = { ...this.inflight, ops: over(this.inflight.ops) };
      this.buffer = over(this.buffer);
      this.done = this.done.map(over).filter((entry) => entry.length);
      this.undone = this.undone.map(over).filter((entry) => entry.length);
    }
  }
}
