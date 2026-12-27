import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import {
  GRID_DEFAULT_COL_WIDTH, GRID_DEFAULT_ROW_HEIGHT, GRID_FUNCTION_HELP, GRID_MAX_COLS, GRID_MAX_ROWS, GridCalculator, formatGridValue, gridAddress, gridCellKey,
  gridColumnName, gridFormulaReferences, gridRangeLabel, gridSheetToDelimited, gridUsedBounds, gridValueAlignment, isGridError, newGridSheetId, offsetGridFormula,
  parseDelimitedText, parseGridAddress, parseGridCellKey, parseGridInput, uniqueGridSheetName,
  type GridCellPatch, type GridCellStyle, type GridDocument, type GridNumberFormat, type GridOp, type GridSheet, type GridStylePatch,
} from "@cluster/shared";
import { api } from "../../core/api";
import { downloadTextFile } from "../../core/storage";
import { showToast } from "../../core/toasts";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { LibraryIcon } from "../../components/LibraryIcon";
import { PersonPicture } from "../../components/PersonAvatar";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { showClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { collaborationColor } from "../collaboration";
import { usePalettes } from "../palettes/palette-store";
import { ShareButton } from "../sharing/ShareDialog";
import { chunkCells, useGridSync } from "./grid-sync";
import "../notes/notes.css";
import "./grids.css";

const HEADER_W = 46;
const HEADER_H = 24;
const FILL_COLORS = ["#ffffff", "#f3f4f6", "#fee2e2", "#ffedd5", "#fef9c3", "#dcfce7", "#cffafe", "#dbeafe", "#ede9fe", "#fce7f3",
  "#9ca3af", "#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899", "#111827"];
const FORMAT_LABELS: Array<[GridNumberFormat, string, string]> = [
  ["general", "Automatic", "1234.5"], ["number", "Number", "1,234.50"], ["currency", "Currency", "$1,234.50"],
  ["percent", "Percent", "12%"], ["date", "Date", "2026-12-27"], ["text", "Plain text", "As typed"],
];

type Point = { row: number; col: number };
type Selection = { anchor: Point; focus: Point };
type Rect = { r1: number; c1: number; r2: number; c2: number };
type Editing = { row: number; col: number; text: string; from: "cell" | "bar"; mode: "enter" | "edit" };
type Clip = { text: string; sheet: string; rect: Rect; cells: Record<string, { v?: string; s?: GridCellStyle }>; cut: boolean };

const rectOf = (selection: Selection): Rect => ({
  r1: Math.min(selection.anchor.row, selection.focus.row), c1: Math.min(selection.anchor.col, selection.focus.col),
  r2: Math.max(selection.anchor.row, selection.focus.row), c2: Math.max(selection.anchor.col, selection.focus.col),
});
const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const modKey = (event: { metaKey: boolean; ctrlKey: boolean }) => isMac ? event.metaKey : event.ctrlKey;
const tip = (label: string, keys?: string) => keys ? `${label} (${keys.replace("Mod", isMac ? "⌘" : "Ctrl")})` : label;

function prefix(sizes: Record<string, number> | undefined, count: number, fallback: number) {
  const out = new Float64Array(count + 1);
  for (let index = 0; index < count; index += 1) out[index + 1] = out[index] + (sizes?.[index] ?? fallback);
  return out;
}
/** The index whose span holds `x` in a prefix-sum array. */
function locate(edges: Float64Array, x: number) {
  let low = 0, high = edges.length - 2;
  if (x <= 0) return 0;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (edges[mid] <= x) low = mid; else high = mid - 1;
  }
  return low;
}

function cellStyle(style: GridCellStyle | undefined, align: string): CSSProperties {
  const css: CSSProperties = { justifyContent: align === "right" ? "flex-end" : align === "center" ? "center" : "flex-start", textAlign: align as CSSProperties["textAlign"] };
  if (!style) return css;
  if (style.b) css.fontWeight = 700;
  if (style.i) css.fontStyle = "italic";
  if (style.u || style.s) css.textDecoration = [style.u ? "underline" : "", style.s ? "line-through" : ""].filter(Boolean).join(" ");
  if (style.color) css.color = style.color;
  if (style.fill) css.background = style.fill;
  if (style.size) css.fontSize = style.size;
  if (style.wrap) { css.whiteSpace = "pre-wrap"; css.overflowWrap = "anywhere"; }
  css.alignItems = style.v === "top" ? "flex-start" : style.v === "middle" ? "center" : "flex-end";
  if (style.bd) {
    const line = "var(--grid-border-strong)";
    css.boxShadow = [style.bd.includes("t") ? `inset 0 1px 0 ${line}` : "", style.bd.includes("b") ? `inset 0 -1px 0 ${line}` : "",
      style.bd.includes("l") ? `inset 1px 0 0 ${line}` : "", style.bd.includes("r") ? `inset -1px 0 0 ${line}` : ""].filter(Boolean).join(", ");
  }
  return css;
}

/** A grid opened to work in: sheets, cells, formulas and formatting, edited live with everyone who has it open. */
export function GridEditor({ id, canEdit, closeLabel = "Back", onClose, onDelete, readOnlyDoc, className = "" }: {
  id: string; canEdit: boolean; closeLabel?: string; onClose?: () => void; onDelete?: () => void;
  /** A grid shown without its live connection, as on a share link. */
  readOnlyDoc?: GridDocument | null; className?: string;
}) {
  const sync = useGridSync(readOnlyDoc ? null : id, canEdit && !readOnlyDoc);
  const doc = readOnlyDoc || sync.doc;
  const editable = !readOnlyDoc && sync.editable;
  const [sheetId, setSheetId] = useState<string | null>(null);
  const sheet: GridSheet | null = doc ? doc.sheets.find((entry) => entry.id === sheetId) || doc.sheets[0] : null;
  const activeSheetId = sheet?.id || "";
  const calc = useMemo(() => doc ? new GridCalculator(doc) : null, [doc]);
  const [selection, setSelection] = useState<Selection>({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [scroll, setScroll] = useState({ left: 0, top: 0 });
  const [size, setSize] = useState({ width: 800, height: 500 });
  const [menu, setMenu] = useState<"fill" | "color" | null>(null);
  const [finding, setFinding] = useState<string | null>(null);
  const [suggestIndex, setSuggestIndex] = useState(0);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const viewport = useRef<HTMLDivElement | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const root = useRef<HTMLElement | null>(null);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const bar = useRef<HTMLInputElement | null>(null);
  const clip = useRef<Clip | null>(null);
  const drag = useRef<null | { kind: "cells" | "rows" | "cols" | "fill" | "point" | "resize-col" | "resize-row"; index?: number; start?: number; origin?: number; pointStart?: number }>(null);
  const [fillTo, setFillTo] = useState<Rect | null>(null);
  const [resizePreview, setResizePreview] = useState<{ axis: "row" | "col"; index: number; size: number } | null>(null);
  const palettes = usePalettes(menu !== null);
  const rect = rectOf(selection);
  const active = selection.anchor;

  // A sheet that's gone (deleted by someone else) falls back to the first.
  useEffect(() => { if (doc && sheetId && !doc.sheets.some((entry) => entry.id === sheetId)) { setSheetId(doc.sheets[0].id); setEditing(null); } }, [doc, sheetId]);
  useEffect(() => { if (sheet) setSelection((current) => clampSelection(current, sheet)); }, [sheet?.rows, sheet?.cols, activeSheetId]);

  const cols = useMemo(() => sheet ? prefix(sheet.colWidths, sheet.cols, GRID_DEFAULT_COL_WIDTH) : new Float64Array(1), [sheet?.colWidths, sheet?.cols]);
  const rows = useMemo(() => sheet ? prefix(sheet.rowHeights, sheet.rows, GRID_DEFAULT_ROW_HEIGHT) : new Float64Array(1), [sheet?.rowHeights, sheet?.rows]);
  const fRows = sheet?.freeze?.rows || 0, fCols = sheet?.freeze?.cols || 0;
  const frozenW = cols[fCols] || 0, frozenH = rows[fRows] || 0;
  const totalW = cols[cols.length - 1] || 0, totalH = rows[rows.length - 1] || 0;
  const bodyW = Math.max(0, size.width - HEADER_W - frozenW), bodyH = Math.max(0, size.height - HEADER_H - frozenH);
  const cellRaw = (row: number, col: number) => sheet?.cells[gridCellKey(row, col)]?.v || "";

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setSize({ width: element.clientWidth, height: element.clientHeight }));
    observer.observe(element);
    setSize({ width: element.clientWidth, height: element.clientHeight });
    return () => observer.disconnect();
  }, [Boolean(sheet)]);

  const frame = useRef(0);
  function onScroll() {
    if (frame.current) return;
    frame.current = window.requestAnimationFrame(() => {
      frame.current = 0;
      const element = viewport.current;
      if (element) setScroll({ left: element.scrollLeft, top: element.scrollTop });
    });
  }

  // ----- Presence: where everyone else is -----
  const collab = sync.collab;
  const others = readOnlyDoc ? [] : collab.presence.filter((person) => person.clientId ? person.clientId !== collab.clientId : person.userId !== collab.me?.id);
  const remoteRects = others.flatMap((person) => {
    const match = person.selection?.entityType === "grid-cells" ? /^([A-Za-z0-9_-]+)!(\d+):(\d+):(\d+):(\d+)$/.exec(person.selection.entityId) : null;
    if (!match || match[1] !== activeSheetId) return [];
    return [{ person, rect: { r1: Number(match[2]), c1: Number(match[3]), r2: Number(match[4]), c2: Number(match[5]) } }];
  });
  const presenceKey = `${activeSheetId}!${rect.r1}:${rect.c1}:${rect.r2}:${rect.c2}`;
  useEffect(() => {
    if (readOnlyDoc || !sync.doc) return;
    const timer = window.setTimeout(() => collab.updatePresence({ selection: { entityType: "grid-cells", entityId: presenceKey }, editing: editing ? { entityType: "grid", entityId: id } : null }, Boolean(editing)), 150);
    return () => window.clearTimeout(timer);
  }, [presenceKey, Boolean(editing), Boolean(sync.doc)]);

  // ----- Moving around -----
  function ensureVisible(point: Point) {
    const element = viewport.current;
    if (!element || !sheet) return;
    if (point.col >= fCols) {
      const left = cols[point.col] - frozenW, right = cols[point.col + 1] - frozenW;
      if (left < element.scrollLeft) element.scrollLeft = left;
      else if (right > element.scrollLeft + bodyW) element.scrollLeft = right - bodyW;
    }
    if (point.row >= fRows) {
      const top = rows[point.row] - frozenH, bottom = rows[point.row + 1] - frozenH;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (bottom > element.scrollTop + bodyH) element.scrollTop = bottom - bodyH;
    }
  }
  function select(next: Selection, reveal = true) {
    if (!sheet) return;
    const clamped = clampSelection(next, sheet);
    setSelection(clamped);
    if (reveal) ensureVisible(clamped.focus);
  }
  function filled(row: number, col: number) { return Boolean(sheet?.cells[gridCellKey(row, col)]?.v); }
  /** Ctrl+arrow: to the edge of the data, as spreadsheets do. */
  function jump(from: Point, dRow: number, dCol: number): Point {
    if (!sheet) return from;
    const limitRow = sheet.rows - 1, limitCol = sheet.cols - 1;
    let { row, col } = from;
    const step = () => { row += dRow; col += dCol; };
    const inside = () => row >= 0 && col >= 0 && row <= limitRow && col <= limitCol;
    const here = filled(row, col);
    step();
    if (!inside()) return from;
    if (here && filled(row, col)) {
      while (inside() && filled(row, col)) step();
      row -= dRow; col -= dCol;
      return { row, col };
    }
    const used = gridUsedBounds(sheet);
    while (inside() && !filled(row, col)) {
      if ((dRow > 0 && row >= used.rows) || (dCol > 0 && col >= used.cols)) return { row: dRow ? limitRow : row, col: dCol ? limitCol : col };
      step();
    }
    if (!inside()) return { row: Math.max(0, Math.min(limitRow, row)), col: Math.max(0, Math.min(limitCol, col)) };
    return { row, col };
  }
  function move(dRow: number, dCol: number, extend: boolean, toEdge: boolean) {
    const from = extend ? selection.focus : selection.anchor;
    const to = toEdge ? jump(from, dRow, dCol) : { row: from.row + dRow, col: from.col + dCol };
    select(extend ? { anchor: selection.anchor, focus: to } : { anchor: to, focus: to });
  }
  /** Enter and Tab move inside a multi-cell selection without losing it. */
  function advance(dRow: number, dCol: number) {
    if (rect.r1 === rect.r2 && rect.c1 === rect.c2) { move(dRow, dCol, false, false); return; }
    let { row, col } = selection.anchor;
    if (dCol) { col += dCol; if (col > rect.c2) { col = rect.c1; row = row + 1 > rect.r2 ? rect.r1 : row + 1; } else if (col < rect.c1) { col = rect.c2; row = row - 1 < rect.r1 ? rect.r2 : row - 1; } }
    if (dRow) { row += dRow; if (row > rect.r2) { row = rect.r1; col = col + 1 > rect.c2 ? rect.c1 : col + 1; } else if (row < rect.r1) { row = rect.r2; col = col - 1 < rect.c1 ? rect.c2 : col - 1; } }
    setSelection({ anchor: { row, col }, focus: selection.focus.row === selection.anchor.row && selection.focus.col === selection.anchor.col ? { row, col } : selection.focus });
    ensureVisible({ row, col });
  }

  // ----- Changing cells -----
  const change = useCallback((ops: GridOp[]) => { if (editable) sync.change(ops); }, [editable, sync.change]);

  // The edit being typed, read when it's finished so it's saved once however it ends.
  const editRef = useRef<Editing | null>(null);
  editRef.current = editing;
  function commit(edit: Editing | null = editRef.current, then?: () => void) {
    if (edit && editRef.current !== edit) edit = editRef.current;
    editRef.current = null;
    if (!edit || !sheet) { setEditing(null); then?.(); return; }
    setEditing(null);
    const before = cellRaw(edit.row, edit.col);
    if (edit.text !== before) {
      let text = edit.text;
      // An unfinished formula gets its closing brackets.
      if (text.startsWith("=")) { const open = (text.match(/\(/g) || []).length - (text.match(/\)/g) || []).length; if (open > 0 && open < 10) text += ")".repeat(open); }
      change([{ op: "cells", sheet: sheet.id, cells: { [gridCellKey(edit.row, edit.col)]: { v: text || null } } }]);
    }
    then?.();
    window.requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(".grid-view")?.focus({ preventScroll: true }));
  }
  function startEdit(mode: "enter" | "edit", text?: string, from: "cell" | "bar" = "cell") {
    if (!editable || !sheet) return;
    const { row, col } = selection.anchor;
    setEditing({ row, col, text: text ?? cellRaw(row, col), from, mode });
    setSuggestIndex(0);
  }

  /** Every cell of the selection, or of its used part when it's whole rows or columns. */
  function selectedCells(target = rect, usedOnly = false) {
    if (!sheet) return [] as Array<[number, number]>;
    const used = gridUsedBounds(sheet);
    const r2 = usedOnly || (target.r2 - target.r1 + 1) * (target.c2 - target.c1 + 1) > 100_000 ? Math.min(target.r2, Math.max(used.rows - 1, target.r1)) : target.r2;
    const c2 = usedOnly || (target.r2 - target.r1 + 1) * (target.c2 - target.c1 + 1) > 100_000 ? Math.min(target.c2, Math.max(used.cols - 1, target.c1)) : target.c2;
    const out: Array<[number, number]> = [];
    for (let row = target.r1; row <= r2; row += 1) for (let col = target.c1; col <= c2; col += 1) out.push([row, col]);
    return out;
  }
  function styleSelection(patch: GridStylePatch) {
    if (!sheet || !editable) return;
    const cells: Record<string, GridCellPatch> = {};
    const list = selectedCells();
    if (list.length > 200_000) { showToast({ tone: "warning", title: "That's too many cells to format at once", duration: 4000 }); return; }
    for (const [row, col] of list) cells[gridCellKey(row, col)] = { s: patch };
    change(chunkCells(sheet.id, cells));
  }
  const activeStyle = sheet?.cells[gridCellKey(active.row, active.col)]?.s;
  function toggle(name: "b" | "i" | "u" | "s" | "wrap") { styleSelection({ [name]: activeStyle?.[name] ? null : true }); }
  function clearSelection(what: "values" | "formats" | "all" = "values") {
    if (!sheet || !editable) return;
    const cells: Record<string, GridCellPatch> = {};
    for (const key of Object.keys(sheet.cells)) {
      const [row, col] = parseGridCellKey(key)!;
      if (row < rect.r1 || row > rect.r2 || col < rect.c1 || col > rect.c2) continue;
      cells[key] = what === "values" ? { v: null } : what === "formats" ? { s: null } : { v: null, s: null };
    }
    if (Object.keys(cells).length) change(chunkCells(sheet.id, cells));
  }

  // ----- Copy, cut and paste -----
  function copySelection(cut: boolean, event?: ClipboardEvent) {
    if (!sheet || !calc) return;
    const target = { ...rect };
    const used = gridUsedBounds(sheet);
    target.r2 = Math.min(target.r2, Math.max(target.r1, used.rows - 1));
    target.c2 = Math.min(target.c2, Math.max(target.c1, used.cols - 1));
    const text = gridSheetToDelimited(calc, sheet.id, "\t", target);
    const cells: Clip["cells"] = {};
    for (let row = target.r1; row <= target.r2; row += 1) for (let col = target.c1; col <= target.c2; col += 1) {
      const cell = sheet.cells[gridCellKey(row, col)];
      if (cell) cells[`${row - target.r1}:${col - target.c1}`] = cell;
    }
    clip.current = { text, sheet: sheet.id, rect: target, cells, cut };
    const html = tableHtml(calc, sheet, target);
    if (event?.clipboardData) { event.clipboardData.setData("text/plain", text); event.clipboardData.setData("text/html", html); event.preventDefault(); }
    else void navigator.clipboard?.writeText(text).catch(() => undefined);
    showToast({ tone: "info", title: cut ? "Cut" : "Copied", message: gridRangeLabel(target.r1, target.c1, target.r2, target.c2), duration: 1400 });
  }
  function pasteText(text: string, html?: string) {
    if (!sheet || !editable) return;
    const remembered = clip.current;
    const ours = remembered && remembered.text.replace(/\r\n/g, "\n").trimEnd() === text.replace(/\r\n/g, "\n").trimEnd();
    const cells: Record<string, GridCellPatch> = {};
    const ops: GridOp[] = [];
    if (ours && remembered) {
      const height = remembered.rect.r2 - remembered.rect.r1 + 1, width = remembered.rect.c2 - remembered.rect.c1 + 1;
      // One copied cell pasted over a bigger selection fills all of it.
      const fillH = height === 1 && width === 1 ? rect.r2 - rect.r1 + 1 : height, fillW = height === 1 && width === 1 ? rect.c2 - rect.c1 + 1 : width;
      if (remembered.cut) {
        const source = doc?.sheets.find((entry) => entry.id === remembered.sheet);
        if (source) {
          const clear: Record<string, GridCellPatch> = {};
          for (let row = remembered.rect.r1; row <= remembered.rect.r2; row += 1) for (let col = remembered.rect.c1; col <= remembered.rect.c2; col += 1) if (source.cells[gridCellKey(row, col)]) clear[gridCellKey(row, col)] = { v: null, s: null };
          ops.push(...chunkCells(remembered.sheet, clear));
        }
      }
      for (let row = 0; row < fillH; row += 1) for (let col = 0; col < fillW; col += 1) {
        const at = { row: rect.r1 + row, col: rect.c1 + col };
        if (at.row >= sheet.rows || at.col >= sheet.cols) continue;
        const source = remembered.cells[`${row % height}:${col % width}`];
        let value = source?.v ?? null;
        if (value && value.startsWith("=") && !remembered.cut) value = `=${offsetGridFormula(value.slice(1), at.row - (remembered.rect.r1 + (row % height)), at.col - (remembered.rect.c1 + (col % width)))}`;
        cells[gridCellKey(at.row, at.col)] = { v: value, s: source?.s ? { ...source.s, ...nullStyle(source.s) } : null };
      }
      if (remembered.cut) clip.current = null;
    } else {
      const table = html ? parseHtmlTable(html) : null;
      const grid = table || parseDelimitedText(text, "\t");
      if (!grid.length) return;
      const single = grid.length === 1 && grid[0].length === 1;
      const fillH = single ? rect.r2 - rect.r1 + 1 : grid.length, fillW = single ? rect.c2 - rect.c1 + 1 : Math.max(...grid.map((line) => line.length));
      for (let row = 0; row < fillH; row += 1) for (let col = 0; col < fillW; col += 1) {
        const at = { row: rect.r1 + row, col: rect.c1 + col };
        if (at.row >= sheet.rows || at.col >= sheet.cols) continue;
        const value = single ? grid[0][0] : grid[row]?.[col] ?? "";
        cells[gridCellKey(at.row, at.col)] = { v: value === "" ? null : value };
      }
      const needRows = rect.r1 + fillH - sheet.rows, needCols = rect.c1 + fillW - sheet.cols;
      if (needRows > 0) ops.push({ op: "insert", sheet: sheet.id, axis: "row", at: sheet.rows, count: Math.min(needRows, GRID_MAX_ROWS - sheet.rows) });
      if (needCols > 0) ops.push({ op: "insert", sheet: sheet.id, axis: "col", at: sheet.cols, count: Math.min(needCols, GRID_MAX_COLS - sheet.cols) });
      if (needRows > 0 || needCols > 0) {
        for (let row = 0; row < fillH; row += 1) for (let col = 0; col < fillW; col += 1) {
          const at = { row: rect.r1 + row, col: rect.c1 + col };
          if (at.row < sheet.rows && at.col < sheet.cols) continue;
          const value = grid[row]?.[col] ?? "";
          if (value !== "") cells[gridCellKey(at.row, at.col)] = { v: value };
        }
      }
      if (!single) select({ anchor: { row: rect.r1, col: rect.c1 }, focus: { row: rect.r1 + fillH - 1, col: rect.c1 + fillW - 1 } }, false);
    }
    ops.push(...chunkCells(sheet.id, cells));
    change(ops);
  }

  useEffect(() => {
    const inGrid = () => document.activeElement === root.current?.querySelector(".grid-view");
    const onCopy = (event: ClipboardEvent) => { if (inGrid()) copySelection(false, event); };
    const onCut = (event: ClipboardEvent) => { if (inGrid() && editable) { copySelection(true, event); } };
    const onPaste = (event: ClipboardEvent) => {
      if (!inGrid() || !editable) return;
      event.preventDefault();
      pasteText(event.clipboardData?.getData("text/plain") || "", event.clipboardData?.getData("text/html") || undefined);
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCut);
    document.addEventListener("paste", onPaste);
    return () => { document.removeEventListener("copy", onCopy); document.removeEventListener("cut", onCut); document.removeEventListener("paste", onPaste); };
  });

  // ----- Rows, columns and sheets -----
  function insert(axis: "row" | "col", after: boolean) {
    if (!sheet) return;
    const count = axis === "row" ? rect.r2 - rect.r1 + 1 : rect.c2 - rect.c1 + 1;
    const at = axis === "row" ? (after ? rect.r2 + 1 : rect.r1) : (after ? rect.c2 + 1 : rect.c1);
    change([{ op: "insert", sheet: sheet.id, axis, at, count: Math.min(count, axis === "row" ? 1000 : 100) }]);
  }
  function remove(axis: "row" | "col") {
    if (!sheet) return;
    const at = axis === "row" ? rect.r1 : rect.c1;
    const count = axis === "row" ? rect.r2 - rect.r1 + 1 : rect.c2 - rect.c1 + 1;
    if (count >= (axis === "row" ? sheet.rows : sheet.cols)) { showToast({ tone: "warning", title: `A sheet keeps at least one ${axis === "row" ? "row" : "column"}`, duration: 3000 }); return; }
    change([{ op: "delete", sheet: sheet.id, axis, at, count }]);
    select({ anchor: { row: axis === "row" ? at : rect.r1, col: axis === "col" ? at : rect.c1 }, focus: { row: axis === "row" ? at : rect.r1, col: axis === "col" ? at : rect.c1 } });
  }
  function addRowsAtEnd(count = 100) { if (sheet) change([{ op: "insert", sheet: sheet.id, axis: "row", at: sheet.rows, count }]); }
  function freeze(rowsToFreeze: number, colsToFreeze: number) { if (sheet) change([{ op: "freeze", sheet: sheet.id, rows: rowsToFreeze, cols: colsToFreeze }]); }
  function addSheet(copyOf?: GridSheet) {
    if (!doc) return;
    const idNext = newGridSheetId();
    const name = uniqueGridSheetName(doc, copyOf ? `${copyOf.name} copy` : `Sheet ${doc.sheets.length + 1}`);
    change([{ op: "addSheet", id: idNext, name, ...(copyOf ? { copyOf: copyOf.id, at: doc.sheets.findIndex((entry) => entry.id === copyOf.id) + 1 } : {}) }]);
    setSheetId(idNext);
    setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } });
  }
  async function deleteSheet(target: GridSheet) {
    if (!doc || doc.sheets.length <= 1) return;
    const sure = Object.keys(target.cells).length === 0 || await confirmCluster({ title: `Delete “${target.name}”?`, message: "Its cells go with it. Formulas on other sheets that use it will show #REF!. You can undo this.", confirmLabel: "Delete sheet", tone: "danger" });
    if (!sure) return;
    change([{ op: "deleteSheet", sheet: target.id }]);
    if (target.id === activeSheetId) setSheetId(doc.sheets.find((entry) => entry.id !== target.id)?.id || null);
  }
  function renameSheet(target: GridSheet, name: string) {
    const clean = name.trim();
    if (clean && clean !== target.name) change([{ op: "renameSheet", sheet: target.id, name: clean }]);
    setRenaming(null);
  }
  function moveSheet(target: GridSheet, by: number) {
    if (!doc) return;
    const index = doc.sheets.findIndex((entry) => entry.id === target.id);
    const to = index + by;
    if (to >= 0 && to < doc.sheets.length) change([{ op: "moveSheet", sheet: target.id, to }]);
  }

  // ----- Sorting and filling -----
  function sort(descending: boolean) {
    if (!sheet || !calc) return;
    const used = gridUsedBounds(sheet);
    const whole = rect.r1 === rect.r2;
    const top = whole ? Math.max(fRows, 0) : rect.r1, bottom = whole ? used.rows - 1 : Math.min(rect.r2, used.rows - 1);
    const left = whole ? 0 : rect.c1, right = whole ? Math.max(0, used.cols - 1) : rect.c2;
    if (bottom <= top) return;
    const key = active.col;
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
        const source = sheet.cells[gridCellKey(from, col)];
        const existing = sheet.cells[gridCellKey(to, col)];
        if (!source && !existing) continue;
        let raw = source?.v ?? null;
        if (raw && raw.startsWith("=") && from !== to) raw = `=${offsetGridFormula(raw.slice(1), to - from, 0)}`;
        cells[gridCellKey(to, col)] = { v: raw, s: source?.s ? { ...nullStyle(existing?.s), ...source.s } : null };
      }
    });
    change(chunkCells(sheet.id, cells));
    showToast({ tone: "info", title: `Sorted by column ${gridColumnName(key)}`, message: descending ? "Z to A" : "A to Z", duration: 1800 });
  }
  function fill(from: Rect, to: Rect) {
    if (!sheet) return;
    const cells: Record<string, GridCellPatch> = {};
    const down = to.r2 > from.r2 || to.r1 < from.r1;
    const span = down ? from.r2 - from.r1 + 1 : from.c2 - from.c1 + 1;
    const lines = down ? from.c2 - from.c1 + 1 : from.r2 - from.r1 + 1;
    for (let line = 0; line < lines; line += 1) {
      const sourceAt = (index: number) => down ? { row: from.r1 + index, col: from.c1 + line } : { row: from.r1 + line, col: from.c1 + index };
      const sources = Array.from({ length: span }, (_, index) => sheet.cells[gridCellKey(sourceAt(index).row, sourceAt(index).col)]);
      // Two or more numbers in a row continue their series; anything else repeats.
      const numbers = sources.map((cell) => { const parsed = parseGridInput(cell?.v); return parsed.kind === "number" && !cell?.v?.startsWith("=") ? parsed.value : null; });
      const series = span >= 2 && numbers.every((value) => value !== null) ? (numbers[span - 1]! - numbers[0]!) / (span - 1) : null;
      const targets: Point[] = [];
      if (down) { for (let row = to.r1; row <= to.r2; row += 1) if (row < from.r1 || row > from.r2) targets.push({ row, col: from.c1 + line }); }
      else { for (let col = to.c1; col <= to.c2; col += 1) if (col < from.c1 || col > from.c2) targets.push({ row: from.r1 + line, col }); }
      for (const target of targets) {
        const offset = down ? target.row - from.r1 : target.col - from.c1;
        const index = ((offset % span) + span) % span;
        const source = sources[index];
        let raw = source?.v ?? null;
        if (series !== null && numbers[0] !== null) raw = String(Number((numbers[0]! + series * offset).toPrecision(12)));
        else if (raw && raw.startsWith("=")) { const origin = sourceAt(index); raw = `=${offsetGridFormula(raw.slice(1), target.row - origin.row, target.col - origin.col)}`; }
        cells[gridCellKey(target.row, target.col)] = { v: raw, s: source?.s ? { ...source.s } : null };
      }
    }
    change(chunkCells(sheet.id, cells));
    select({ anchor: { row: to.r1, col: to.c1 }, focus: { row: to.r2, col: to.c2 } }, false);
  }
  function autoSum(name = "SUM") {
    if (!sheet || !calc) return;
    const { row, col } = active;
    let start = row - 1;
    while (start >= 0 && typeof calc.value(sheet.id, start, col) === "number") start -= 1;
    if (start < row - 1) { change([{ op: "cells", sheet: sheet.id, cells: { [gridCellKey(row, col)]: { v: `=${name}(${gridAddress(start + 1, col)}:${gridAddress(row - 1, col)})` } } }]); move(1, 0, false, false); return; }
    let left = col - 1;
    while (left >= 0 && typeof calc.value(sheet.id, row, left) === "number") left -= 1;
    if (left < col - 1) { change([{ op: "cells", sheet: sheet.id, cells: { [gridCellKey(row, col)]: { v: `=${name}(${gridAddress(row, left + 1)}:${gridAddress(row, col - 1)})` } } }]); move(0, 1, false, false); return; }
    startEdit("edit", `=${name}(`);
  }

  // ----- Find -----
  function findNext(text: string, backwards = false) {
    if (!sheet || !calc || !text) return;
    const needle = text.toLowerCase();
    const keys = Object.keys(sheet.cells).map((key) => parseGridCellKey(key)!).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (backwards) keys.reverse();
    const after = (row: number, col: number) => backwards ? (row < active.row || (row === active.row && col < active.col)) : (row > active.row || (row === active.row && col > active.col));
    const hit = (row: number, col: number) => calc.display(sheet.id, row, col).toLowerCase().includes(needle) || cellRaw(row, col).toLowerCase().includes(needle);
    const found = keys.find(([row, col]) => after(row, col) && hit(row, col)) || keys.find(([row, col]) => hit(row, col));
    if (found) select({ anchor: { row: found[0], col: found[1] }, focus: { row: found[0], col: found[1] } });
    else showToast({ tone: "info", title: `No cells contain “${text}”`, duration: 2000 });
  }

  // ----- Files -----
  const fileInput = useRef<HTMLInputElement | null>(null);
  function downloadCsv() {
    if (!sheet || !calc) return;
    downloadTextFile(`${(sync.title || "Grid").replace(/[\\/:*?"<>|]+/g, " ").trim() || "Grid"} - ${sheet.name}.csv`, `\uFEFF${gridSheetToDelimited(calc, sheet.id, ",")}`, "text/csv");
  }
  function downloadXlsx() {
    const link = document.createElement("a");
    link.href = `/api/library/${encodeURIComponent(id)}/grid/export.xlsx`;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
  }
  async function importFile(file: File) {
    if (!doc || !editable) return;
    if (file.size > 20 * 1024 * 1024) { showToast({ tone: "warning", title: "That file is too large to import", message: "Up to 20 MB.", duration: 4000 }); return; }
    const text = await file.text();
    const table = parseDelimitedText(text, /\.tsv$/i.test(file.name) ? "\t" : undefined);
    if (!table.length) { showToast({ tone: "warning", title: "There's nothing to import in that file", duration: 3000 }); return; }
    const height = Math.min(table.length, GRID_MAX_ROWS), width = Math.min(Math.max(...table.map((line) => line.length)), GRID_MAX_COLS);
    if (height * width > 250_000) { showToast({ tone: "warning", title: "That file has too many cells", message: "A grid holds up to 250,000.", duration: 5000 }); return; }
    const idNext = newGridSheetId();
    const ops: GridOp[] = [{ op: "addSheet", id: idNext, name: uniqueGridSheetName(doc, file.name.replace(/\.[^.]+$/, "")) }];
    if (height > 200) ops.push({ op: "insert", sheet: idNext, axis: "row", at: 200, count: height - 200 + 20 });
    if (width > 26) ops.push({ op: "insert", sheet: idNext, axis: "col", at: 26, count: width - 26 + 2 });
    const cells: Record<string, GridCellPatch> = {};
    table.slice(0, height).forEach((line, row) => line.slice(0, width).forEach((value, col) => { if (value !== "") cells[gridCellKey(row, col)] = { v: value }; }));
    ops.push(...chunkCells(idNext, cells));
    change(ops);
    setSheetId(idNext);
    showToast({ tone: "success", title: `Imported ${file.name}`, message: `${height.toLocaleString()} rows into a new sheet`, duration: 3000 });
  }

  async function moveToTrash() {
    if (!onDelete) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try {
      const item = await api<{ revision?: number }>(`/api/library/${encodeURIComponent(id)}`);
      await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: [id], action: "trash", expectedRevisions: { [id]: Number(item.revision || 0) } }) });
      onDelete();
    } catch (reason) { showToast({ tone: "warning", title: "The grid wasn't moved to Trash", message: reason instanceof Error ? reason.message : undefined, duration: 5000 }); setConfirmDelete(false); }
  }

  // ----- Keys -----
  function onGridKey(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!sheet || editing) return;
    const mod = modKey(event);
    const key = event.key;
    const handled = () => { event.preventDefault(); event.stopPropagation(); };
    if (mod && !event.altKey) {
      const lower = key.toLowerCase();
      if (lower === "z" && !event.shiftKey) { handled(); sync.undo(); return; }
      if ((lower === "z" && event.shiftKey) || lower === "y") { handled(); sync.redo(); return; }
      if (lower === "b") { handled(); toggle("b"); return; }
      if (lower === "i") { handled(); toggle("i"); return; }
      if (lower === "u") { handled(); toggle("u"); return; }
      if (lower === "a") { handled(); select({ anchor: { row: 0, col: 0 }, focus: { row: sheet.rows - 1, col: sheet.cols - 1 } }, false); return; }
      if (lower === "f") { handled(); setFinding(finding ?? ""); return; }
      if (lower === "d") { handled(); if (rect.r2 > rect.r1) fill({ ...rect, r2: rect.r1 }, rect); return; }
      if (lower === "r") { handled(); if (rect.c2 > rect.c1) fill({ ...rect, c2: rect.c1 }, rect); return; }
      if (key === "Home") { handled(); select({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }); return; }
      if (key === "End") { handled(); const used = gridUsedBounds(sheet); const end = { row: Math.max(0, used.rows - 1), col: Math.max(0, used.cols - 1) }; select({ anchor: end, focus: end }); return; }
      if (key === "Enter") { handled(); startEdit("edit"); return; }
    }
    switch (key) {
      case "ArrowUp": handled(); move(-1, 0, event.shiftKey, mod); return;
      case "ArrowDown": handled(); move(1, 0, event.shiftKey, mod); return;
      case "ArrowLeft": handled(); move(0, -1, event.shiftKey, mod); return;
      case "ArrowRight": handled(); move(0, 1, event.shiftKey, mod); return;
      case "Tab": handled(); advance(0, event.shiftKey ? -1 : 1); return;
      case "Enter": handled(); if (event.shiftKey) advance(-1, 0); else advance(1, 0); return;
      case "PageDown": handled(); move(Math.max(1, Math.floor(bodyH / GRID_DEFAULT_ROW_HEIGHT) - 1), 0, event.shiftKey, false); return;
      case "PageUp": handled(); move(-Math.max(1, Math.floor(bodyH / GRID_DEFAULT_ROW_HEIGHT) - 1), 0, event.shiftKey, false); return;
      case "Home": handled(); select({ anchor: { row: active.row, col: 0 }, focus: { row: active.row, col: 0 } }); return;
      case "F2": handled(); startEdit("edit"); return;
      case "Delete": case "Backspace": handled(); clearSelection("values"); return;
      case "Escape": if (finding !== null) { handled(); setFinding(null); } return;
    }
    if (key.length === 1 && !mod && !event.altKey && editable) { handled(); startEdit("enter", key); }
  }

  // ----- Formula editing helpers -----
  const editText = editing?.text ?? "";
  const formulaRefs = useMemo(() => editing && editText.startsWith("=") ? gridFormulaReferences(editText.slice(1)).filter((ref) => ref.sheet === null || ref.sheet.toLowerCase() === sheet?.name.toLowerCase()) : [], [editText, Boolean(editing), sheet?.name]);
  const caretRef = useRef(0);
  const nameMatch = editing && editText.startsWith("=") ? /([A-Za-z][A-Za-z0-9.]*)$/.exec(editText.slice(0, caretRef.current || editText.length)) : null;
  const suggestions = nameMatch && !/^[A-Za-z]{1,3}\d+$/.test(nameMatch[1]) ? GRID_FUNCTION_HELP.filter((entry) => entry.name.startsWith(nameMatch[1].toUpperCase())).slice(0, 8) : [];
  const enclosing = useMemo(() => {
    if (!editing || !editText.startsWith("=")) return null;
    let depth = 0;
    const text = editText.slice(0, caretRef.current || editText.length);
    for (let index = text.length - 1; index >= 0; index -= 1) {
      if (text[index] === ")") depth += 1;
      if (text[index] === "(") { if (depth === 0) { const name = /([A-Za-z][A-Za-z0-9.]*)$/.exec(text.slice(0, index))?.[1]?.toUpperCase(); return GRID_FUNCTION_HELP.find((entry) => entry.name === name) || null; } depth -= 1; }
    }
    return null;
  }, [editText, Boolean(editing)]);
  function acceptSuggestion(name: string) {
    if (!editing || !nameMatch) return;
    const caret = caretRef.current || editing.text.length;
    const before = editing.text.slice(0, caret - nameMatch[1].length), after = editing.text.slice(caret);
    const text = `${before}${name}(${after}`;
    caretRef.current = before.length + name.length + 1;
    setEditing({ ...editing, text, mode: "edit" });
    window.requestAnimationFrame(() => { const input = editing.from === "bar" ? bar.current : editor.current; input?.setSelectionRange(caretRef.current, caretRef.current); });
  }
  /** While typing a formula, clicking a cell puts its address in. */
  function pointing(): boolean {
    if (!editing || !editing.text.startsWith("=")) return false;
    const caret = caretRef.current || editing.text.length;
    return /[=(,;+\-*/^&<>:]\s*$/.test(editing.text.slice(0, caret));
  }
  function insertReference(target: Rect, replaceFrom?: number) {
    if (!editing) return;
    const label = gridRangeLabel(target.r1, target.c1, target.r2, target.c2);
    const caret = replaceFrom ?? (caretRef.current || editing.text.length);
    const end = replaceFrom !== undefined ? caretRef.current : caret;
    const text = editing.text.slice(0, caret) + label + editing.text.slice(end);
    caretRef.current = caret + label.length;
    setEditing({ ...editing, text, mode: "edit" });
    return caret;
  }

  function onEditorKey(event: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) {
    if (!editing) return;
    caretRef.current = event.currentTarget.selectionStart ?? editing.text.length;
    if (suggestions.length) {
      if (event.key === "ArrowDown") { event.preventDefault(); setSuggestIndex((index) => (index + 1) % suggestions.length); return; }
      if (event.key === "ArrowUp") { event.preventDefault(); setSuggestIndex((index) => (index - 1 + suggestions.length) % suggestions.length); return; }
      if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && editing.text.length > 1)) { event.preventDefault(); acceptSuggestion(suggestions[Math.min(suggestIndex, suggestions.length - 1)].name); return; }
    }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setEditing(null); root.current?.querySelector<HTMLElement>(".grid-view")?.focus(); return; }
    if (event.key === "Enter" && event.altKey) { event.preventDefault(); const caret = event.currentTarget.selectionStart ?? editing.text.length; const text = `${editing.text.slice(0, caret)}\n${editing.text.slice(caret)}`; caretRef.current = caret + 1; setEditing({ ...editing, text }); return; }
    if (event.key === "Enter") { event.preventDefault(); commit(editing, () => advance(event.shiftKey ? -1 : 1, 0)); return; }
    if (event.key === "Tab") { event.preventDefault(); commit(editing, () => advance(0, event.shiftKey ? -1 : 1)); return; }
    if (editing.mode === "enter" && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) && !pointing()) {
      event.preventDefault();
      const [dRow, dCol] = event.key === "ArrowUp" ? [-1, 0] : event.key === "ArrowDown" ? [1, 0] : event.key === "ArrowLeft" ? [0, -1] : [0, 1];
      commit(editing, () => move(dRow, dCol, false, false));
    }
  }

  useEffect(() => {
    if (!editing || editing.from !== "cell") return;
    const input = editor.current;
    if (!input || document.activeElement === input) return;
    input.focus({ preventScroll: true });
    const at = editing.text.length;
    input.setSelectionRange(at, at);
    caretRef.current = at;
  }, [editing?.row, editing?.col, editing?.from, Boolean(editing)]);

  // ----- Pointer -----
  function hit(clientX: number, clientY: number) {
    const box = stage.current?.getBoundingClientRect();
    if (!box || !sheet) return null;
    const x = clientX - box.left, y = clientY - box.top;
    const lx = x - HEADER_W, ly = y - HEADER_H;
    const col = Math.min(sheet.cols - 1, locate(cols, lx < frozenW ? lx : lx + scroll.left));
    const row = Math.min(sheet.rows - 1, locate(rows, ly < frozenH ? ly : ly + scroll.top));
    return { x, y, row: Math.max(0, row), col: Math.max(0, col), inColHeader: y < HEADER_H, inRowHeader: x < HEADER_W };
  }
  /** Where a column or row edge is near the pointer, for resizing. */
  function edgeNear(at: { x: number; y: number }, axis: "col" | "row") {
    if (axis === "col") {
      const lx = at.x - HEADER_W;
      const content = lx < frozenW ? lx : lx + scroll.left;
      const index = locate(cols, content);
      if (Math.abs(cols[index + 1] - content) <= 4) return index;
      if (index > 0 && Math.abs(cols[index] - content) <= 4) return index - 1;
      return null;
    }
    const ly = at.y - HEADER_H;
    const content = ly < frozenH ? ly : ly + scroll.top;
    const index = locate(rows, content);
    if (Math.abs(rows[index + 1] - content) <= 3) return index;
    if (index > 0 && Math.abs(rows[index] - content) <= 3) return index - 1;
    return null;
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!sheet || event.button === 2) return;
    const at = hit(event.clientX, event.clientY);
    if (!at) return;
    const target = event.target as HTMLElement;
    if (target.closest(".grid-editor__cell-input, .grid-editor__suggest")) return;
    event.preventDefault();
    const pointingNow = Boolean(editing && pointing() && !at.inColHeader && !at.inRowHeader);
    if (!pointingNow) root.current?.querySelector<HTMLElement>(".grid-view")?.focus({ preventScroll: true });
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    if (target.closest(".grid-editor__fill-handle") && editable) { drag.current = { kind: "fill" }; setFillTo(rect); return; }
    if (at.inColHeader && !at.inRowHeader) {
      const edge = editable ? edgeNear(at, "col") : null;
      if (edge !== null) { drag.current = { kind: "resize-col", index: edge, start: event.clientX, origin: cols[edge + 1] - cols[edge] }; return; }
      commit();
      const anchor = event.shiftKey ? selection.anchor : { row: 0, col: at.col };
      drag.current = { kind: "cols", start: event.shiftKey ? selection.anchor.col : at.col };
      setSelection({ anchor: { row: 0, col: event.shiftKey ? anchor.col : at.col }, focus: { row: sheet.rows - 1, col: at.col } });
      return;
    }
    if (at.inRowHeader && !at.inColHeader) {
      const edge = editable ? edgeNear(at, "row") : null;
      if (edge !== null) { drag.current = { kind: "resize-row", index: edge, start: event.clientY, origin: rows[edge + 1] - rows[edge] }; return; }
      commit();
      drag.current = { kind: "rows", start: event.shiftKey ? selection.anchor.row : at.row };
      setSelection({ anchor: { row: event.shiftKey ? selection.anchor.row : at.row, col: 0 }, focus: { row: at.row, col: sheet.cols - 1 } });
      return;
    }
    if (at.inColHeader && at.inRowHeader) { commit(); select({ anchor: { row: 0, col: 0 }, focus: { row: sheet.rows - 1, col: sheet.cols - 1 } }, false); return; }
    if (pointingNow) {
      const startAt = insertReference({ r1: at.row, c1: at.col, r2: at.row, c2: at.col });
      drag.current = { kind: "point", start: at.row, origin: at.col, pointStart: startAt };
      return;
    }
    if (editing) commit();
    drag.current = { kind: "cells" };
    if (event.shiftKey) setSelection({ anchor: selection.anchor, focus: { row: at.row, col: at.col } });
    else setSelection({ anchor: { row: at.row, col: at.col }, focus: { row: at.row, col: at.col } });
  }
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const at = hit(event.clientX, event.clientY);
    if (!at || !sheet) return;
    const state = drag.current;
    if (!state) {
      const element = event.currentTarget as HTMLElement;
      const resizable = editable && ((at.inColHeader && !at.inRowHeader && edgeNear(at, "col") !== null) ? "col" : (at.inRowHeader && !at.inColHeader && edgeNear(at, "row") !== null) ? "row" : "");
      element.style.cursor = resizable === "col" ? "col-resize" : resizable === "row" ? "row-resize" : "";
      return;
    }
    // Dragging past the edge scrolls.
    const element = viewport.current;
    if (element && state.kind !== "resize-col" && state.kind !== "resize-row") {
      if (at.x > size.width - 12) element.scrollLeft += 18; else if (at.x < HEADER_W + frozenW && scroll.left > 0 && !at.inRowHeader) element.scrollLeft -= 18;
      if (at.y > size.height - 12) element.scrollTop += 18; else if (at.y < HEADER_H + frozenH && scroll.top > 0 && !at.inColHeader) element.scrollTop -= 18;
    }
    if (state.kind === "cells") setSelection((current) => ({ anchor: current.anchor, focus: { row: at.row, col: at.col } }));
    else if (state.kind === "cols") setSelection({ anchor: { row: 0, col: state.start! }, focus: { row: sheet.rows - 1, col: at.col } });
    else if (state.kind === "rows") setSelection({ anchor: { row: state.start!, col: 0 }, focus: { row: at.row, col: sheet.cols - 1 } });
    else if (state.kind === "point") insertReference({ r1: Math.min(state.start!, at.row), c1: Math.min(state.origin!, at.col), r2: Math.max(state.start!, at.row), c2: Math.max(state.origin!, at.col) }, state.pointStart);
    else if (state.kind === "fill") {
      const dDown = at.row > rect.r2 ? at.row - rect.r2 : at.row < rect.r1 ? at.row - rect.r1 : 0;
      const dRight = at.col > rect.c2 ? at.col - rect.c2 : at.col < rect.c1 ? at.col - rect.c1 : 0;
      if (Math.abs(dDown) >= Math.abs(dRight)) setFillTo(dDown > 0 ? { ...rect, r2: at.row } : dDown < 0 ? { ...rect, r1: at.row } : rect);
      else setFillTo(dRight > 0 ? { ...rect, c2: at.col } : { ...rect, c1: at.col });
    } else if (state.kind === "resize-col") setResizePreview({ axis: "col", index: state.index!, size: Math.max(24, Math.min(1200, state.origin! + event.clientX - state.start!)) });
    else if (state.kind === "resize-row") setResizePreview({ axis: "row", index: state.index!, size: Math.max(16, Math.min(600, state.origin! + event.clientY - state.start!)) });
  }
  function onPointerUp() {
    const state = drag.current;
    drag.current = null;
    if (!state || !sheet) return;
    if (state.kind === "fill" && fillTo && (fillTo.r1 !== rect.r1 || fillTo.r2 !== rect.r2 || fillTo.c1 !== rect.c1 || fillTo.c2 !== rect.c2)) fill(rect, fillTo);
    setFillTo(null);
    if ((state.kind === "resize-col" || state.kind === "resize-row") && resizePreview) {
      const axis = resizePreview.axis;
      // Resizing one of several selected columns resizes them all.
      const whole = axis === "col" ? rect.r1 === 0 && rect.r2 === sheet.rows - 1 : rect.c1 === 0 && rect.c2 === sheet.cols - 1;
      const [low, high] = axis === "col" ? [rect.c1, rect.c2] : [rect.r1, rect.r2];
      const indexes = whole && resizePreview.index >= low && resizePreview.index <= high ? Array.from({ length: high - low + 1 }, (_, index) => low + index) : [resizePreview.index];
      change([{ op: "size", sheet: sheet.id, axis, sizes: Object.fromEntries(indexes.map((index) => [String(index), Math.round(resizePreview.size)])) }]);
      setResizePreview(null);
    }
    if (state.kind === "point") window.requestAnimationFrame(() => { const input = editing?.from === "bar" ? bar.current : editor.current; input?.focus(); input?.setSelectionRange(caretRef.current, caretRef.current); });
  }
  function autoFit(axis: "col", index: number) {
    if (!sheet || !calc) return;
    let widest = 40;
    const canvas = document.createElement("canvas").getContext("2d");
    if (!canvas) return;
    canvas.font = "13px system-ui, sans-serif";
    for (const key of Object.keys(sheet.cells)) {
      const [row, col] = parseGridCellKey(key)!;
      if (col !== index) continue;
      widest = Math.max(widest, canvas.measureText(calc.display(sheet.id, row, col)).width + 16);
    }
    change([{ op: "size", sheet: sheet.id, axis, sizes: { [String(index)]: Math.min(600, Math.ceil(widest)) } }]);
  }

  // Menu choices run after the menu closes, against the selection as it is then.
  const act = useRef({ copySelection, pasteText, insert, remove, clearSelection, sort, freeze, autoFit });
  act.current = { copySelection, pasteText, insert, remove, clearSelection, sort, freeze, autoFit };
  function contextMenu(event: React.MouseEvent<HTMLDivElement>) {
    if (!sheet) return;
    const at = hit(event.clientX, event.clientY);
    if (!at) return;
    event.preventDefault();
    const inside = at.row >= rect.r1 && at.row <= rect.r2 && at.col >= rect.c1 && at.col <= rect.c2;
    let next: Selection | null = null;
    if (at.inColHeader && !at.inRowHeader && (at.col < rect.c1 || at.col > rect.c2 || rect.r1 !== 0 || rect.r2 !== sheet.rows - 1)) next = { anchor: { row: 0, col: at.col }, focus: { row: sheet.rows - 1, col: at.col } };
    else if (at.inRowHeader && !at.inColHeader && (at.row < rect.r1 || at.row > rect.r2 || rect.c1 !== 0 || rect.c2 !== sheet.cols - 1)) next = { anchor: { row: at.row, col: 0 }, focus: { row: at.row, col: sheet.cols - 1 } };
    else if (!inside && !at.inColHeader && !at.inRowHeader) next = { anchor: { row: at.row, col: at.col }, focus: { row: at.row, col: at.col } };
    if (next) setSelection(next);
    const target = next ? rectOf(next) : rect;
    const point = next?.anchor || active;
    const rowsLabel = target.r2 > target.r1 ? `${target.r2 - target.r1 + 1} rows` : "row";
    const colsLabel = target.c2 > target.c1 ? `${target.c2 - target.c1 + 1} columns` : "column";
    const items: ClusterActionMenuItem[] = [
      { id: "cut", label: "Cut", icon: "copy", disabled: !editable, shortcut: "Mod+X", onSelect: () => act.current.copySelection(true) },
      { id: "copy", label: "Copy", icon: "copy", shortcut: "Mod+C", onSelect: () => act.current.copySelection(false) },
      { id: "paste", label: "Paste", icon: "copy", disabled: !editable, shortcut: "Mod+V", onSelect: () => void navigator.clipboard?.readText().then((text) => act.current.pasteText(text)).catch(() => showToast({ tone: "info", title: "Press Ctrl+V to paste", duration: 2500 })) },
      ...(editable ? [
        { id: "row-above", label: `Insert ${rowsLabel} above`, icon: "plus", separatorBefore: true, onSelect: () => act.current.insert("row", false) },
        { id: "row-below", label: `Insert ${rowsLabel} below`, icon: "plus", onSelect: () => act.current.insert("row", true) },
        { id: "col-left", label: `Insert ${colsLabel} left`, icon: "plus", onSelect: () => act.current.insert("col", false) },
        { id: "col-right", label: `Insert ${colsLabel} right`, icon: "plus", onSelect: () => act.current.insert("col", true) },
        { id: "delete-row", label: `Delete ${rowsLabel}`, icon: "trash", separatorBefore: true, onSelect: () => act.current.remove("row") },
        { id: "delete-col", label: `Delete ${colsLabel}`, icon: "trash", onSelect: () => act.current.remove("col") },
        { id: "clear", label: "Clear", icon: "eraser", separatorBefore: true, items: [
          { id: "clear-values", label: "Contents", onSelect: () => act.current.clearSelection("values") },
          { id: "clear-formats", label: "Formatting", onSelect: () => act.current.clearSelection("formats") },
          { id: "clear-all", label: "Everything", onSelect: () => act.current.clearSelection("all") },
        ] },
        { id: "sort", label: "Sort", icon: "list", items: [
          { id: "sort-asc", label: `By column ${gridColumnName(point.col)}, A to Z`, onSelect: () => act.current.sort(false) },
          { id: "sort-desc", label: `By column ${gridColumnName(point.col)}, Z to A`, onSelect: () => act.current.sort(true) },
        ] },
        { id: "freeze", label: "Freeze", icon: "lock", items: [
          { id: "freeze-row", label: `Up to row ${point.row + 1}`, onSelect: () => act.current.freeze(point.row + 1, fCols) },
          { id: "freeze-col", label: `Up to column ${gridColumnName(point.col)}`, onSelect: () => act.current.freeze(fRows, point.col + 1) },
          { id: "freeze-none", label: "Unfreeze", disabled: !fRows && !fCols, onSelect: () => act.current.freeze(0, 0) },
        ] },
        ...(at.inColHeader ? [{ id: "fit", label: "Fit column to its text", icon: "fullscreen" as const, onSelect: () => act.current.autoFit("col", at.col) }] : []),
      ] as ClusterActionMenuItem[] : []),
    ];
    showClusterMenu({ x: event.clientX, y: event.clientY }, event.target as HTMLElement, gridRangeLabel(target.r1, target.c1, target.r2, target.c2), items);
  }

  // ----- Drawing -----
  type Pane = { key: string; left: number; top: number; width: number; height: number; xOffset: number; yOffset: number; rows: [number, number]; cols: [number, number] };
  const panes: Pane[] = [];
  if (sheet) {
    const visibleCols = (from: number, width: number, minimum: number): [number, number] => [Math.max(minimum, locate(cols, from)), Math.min(sheet.cols - 1, locate(cols, from + width))];
    const visibleRows = (from: number, height: number, minimum: number): [number, number] => [Math.max(minimum, locate(rows, from)), Math.min(sheet.rows - 1, locate(rows, from + height))];
    const bodyCols = visibleCols(frozenW + scroll.left, bodyW, fCols), bodyRows = visibleRows(frozenH + scroll.top, bodyH, fRows);
    panes.push({ key: "body", left: HEADER_W + frozenW, top: HEADER_H + frozenH, width: bodyW, height: bodyH, xOffset: frozenW + scroll.left, yOffset: frozenH + scroll.top, rows: bodyRows, cols: bodyCols });
    if (fCols) panes.push({ key: "left", left: HEADER_W, top: HEADER_H + frozenH, width: frozenW, height: bodyH, xOffset: 0, yOffset: frozenH + scroll.top, rows: bodyRows, cols: [0, fCols - 1] });
    if (fRows) panes.push({ key: "top", left: HEADER_W + frozenW, top: HEADER_H, width: bodyW, height: frozenH, xOffset: frozenW + scroll.left, yOffset: 0, rows: [0, fRows - 1], cols: bodyCols });
    if (fRows && fCols) panes.push({ key: "corner", left: HEADER_W, top: HEADER_H, width: frozenW, height: frozenH, xOffset: 0, yOffset: 0, rows: [0, fRows - 1], cols: [0, fCols - 1] });
  }
  const colW = (col: number) => resizePreview?.axis === "col" && resizePreview.index === col ? resizePreview.size : cols[col + 1] - cols[col];
  const rowH = (row: number) => resizePreview?.axis === "row" && resizePreview.index === row ? resizePreview.size : rows[row + 1] - rows[row];
  const box = (pane: Pane, target: Rect, inset = 0): CSSProperties | null => {
    if (!sheet) return null;
    const r2 = Math.min(target.r2, sheet.rows - 1), c2 = Math.min(target.c2, sheet.cols - 1);
    if (target.r1 > pane.rows[1] || target.c1 > pane.cols[1] || r2 < pane.rows[0] || c2 < pane.cols[0]) return null;
    const left = cols[target.c1] - pane.xOffset, top = rows[target.r1] - pane.yOffset;
    return { left: left + inset, top: top + inset, width: cols[c2 + 1] - cols[target.c1] - inset * 2, height: rows[r2 + 1] - rows[target.r1] - inset * 2 };
  };

  function renderCells(pane: Pane) {
    if (!sheet || !calc) return null;
    const out: ReactNode[] = [];
    const lines: ReactNode[] = [];
    for (let col = pane.cols[0]; col <= pane.cols[1]; col += 1) lines.push(<i key={`c${col}`} className="grid-view__vline" style={{ left: cols[col + 1] - pane.xOffset - 1 }} />);
    for (let row = pane.rows[0]; row <= pane.rows[1]; row += 1) lines.push(<i key={`r${row}`} className="grid-view__hline" style={{ top: rows[row + 1] - pane.yOffset - 1 }} />);
    for (let row = pane.rows[0]; row <= pane.rows[1]; row += 1) {
      for (let col = pane.cols[0]; col <= pane.cols[1]; col += 1) {
        const cell = sheet.cells[gridCellKey(row, col)];
        if (!cell) continue;
        if (editing && editing.row === row && editing.col === col && editing.from === "cell") continue;
        const value = cell.v ? calc.value(sheet.id, row, col) : null;
        const text = cell.v ? formatGridValue(value, cell.s, cell.v) : "";
        const align = gridValueAlignment(value, cell.s);
        let width = cols[col + 1] - cols[col];
        // Text spills into empty cells beside it, like any spreadsheet.
        if (text && align === "left" && !cell.s?.wrap && typeof value === "string") {
          for (let next = col + 1; next <= Math.min(pane.cols[1] + 8, sheet.cols - 1) && !sheet.cells[gridCellKey(row, next)]?.v && next - col < 12; next += 1) width += cols[next + 1] - cols[next];
        }
        const spills = width > cols[col + 1] - cols[col];
        out.push(<div key={`${row}:${col}`} className="grid-view__cell" data-error={isGridError(value) || undefined} data-spill={spills || undefined}
          style={{ left: cols[col] - pane.xOffset, top: rows[row] - pane.yOffset, width: spills ? width : cols[col + 1] - cols[col], height: rows[row + 1] - rows[row], ...cellStyle(cell.s, align) }}
          title={isGridError(value) ? errorHelp(value.error) : undefined}>{text ? <span>{text}</span> : null}</div>);
      }
    }
    const selectionBox = box(pane, rect);
    const activeBox = box(pane, { r1: active.row, c1: active.col, r2: active.row, c2: active.col });
    const fillBox = fillTo ? box(pane, fillTo) : null;
    const many = rect.r1 !== rect.r2 || rect.c1 !== rect.c2;
    const handle = !editing && editable ? box(pane, { r1: rect.r2, c1: rect.c2, r2: rect.r2, c2: rect.c2 }) : null;
    return <>
      {lines}
      {out}
      {formulaRefs.map((ref, index) => { const at = box(pane, { r1: ref.r1, c1: ref.c1, r2: ref.r2 < 0 ? sheet.rows - 1 : ref.r2, c2: ref.c2 < 0 ? sheet.cols - 1 : ref.c2 }); return at ? <div key={`ref${index}`} className="grid-view__ref" data-tone={index % 6} style={at} /> : null; })}
      {remoteRects.map(({ person, rect: other }) => { const at = box(pane, other); return at ? <div key={`p${person.clientId || person.userId}`} className="grid-view__remote" style={{ ...at, "--person-color": collaborationColor(person.userId) } as CSSProperties}><b>{person.userName}</b></div> : null; })}
      {many && selectionBox ? <div className="grid-view__selection" style={selectionBox} /> : null}
      {activeBox ? <div className="grid-view__active" style={activeBox} /> : null}
      {fillBox ? <div className="grid-view__fill" style={fillBox} /> : null}
      {handle && pane.key === paneOf(rect.r2, rect.c2) ? <div className="grid-editor__fill-handle" style={{ left: Number(handle.left) + Number(handle.width) - 4, top: Number(handle.top) + Number(handle.height) - 4 }} title="Drag to fill" /> : null}
    </>;
  }
  function paneOf(row: number, col: number) { return row < fRows ? (col < fCols ? "corner" : "top") : (col < fCols ? "left" : "body"); }

  function renderHeaders() {
    if (!sheet) return null;
    const colHeads: ReactNode[] = [], rowHeads: ReactNode[] = [];
    const wholeRows = rect.c1 === 0 && rect.c2 === sheet.cols - 1, wholeCols = rect.r1 === 0 && rect.r2 === sheet.rows - 1;
    const headCols = (from: number, to: number, xOffset: number, base: number) => {
      for (let col = from; col <= to; col += 1) {
        const left = base + cols[col] - xOffset;
        colHeads.push(<div key={`h${col}`} className="grid-view__colhead" data-on={col >= rect.c1 && col <= rect.c2 || undefined} data-whole={wholeCols && col >= rect.c1 && col <= rect.c2 || undefined}
          style={{ left, width: colW(col) }}>{gridColumnName(col)}</div>);
      }
    };
    const headRows = (from: number, to: number, yOffset: number, base: number) => {
      for (let row = from; row <= to; row += 1) {
        rowHeads.push(<div key={`r${row}`} className="grid-view__rowhead" data-on={row >= rect.r1 && row <= rect.r2 || undefined} data-whole={wholeRows && row >= rect.r1 && row <= rect.r2 || undefined}
          style={{ top: base + rows[row] - yOffset, height: rowH(row) }}>{row + 1}</div>);
      }
    };
    const body = panes[0];
    if (body) { headCols(body.cols[0], body.cols[1], body.xOffset, frozenW); headRows(body.rows[0], body.rows[1], body.yOffset, frozenH); }
    if (fCols) headCols(0, fCols - 1, 0, 0);
    if (fRows) headRows(0, fRows - 1, 0, 0);
    return <>
      <div className="grid-view__colheads" style={{ left: HEADER_W, width: size.width - HEADER_W }}>{colHeads}</div>
      <div className="grid-view__rowheads" style={{ top: HEADER_H, height: size.height - HEADER_H }}>{rowHeads}</div>
      <div className="grid-view__corner" title="Select all" />
      {fRows ? <i className="grid-view__freeze-line" data-axis="row" style={{ top: HEADER_H + frozenH - 1 }} /> : null}
      {fCols ? <i className="grid-view__freeze-line" data-axis="col" style={{ left: HEADER_W + frozenW - 1 }} /> : null}
      {resizePreview ? <i className="grid-view__resize-guide" data-axis={resizePreview.axis} style={resizePreview.axis === "col"
        ? { left: HEADER_W + (resizePreview.index < fCols ? cols[resizePreview.index] : cols[resizePreview.index] - scroll.left) + resizePreview.size }
        : { top: HEADER_H + (resizePreview.index < fRows ? rows[resizePreview.index] : rows[resizePreview.index] - scroll.top) + resizePreview.size }} /> : null}
    </>;
  }

  // Where the in-cell editor sits.
  const editorBox = (() => {
    if (!editing || editing.from !== "cell" || !sheet || editing.row >= sheet.rows || editing.col >= sheet.cols) return null;
    const left = HEADER_W + (editing.col < fCols ? cols[editing.col] : cols[editing.col] - scroll.left);
    const top = HEADER_H + (editing.row < fRows ? rows[editing.row] : rows[editing.row] - scroll.top);
    const lines = editing.text.split("\n");
    const longest = Math.max(...lines.map((line) => line.length));
    return { left, top, minWidth: cols[editing.col + 1] - cols[editing.col], width: Math.min(560, Math.max(cols[editing.col + 1] - cols[editing.col], longest * 7.6 + 18)), minHeight: rows[editing.row + 1] - rows[editing.row], height: Math.max(rows[editing.row + 1] - rows[editing.row], lines.length * 18 + 8) };
  })();

  // Sum, average and count of what's selected.
  const summary = useMemo(() => {
    if (!sheet || !calc || (rect.r1 === rect.r2 && rect.c1 === rect.c2)) return null;
    let sum = 0, count = 0, filledCount = 0;
    for (const key of Object.keys(sheet.cells)) {
      const [row, col] = parseGridCellKey(key)!;
      if (row < rect.r1 || row > rect.r2 || col < rect.c1 || col > rect.c2 || !sheet.cells[key].v) continue;
      filledCount += 1;
      const value = calc.value(sheet.id, row, col);
      if (typeof value === "number") { sum += value; count += 1; }
    }
    return { sum, count, filledCount };
  }, [calc, activeSheetId, rect.r1, rect.c1, rect.r2, rect.c2]);

  const syncLabel = readOnlyDoc ? "View only" : sync.state === "loading" ? "Loading…" : sync.state === "sending" ? "Saving…" : sync.state === "offline" ? "Offline, will save when back" : sync.state === "error" ? "Not saved" : sync.state === "readonly" || !editable ? "View only" : "Saved";
  const activeRaw = editing ? editing.text : cellRaw(active.row, active.col);
  const activeFormat = activeStyle?.fmt || "general";
  const fontColors = useMemo(() => ["#111827", "#6b7280", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#2563eb", "#7c3aed", "#db2777"], []);
  const paletteColors = (palettes || []).flatMap((entry) => entry.palette.colors.map((color) => color.hex)).filter((hex, index, all) => all.indexOf(hex) === index).slice(0, 20);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: PointerEvent) => { if (!(event.target as Element | null)?.closest?.(".grid-editor__menu-anchor")) setMenu(null); };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopImmediatePropagation(); setMenu(null); } };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("pointerdown", onDown, true); window.removeEventListener("keydown", onKey, true); };
  }, [menu]);

  function close() {
    if (editing) commit();
    onClose?.();
  }

  const toolButton = (label: string, content: ReactNode, onClick: () => void, options: { pressed?: boolean; disabled?: boolean; keys?: string } = {}) =>
    <button type="button" title={tip(label, options.keys)} aria-label={label} aria-pressed={options.pressed} disabled={options.disabled || !editable} onMouseDown={(event) => event.preventDefault()} onClick={onClick}>{content}</button>;
  const swatches = (colors: string[], apply: (hex: string | null) => void, noneLabel: string) => <div className="grid-editor__swatches" role="listbox" aria-label="Colors">
    <button type="button" className="grid-editor__swatch-none" onClick={() => { apply(null); setMenu(null); }}>{noneLabel}</button>
    <div>{colors.map((hex) => <button key={hex} type="button" style={{ background: hex }} aria-label={hex} title={hex.toUpperCase()} onClick={() => { apply(hex); setMenu(null); }} />)}</div>
    {paletteColors.length ? <><small>Palettes</small><div>{paletteColors.map((hex) => <button key={`p${hex}`} type="button" style={{ background: hex }} aria-label={hex} title={hex.toUpperCase()} onClick={() => { apply(hex); setMenu(null); }} />)}</div></> : null}
    <label className="grid-editor__swatch-custom">Custom <input type="color" defaultValue="#2563eb" onChange={(event) => { event.currentTarget.dataset.value = event.target.value; }} onBlur={(event) => { const value = event.currentTarget.dataset.value; if (value) { apply(value); setMenu(null); } }} /></label>
  </div>;

  if (!doc || !sheet || !calc) {
    return <article ref={root} className={`pj-notes__doc grid-editor ${className}`.trim()}>
      <header className="pj-notes__bar">
        {onClose ? <ClusterIconButton size="compact" label={closeLabel} onClick={onClose}><ClusterIcon name="chevron-left" /></ClusterIconButton> : null}
        <div className="pj-notes__title" />
        <span className="pj-notes__state" data-state={sync.state}>{syncLabel}</span>
      </header>
      <p className="grid-editor__empty">{sync.error || "Loading grid…"}</p>
    </article>;
  }

  return <article ref={root} className={`pj-notes__doc grid-editor ${className}`.trim()} data-grid-id={id}>
    <header className="pj-notes__bar">
      {onClose ? <ClusterIconButton size="compact" label={closeLabel} onClick={close}><ClusterIcon name="chevron-left" /></ClusterIconButton> : null}
      <div className="pj-notes__title">{readOnlyDoc ? null : <ClusterTextInput value={sync.title} readOnly={!editable} onChange={(event) => sync.rename(event.target.value)} placeholder="Untitled grid" aria-label="Grid name"
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); root.current?.querySelector<HTMLElement>(".grid-view")?.focus(); } }} />}</div>
      <span className="pj-notes__state" data-state={sync.state === "live" ? "live" : sync.state === "sending" ? "sending" : sync.state}>{syncLabel}</span>
      {others.length ? <span className="pj-notes__people">{others.slice(0, 6).map((person) => <button type="button" key={`${person.userId}-${person.clientId}`} title={`${person.userName}${person.editing ? " is editing" : " is looking"} · go to`}
        style={{ background: collaborationColor(person.userId), "--person-color": collaborationColor(person.userId) } as CSSProperties}
        onClick={() => { const found = remoteRects.find((entry) => entry.person === person); if (found) select({ anchor: { row: found.rect.r1, col: found.rect.c1 }, focus: { row: found.rect.r1, col: found.rect.c1 } }); }}><PersonPicture userId={person.userId} name={person.userName} /></button>)}</span> : null}
      <button type="button" className="pj-notes__comments" title="Find (Ctrl+F)" aria-label="Find" aria-pressed={finding !== null} onClick={() => setFinding(finding === null ? "" : null)}><ClusterIcon name="search" /></button>
      {!readOnlyDoc ? <button type="button" className="pj-notes__comments" title="Download or import" aria-label="Download or import" onClick={(event) => showClusterMenu({ x: event.clientX, y: event.clientY }, event.currentTarget, "File", [
        { id: "xlsx", label: "Download as Excel (.xlsx)", icon: "download", onSelect: downloadXlsx },
        { id: "csv", label: `Download “${sheet.name}” as CSV`, icon: "download", onSelect: downloadCsv },
        ...(editable ? [{ id: "import", label: "Import CSV into a new sheet…", icon: "upload" as const, separatorBefore: true, onSelect: () => fileInput.current?.click() }] : []),
      ])}><ClusterIcon name="download" /></button> : null}
      {editable && onDelete ? <ClusterButton size="compact" variant={confirmDelete ? "danger" : "quiet"} onClick={() => void moveToTrash()} onBlur={() => setConfirmDelete(false)} aria-label="Move grid to Trash">{confirmDelete ? "Move to Trash?" : <ClusterIcon name="trash" />}</ClusterButton> : null}
      {editable && !readOnlyDoc ? <ShareButton itemId={id} /> : null}
      <input ref={fileInput} type="file" hidden accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values" onChange={(event) => { const file = event.target.files?.[0]; if (file) void importFile(file); event.target.value = ""; }} />
    </header>
    {sync.error && sync.state !== "loading" ? <p className="grid-editor__error" role="alert">{sync.error}</p> : null}
    {editable ? <div className="pj-notes__ribbon"><div className="pj-notes__tools" aria-label="Formatting">
      {toolButton("Undo", <LibraryIcon set="tabler" name="arrow-back-up" />, sync.undo, { disabled: !sync.canUndo, keys: "Mod+Z" })}
      {toolButton("Redo", <LibraryIcon set="tabler" name="arrow-forward-up" />, sync.redo, { disabled: !sync.canRedo, keys: "Mod+Y" })}
      <i className="pj-notes__sep" aria-hidden="true" />
      <button type="button" className="pj-notes__block grid-editor__format" title="Number format" aria-label="Number format" onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => showClusterMenu({ x: event.currentTarget.getBoundingClientRect().left, y: event.currentTarget.getBoundingClientRect().bottom + 4 }, event.currentTarget, "Number format",
          FORMAT_LABELS.map(([value, label, example]) => ({ id: value, label, description: example, checked: activeFormat === value, onSelect: () => styleSelection({ fmt: value === "general" ? null : value }) })))}>
        {FORMAT_LABELS.find(([value]) => value === activeFormat)?.[1] || "Automatic"}<ClusterIcon name="chevron-down" />
      </button>
      {toolButton("Currency", <LibraryIcon set="tabler" name="currency-dollar" />, () => styleSelection({ fmt: activeFormat === "currency" ? null : "currency" }), { pressed: activeFormat === "currency" })}
      {toolButton("Percent", <LibraryIcon set="tabler" name="percentage" />, () => styleSelection({ fmt: activeFormat === "percent" ? null : "percent" }), { pressed: activeFormat === "percent" })}
      {toolButton("Fewer decimal places", <span className="grid-editor__glyph">.0←</span>, () => styleSelection({ dp: Math.max(0, (activeStyle?.dp ?? 2) - 1), ...(activeFormat === "general" ? { fmt: "number" } : {}) }))}
      {toolButton("More decimal places", <span className="grid-editor__glyph">.00→</span>, () => styleSelection({ dp: Math.min(10, (activeStyle?.dp ?? 2) + 1), ...(activeFormat === "general" ? { fmt: "number" } : {}) }))}
      <i className="pj-notes__sep" aria-hidden="true" />
      {toolButton("Bold", <b>B</b>, () => toggle("b"), { pressed: Boolean(activeStyle?.b), keys: "Mod+B" })}
      {toolButton("Italic", <i>I</i>, () => toggle("i"), { pressed: Boolean(activeStyle?.i), keys: "Mod+I" })}
      {toolButton("Underline", <u>U</u>, () => toggle("u"), { pressed: Boolean(activeStyle?.u), keys: "Mod+U" })}
      {toolButton("Strikethrough", <s>S</s>, () => toggle("s"), { pressed: Boolean(activeStyle?.s) })}
      <span className="grid-editor__menu-anchor">
        {toolButton("Text color", <span className="grid-editor__color-glyph" style={{ "--swatch": activeStyle?.color || "currentColor" } as CSSProperties}>A</span>, () => setMenu(menu === "color" ? null : "color"), { pressed: menu === "color" })}
        {menu === "color" ? swatches(fontColors, (hex) => styleSelection({ color: hex }), "Automatic") : null}
      </span>
      <span className="grid-editor__menu-anchor">
        {toolButton("Fill color", <LibraryIcon set="tabler" name="paint" />, () => setMenu(menu === "fill" ? null : "fill"), { pressed: menu === "fill" })}
        {menu === "fill" ? swatches(FILL_COLORS, (hex) => styleSelection({ fill: hex }), "No fill") : null}
      </span>
      {toolButton("Borders", <LibraryIcon set="tabler" name="border-all" />, (() => {
        const all = activeStyle?.bd === "trbl";
        return () => styleSelection({ bd: all ? null : "trbl" });
      })(), { pressed: activeStyle?.bd === "trbl" })}
      <i className="pj-notes__sep" aria-hidden="true" />
      {toolButton("Align left", <LibraryIcon set="tabler" name="align-left" />, () => styleSelection({ h: activeStyle?.h === "left" ? null : "left" }), { pressed: activeStyle?.h === "left" })}
      {toolButton("Align center", <LibraryIcon set="tabler" name="align-center" />, () => styleSelection({ h: activeStyle?.h === "center" ? null : "center" }), { pressed: activeStyle?.h === "center" })}
      {toolButton("Align right", <LibraryIcon set="tabler" name="align-right" />, () => styleSelection({ h: activeStyle?.h === "right" ? null : "right" }), { pressed: activeStyle?.h === "right" })}
      {toolButton("Wrap text", <LibraryIcon set="tabler" name="text-wrap" />, () => toggle("wrap"), { pressed: Boolean(activeStyle?.wrap) })}
      <i className="pj-notes__sep" aria-hidden="true" />
      {toolButton("Sum", <LibraryIcon set="tabler" name="sum" />, () => autoSum("SUM"))}
      <button type="button" title="Insert a function" aria-label="Insert a function" onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => showClusterMenu({ x: event.currentTarget.getBoundingClientRect().left, y: event.currentTarget.getBoundingClientRect().bottom + 4 }, event.currentTarget, "Functions", [
          ...["SUM", "AVERAGE", "COUNT", "MIN", "MAX"].map((name) => ({ id: name, label: name, description: GRID_FUNCTION_HELP.find((entry) => entry.name === name)?.about, onSelect: () => autoSum(name) })),
          { id: "more", label: "More functions", separatorBefore: true, items: GRID_FUNCTION_HELP.filter((entry) => !["SUM", "AVERAGE", "COUNT", "MIN", "MAX"].includes(entry.name)).map((entry) => ({ id: entry.name, label: entry.name, description: entry.about, onSelect: () => startEdit("edit", `=${entry.name}(`) })) },
        ])}><LibraryIcon set="tabler" name="math-function" /></button>
      {toolButton("Sort A to Z", <LibraryIcon set="tabler" name="sort-ascending-letters" />, () => sort(false))}
      {toolButton("Sort Z to A", <LibraryIcon set="tabler" name="sort-descending-letters" />, () => sort(true))}
      {toolButton(fRows || fCols ? "Unfreeze" : "Freeze the top row", <LibraryIcon set="tabler" name="freeze-row" />, () => fRows || fCols ? freeze(0, 0) : freeze(1, 0), { pressed: Boolean(fRows || fCols) })}
    </div></div> : null}
    <div className="grid-editor__bar">
      <ClusterTextInput className="grid-editor__name" aria-label="Cell or range" defaultValue={gridRangeLabel(rect.r1, rect.c1, rect.r2, rect.c2)} key={presenceKey}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          const [start, end] = event.currentTarget.value.toUpperCase().split(":");
          const from = parseGridAddress(start || ""), to = end ? parseGridAddress(end) : from;
          if (from && to) { select({ anchor: from, focus: to }); root.current?.querySelector<HTMLElement>(".grid-view")?.focus(); }
          else showToast({ tone: "info", title: "Type a cell like B4, or a range like A1:C10", duration: 2500 });
        }} />
      <span className="grid-editor__fx" aria-hidden="true">fx</span>
      <input ref={bar} className="grid-editor__formula" aria-label="Cell contents" spellCheck={false} readOnly={!editable}
        value={activeRaw.replace(/\n/g, " ⏎ ")}
        onFocus={() => { if (editable && !editing) setEditing({ row: active.row, col: active.col, text: cellRaw(active.row, active.col), from: "bar", mode: "edit" }); else if (editing) setEditing({ ...editing, from: "bar", mode: "edit" }); }}
        onChange={(event) => { caretRef.current = event.target.selectionStart ?? event.target.value.length; if (editing) setEditing({ ...editing, text: event.target.value.replace(/ ⏎ /g, "\n"), from: "bar", mode: "edit" }); }}
        onKeyDown={onEditorKey} onSelect={(event) => { caretRef.current = event.currentTarget.selectionStart ?? 0; }}
        onBlur={() => { if (editing?.from === "bar" && !drag.current) commit(); }} />
    </div>
    {enclosing && editing ? <div className="grid-editor__hint" role="status"><b>{enclosing.name}</b>({enclosing.args}) · {enclosing.about}</div> : null}
    {finding !== null ? <form className="grid-editor__find" onSubmit={(event) => { event.preventDefault(); findNext(finding); }}>
      <ClusterTextInput autoFocus value={finding} placeholder="Find in this sheet" aria-label="Find in this sheet" onChange={(event) => setFinding(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); setFinding(null); root.current?.querySelector<HTMLElement>(".grid-view")?.focus(); } if (event.key === "Enter" && event.shiftKey) { event.preventDefault(); findNext(finding, true); } }} />
      <ClusterIconButton size="compact" label="Previous match" onClick={() => findNext(finding, true)}><ClusterIcon name="chevron-up" /></ClusterIconButton>
      <ClusterIconButton size="compact" label="Next match" onClick={() => findNext(finding)}><ClusterIcon name="chevron-down" /></ClusterIconButton>
      <ClusterIconButton size="compact" label="Close find" onClick={() => setFinding(null)}><ClusterIcon name="close" /></ClusterIconButton>
    </form> : null}
    <div ref={viewport} className="grid-view" tabIndex={0} role="grid" aria-label={`${sheet.name}, ${gridRangeLabel(rect.r1, rect.c1, rect.r2, rect.c2)} selected`} aria-rowcount={sheet.rows} aria-colcount={sheet.cols}
      aria-readonly={!editable} onScroll={onScroll} onKeyDown={onGridKey}>
      <div className="grid-view__sizer" style={{ width: HEADER_W + totalW + 40, height: HEADER_H + totalH + 40 }}>
        <div ref={stage} className="grid-view__stage" style={{ width: size.width, height: size.height }}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onContextMenu={contextMenu}
          onMouseDown={(event) => { if (editing && !(event.target as HTMLElement).closest(".grid-editor__cell-input")) event.preventDefault(); }}
          onDoubleClick={(event) => {
            const at = hit(event.clientX, event.clientY);
            if (!at || !editable) return;
            if (at.inColHeader && !at.inRowHeader) { const edge = edgeNear(at, "col"); if (edge !== null) autoFit("col", edge); return; }
            if (at.inColHeader || at.inRowHeader || (event.target as HTMLElement).closest(".grid-editor__cell-input, .grid-editor__fill-handle")) return;
            setSelection({ anchor: { row: at.row, col: at.col }, focus: { row: at.row, col: at.col } });
            setEditing({ row: at.row, col: at.col, text: cellRaw(at.row, at.col), from: "cell", mode: "edit" });
          }}>
          {panes.map((pane) => <div key={pane.key} className="grid-view__pane" data-pane={pane.key} style={{ left: pane.left, top: pane.top, width: pane.width, height: pane.height }}>{renderCells(pane)}</div>)}
          {renderHeaders()}
          <div className="grid-view__sr" aria-live="polite">{gridAddress(active.row, active.col)} {calc.display(sheet.id, active.row, active.col)}</div>
          {editorBox && editing ? <div className="grid-editor__cell-input" style={{ left: editorBox.left, top: editorBox.top }}>
            <textarea ref={editor} aria-label={`Edit ${gridAddress(editing.row, editing.col)}`} spellCheck={false} value={editing.text}
              style={{ width: editorBox.width, minWidth: editorBox.minWidth, height: editorBox.height, ...cellStyle(sheet.cells[gridCellKey(editing.row, editing.col)]?.s, "left"), boxShadow: undefined }}
              onChange={(event) => { caretRef.current = event.target.selectionStart ?? event.target.value.length; setEditing({ ...editing, text: event.target.value }); setSuggestIndex(0); }}
              onKeyDown={onEditorKey} onSelect={(event) => { caretRef.current = event.currentTarget.selectionStart ?? 0; }}
              onBlur={(event) => { if (!drag.current && !(event.relatedTarget as HTMLElement | null)?.closest?.(".grid-editor__suggest, .grid-editor__formula")) commit(); }} />
            {suggestions.length ? <ul className="grid-editor__suggest" role="listbox" aria-label="Functions">
              {suggestions.map((entry, index) => <li key={entry.name} role="option" aria-selected={index === suggestIndex}><button type="button" tabIndex={-1} onMouseDown={(event) => { event.preventDefault(); acceptSuggestion(entry.name); }}><b>{entry.name}</b><small>{entry.about}</small></button></li>)}
            </ul> : null}
          </div> : null}
        </div>
      </div>
    </div>
    <footer className="grid-editor__foot">
      <div className="grid-editor__tabs" role="tablist" aria-label="Sheets">
        {doc.sheets.map((entry) => renaming === entry.id
          ? <input key={entry.id} className="grid-editor__tab-rename" autoFocus defaultValue={entry.name} aria-label="Sheet name" maxLength={100}
            onBlur={(event) => renameSheet(entry, event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setRenaming(null); }} />
          : <button key={entry.id} type="button" role="tab" aria-selected={entry.id === activeSheetId} className="grid-editor__tab" style={entry.color ? { "--tab-color": entry.color } as CSSProperties : undefined}
            onClick={() => { if (editing) commit(); setSheetId(entry.id); setSelection({ anchor: { row: 0, col: 0 }, focus: { row: 0, col: 0 } }); viewport.current?.scrollTo({ left: 0, top: 0 }); }}
            onDoubleClick={() => editable && setRenaming(entry.id)}
            onContextMenu={(event) => {
              event.preventDefault();
              if (!editable) return;
              showClusterMenu({ x: event.clientX, y: event.clientY }, event.currentTarget, entry.name, [
                { id: "rename", label: "Rename", icon: "pen", onSelect: () => setRenaming(entry.id) },
                { id: "duplicate", label: "Duplicate", icon: "copy", onSelect: () => addSheet(entry) },
                { id: "color", label: "Color", icon: "palette", items: [
                  { id: "none", label: "No color", onSelect: () => change([{ op: "sheetColor", sheet: entry.id, color: null }]) },
                  ...["#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#ec4899"].map((hex) => ({ id: hex, label: hex.toUpperCase(), checked: entry.color === hex, onSelect: () => change([{ op: "sheetColor", sheet: entry.id, color: hex }]) })),
                ] },
                { id: "left", label: "Move left", icon: "chevron-left", disabled: doc.sheets[0].id === entry.id, onSelect: () => moveSheet(entry, -1) },
                { id: "right", label: "Move right", icon: "chevron-right", disabled: doc.sheets[doc.sheets.length - 1].id === entry.id, onSelect: () => moveSheet(entry, 1) },
                { id: "delete", label: "Delete", icon: "trash", danger: true, separatorBefore: true, disabled: doc.sheets.length <= 1, onSelect: () => void deleteSheet(entry) },
              ]);
            }}>{entry.name}</button>)}
        {editable ? <ClusterIconButton size="compact" label="Add a sheet" onClick={() => addSheet()}><ClusterIcon name="plus" /></ClusterIconButton> : null}
      </div>
      {summary && summary.filledCount ? <div className="grid-editor__summary" aria-live="polite">
        {summary.count ? <><span>Sum <b>{formatGridValue(summary.sum)}</b></span><span>Average <b>{formatGridValue(Number((summary.sum / summary.count).toPrecision(12)))}</b></span></> : null}
        <span>Count <b>{summary.filledCount}</b></span>
      </div> : null}
      {editable && active.row >= sheet.rows - 5 && sheet.rows < GRID_MAX_ROWS ? <ClusterButton size="compact" variant="quiet" onClick={() => addRowsAtEnd()}>Add 100 rows</ClusterButton> : null}
    </footer>
  </article>;
}

function clampSelection(selection: Selection, sheet: GridSheet): Selection {
  const clamp = (point: Point) => ({ row: Math.max(0, Math.min(sheet.rows - 1, point.row)), col: Math.max(0, Math.min(sheet.cols - 1, point.col)) });
  const anchor = clamp(selection.anchor), focus = clamp(selection.focus);
  return anchor.row === selection.anchor.row && anchor.col === selection.anchor.col && focus.row === selection.focus.row && focus.col === selection.focus.col ? selection : { anchor, focus };
}

/** Every style setting turned off, so a pasted cell's look replaces the old one. */
function nullStyle(style?: GridCellStyle): GridStylePatch {
  const out: GridStylePatch = {};
  for (const key of ["b", "i", "u", "s", "h", "v", "color", "fill", "wrap", "fmt", "dp", "size", "bd"] as const) if (!style || style[key] === undefined) (out as Record<string, null>)[key] = null;
  return out;
}

function errorHelp(code: string) {
  switch (code) {
    case "#DIV/0!": return "Divided by zero or an empty cell";
    case "#VALUE!": return "A value is the wrong kind, like text where a number belongs";
    case "#REF!": return "Points at a cell, range or sheet that isn't there anymore";
    case "#NAME?": return "The formula has a name it doesn't know, or it isn't finished";
    case "#N/A": return "The value wasn't found";
    case "#NUM!": return "The number is too large, too small or not possible";
    case "#CYCLE!": return "The formula depends on its own cell";
    default: return code;
  }
}

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
/** The copied cells as an HTML table, so pasting into a document or another spreadsheet keeps the layout. */
function tableHtml(calc: GridCalculator, sheet: GridSheet, rect: Rect) {
  const rows: string[] = [];
  for (let row = rect.r1; row <= rect.r2; row += 1) {
    const cells: string[] = [];
    for (let col = rect.c1; col <= rect.c2; col += 1) {
      const style = sheet.cells[gridCellKey(row, col)]?.s;
      const css = [style?.b ? "font-weight:700" : "", style?.i ? "font-style:italic" : "", style?.color ? `color:${style.color}` : "", style?.fill ? `background:${style.fill}` : "", style?.h ? `text-align:${style.h}` : ""].filter(Boolean).join(";");
      cells.push(`<td${css ? ` style="${css}"` : ""}>${escapeHtml(calc.display(sheet.id, row, col))}</td>`);
    }
    rows.push(`<tr>${cells.join("")}</tr>`);
  }
  return `<table>${rows.join("")}</table>`;
}
/** Rows of text from a pasted HTML table (from a web page or another spreadsheet). */
function parseHtmlTable(html: string): string[][] | null {
  if (!/<table/i.test(html)) return null;
  try {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    const table = parsed.querySelector("table");
    if (!table) return null;
    const out: string[][] = [];
    for (const row of Array.from(table.querySelectorAll("tr")).slice(0, 20_000)) out.push(Array.from(row.querySelectorAll("td, th")).map((cell) => (cell.textContent || "").trim()));
    return out.length ? out : null;
  } catch { return null; }
}
