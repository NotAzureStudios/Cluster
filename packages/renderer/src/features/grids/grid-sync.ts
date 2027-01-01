import { useCallback, useEffect, useRef, useState } from "react";
import { GridSession, type GridDocument, type GridOp, type GridPending, type GridSnapshot } from "@cluster/shared";
import { api, ApiError, isApiNetworkFailure } from "../../core/api";
import { useToolCollaboration } from "../collaboration";

export type GridSyncState = "loading" | "live" | "sending" | "offline" | "error" | "readonly";

type Snapshot = { ok: true } & GridSnapshot;
type EditReply = { ok: true; seq: number; epoch: string; ops: GridOp[]; title?: string };
type Remote = { seq?: number; epoch?: string; ops?: GridOp[]; title?: string; clientId?: string; resync?: boolean };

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
  const session = useRef<GridSession>(null as never);
  session.current ??= new GridSession();
  const live = useRef({ closed: false, resyncing: null as Promise<void> | null, gapTimer: 0 });
  const [, setHistoryTick] = useState(0);

  const show = useCallback(() => {
    const doc = session.current.shown;
    if (doc) setView({ doc, title: session.current.shownTitle });
  }, []);

  const collab = useToolCollaboration("library", id || null, null, (event, payload) => {
    if (event === "ready") { void catchUp(); return; }
    if (event === "grid") receive(payload as Remote);
  });
  const clientId = collab.clientId;

  function absorb(seq: number, ops: GridOp[], title: string | undefined, mine: boolean) {
    session.current.absorb(seq, ops, title, mine);
    if (session.current.missing) {
      // Something was missed: ask for it if it doesn't turn up by itself.
      window.clearTimeout(live.current.gapTimer);
      live.current.gapTimer = window.setTimeout(() => { if (session.current.missing) void catchUp(); }, 1500);
    }
    show();
  }

  function receive(payload: Remote) {
    const grid = session.current;
    if (!grid.loaded) return;
    if (payload?.resync) { void resync(); return; }
    if (typeof payload?.seq !== "number") return;
    if (payload.epoch && grid.epoch && payload.epoch !== grid.epoch) { void resync(); return; }
    // Our own edits are confirmed by the reply to sending them.
    if (payload.clientId === clientId) return;
    absorb(payload.seq, payload.ops || [], payload.title, false);
  }

  async function catchUp() {
    const grid = session.current;
    if (!grid.loaded || live.current.closed) return;
    try {
      const result = await api<{ seq: number; epoch: string; title: string; entries: Array<{ seq: number; ops: GridOp[]; clientId: string }> }>(
        `/api/library/${encodeURIComponent(id || "")}/grid/ops?${new URLSearchParams({ since: String(grid.seq), epoch: grid.epoch })}`, { offlineCopy: false });
      for (const entry of result.entries) {
        if (entry.clientId === clientId && grid.inflight) continue;
        absorb(entry.seq, entry.ops, undefined, entry.clientId === clientId);
      }
      if (grid.title !== result.title && grid.shownTitle === grid.title) { grid.title = result.title; show(); }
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
      while (session.current.inflight && !state.closed) await new Promise((resolve) => window.setTimeout(resolve, 120));
      session.current.load(await api<Snapshot>(`/api/library/${encodeURIComponent(id || "")}/grid`, { offlineCopy: false }));
      setHistoryTick((tick) => tick + 1);
      show();
    })().catch((reason) => { setState(isApiNetworkFailure(reason) ? "offline" : "error"); setError(reason instanceof Error ? reason.message : "The grid didn't reload."); })
      .finally(() => { state.resyncing = null; flush(); });
    return state.resyncing;
  }

  function flush() {
    if (live.current.resyncing) return;
    const pending = session.current.next();
    if (!pending) return;
    setState("sending");
    void send(pending, 0);
  }

  async function send(pending: GridPending, attempt: number): Promise<void> {
    const grid = session.current, state = live.current;
    try {
      // `inflight` and not `pending`: someone else's edit may have moved it since.
      const reply = await api<EditReply>(`/api/library/${encodeURIComponent(id || "")}/grid`, {
        method: "POST", skipCacheInvalidation: true,
        body: JSON.stringify({ clientId, editId: pending.editId, epoch: grid.epoch, baseSeq: grid.seq, ops: grid.inflight?.ops || pending.ops, ...(pending.title !== undefined ? { title: pending.title } : {}) }),
      });
      if (grid.inflight?.editId !== pending.editId) return;
      grid.accept(reply);
      if (grid.missing) void catchUp();
      show();
      setError("");
      setState("live");
      flush();
    } catch (reason) {
      if (state.closed) return;
      if (reason instanceof ApiError && reason.status === 409) {
        // The server moved on without us: reload and send again on top.
        grid.giveBack();
        await resync();
        return;
      }
      if (reason instanceof ApiError && reason.status === 403) {
        grid.discard(true);
        setEditable(false); setState("readonly"); setError("You can look at this grid but not change it.");
        await resync();
        return;
      }
      if (isApiNetworkFailure(reason) || (reason instanceof ApiError && reason.status >= 500)) {
        // Try the same edit again; the server applies each edit once.
        setState("offline");
        const wait = Math.min(15_000, 600 * 2 ** attempt);
        window.setTimeout(() => { if (!state.closed && grid.inflight?.editId === pending.editId) void send(pending, attempt + 1); }, wait);
        return;
      }
      grid.discard();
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
      session.current.load(snapshot);
      setState(canEdit ? "live" : "readonly");
      show();
    }).catch((reason) => { setState("error"); setError(reason instanceof ApiError && (reason.status === 403 || reason.status === 404) ? "This grid isn't here anymore, or it isn't shared with you." : reason instanceof Error ? reason.message : "The grid didn't load."); });
    // A slow check in case the live connection drops without saying so.
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void catchUp(); }, 20_000);
    return () => { state.closed = true; window.clearInterval(poll); window.clearTimeout(state.gapTimer); };
  }, [id]);

  useEffect(() => { setEditable(canEdit); }, [canEdit]);

  /** Make a change. It shows now and is sent right away. */
  const change = useCallback((ops: GridOp[], options: { undoable?: boolean } = {}) => {
    if (!session.current.loaded || !ops.length || !editable) return;
    session.current.change(ops, options.undoable !== false);
    setHistoryTick((tick) => tick + 1);
    show();
    flush();
  }, [editable, show]);

  const rename = useCallback((title: string) => {
    if (!editable) return;
    session.current.rename(title);
    setView((current) => current ? { ...current, title } : current);
    window.clearTimeout(titleTimer.current);
    titleTimer.current = window.setTimeout(flush, 500);
  }, [editable]);

  const step = useCallback((direction: "undo" | "redo") => {
    if (!session.current.step(direction)) return;
    setHistoryTick((tick) => tick + 1);
    show();
    flush();
  }, [show]);

  return {
    doc: view?.doc || null, title: view?.title ?? "", state, error, editable, collab,
    change, rename, undo: () => step("undo"), redo: () => step("redo"),
    canUndo: session.current.canUndo, canRedo: session.current.canRedo,
    /** True while edits are still on their way to the server. */
    pending: () => session.current.pending,
  };
}

