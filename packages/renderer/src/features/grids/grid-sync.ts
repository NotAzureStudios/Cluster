import { useCallback, useEffect, useRef, useState } from "react";
import {
  GRID_MAX_OPS_PER_EDIT, applyGridOps, parseGridCellKey, transformGridOps,
  type GridCellPatch, type GridDocument, type GridOp, type GridSheet, type GridStylePatch,
} from "@cluster/shared";
import { api, ApiError, isApiNetworkFailure } from "../../core/api";
import { useToolCollaboration } from "../collaboration";

export type GridSyncState = "loading" | "live" | "sending" | "offline" | "error" | "readonly";

type Snapshot = { ok: true; doc: GridDocument; title: string; seq: number; epoch: string };
type EditReply = { ok: true; seq: number; epoch: string; ops: GridOp[]; title?: string };
type Remote = { seq?: number; epoch?: string; ops?: GridOp[]; title?: string; clientId?: string; resync?: boolean };
type Pending = { editId: string; ops: GridOp[]; title?: string };

const newEditId = () => `e${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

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
  ops.push(...chunkCells(sheet.id, cells));
  if (sheet.colWidths) ops.push({ op: "size", sheet: sheet.id, axis: "col", sizes: { ...sheet.colWidths } });
  if (sheet.rowHeights) ops.push({ op: "size", sheet: sheet.id, axis: "row", sizes: { ...sheet.rowHeights } });
  if (sheet.freeze) ops.push({ op: "freeze", sheet: sheet.id, ...sheet.freeze });
  if (sheet.color) ops.push({ op: "sheetColor", sheet: sheet.id, color: sheet.color });
  return ops;
}

/** One big change as ops of at most 20,000 cells each. */
export function chunkCells(sheet: string, cells: Record<string, GridCellPatch>): GridOp[] {
  const keys = Object.keys(cells);
  const ops: GridOp[] = [];
  for (let start = 0; start < keys.length; start += 20_000) {
    ops.push({ op: "cells", sheet, cells: Object.fromEntries(keys.slice(start, start + 20_000).map((key) => [key, cells[key]])) });
  }
  return ops;
}

/**
 * One grid, edited live. Edits show at once and go to the server in order;
 * edits from others arrive through the grid's collaboration room and are
 * applied under ours. If anything goes missing, the grid reloads from the
 * server and our unsent edits go again on top.
 */
export function useGridSync(id: string | null, canEdit: boolean) {
  const [view, setView] = useState<{ doc: GridDocument; title: string } | null>(null);
  const [state, setStateValue] = useState<GridSyncState>("loading");
  const status = useRef<GridSyncState>("loading");
  const setState = (next: GridSyncState) => { status.current = next; setStateValue(next); };
  const titleTimer = useRef(0);
  const [error, setError] = useState("");
  const [editable, setEditable] = useState(canEdit);
  const live = useRef({
    confirmed: null as GridDocument | null, title: "", seq: 0, epoch: "",
    inflight: null as Pending | null, buffer: [] as GridOp[], bufferTitle: undefined as string | undefined,
    early: new Map<number, Remote>(), loaded: false, closed: false, resyncing: null as Promise<void> | null, gapTimer: 0,
    undo: [] as GridOp[][], redo: [] as GridOp[][],
  });
  const [, setHistoryTick] = useState(0);

  const show = useCallback(() => {
    const state = live.current;
    if (!state.confirmed) return;
    let doc = state.confirmed;
    if (state.inflight) doc = applyGridOps(doc, state.inflight.ops).doc;
    if (state.buffer.length) doc = applyGridOps(doc, state.buffer).doc;
    setView({ doc, title: state.bufferTitle ?? state.inflight?.title ?? state.title });
  }, []);

  const collab = useToolCollaboration("library", id || null, null, (event, payload) => {
    if (event === "ready") { if (live.current.loaded) void catchUp(); return; }
    if (event === "grid") receive(payload as Remote);
  });
  const clientId = collab.clientId;

  /** Others' edits and ours go into the grid strictly in number order. */
  function absorb(seq: number, ops: GridOp[], title: string | undefined, mine: boolean) {
    const state = live.current;
    if (!state.confirmed || seq <= state.seq) return;
    state.early.set(seq, { seq, ops, title, clientId: mine ? clientId : "" });
    while (state.early.has(state.seq + 1)) {
      const next = state.early.get(state.seq + 1)!;
      state.early.delete(state.seq + 1);
      state.confirmed = applyGridOps(state.confirmed!, next.ops || []).doc;
      state.seq += 1;
      if (next.title !== undefined) state.title = next.title;
      if (next.clientId !== clientId) {
        // Our edits not yet confirmed move over theirs, as the server will move them.
        if (state.inflight) state.inflight = { ...state.inflight, ops: transformGridOps(state.inflight.ops, next.ops || []) };
        state.buffer = transformGridOps(state.buffer, next.ops || []);
        state.undo = state.undo.map((entry) => transformGridOps(entry, next.ops || [])).filter((entry) => entry.length);
        state.redo = state.redo.map((entry) => transformGridOps(entry, next.ops || [])).filter((entry) => entry.length);
      }
    }
    if (state.early.size) {
      // Something was missed: ask for it if it doesn't turn up by itself.
      window.clearTimeout(state.gapTimer);
      state.gapTimer = window.setTimeout(() => { if (live.current.early.size) void catchUp(); }, 1500);
    }
    show();
  }

  function receive(payload: Remote) {
    const state = live.current;
    if (!state.loaded) return;
    if (payload?.resync) { void resync(); return; }
    if (typeof payload?.seq !== "number") return;
    if (payload.epoch && state.epoch && payload.epoch !== state.epoch) { void resync(); return; }
    // Our own edits are confirmed by the reply to sending them.
    if (payload.clientId === clientId) return;
    absorb(payload.seq, payload.ops || [], payload.title, false);
  }

  async function catchUp() {
    const state = live.current;
    if (!state.loaded || state.closed) return;
    try {
      const result = await api<{ seq: number; epoch: string; title: string; entries: Array<{ seq: number; ops: GridOp[]; clientId: string }> }>(
        `/api/library/${encodeURIComponent(id || "")}/grid/ops?${new URLSearchParams({ since: String(state.seq), epoch: state.epoch })}`, { offlineCopy: false });
      for (const entry of result.entries) {
        if (entry.clientId === clientId && state.inflight) continue;
        absorb(entry.seq, entry.ops, undefined, entry.clientId === clientId);
      }
      if (state.title !== result.title && !state.inflight && state.bufferTitle === undefined) { state.title = result.title; show(); }
      if (status.current === "offline") setState(editable ? "live" : "readonly");
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 409) await resync();
      else if (isApiNetworkFailure(reason)) setState("offline");
    }
  }

  async function resync() {
    const state = live.current;
    if (state.resyncing) return state.resyncing;
    state.resyncing = (async () => {
      // An edit on its way finishes first, so it isn't sent twice.
      while (state.inflight && !state.closed) await new Promise((resolve) => window.setTimeout(resolve, 120));
      const snapshot = await api<Snapshot>(`/api/library/${encodeURIComponent(id || "")}/grid`, { offlineCopy: false });
      state.confirmed = snapshot.doc;
      state.title = snapshot.title;
      state.seq = snapshot.seq;
      state.epoch = snapshot.epoch;
      state.early.clear();
      state.undo = [];
      state.redo = [];
      setHistoryTick((tick) => tick + 1);
      show();
      flush();
    })().catch((reason) => { setState(isApiNetworkFailure(reason) ? "offline" : "error"); setError(reason instanceof Error ? reason.message : "The grid didn't reload."); })
      .finally(() => { state.resyncing = null; });
    return state.resyncing;
  }

  function flush() {
    const state = live.current;
    if (!state.loaded || state.inflight || state.resyncing || (!state.buffer.length && state.bufferTitle === undefined)) return;
    const ops = state.buffer.slice(0, GRID_MAX_OPS_PER_EDIT);
    state.buffer = state.buffer.slice(ops.length);
    const pending: Pending = { editId: newEditId(), ops, ...(state.bufferTitle !== undefined && !state.buffer.length ? { title: state.bufferTitle } : {}) };
    if (pending.title !== undefined) state.bufferTitle = undefined;
    state.inflight = pending;
    setState("sending");
    void send(pending, 0);
  }

  async function send(pending: Pending, attempt: number): Promise<void> {
    const state = live.current;
    try {
      const reply = await api<EditReply>(`/api/library/${encodeURIComponent(id || "")}/grid`, {
        method: "POST", skipCacheInvalidation: true,
        body: JSON.stringify({ clientId, editId: pending.editId, epoch: state.epoch, baseSeq: state.seq, ops: pending.ops, ...(pending.title !== undefined ? { title: pending.title } : {}) }),
      });
      if (state.inflight?.editId !== pending.editId) return;
      state.inflight = null;
      absorb(reply.seq, reply.ops, pending.title !== undefined ? reply.title : undefined, true);
      setError("");
      setState("live");
      flush();
    } catch (reason) {
      if (state.closed) return;
      if (reason instanceof ApiError && reason.status === 409) {
        // The server moved on without us: reload and send again on top.
        state.inflight = null;
        state.buffer = [...pending.ops, ...state.buffer];
        if (pending.title !== undefined && state.bufferTitle === undefined) state.bufferTitle = pending.title;
        await resync();
        return;
      }
      if (reason instanceof ApiError && reason.status === 403) {
        state.inflight = null; state.buffer = []; state.bufferTitle = undefined;
        setEditable(false); setState("readonly"); setError("You can look at this grid but not change it.");
        await resync();
        return;
      }
      if (isApiNetworkFailure(reason) || (reason instanceof ApiError && reason.status >= 500)) {
        // Try the same edit again; the server applies each edit once.
        setState("offline");
        const wait = Math.min(15_000, 600 * 2 ** attempt);
        window.setTimeout(() => { if (!state.closed && state.inflight?.editId === pending.editId) void send(pending, attempt + 1); }, wait);
        return;
      }
      state.inflight = null;
      setState("error");
      setError(reason instanceof Error ? reason.message : "That change wasn't saved.");
      await resync();
    }
  }

  useEffect(() => {
    const state = live.current;
    state.closed = false;
    if (!id) return;
    api<Snapshot>(`/api/library/${encodeURIComponent(id || "")}/grid`).then((snapshot) => {
      if (state.closed) return;
      state.confirmed = snapshot.doc; state.title = snapshot.title; state.seq = snapshot.seq; state.epoch = snapshot.epoch;
      state.loaded = true;
      setState(canEdit ? "live" : "readonly");
      show();
    }).catch((reason) => { setState("error"); setError(reason instanceof ApiError && (reason.status === 403 || reason.status === 404) ? "This grid isn't here anymore, or it isn't shared with you." : reason instanceof Error ? reason.message : "The grid didn't load."); });
    // A slow check in case the live connection drops without saying so.
    const poll = window.setInterval(() => { if (state.loaded && document.visibilityState === "visible") void catchUp(); }, 20_000);
    return () => { state.closed = true; window.clearInterval(poll); window.clearTimeout(state.gapTimer); };
  }, [id]);

  useEffect(() => { setEditable(canEdit); }, [canEdit]);

  /** Make a change. It shows now and is sent right away. */
  const change = useCallback((ops: GridOp[], options: { undoable?: boolean } = {}) => {
    const state = live.current;
    if (!state.confirmed || !ops.length || !editable) return;
    let doc = state.confirmed;
    if (state.inflight) doc = applyGridOps(doc, state.inflight.ops).doc;
    if (state.buffer.length) doc = applyGridOps(doc, state.buffer).doc;
    if (options.undoable !== false) {
      const inverse = inverseGridOps(doc, ops);
      if (inverse.length) { state.undo.push(inverse); if (state.undo.length > 200) state.undo.shift(); state.redo = []; setHistoryTick((tick) => tick + 1); }
    }
    state.buffer.push(...ops);
    show();
    flush();
  }, [editable, show]);

  const rename = useCallback((title: string) => {
    if (!editable) return;
    live.current.bufferTitle = title;
    setView((current) => current ? { ...current, title } : current);
    window.clearTimeout(titleTimer.current);
    titleTimer.current = window.setTimeout(flush, 500);
  }, [editable]);

  const step = useCallback((direction: "undo" | "redo") => {
    const state = live.current;
    const entry = (direction === "undo" ? state.undo : state.redo).pop();
    if (!entry || !state.confirmed) return;
    let doc = state.confirmed;
    if (state.inflight) doc = applyGridOps(doc, state.inflight.ops).doc;
    if (state.buffer.length) doc = applyGridOps(doc, state.buffer).doc;
    const inverse = inverseGridOps(doc, entry);
    (direction === "undo" ? state.redo : state.undo).push(inverse);
    state.buffer.push(...entry);
    setHistoryTick((tick) => tick + 1);
    show();
    flush();
  }, [show]);

  return {
    doc: view?.doc || null, title: view?.title ?? "", state, error, editable, collab,
    change, rename, undo: () => step("undo"), redo: () => step("redo"),
    canUndo: live.current.undo.length > 0, canRedo: live.current.redo.length > 0,
    /** True while edits are still on their way to the server. */
    pending: () => Boolean(live.current.inflight || live.current.buffer.length || live.current.bufferTitle !== undefined),
  };
}

