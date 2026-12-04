import { useEffect, useRef, useState } from "react";
import { composeTextOps, diffTextOp, applyTextOp, transformTextIndex, transformTextOps, type TextOp } from "@cluster/shared";
import { api, ApiError } from "../../core/api";
import { NOTE_COLORS, renderMarkdown, toggleMarkdownCheck } from "../../core/markdown";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { collaborationColor, useToolCollaboration } from "../collaboration";
import type { LibraryItem } from "../library/library-types";
import "./notes.css";

export type NoteDoc = { id: string; title: string; body: string; revision: number; updatedAt?: string };
type NoteStyle = { font: "sans" | "serif" | "mono" | "rounded"; size: "s" | "m" | "l" };
type Sync = "loading" | "live" | "sending" | "offline" | "error";
type NoteEvent = { seq?: number; op?: TextOp | null; title?: string; style?: NoteStyle; clientId?: string; resync?: boolean };

const FONTS: Array<[NoteStyle["font"], string]> = [["sans", "Sans"], ["serif", "Serif"], ["mono", "Mono"], ["rounded", "Rounded"]];
const SIZES: Array<[NoteStyle["size"], string]> = [["s", "Small"], ["m", "Medium"], ["l", "Large"]];

/**
 * One note from the Library, edited live: everyone with the note open sees
 * each other's typing. Write / Read, Markdown formatting, colors, highlight,
 * and a font and size per note. Edits travel as text operations through the
 * note's collaboration room; the server orders them and saves.
 */
export function NoteDocument({ id, canEdit, autoFocusTitle = false, onChange, onDelete, onClose, closeIcon = "chevron-left", closeLabel = "Back", className = "" }: {
  id: string;
  canEdit: boolean;
  autoFocusTitle?: boolean;
  onChange?: (doc: NoteDoc) => void;
  onDelete?: () => void;
  onClose?: () => void;
  closeIcon?: "chevron-left" | "close";
  closeLabel?: string;
  className?: string;
}) {
  const [doc, setDoc] = useState<NoteDoc | null>(null);
  const [style, setStyle] = useState<NoteStyle>({ font: "sans", size: "m" });
  const [mode, setMode] = useState<"write" | "read">("write");
  const [sync, setSync] = useState<Sync>("loading");
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<"color" | "font" | null>(null);
  // An open menu closes on Escape or a click elsewhere, without closing the note.
  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopImmediatePropagation(); event.preventDefault(); setMenu(null); } };
    const onDown = (event: PointerEvent) => { if (!(event.target as Element | null)?.closest?.(".pj-notes__menu-anchor")) setMenu(null); };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("pointerdown", onDown, true); };
  }, [menu]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const body = useRef("");
  const title = useRef("");
  // seq: last edit the server confirmed to us. inflight: sent, not yet echoed.
  // buffer: typed since. Pending title/style ride along with the next send.
  const live = useRef({ seq: 0, loaded: false, inflight: false, inflightOp: null as TextOp | null, buffer: null as TextOp | null, title: undefined as string | undefined, style: undefined as NoteStyle | undefined, watchdog: 0, titleTimer: 0 });
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const collab = useToolCollaboration("library", id, null, (event, payload) => {
    if (event === "ready") { if (live.current.loaded) void resync(); else send(); return; }
    if (event === "note") receive(payload as NoteEvent);
  });
  const clientId = collab.clientId;
  const streaming = collab.connection.transport === "stream";

  async function resync() {
    const state = live.current;
    window.clearTimeout(state.watchdog);
    try {
      const [item, snapshot] = await Promise.all([
        api<LibraryItem & { body?: string | null }>(`/api/library/${id}`),
        api<{ text: string; title: string; style: NoteStyle; seq: number }>(`/api/library/${id}/live`),
      ]);
      // Keep anything typed here that the server hasn't confirmed.
      const unsent = state.loaded && canEdit && (state.inflight || state.buffer) && body.current !== snapshot.text ? diffTextOp(snapshot.text, body.current) : null;
      Object.assign(state, { seq: snapshot.seq, loaded: true, inflight: false, inflightOp: null, buffer: unsent, title: undefined, style: undefined });
      if (!unsent) body.current = snapshot.text;
      title.current = snapshot.title;
      setDoc({ id, title: snapshot.title, body: body.current, revision: Number(item.revision || 0), updatedAt: item.updatedAt });
      setStyle(snapshot.style);
      setSync(streaming ? "live" : "offline");
      setError("");
      if (unsent) send();
    } catch (reason) {
      setSync("error");
      setError(reason instanceof Error ? reason.message : "That note could not be opened.");
    }
  }
  useEffect(() => {
    void resync().then(() => {
      if (autoFocusTitle) window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-note-id="${id}"] .pj-notes__title input`)?.select(), 60);
    });
    return () => { window.clearTimeout(live.current.watchdog); window.clearTimeout(live.current.titleTimer); };
  }, [id]);
  useEffect(() => { if (live.current.loaded) setSync((current) => current === "error" ? current : streaming ? (live.current.inflight ? "sending" : "live") : "offline"); }, [streaming]);

  // Send whatever is waiting, one request at a time. The echo on the stream
  // confirms it (same order everyone else sees).
  function send() {
    const state = live.current;
    if (!canEdit || !state.loaded || state.inflight || !streaming) return;
    if (!state.buffer && state.title === undefined && state.style === undefined) return;
    const op = state.buffer;
    const payload = { clientId, baseSeq: state.seq, ...(op ? { op } : {}), ...(state.title !== undefined ? { title: state.title } : {}), ...(state.style ? { style: state.style } : {}) };
    Object.assign(state, { inflight: true, inflightOp: op, buffer: null, title: undefined, style: undefined });
    setSync("sending");
    state.watchdog = window.setTimeout(() => void resync(), 8000);
    api(`/api/library/${id}/live`, { method: "POST", body: JSON.stringify(payload) }).catch((reason) => {
      window.clearTimeout(state.watchdog);
      if (reason instanceof ApiError && reason.status === 409) { setError("Someone else saved this note. It was reloaded."); void resync(); return; }
      // Not applied: put it back in front of anything typed since.
      state.inflight = false;
      state.buffer = op && state.buffer ? composeTextOps(op, state.buffer) : op || state.buffer;
      setSync("offline");
      window.setTimeout(send, 2000);
    });
  }

  function receive(event: NoteEvent) {
    const state = live.current;
    if (!state.loaded) return;
    if (event.resync || typeof event.seq !== "number" || event.seq !== state.seq + 1) { void resync(); return; }
    state.seq = event.seq;
    if (event.clientId === clientId) {
      window.clearTimeout(state.watchdog);
      Object.assign(state, { inflight: false, inflightOp: null });
      setSync("live");
      changeRef.current?.({ id, title: title.current, body: body.current, revision: 0 });
      send();
      return;
    }
    if (event.op) {
      let remote = event.op;
      if (state.inflightOp) [state.inflightOp, remote] = transformTextOps(state.inflightOp, remote);
      if (state.buffer) [state.buffer, remote] = transformTextOps(state.buffer, remote);
      body.current = applyTextOp(body.current, remote);
      // Write it into the text box now, not on the next render, so a
      // keystroke in between is measured against what's really there.
      const area = editor.current;
      if (area && area.value !== body.current) {
        const focused = document.activeElement === area;
        const [start, end] = [transformTextIndex(area.selectionStart, remote), transformTextIndex(area.selectionEnd, remote)];
        area.value = body.current;
        if (focused) area.setSelectionRange(start, end);
      }
      setDoc((current) => current ? { ...current, body: body.current } : current);
    }
    if (event.title !== undefined && state.title === undefined) { title.current = event.title; setDoc((current) => current ? { ...current, title: event.title! } : current); }
    if (event.style) setStyle(event.style);
  }

  function editBody(next: string) {
    if (!doc || !canEdit || next === body.current) return;
    const op = diffTextOp(body.current, next);
    body.current = next;
    setDoc({ ...doc, body: next });
    const state = live.current;
    state.buffer = state.buffer ? composeTextOps(state.buffer, op) : op;
    send();
  }
  function editTitle(next: string) {
    if (!doc || !canEdit) return;
    title.current = next;
    setDoc({ ...doc, title: next });
    live.current.title = next;
    window.clearTimeout(live.current.titleTimer);
    live.current.titleTimer = window.setTimeout(send, 300);
  }
  function editStyle(next: Partial<NoteStyle>) {
    const merged = { ...style, ...next };
    setStyle(merged);
    live.current.style = merged;
    send();
  }

  // Wrap the selection (or insert at the cursor) with Markdown syntax.
  function format(kind: "h" | "b" | "i" | "list" | "check" | "link" | "code" | "mark" | `color:${string}`) {
    const area = editor.current;
    if (!doc || !area) return;
    const { selectionStart: start, selectionEnd: end, value } = area;
    const selected = value.slice(start, end);
    const lineStart = value.lastIndexOf("\n", start - 1) + 1;
    let next = value;
    let caret = end;
    const wrap = (before: string, after = before, placeholder = "text") => {
      const inner = selected || placeholder;
      next = value.slice(0, start) + before + inner + after + value.slice(end);
      caret = start + before.length + inner.length;
    };
    const prefix = (mark: string) => {
      next = value.slice(0, lineStart) + mark + value.slice(lineStart);
      caret = end + mark.length;
    };
    if (kind === "b") wrap("**");
    else if (kind === "i") wrap("*");
    else if (kind === "code") wrap("`");
    else if (kind === "mark") wrap("==");
    else if (kind.startsWith("color:")) wrap("[", `]{${kind.slice(6)}}`);
    else if (kind === "link") wrap("[", "](https://)", "link");
    else if (kind === "h") prefix("## ");
    else if (kind === "list") prefix("- ");
    else prefix("- [ ] ");
    editBody(next);
    setMenu(null);
    window.requestAnimationFrame(() => { area.focus(); area.setSelectionRange(caret, caret); });
  }

  async function remove() {
    if (!doc || !onDelete) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try {
      const item = await api<LibraryItem>(`/api/library/${doc.id}`);
      await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: [doc.id], action: "trash", expectedRevisions: { [doc.id]: Number(item.revision || 0) } }) });
      onDelete();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "The note was not moved to Trash."); setConfirmDelete(false); }
  }

  const others = collab.presence.filter((person) => person.clientId ? person.clientId !== collab.clientId : person.userId !== collab.me?.id);
  const syncLabel = sync === "loading" ? "Opening…" : sync === "sending" ? "Saving…" : sync === "offline" ? "Reconnecting…" : sync === "error" ? "Not saved" : "Saved";

  return <article className={`pj-notes__doc ${className}`.trim()} data-note-id={id} data-font={style.font} data-size={style.size}>
    <header className="pj-notes__bar">
      {onClose ? <ClusterIconButton size="compact" className={closeIcon === "close" ? undefined : "pj-notes__back"} label={closeLabel} onClick={onClose}><ClusterIcon name={closeIcon} /></ClusterIconButton> : null}
      <div className="pj-notes__modes" role="tablist" aria-label="Note view">
        <button type="button" role="tab" aria-selected={mode === "write"} onClick={() => setMode("write")}>Write</button>
        <button type="button" role="tab" aria-selected={mode === "read"} onClick={() => setMode("read")}>Read</button>
      </div>
      {mode === "write" && canEdit ? <div className="pj-notes__tools" aria-label="Formatting">
        <button type="button" title="Heading" onClick={() => format("h")}>H</button>
        <button type="button" title="Bold" onClick={() => format("b")}><b>B</b></button>
        <button type="button" title="Italic" onClick={() => format("i")}><i>I</i></button>
        <button type="button" title="Highlight" onClick={() => format("mark")}><span className="pj-notes__mark">H</span></button>
        <span className="pj-notes__menu-anchor">
          <button type="button" title="Color" aria-expanded={menu === "color"} onClick={() => setMenu(menu === "color" ? null : "color")}><span className="pj-notes__swatch-icon" /></button>
          {menu === "color" ? <div className="pj-notes__menu" role="menu">
            <small>Text</small>
            <div className="pj-notes__swatches">{NOTE_COLORS.map((color) => <button key={color} type="button" title={color} data-color={color} className="md-color" onClick={() => format(`color:${color}`)}>A</button>)}</div>
            <small>Highlight</small>
            <div className="pj-notes__swatches">{NOTE_COLORS.map((color) => <button key={color} type="button" title={`${color} highlight`} onClick={() => format(`color:hl-${color}`)}><mark data-color={color}>A</mark></button>)}</div>
          </div> : null}
        </span>
        <span className="pj-notes__menu-anchor">
          <button type="button" title="Font" aria-expanded={menu === "font"} onClick={() => setMenu(menu === "font" ? null : "font")}>Aa</button>
          {menu === "font" ? <div className="pj-notes__menu" role="menu">
            <small>Font</small>
            {FONTS.map(([value, label]) => <button key={value} type="button" role="menuitemradio" aria-checked={style.font === value} data-font={value} onClick={() => editStyle({ font: value })}>{label}</button>)}
            <small>Size</small>
            <div className="pj-notes__sizes">{SIZES.map(([value, label]) => <button key={value} type="button" role="menuitemradio" aria-checked={style.size === value} onClick={() => editStyle({ size: value })}>{label}</button>)}</div>
          </div> : null}
        </span>
        <button type="button" title="List" onClick={() => format("list")}><ClusterIcon name="list" /></button>
        <button type="button" title="Checklist" onClick={() => format("check")}><ClusterIcon name="check" /></button>
        <button type="button" title="Link" onClick={() => format("link")}><ClusterIcon name="link" /></button>
        <button type="button" title="Code" onClick={() => format("code")}><ClusterIcon name="code" /></button>
      </div> : null}
      <span className="pj-notes__people">{others.slice(0, 5).map((person) => <i key={`${person.userId}-${person.clientId}`} title={`${person.userName}${person.editing ? " is editing" : " is viewing"}`} style={{ background: collaborationColor(person.userId) }}>{person.userName.slice(0, 1).toUpperCase()}</i>)}</span>
      <span className="pj-notes__state" data-state={sync}>{syncLabel}</span>
      {canEdit && onDelete && doc ? <ClusterButton size="compact" variant={confirmDelete ? "danger" : "quiet"} onClick={() => void remove()} onBlur={() => setConfirmDelete(false)} aria-label="Move note to Trash">{confirmDelete ? "Move to Trash?" : <ClusterIcon name="trash" />}</ClusterButton> : null}
    </header>
    {error ? <p className="pj-work__error" role="alert">{error}</p> : null}
    {!doc ? <p className="pv-empty">{sync === "error" ? "" : "Opening…"}</p> : <>
      <div className="pj-notes__title"><ClusterTextInput value={doc.title} readOnly={!canEdit} onChange={(event) => editTitle(event.target.value)} placeholder="Untitled" aria-label="Note title"
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); editor.current?.focus(); } }} /></div>
      {mode === "write" && canEdit
        ? <textarea ref={editor} className="pj-notes__editor" value={doc.body} spellCheck onChange={(event) => editBody(event.target.value)} placeholder="Start writing… # heading, **bold**, ==highlight==, - [ ] task" aria-label="Note text"
            onFocus={() => collab.updatePresence({ editing: { entityType: "note", entityId: id } }, true)}
            onBlur={() => collab.updatePresence({ editing: null })}
            onKeyDown={(event) => {
              const mod = event.metaKey || event.ctrlKey;
              if (mod && event.key.toLowerCase() === "b") { event.preventDefault(); format("b"); }
              else if (mod && event.key.toLowerCase() === "i") { event.preventDefault(); format("i"); }
              else if (mod && event.shiftKey && event.key.toLowerCase() === "h") { event.preventDefault(); format("mark"); }
            }} />
        : <div className="pj-notes__read">{doc.body.trim() ? renderMarkdown(doc.body, canEdit ? (line) => editBody(toggleMarkdownCheck(doc.body, line)) : undefined) : <p className="pv-empty">Empty note.</p>}</div>}
    </>}
  </article>;
}
