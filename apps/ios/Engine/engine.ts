/**
 * Cluster's own logic for grids, decks and forms, run inside the iPhone app, so a sum, a slide
 * layout or a live edit comes out the same there as on the web. Swift calls `Engine.<name>`
 * with plain values and JSON text, and gets JSON text back.
 * After a change here or in the shared code it uses: node tools/scripts/build-ios-engine.mjs
 */
import {
  DECK_LAYOUTS, DECK_LAYOUT_LABELS, DECK_THEMES, DECK_THEME_LABELS, GRID_DEFAULT_COL_WIDTH, GRID_DEFAULT_ROW_HEIGHT, GRID_FUNCTION_HELP, GridCalculator, GridSession, STUDIO_FORM_TEMPLATES,
  clearGridCells, copyGridCells, deckId, fillGridCells, finishGridInput, gridCellKey, gridCellOps, gridRangeLabel, gridTotalFormula, gridUsedBounds, gridValueAlignment, impliedGridFormat, isGridError,
  newDeckSlide, newGridSheetId, parseDeckDocument, parseGridCellKey, pasteGridCells, sortGridRows, uniqueGridSheetName,
  type DeckLayout, type GridClip, type GridDocument, type GridOp, type GridRect, type GridStylePatch,
} from "@cluster/shared";
import { applyLayout, imageElement, shapeElement, textElement } from "../../../packages/renderer/src/features/decks/deck-model";
import { READY_QUESTIONS, TYPES, asksTooEarly, fieldFrom, fieldsFrom, finishFields, isChoice, questionFrom, renameOption, settle, type Field } from "../../../packages/renderer/src/features/forms/form-fields";

const json = JSON.stringify, read = (text: string) => JSON.parse(text);

/** One open grid. */
class Grid {
  private session = new GridSession();
  private clip: GridClip | null = null;
  private doc: GridDocument | null = null;
  private calc: GridCalculator | null = null;

  private refresh() { this.doc = this.session.shown; this.calc = this.doc ? new GridCalculator(this.doc) : null; }
  private sheet(id: string) { return this.doc?.sheets.find((entry) => entry.id === id) || null; }
  private change(ops: GridOp[] | null | undefined) { if (!ops?.length) return false; this.session.change(ops); this.refresh(); return true; }

  load(snapshot: string) { this.session.load(read(snapshot)); this.refresh(); }
  state() {
    return json({
      title: this.session.shownTitle, seq: this.session.seq, epoch: this.session.epoch, canUndo: this.session.canUndo, canRedo: this.session.canRedo, pending: this.session.pending, missing: this.session.missing,
      colWidth: GRID_DEFAULT_COL_WIDTH, rowHeight: GRID_DEFAULT_ROW_HEIGHT,
      sheets: this.doc?.sheets.map(({ id, name, rows, cols, color, freeze, colWidths, rowHeights }) => ({ id, name, rows, cols, color: color ?? null, frozenRows: freeze?.rows || 0, frozenCols: freeze?.cols || 0, colWidths: colWidths || {}, rowHeights: rowHeights || {} })) || [],
    });
  }
  /** The filled cells of a stretch of the sheet, as they show. */
  cells(id: string, r1: number, c1: number, r2: number, c2: number) {
    const sheet = this.sheet(id), out: unknown[] = [];
    if (sheet && this.calc) {
      const add = (row: number, col: number) => {
        const cell = sheet.cells[gridCellKey(row, col)];
        if (!cell) return;
        const value = cell.v ? this.calc!.value(id, row, col) : null;
        out.push({ row, col, text: cell.v ? this.calc!.display(id, row, col) : "", align: gridValueAlignment(value, cell.s), error: isGridError(value), style: cell.s || null });
      };
      if ((r2 - r1 + 1) * (c2 - c1 + 1) <= Object.keys(sheet.cells).length) for (let row = r1; row <= r2; row += 1) for (let col = c1; col <= c2; col += 1) add(row, col);
      else for (const key of Object.keys(sheet.cells)) { const [row, col] = parseGridCellKey(key)!; if (row >= r1 && row <= r2 && col >= c1 && col <= c2) add(row, col); }
    }
    return json(out);
  }
  cell(id: string, row: number, col: number) {
    const cell = this.sheet(id)?.cells[gridCellKey(row, col)], value = cell?.v ? this.calc!.value(id, row, col) : null;
    return json({ raw: cell?.v || "", text: cell?.v ? this.calc!.display(id, row, col) : "", style: cell?.s || null, format: cell?.s?.fmt || impliedGridFormat(cell?.v) || "general", error: isGridError(value) });
  }
  /** What a selection adds up to, and what it's called. */
  summary(id: string, rect: GridRect) {
    const sheet = this.sheet(id);
    let sum = 0, numbers = 0, filled = 0, min = Infinity, max = -Infinity;
    if (sheet && this.calc) for (const key of Object.keys(sheet.cells)) {
      const [row, col] = parseGridCellKey(key)!;
      if (row < rect.r1 || row > rect.r2 || col < rect.c1 || col > rect.c2 || !sheet.cells[key]!.v) continue;
      const value = this.calc.value(id, row, col);
      if (value !== null) filled += 1;
      if (typeof value === "number") { numbers += 1; sum += value; min = Math.min(min, value); max = Math.max(max, value); }
    }
    return json({ label: gridRangeLabel(rect.r1, rect.c1, rect.r2, rect.c2), filled, numbers, sum: Number(sum.toPrecision(12)), average: numbers ? Number((sum / numbers).toPrecision(12)) : 0, min: numbers ? min : 0, max: numbers ? max : 0 });
  }
  used(id: string) { const sheet = this.sheet(id); return json(sheet ? gridUsedBounds(sheet) : { rows: 0, cols: 0 }); }

  // ----- Edits -----
  type(id: string, row: number, col: number, text: string) { return this.change([{ op: "cells", sheet: id, cells: { [gridCellKey(row, col)]: { v: finishGridInput(text) || null } } }]); }
  style(id: string, rect: GridRect, patch: string) {
    const sheet = this.sheet(id);
    if (!sheet) return false;
    const style = read(patch) as GridStylePatch, used = gridUsedBounds(sheet), big = (rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1) > 20_000;
    const r2 = big ? Math.min(rect.r2, Math.max(used.rows - 1, rect.r1)) : rect.r2, c2 = big ? Math.min(rect.c2, Math.max(used.cols - 1, rect.c1)) : rect.c2;
    const cells: Record<string, { s: GridStylePatch }> = {};
    for (let row = rect.r1; row <= r2; row += 1) for (let col = rect.c1; col <= c2; col += 1) cells[gridCellKey(row, col)] = { s: style };
    return this.change(gridCellOps(id, cells));
  }
  clear(id: string, rect: GridRect, what: "values" | "formats" | "all") { const sheet = this.sheet(id); return this.change(sheet && clearGridCells(sheet, rect, what)); }
  copy(id: string, rect: GridRect, cut: boolean) { const sheet = this.sheet(id); if (!sheet || !this.calc) return ""; this.clip = copyGridCells(this.calc, sheet, rect, cut); return this.clip.text; }
  paste(id: string, rect: GridRect, text: string) {
    const sheet = this.sheet(id), pasted = sheet && this.doc ? pasteGridCells(this.doc, sheet, rect, text, this.clip) : null;
    if (pasted?.moved) this.clip = null;
    return this.change(pasted?.ops) ? json(pasted!.covers) : "";
  }
  sort(id: string, rect: GridRect, col: number, descending: boolean) { const sheet = this.sheet(id); return this.change(sheet && this.calc && sortGridRows(this.calc, sheet, rect, col, descending)); }
  fill(id: string, from: GridRect, to: GridRect) { const sheet = this.sheet(id); return this.change(sheet && fillGridCells(sheet, from, to)); }
  total(id: string, row: number, col: number, name: string) { return this.calc ? gridTotalFormula(this.calc, id, row, col, name)?.formula || "" : ""; }
  insert(id: string, axis: "row" | "col", at: number, count: number) { return this.change([{ op: "insert", sheet: id, axis, at, count }]); }
  remove(id: string, axis: "row" | "col", at: number, count: number) {
    const sheet = this.sheet(id);
    return sheet && count < (axis === "row" ? sheet.rows : sheet.cols) ? this.change([{ op: "delete", sheet: id, axis, at, count }]) : false;
  }
  size(id: string, axis: "row" | "col", index: number, size: number | null) { return this.change([{ op: "size", sheet: id, axis, sizes: { [index]: size } }]); }
  freeze(id: string, rows: number, cols: number) { return this.change([{ op: "freeze", sheet: id, rows, cols }]); }
  addSheet(copyOf: string | null) {
    if (!this.doc) return "";
    const source = copyOf ? this.sheet(copyOf) : null, id = newGridSheetId(), name = uniqueGridSheetName(this.doc, source ? `${source.name} copy` : `Sheet ${this.doc.sheets.length + 1}`);
    return this.change([{ op: "addSheet", id, name, ...(source ? { copyOf: source.id, at: this.doc.sheets.indexOf(source) + 1 } : {}) }]) ? id : "";
  }
  renameSheet(id: string, name: string) { return name.trim() ? this.change([{ op: "renameSheet", sheet: id, name: name.trim() }]) : false; }
  deleteSheet(id: string) { return (this.doc?.sheets.length || 0) > 1 ? this.change([{ op: "deleteSheet", sheet: id }]) : false; }
  rename(title: string) { this.session.rename(title); }
  step(direction: "undo" | "redo") { const stepped = this.session.step(direction); this.refresh(); return stepped; }

  // ----- Live -----
  /** The request body of the next edit to send, or "" when there's nothing to send. Asking again while one is on its way gives that one. */
  next(clientId: string) {
    const pending = this.session.inflight || this.session.next();
    return pending ? json({ clientId, editId: pending.editId, epoch: this.session.epoch, baseSeq: this.session.seq, ops: pending.ops, ...(pending.title !== undefined ? { title: pending.title } : {}) }) : "";
  }
  accept(reply: string) { this.session.accept(read(reply)); this.refresh(); }
  giveBack() { this.session.giveBack(); }
  discard(all: boolean) { this.session.discard(all); this.refresh(); }
  /** What others did since; true when something changed. */
  absorb(reply: string, clientId: string) {
    const { entries, title } = read(reply) as { title: string; entries: Array<{ seq: number; ops: GridOp[]; clientId: string }> }, before = this.session.seq;
    for (const entry of entries) if (entry.clientId !== clientId || !this.session.inflight) this.session.absorb(entry.seq, entry.ops, undefined, entry.clientId === clientId);
    const renamed = title !== this.session.title && this.session.shownTitle === this.session.title;
    if (renamed) this.session.title = title;
    if (this.session.seq !== before) this.refresh();
    return renamed || this.session.seq !== before;
  }
}

export const grid = () => new Grid();
export const gridFunctions = () => json(GRID_FUNCTION_HELP);

// ----- Decks -----
export const deckOpen = (body: string) => json(parseDeckDocument(body));
export const deckSlide = (layout: DeckLayout) => json(newDeckSlide(layout));
export const deckLayout = (deck: string, slideId: string, layout: DeckLayout) => json(applyLayout(read(deck), slideId, layout));
export const deckLook = () => json({ themes: DECK_THEMES.map((theme) => ({ theme, label: DECK_THEME_LABELS[theme.id] || theme.id })), layouts: DECK_LAYOUTS.map((id) => ({ id, label: DECK_LAYOUT_LABELS[id] })) });
export const deckText = (role: "title" | "body") => json({ ...textElement(role), id: deckId("e") });
export const deckShape = (shape: "rect" | "rounded" | "ellipse" | "line") => json({ ...shapeElement(shape), id: deckId("e") });
export const deckImage = (ref: string, ratio: number, aspect: number) => json({ ...imageElement(ref, ratio, aspect), id: deckId("e") });
export const deckNewId = (prefix: string) => deckId(prefix);

// ----- Forms -----
export const formParts = () => json({ types: TYPES.map(({ type, label }) => ({ type, label })), ready: READY_QUESTIONS, templates: STUDIO_FORM_TEMPLATES });
export const formField = (question: string) => json(fieldFrom(read(question)));
export const formFields = (questions: string) => json(fieldsFrom(read(questions)));
export const formCopy = (field: string) => json({ ...fieldFrom(questionFrom(read(field))), visibleWhen: read(field).visibleWhen || null });
export const formQuestion = (field: string) => json(questionFrom(read(field)));
export const formSettle = (fields: string) => json(settle(read(fields)));
export const formOption = (fields: string, id: string, index: number, value: string) => json(renameOption(read(fields), id, index, value));
/** Questions ready to save, or what has to be fixed first. */
export function formFinish(text: string) {
  const fields = read(text) as Field[], done = finishFields(fields), early = fields.findIndex((_, index) => asksTooEarly(fields, index));
  const twice = done.find((field) => isChoice(field.type) && new Set(field.options.map((option) => option.toLowerCase())).size !== field.options.length), bare = done.find((field) => isChoice(field.type) && !field.options.length);
  const problem = !done.length ? "Add at least one question." : early >= 0 ? `"${done[early]!.label}" has to come after the question it depends on.` : twice ? `"${twice.label}" has the same answer twice.` : bare ? `"${bare.label}" needs an answer to pick.` : null;
  return json({ fields: done, problem });
}
