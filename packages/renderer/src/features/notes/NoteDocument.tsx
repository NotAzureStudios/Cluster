import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { composeTextOps, diffTextOp, applyTextOp, rebaseTextOp, transformTextOps, type TextOp } from "@cluster/shared";
import type { EditorView } from "prosemirror-view";
import { api, API_URL, ApiError, isApiNetworkFailure, queryApi, uploadApi } from "../../core/api";
import { saveOfflineCopy } from "../../core/api/offline-copy";
import { claimNote, dropNoteDraft, readNoteDraft, saveNoteDraft, sendNoteDrafts, type NoteScript, type NoteSnapshot, type NoteStyle } from "./note-drafts";
import { runtimeLabel, setCast, spokenWords, type CastEntry } from "./note-writing";
import type { LibraryItem, User } from "../library/library-types";
import { ItemPicker, type PickedItem } from "../picker";
import { pickedItemUrl } from "../picker/pick-data";
import { NOTE_COLORS } from "../../core/markdown";
import { BUILTIN_NOTE_FONTS, noteFontFamily } from "../../core/note-fonts";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { collaborationColor, useToolCollaboration } from "../collaboration";
import { addColumnAfter, addRowAfter, applyRemoteMarkdown, createNoteEditor, deleteColumn, deleteRow, deleteTable, findText, insertBlock, isInTable, markActive, mediaNode, newTable, noteSchema as S, replaceDocument, setActiveComment, setBlock, setCommentRanges, setLink, commentRanges, markdownSpots, noteSuggestions, selectionInMarkdown, settleSuggestion, setRemoteCursors, setStyleMark, toggleList, uploadFiles, type SlashState } from "./note-editor";
import { renderMarkdown } from "../../core/markdown";
import { documentCounts, documentOutline } from "./note-schema";
import { redo, undo, redoDepth, undoDepth } from "prosemirror-history";
import { LibraryIcon } from "../../components/LibraryIcon";
import { toggleMark } from "prosemirror-commands";
import { TextSelection } from "prosemirror-state";
import { promptCluster } from "../../components/cluster-dialog-service";
import { usePalettes } from "../palettes/palette-store";

import { showClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ShareButton } from "../sharing/ShareDialog";
import { uploadToShare, useShareStream, type ShareRole } from "../sharing/share-client";
import { useNoteFullscreen } from "./use-note-fullscreen";
import { notePageCount, notePageSignature } from "./note-pages";
import { NoteCommentList, NoteMargin, type CommentActions, type NoteCard } from "./NoteComments";
import { outsideComments, studioComments, type NoteAnchor, type NoteThread } from "./note-comments";
import "./notes.css";
import { PersonPicture } from "../../components/PersonAvatar";

export type NoteDoc = { id: string; title: string; body: string; revision: number; updatedAt?: string };
type LibraryFont = { id: string; name: string };
type Sync = "loading" | "live" | "sending" | "offline" | "error";
const QUOTE_KIND = "note-text";

/** A quoted passage without Markdown marks, as the editor shows it. */
function plainQuote(quote: string) {
  return quote.replace(/\[([^\]]*)\]\{[a-zA-Z0-9#\- ]+\}/g, "$1").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*|==|`|^#+\s|^- \[[ x]\] |^- /gm, "").replace(/\*/g, "");
}

/** A note opened from outside the studio: its own address, and what this visitor may do. */
export type NoteOutside = { base: string; role: ShareRole; visitorId: string | null; needName: () => Promise<boolean>; onAccessChanged: () => void; canDownload: boolean };

const said = (reason: unknown, fallback: string) => reason instanceof ApiError ? reason.userMessage : reason instanceof Error ? reason.message : fallback;

type SlashItem = { id: string; label: string; hint: string; icon: ClusterIconName; keywords: string };
const SLASH_ITEMS: SlashItem[] = [
  { id: "media", label: "Image or video", hint: "Upload", icon: "image", keywords: "image photo picture gif video upload media" },
  { id: "library", label: "From Library", hint: "Pick media", icon: "library", keywords: "library media image video existing" },
  { id: "item", label: "Link to", hint: "Project, board, file", icon: "link", keywords: "link project board whiteboard card note form packet person contact file mention cluster" },
  { id: "h1", label: "Heading 1", hint: "#", icon: "text", keywords: "heading title h1" },
  { id: "h2", label: "Heading 2", hint: "##", icon: "text", keywords: "heading subtitle h2" },
  { id: "h3", label: "Heading 3", hint: "###", icon: "text", keywords: "heading h3" },
  { id: "bullet", label: "Bulleted list", hint: "-", icon: "list", keywords: "bullet list unordered" },
  { id: "ordered", label: "Numbered list", hint: "1.", icon: "list", keywords: "number ordered list" },
  { id: "task", label: "Checklist", hint: "[ ]", icon: "check", keywords: "task todo check checklist" },
  { id: "quote", label: "Quote", hint: ">", icon: "comment", keywords: "quote blockquote" },
  { id: "code", label: "Code", hint: "```", icon: "code", keywords: "code snippet" },
  { id: "table", label: "Table", hint: "|", icon: "grid", keywords: "table grid rows columns" },
  { id: "divider", label: "Divider", hint: "---", icon: "minus", keywords: "divider rule line hr separator" },
];

type NoteVersion = { id: string; versionNumber: number; title: string; body?: string | null; createdAt: string; actorId?: string | null; actorName?: string | null };
const ZOOMS = [0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const PAGE_WIDTH = 816;
const when = (value: string) => new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

type NoteEvent = { seq?: number; op?: TextOp | null; title?: string; style?: NoteStyle; clientId?: string; resync?: boolean };

const SIZES = [12, 14, 15, 18, 24, 32, 48];
const CUSTOM_COLORS_KEY = "cluster:note-colors";
function readCustomColors(): string[] { try { return JSON.parse(localStorage.getItem(CUSTOM_COLORS_KEY) || "[]").filter((value: unknown) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)).slice(0, 8); } catch { return []; } }

/**
 * One note from the Library, edited live: everyone with the note open sees
 * each other's typing. One editor shows formatting, images, GIFs and video as
 * you type; the note itself is Markdown. Edits travel as text operations
 * through the note's collaboration room; the server orders them and saves.
 */
export function NoteDocument({ id, canEdit: mayEdit, autoFocusTitle = false, onChange, onDelete, onClose, closeIcon = "chevron-left", closeLabel = "Back", className = "", outside, cast: given, onEntry, menuExtra, onView }: {
  id: string;
  canEdit: boolean;
  autoFocusTitle?: boolean;
  onChange?: (doc: NoteDoc) => void;
  onDelete?: () => void;
  onClose?: () => void;
  closeIcon?: "chevron-left" | "close";
  closeLabel?: string;
  className?: string;
  outside?: NoteOutside;
  /** The people and places a scene can name, when whoever opens it already has them. */
  cast?: CastEntry[];
  onEntry?: (id: string) => void;
  /** More for the right-click menu, given the editor. */
  menuExtra?: (view: EditorView) => ClusterActionMenuItem[];
  onView?: (view: EditorView | null) => void;
}) {
  const base = outside?.base || `/api/library/${id}`;
  const [script, setScript] = useState<NoteScript | null>(null);
  const locked = script?.status === "locked", canEdit = mayEdit && !locked;
  // People who can comment from outside can suggest changes; only editors change the note itself.
  const canWrite = !locked && (canEdit || Boolean(outside && outside.role !== "view"));
  const canComment = !outside || outside.role !== "view";
  const [mode, setMode] = useState<"edit" | "suggest">("edit");
  const suggesting = canWrite && (!canEdit || mode === "suggest");
  const [doc, setDoc] = useState<NoteDoc | null>(null);
  const [style, setStyle] = useState<NoteStyle>({ font: "sans", size: 15 });
  const [sync, setSync] = useState<Sync>("loading");
  const [error, setError] = useState("");
  const [menu, setMenu] = useState<"color" | "font" | "block" | "insert" | null>(null);
  // An open menu closes on Escape or a click elsewhere, without closing the note.
  useEffect(() => {
    if (!menu) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopImmediatePropagation(); event.preventDefault(); setMenu(null); view.current?.focus(); } };
    const onDown = (event: PointerEvent) => { if (!(event.target as Element | null)?.closest?.(".pj-notes__menu-anchor")) setMenu(null); };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("pointerdown", onDown, true); };
  }, [menu]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // One side panel at a time: comments or version history.
  const [side, setSide] = useState<"comments" | "history" | null>(null);
  const railOpen = side === "comments";
  const setRailOpen = (open: boolean) => setSide(open ? "comments" : null);
  const [outline, setOutline] = useState(() => { try { return localStorage.getItem("cluster:note-outline") === "1"; } catch { return false; } });
  const [zoom, setZoom] = useState(() => { try { return Math.min(2, Math.max(0.5, Number(localStorage.getItem("cluster:note-zoom")) || 1)); } catch { return 1; } });
  const [preview, setPreview] = useState<NoteVersion | null>(null);
  const article = useRef<HTMLElement | null>(null);
  const canvas = useRef<HTMLDivElement | null>(null);
  const { full, scale, toggle: toggleFull } = useNoteFullscreen(article, menu !== null);
  const [fonts, setFonts] = useState<{ folderId: string | null; fonts: LibraryFont[] }>({ folderId: null, fonts: [] });
  const [fontBusy, setFontBusy] = useState("");
  const [customColor, setCustomColor] = useState("#57c1ff");
  const [customColors, setCustomColors] = useState<string[]>(readCustomColors);
  const palettes = usePalettes(menu === "color" && !outside);
  const paletteRows = (palettes || []).filter((entry) => entry.palette.colors.length).slice(0, 6);
  const [sizeDraft, setSizeDraft] = useState("");
  // Font and size apply to the selection when there is one, else to the whole note.
  const [forSelection, setForSelection] = useState(false);
  const fontInput = useRef<HTMLInputElement | null>(null);
  const mediaInput = useRef<HTMLInputElement | null>(null);
  const loadFonts = () => outside ? Promise.resolve(fonts) : api<{ folderId: string | null; fonts: LibraryFont[] }>("/api/library/fonts").then((result) => { setFonts(result); return result; }).catch(() => fonts);
  const [pendingAnchor, setPendingAnchor] = useState<NoteAnchor | null>(null);
  const [threads, setThreads] = useState<NoteThread[]>([]);
  const [activeCard, setActiveCard] = useState<string | null>(null);
  const [people, setPeople] = useState<User[]>([]);
  useEffect(() => { if (!outside) queryApi<User[]>("/api/users?summary=true&limit=1000", { staleMs: 30_000, maxAgeMs: 5 * 60_000, tags: ["users", "people"] }).then(setPeople).catch(() => setPeople([])); }, []);
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const [, setTick] = useState(0);
  const [slashState, setSlashState] = useState<SlashState>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const slash = useRef({ state: null as SlashState, items: [] as SlashItem[], index: 0 });
  const [picking, setPicking] = useState<"media" | "item" | null>(null);
  const body = useRef("");
  const title = useRef("");
  // base: the text at seq, the last edit the server confirmed to us. inflight: sent, not yet echoed.
  // buffer: typed since. Pending title/style ride along with the next send.
  const live = useRef({ base: "", seq: 0, loaded: false, inflight: false, inflightOp: null as TextOp | null, buffer: null as TextOp | null, title: undefined as string | undefined, style: undefined as NoteStyle | undefined, watchdog: 0, titleTimer: 0, keepTimer: 0, release: null as (() => void) | null });
  const closed = useRef(false);
  const styleRef = useRef(style);
  styleRef.current = style;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const collab = useToolCollaboration("library", outside ? null : id, null, (event, payload) => {
    if (event === "ready") { if (live.current.loaded) void resync(); else send(); return; }
    if (event === "note") receive(payload as NoteEvent);
  });
  const clientId = collab.clientId;
  const outsideLive = useShareStream(outside?.base || null, (event, payload) => {
    if (event === "ready") { if (live.current.loaded) void resync(); void loadComments(); }
    else if (event === "note") receive(payload as NoteEvent);
    else if (event === "comments") void loadComments();
    else outside?.onAccessChanged();
  });
  const streaming = outside ? outsideLive : collab.connection.transport === "stream";
  // The stream can connect while the note is still loading.
  const connected = useRef(streaming);
  connected.current = streaming;

  async function resync() {
    const state = live.current;
    window.clearTimeout(state.watchdog);
    try {
      const [item, snapshot] = await Promise.all([
        outside ? null : api<LibraryItem & { body?: string | null }>(`/api/library/${id}`),
        // Once open, what's on screen is newer than any copy kept here.
        api<NoteSnapshot>(`${base}/live`, state.loaded ? { offlineCopy: false } : {}),
      ]);
      // Keep anything typed here that the server hasn't confirmed, on top of what others wrote since.
      const draft = state.loaded
        ? { base: state.base, op: state.inflightOp && state.buffer ? composeTextOps(state.inflightOp, state.buffer) : state.inflightOp || state.buffer, title: state.title, style: state.style }
        : state.release ? readNoteDraft(id) : null;
      const unsent = canWrite && draft?.op && !(state.inflight && snapshot.text === body.current) ? rebaseTextOp(draft.base, draft.op, snapshot.text) : null;
      const nextTitle = draft?.title, nextStyle = draft?.style;
      Object.assign(state, { base: snapshot.text, seq: snapshot.seq, loaded: true, inflight: false, inflightOp: null, buffer: unsent, title: nextTitle, style: nextStyle });
      body.current = unsent ? applyTextOp(snapshot.text, unsent) : snapshot.text;
      title.current = nextTitle ?? snapshot.title;
      setScript(snapshot.script || null);
      setDoc({ id, title: title.current, body: body.current, revision: Number(item?.revision || 0), updatedAt: item?.updatedAt });
      if (view.current) applyRemoteMarkdown(view.current, body.current);
      setStyle(nextStyle ?? snapshot.style);
      setSync(connected.current ? "live" : "offline");
      setError("");
      keep();
      send();
    } catch (reason) {
      if (state.loaded && isApiNetworkFailure(reason)) {
        Object.assign(state, { buffer: state.inflightOp && state.buffer ? composeTextOps(state.inflightOp, state.buffer) : state.inflightOp || state.buffer, inflight: false, inflightOp: null });
        setSync("offline");
        keep();
        return;
      }
      setSync("error");
      setError(said(reason, "That note could not be opened."));
    }
  }
  useEffect(() => {
    closed.current = false;
    void (outside || !canWrite ? Promise.resolve(null) : claimNote(id)).then((release) => {
      if (closed.current) { release?.(); return; }
      live.current.release = release;
      return resync();
    }).then(() => {
      if (autoFocusTitle) window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-note-id="${id}"] .pj-notes__title input`)?.select(), 60);
    });
    const leaving = () => keep(true);
    window.addEventListener("pagehide", leaving);
    return () => {
      closed.current = true;
      window.removeEventListener("pagehide", leaving);
      const state = live.current;
      window.clearTimeout(state.watchdog); window.clearTimeout(state.titleTimer);
      keep(true);
      state.release?.();
      state.release = null;
      // Closed before the last words were sent.
      if (state.loaded && !outside) void sendNoteDrafts();
    };
  }, [id]);
  useEffect(() => { if (live.current.loaded) setSync((current) => current === "error" ? current : streaming ? (live.current.inflight ? "sending" : "live") : "offline"); }, [streaming]);

  // What isn't sent yet stays on this device; once it's all sent, the note itself does.
  function keep(now = false) {
    const state = live.current;
    window.clearTimeout(state.keepTimer);
    if (!state.loaded || outside || !canWrite) return;
    if (!state.release) {
      // The window that was looking after this note may have closed since.
      if (!now) void claimNote(id).then((release) => { if (release && (state.release || closed.current || readNoteDraft(id))) release(); else state.release = release || state.release; });
      return;
    }
    if (!now) { state.keepTimer = window.setTimeout(() => keep(true), 500); return; }
    const from = state.inflightOp ? applyTextOp(state.base, state.inflightOp) : state.base;
    if (state.buffer || state.title !== undefined || state.style) {
      if (!saveNoteDraft(id, { base: from, op: state.buffer, title: state.title, style: state.style })) setError("This device is full, so changes to this note can't be kept while offline.");
      return;
    }
    dropNoteDraft(id);
    saveOfflineCopy(`${base}/live`, { text: from, title: title.current, style: styleRef.current, seq: state.seq } satisfies NoteSnapshot);
  }

  // Send whatever is waiting, one request at a time. The echo on the stream
  // confirms it (same order everyone else sees).
  function send() {
    const state = live.current;
    if (!canWrite || !state.loaded || state.inflight || !streaming) return;
    if (!state.buffer && state.title === undefined && state.style === undefined) return;
    const op = state.buffer;
    const payload = { clientId, baseSeq: state.seq, ...(op ? { op } : {}), ...(state.title !== undefined ? { title: state.title } : {}), ...(state.style ? { style: state.style } : {}) };
    Object.assign(state, { inflight: true, inflightOp: op, buffer: null, title: undefined, style: undefined });
    setSync("sending");
    state.watchdog = window.setTimeout(() => void resync(), 8000);
    api(`${base}/live`, { method: "POST", body: JSON.stringify(payload) }).catch((reason) => {
      window.clearTimeout(state.watchdog);
      if (reason instanceof ApiError && reason.status === 409) { setError("Someone else saved this note. It was reloaded."); void resync(); return; }
      if (reason instanceof ApiError && (reason.status === 401 || reason.status === 403)) {
        setError(reason.userMessage);
        Object.assign(state, { inflight: false, inflightOp: null, buffer: null });
        void resync();
        return;
      }
      // Not applied: put it back in front of anything typed since.
      state.inflight = false;
      state.buffer = op && state.buffer ? composeTextOps(op, state.buffer) : op || state.buffer;
      Object.assign(state, { inflightOp: null, title: state.title ?? payload.title, style: state.style ?? payload.style });
      setSync("offline");
      keep();
      // Outside, the first change asks who's making it.
      if (outside && reason instanceof ApiError && reason.status === 428) { void outside.needName().then((named) => { if (named) send(); else { state.buffer = null; void resync(); } }); return; }
      window.setTimeout(send, 2000);
    });
  }

  function receive(event: NoteEvent) {
    const state = live.current;
    if (!state.loaded) return;
    if (event.resync || typeof event.seq !== "number" || event.seq !== state.seq + 1) { void resync(); return; }
    state.seq = event.seq;
    if (event.op) state.base = applyTextOp(state.base, event.op);
    if (event.clientId === clientId) {
      window.clearTimeout(state.watchdog);
      Object.assign(state, { inflight: false, inflightOp: null });
      setSync("live");
      changeRef.current?.({ id, title: title.current, body: body.current, revision: 0 });
      send();
      keep();
      return;
    }
    if (event.op) {
      let remote = event.op;
      if (state.inflightOp) [state.inflightOp, remote] = transformTextOps(state.inflightOp, remote);
      if (state.buffer) [state.buffer, remote] = transformTextOps(state.buffer, remote);
      body.current = applyTextOp(body.current, remote);
      // Merge it into the editor now, so a keystroke in between lands on what's really there.
      if (view.current) applyRemoteMarkdown(view.current, body.current);
      setDoc((current) => current ? { ...current, body: body.current } : current);
    }
    if (event.title !== undefined && state.title === undefined) { title.current = event.title; setDoc((current) => current ? { ...current, title: event.title! } : current); }
    if (event.style) setStyle(event.style);
    keep();
  }

  function editBody(next: string) {
    if (!canWrite || !live.current.loaded || next === body.current) return;
    const op = diffTextOp(body.current, next);
    body.current = next;
    setDoc((current) => current ? { ...current, body: next } : current);
    const state = live.current;
    state.buffer = state.buffer ? composeTextOps(state.buffer, op) : op;
    send();
    keep();
  }
  function editTitle(next: string) {
    if (!doc || !canEdit) return;
    title.current = next;
    setDoc({ ...doc, title: next });
    live.current.title = next;
    window.clearTimeout(live.current.titleTimer);
    live.current.titleTimer = window.setTimeout(send, 300);
    keep();
  }
  function editStyle(next: Partial<NoteStyle>) {
    const merged = { ...style, ...next };
    setStyle(merged);
    live.current.style = merged;
    send();
    keep();
  }

  const mediaUrl = (ref: string) => `${API_URL}${base}/media/${encodeURIComponent(ref.replace(/^library:/, ""))}`;
  async function uploadMedia(file: File) {
    if (outside) {
      if (!canEdit) throw new Error("Pictures can't be suggested.");
      if (!outside.visitorId && !(await outside.needName())) throw new Error("Add your name to upload.");
      const result = await uploadToShare(base, file);
      return { ref: result.ref!, kind: result.kind! };
    }
    const upload = await uploadApi<{ ok: true; ref: string; kind: "image" | "video" }>(`/api/library/${encodeURIComponent(id)}/media`, {
      file, label: `Note media ${file.name || ""}`.trim(), persistBeforeTransfer: false, queueWhenOffline: false,
      body: { originalName: file.name || `media.${(file.type.split("/")[1] || "bin").replace(/[^a-z0-9]/gi, "")}`, mimeType: file.type || "application/octet-stream" },
    });
    if (!upload.result) throw new Error("That upload didn't finish.");
    return { ref: upload.result.ref, kind: upload.result.kind };
  }

  // Callbacks the editor holds onto; they always reach the current render.
  // Where my caret is, for everyone else's view of the note.
  const lastSelection = useRef("");
  function reportSelection(editorView: EditorView) {
    const { from, to } = editorView.state.selection;
    const key = `${from}:${to}`;
    if (key === lastSelection.current) return;
    lastSelection.current = key;
    if (!outside) collab.updatePresence({ selection: { entityType: "note-text", entityId: key } });
  }
  const mySuggestions = useRef(new Set<string>());
  const openContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    const target = event.target as HTMLElement;
    showClusterMenu({ x: event.clientX, y: event.clientY }, target, "Note actions", menuItems(target.closest<HTMLElement>("[data-suggestion]")?.dataset.suggestion || null));
  };
  const handlers = useRef({ editBody, uploadMedia, setError, reportSelection, suggesting, openContextMenu });
  handlers.current = { editBody, uploadMedia, setError, reportSelection, suggesting, openContextMenu };

  // Names to mark in a scene. Outside, the text is all there is.
  const [ownCast, setOwnCast] = useState<CastEntry[]>([]);
  const cast = given || ownCast, castRef = useRef(cast), entryRef = useRef(onEntry);
  castRef.current = cast; entryRef.current = onEntry;
  useEffect(() => { if (script?.kind === "scene" && !given && !outside) api<{ entries: CastEntry[] }>(`/api/projects/${encodeURIComponent(script.projectId)}/story/cast`).then((result) => setOwnCast(result.entries)).catch(() => undefined); }, [script?.id, Boolean(given)]);
  useEffect(() => { if (view.current) setCast(view.current, cast); }, [cast]);

  // The editor mounts once the note has loaded.
  const loaded = Boolean(doc);
  useEffect(() => {
    if (!loaded || !host.current) return;
    const editor = createNoteEditor(host.current, body.current, {
      noteId: id,
      editable: canWrite,
      suggesting: () => handlers.current.suggesting,
      mySuggestions: mySuggestions.current,
      onCommentClick: (key) => setActiveCard(key),
      onContextMenu: (event) => handlers.current.openContextMenu(event),
      mediaUrl,
      upload: (file) => handlers.current.uploadMedia(file),
      onMarkdown: (markdown) => handlers.current.editBody(markdown),
      onUpdate: (editorView) => { setTick((tick) => tick + 1); handlers.current.reportSelection(editorView); },
      onSlash: (state) => { slash.current.state = state; slash.current.index = 0; setSlashState(state); setSlashIndex(0); },
      onError: (message) => handlers.current.setError(message),
      onFocus: (focused) => outside ? undefined : collab.updatePresence({ editing: focused ? { entityType: "note", entityId: id } : null }, focused),
      slashKey: (key) => slashKey(key),
      ...(script ? { writing: { format: script.kind, cast: castRef.current, onEntry: (entry: string) => entryRef.current?.(entry) } } : {}),
    });
    view.current = editor;
    onView?.(editor);
    return () => { editor.destroy(); view.current = null; onView?.(null); };
  }, [loaded, id, canWrite, script?.kind]);

  // ----- Slash menu -----
  const slashItems = slashState && !suggesting ? SLASH_ITEMS.filter((item) => !(outside && (item.id === "library" || item.id === "item")) && (!slashState.query || item.label.toLowerCase().includes(slashState.query) || item.keywords.includes(slashState.query))) : [];
  slash.current.items = slashItems;
  slash.current.index = slashIndex;
  function slashKey(key: string) {
    const current = slash.current;
    if (!current.state) return false;
    if (key === "Escape") { current.state = null; setSlashState(null); return true; }
    if (!current.items.length) return false;
    if (key === "ArrowDown") { setSlashIndex((index) => (index + 1) % current.items.length); return true; }
    if (key === "ArrowUp") { setSlashIndex((index) => (index - 1 + current.items.length) % current.items.length); return true; }
    runSlash(current.items[Math.min(current.index, current.items.length - 1)]);
    return true;
  }
  function runSlash(item: SlashItem) {
    const editor = view.current;
    const state = slash.current.state;
    if (!editor || !state) return;
    editor.dispatch(editor.state.tr.delete(state.from, state.to));
    slash.current.state = null;
    setSlashState(null);
    runBlock(item.id);
  }
  function runBlock(action: string) {
    const editor = view.current;
    if (!editor) return;
    const run = (command: (state: EditorView["state"], dispatch: EditorView["dispatch"]) => boolean) => command(editor.state, editor.dispatch);
    if (action === "media") mediaInput.current?.click();
    else if (action === "library") setPicking("media");
    else if (action === "item") setPicking("item");
    else if (action === "divider") run(insertBlock(S.nodes.horizontal_rule.create()));
    else if (action === "table") run(insertBlock(newTable()));
    else if (action === "bullet" || action === "ordered" || action === "task") run(toggleList(action));
    else run(setBlock(action as "paragraph" | "h1" | "h2" | "h3" | "quote" | "code"));
    setMenu(null);
    editor.focus();
  }

  // ----- Toolbar -----
  function command(run: (state: EditorView["state"], dispatch: EditorView["dispatch"]) => boolean) {
    const editor = view.current;
    if (!editor) return;
    run(editor.state, editor.dispatch);
    setMenu(null);
    editor.focus();
  }
  function applyColor(token: string) {
    if (token === "none") { command((state, dispatch) => { setStyleMark(S.marks.color, null)(state, dispatch); return setStyleMark(S.marks.highlight, null)(view.current!.state, dispatch); }); return; }
    if (token.startsWith("hl-")) command(setStyleMark(S.marks.highlight, { color: token.slice(3) }));
    else command(setStyleMark(S.marks.color, { color: token }));
  }
  async function addLink() {
    const editor = view.current;
    if (!editor) return;
    const existing = editor.state.selection.$from.marks().find((mark) => mark.type === S.marks.link)?.attrs.href as string | undefined;
    const href = await promptCluster({ title: existing ? "Edit link" : "Add link", message: "", label: "Link", initialValue: existing || "https://", confirmLabel: existing ? "Save" : "Add" });
    if (href === null) { editor.focus(); return; }
    const value = href.trim();
    if (value && !/^(https?:|mailto:)/i.test(value)) { setError("Links start with https:// or mailto:."); return; }
    command(setLink(value || null));
  }
  function pickCustomColor(highlight: boolean) {
    const color = customColor.toLowerCase();
    const recent = [color, ...customColors.filter((item) => item !== color)].slice(0, 8);
    setCustomColors(recent);
    try { localStorage.setItem(CUSTOM_COLORS_KEY, JSON.stringify(recent)); } catch { /* recent colors are a convenience */ }
    applyColor(highlight ? `hl-${color}` : color);
  }
  function openFontMenu() {
    if (menu === "font") { setMenu(null); return; }
    setForSelection(Boolean(view.current && !view.current.state.selection.empty));
    setSizeDraft("");
    setMenu("font");
    void loadFonts();
  }
  function chooseFont(key: string) { if (forSelection) command(setStyleMark(S.marks.font, { font: key })); else editStyle({ font: key }); }
  function chooseSize(size: number) {
    const value = Math.round(Math.min(forSelection ? 96 : 72, Math.max(8, size)));
    if (!Number.isFinite(value)) return;
    if (forSelection) command(setStyleMark(S.marks.size, { size: value })); else editStyle({ size: value });
  }

  // ----- Things from Cluster: media from the Library, and links to anything -----
  function placeFromLibrary(items: PickedItem[]) {
    const editor = view.current;
    setPicking(null);
    if (!editor) return;
    for (const { library } of items) if (library) insertBlock(mediaNode({ ref: `library:${library.id}`, kind: String(library.mimeType || "").startsWith("video/") ? "video" : "image", caption: "" }))(editor.state, editor.dispatch);
    window.setTimeout(() => editor.focus(), 80);
  }
  function placeLinks(items: PickedItem[]) {
    const editor = view.current;
    setPicking(null);
    if (!editor) return;
    for (const item of items) {
      const { from, to } = editor.state.selection;
      editor.dispatch(editor.state.tr.replaceWith(from, to, [S.text(item.title || "Untitled", [S.marks.link.create({ href: pickedItemUrl(item) })]), S.text(" ")]));
    }
    window.setTimeout(() => editor.focus(), 80);
  }

  // ----- Comments -----
  const meId = useRef<string | null>(null);
  meId.current = collab.me?.id || null;
  const [store] = useState(() => outside ? outsideComments(outside.base) : studioComments(id, () => meId.current));
  const loadSequence = useRef(0);
  async function loadComments() {
    if (!canComment) return;
    const sequence = ++loadSequence.current;
    try {
      const next = await store.list();
      if (sequence !== loadSequence.current) return;
      setThreads(next);
      await placeComments(next, sequence);
    } catch (reason) { if (sequence === loadSequence.current) setError(said(reason, "Comments couldn't be loaded.")); }
  }
  /** Put each open thread on its passage. The server's places are for a certain moment, so wait until this page is at it. */
  async function placeComments(list: NoteThread[], sequence: number) {
    const open = list.filter((thread) => !thread.resolved && !thread.deleted && thread.anchor.kind === QUOTE_KIND && thread.anchor.quote);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const { seq, anchors } = open.length ? await store.anchors() : { seq: live.current.seq, anchors: {} as Record<string, [number, number]> };
      const editor = view.current, state = live.current;
      if (sequence !== loadSequence.current || !editor) return;
      if (open.length && (seq !== state.seq || state.inflight || state.buffer)) { await new Promise((resolve) => window.setTimeout(resolve, 400)); continue; }
      const spots = markdownSpots(body.current, open.flatMap((thread) => anchors[thread.id] || [0, 0]));
      const ranges = open.flatMap((thread, index) => {
        const [start, end] = anchors[thread.id] || [0, 0], from = spots[index * 2], to = spots[index * 2 + 1];
        if (end > start && from != null && to != null && to > from) return [{ id: thread.id, from, to }];
        const found = findText(editor.state.doc, plainQuote(thread.anchor.quote!));
        return found ? [{ id: thread.id, from: found[0], to: found[1] }] : [];
      });
      setCommentRanges(editor, [...ranges, ...commentRanges(editor).filter((range) => range.id === "draft")]);
      setTick((tick) => tick + 1);
      return;
    }
  }
  // Studio pages hear about new comments through the note's room.
  useEffect(() => { if (loaded && !outside) void loadComments(); }, [loaded, collab.changeSequence]);
  useEffect(() => { if (view.current) setActiveComment(view.current, activeCard); }, [activeCard, threads]);

  const suggestions = view.current ? noteSuggestions(view.current.state.doc) : [];
  const cards: NoteCard[] = [
    ...suggestions.map((suggestion) => ({ key: suggestion.id, suggestion, thread: threads.find((thread) => thread.anchor.kind === "note-suggestion" && thread.anchor.ids?.[0] === suggestion.id) || null })),
    ...threads.filter((thread) => !(thread.deleted && !thread.replies.some((reply) => !reply.deleted)) && !(thread.anchor.kind === "note-suggestion" && suggestions.some((suggestion) => suggestion.id === thread.anchor.ids?.[0]))).map((thread) => ({ key: thread.id, thread, suggestion: null })),
  ];
  // The list reads in the note's order; whole-note comments come first.
  const places = new Map([...suggestions, ...(view.current ? commentRanges(view.current) : [])].map((range) => [range.id, range.from]));
  cards.sort((a, b) => (places.get(a.key) ?? -1) - (places.get(b.key) ?? -1));
  const openCards = canComment ? cards.filter((card) => card.suggestion || (!card.thread!.resolved && card.thread!.anchor.kind !== "note-suggestion")) : cards.filter((card) => card.suggestion);

  const change = async (run: () => Promise<unknown>) => {
    try { await run(); setError(""); } catch (reason) {
      if (outside && reason instanceof ApiError && reason.status === 428 && await outside.needName()) { await run(); }
      else { setError(said(reason, "That didn't save.")); throw reason; }
    } finally { void loadComments(); }
  };
  const commentActions: CommentActions = {
    add: (input) => change(() => store.add(input)),
    edit: (comment, text) => change(() => store.edit(comment, text)),
    resolve: (thread, resolved) => change(() => store.resolve(thread, resolved)).then(() => setActiveCard(null)),
    remove: (comment) => change(() => store.remove(comment)),
    ...(store.assign ? { assign: (thread, userId) => change(() => store.assign!(thread, userId)) } : {}),
    settle: (card, accept) => {
      const editor = view.current;
      if (!editor || !card.suggestion) return;
      settleSuggestion(card.suggestion.id, accept)(editor.state, editor.dispatch);
      setActiveCard(null);
      if (card.thread) void change(() => store.resolve(card.thread!, true)).catch(() => undefined);
    },
  };
  function settleAll(accept: boolean) {
    const editor = view.current;
    if (!editor) return;
    const settled = cards.filter((card) => card.suggestion && card.thread);
    settleSuggestion(null, accept)(editor.state, editor.dispatch);
    void (async () => { for (const card of settled) await store.resolve(card.thread!, true).catch(() => undefined); await loadComments(); })();
  }

  // A suggestion gets its thread once you pause, so it carries your name and can be discussed.
  const announced = useRef(new Set<string>());
  const unannounced = suggestions.filter((suggestion) => mySuggestions.current.has(suggestion.id) && !announced.current.has(suggestion.id) && !threads.some((thread) => thread.anchor.ids?.[0] === suggestion.id)).map((suggestion) => suggestion.id).join("|");
  useEffect(() => {
    if (!unannounced) return;
    const timer = window.setTimeout(() => {
      for (const suggestion of noteSuggestions(view.current!.state.doc).filter((entry) => unannounced.split("|").includes(entry.id))) {
        announced.current.add(suggestion.id);
        const label = [suggestion.removed && `−${suggestion.removed}`, suggestion.added && `+${suggestion.added}`].filter(Boolean).join(" ").slice(0, 200);
        void change(() => store.add({ body: "Suggested an edit", anchor: { kind: "note-suggestion", ids: [suggestion.id], label } })).catch(() => { announced.current.delete(suggestion.id); });
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [unannounced]);

  /** Start a thread on the selected text, or on the note when nothing is selected. */
  function commentOnSelection() {
    const editor = view.current;
    if (!editor || !canComment) return;
    const { from, to, empty } = editor.state.selection;
    setActiveCard(null);
    if (empty) { setPendingAnchor({}); return; }
    const spot = selectionInMarkdown(editor.state, body.current);
    const text = editor.state.doc.textBetween(from, to, " ", " ").trim().slice(0, 500);
    // The server keeps the exact Markdown, so formatting inside a passage doesn't lose it.
    const quote = spot ? body.current.slice(spot.start, spot.end).slice(0, 500) : text;
    const start = spot ? spot.start : Math.max(0, body.current.indexOf(text));
    setPendingAnchor({ kind: QUOTE_KIND, ids: [`q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`], label: `“${text.length > 60 ? `${text.slice(0, 60)}…` : text}”`, quote, start, end: spot ? spot.end : start + quote.length });
    setCommentRanges(editor, [...commentRanges(editor), { id: "draft", from, to }]);
    setActiveComment(editor, "draft");
  }
  function endDraft() {
    setPendingAnchor(null);
    if (view.current) { setCommentRanges(view.current, commentRanges(view.current).filter((range) => range.id !== "draft")); setActiveComment(view.current, null); }
  }
  /** Go to a card's passage. */
  function showCard(key: string) {
    setActiveCard(key);
    const editor = view.current;
    const range = editor && (commentRanges(editor).find((entry) => entry.id === key) || suggestions.find((entry) => entry.id === key));
    if (!editor || !range) return;
    const node = editor.domAtPos(range.from).node;
    (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  const margin = useRef<HTMLDivElement | null>(null);
  /** How far down each passage is, for the cards beside it. */
  function cardTops() {
    const editor = view.current, tops = new Map<string, number>();
    const from = margin.current?.getBoundingClientRect().top;
    if (!editor || from === undefined) return tops;
    const size = editor.state.doc.content.size;
    for (const range of [...suggestions, ...commentRanges(editor)]) if (range.from <= size) tops.set(range.id, editor.coordsAtPos(range.from).top - from);
    return tops;
  }

  /** Upload font files into the Library's Fonts section (made on first use). */
  async function uploadFonts(files: FileList | null) {
    if (!files?.length) return;
    setFontBusy("Uploading…");
    try {
      const { folderId } = await api<{ folderId: string }>("/api/library/fonts/folder", { method: "POST", body: "{}" });
      for (const file of Array.from(files)) {
        if (!/\.(ttf|otf|woff2?)$/i.test(file.name)) throw new Error(`${file.name} isn't a font file (.ttf, .otf, .woff, .woff2).`);
        await uploadApi("/api/library/transfers/finalize", { file, label: `Font ${file.name}`, persistBeforeTransfer: false, invalidate: ["/api/library"],
          body: { parentId: folderId, projectId: null, ownerId: collab.me?.id || null, originalName: file.name, relativePath: file.name, mimeType: file.type || "font/ttf", conflictPolicy: "rename", classification: "internal", tags: [], metadata: {} } });
      }
      // The Library files the upload in the background; wait for it to show up.
      const before = fonts.fonts.length;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const result = await loadFonts();
        if (result.fonts.length >= before + files.length) break;
        await new Promise((resolve) => window.setTimeout(resolve, 750));
      }
      setFontBusy("");
    } catch (reason) { setFontBusy(said(reason, "The font was not uploaded.")); }
    if (fontInput.current) fontInput.current.value = "";
  }

  async function remove() {
    if (!doc || !onDelete) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try {
      const item = await api<LibraryItem>(`/api/library/${doc.id}`);
      await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: [doc.id], action: "trash", expectedRevisions: { [doc.id]: Number(item.revision || 0) } }) });
      onDelete();
    } catch (reason) { setError(said(reason, "The note was not moved to Trash.")); setConfirmDelete(false); }
  }

  const others = collab.presence.filter((person) => person.clientId ? person.clientId !== collab.clientId : person.userId !== collab.me?.id);
  const caretOf = (person: (typeof others)[number]) => {
    const match = person.selection?.entityType === "note-text" ? /^(\d+):(\d+)$/.exec(person.selection.entityId) : null;
    return match ? { from: Math.min(Number(match[1]), Number(match[2])), to: Math.max(Number(match[1]), Number(match[2])) } : null;
  };
  // Everyone else's caret and selection, drawn in the text.
  const cursorKey = others.map((person) => `${person.clientId || person.userId}@${person.selection?.entityId || ""}`).join("|");
  useEffect(() => {
    if (!view.current) return;
    setRemoteCursors(view.current, others.flatMap((person) => {
      const caret = caretOf(person);
      return caret ? [{ id: person.clientId || person.userId, name: person.userName, color: collaborationColor(person.userId), ...caret }] : [];
    }));
  }, [cursorKey, loaded]);

  /** Go to where someone is working. */
  function jumpTo(person: (typeof others)[number]) {
    const editor = view.current, caret = caretOf(person);
    if (!editor || !caret) return;
    const size = editor.state.doc.content.size;
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, Math.min(caret.to, size))).scrollIntoView());
    editor.focus();
  }

  // ----- Versions -----
  const [versions, setVersions] = useState<NoteVersion[] | null>(null);
  useEffect(() => {
    if (side !== "history") return;
    let live = true;
    setVersions(null);
    api<{ versions: NoteVersion[] }>(`/api/library/${id}/versions?summary=1`).then((result) => { if (live) setVersions(result.versions); }).catch((reason) => { if (live) { setVersions([]); setError(said(reason, "History couldn't be loaded.")); } });
    return () => { live = false; };
  }, [side, id]);
  async function openVersion(version: NoteVersion) {
    try {
      const result = await api<{ version: NoteVersion }>(`/api/library/${id}/versions/${version.id}`);
      setPreview({ ...result.version, actorName: version.actorName });
    } catch (reason) { setError(said(reason, "That version couldn't be opened.")); }
  }
  /** Restoring is an ordinary edit: it reaches everyone live and can be undone. */
  function restoreVersion() {
    if (!preview || !view.current || !canEdit) return;
    replaceDocument(view.current, preview.body || "");
    if (preview.title && preview.title !== title.current) editTitle(preview.title);
    setPreview(null);
    view.current.focus();
  }

  function print() {
    document.documentElement.classList.add("note-printing");
    const done = () => { document.documentElement.classList.remove("note-printing"); window.removeEventListener("afterprint", done); };
    window.addEventListener("afterprint", done);
    window.print();
  }
  function changeZoom(next: number) {
    setZoom(next);
    try { localStorage.setItem("cluster:note-zoom", String(next)); } catch { /* private mode */ }
  }
  function toggleOutline() {
    setOutline((current) => { try { localStorage.setItem("cluster:note-outline", current ? "0" : "1"); } catch { /* private mode */ } return !current; });
  }
  const syncLabel = sync === "loading" ? "Opening…" : sync === "sending" ? "Saving…" : sync === "offline" ? (outside ? "Reconnecting…" : "Offline, kept here") : sync === "error" ? "Not saved" : "Saved";
  const editorState = view.current?.state;
  const active = (type: keyof typeof S.marks) => Boolean(editorState && markActive(editorState, S.marks[type]));
  const block = (() => {
    const parent = editorState?.selection.$from.parent;
    if (!parent) return "Text";
    if (parent.type === S.nodes.heading) return `Heading ${parent.attrs.level}`;
    if (parent.type === S.nodes.blockquote) return "Quote";
    if (parent.type === S.nodes.code_block) return "Code";
    return "Text";
  })();
  const tool = (label: string, title: string, run: () => void, pressed?: boolean) => <button type="button" title={title} aria-pressed={pressed} onMouseDown={(event) => event.preventDefault()} onClick={run}>{label}</button>;

  // ----- Right-click menu -----
  const inEditor = (run: (editor: EditorView) => void) => () => { const editor = view.current; if (!editor) return; editor.focus(); run(editor); };
  const menuItems = (suggestion: string | null): ClusterActionMenuItem[] => {
    const selected = Boolean(view.current && !view.current.state.selection.empty);
    const menuCard = suggestion ? cards.find((card) => card.key === suggestion) : null;
    return [
    ...(menuCard && canEdit ? [
      { id: "accept", label: "Accept suggestion", icon: "check", onSelect: () => commentActions.settle!(menuCard, true) },
      { id: "reject", label: "Reject suggestion", icon: "close", onSelect: () => commentActions.settle!(menuCard, false) },
    ] as ClusterActionMenuItem[] : []),
    ...(canWrite ? [{ id: "cut", label: "Cut", icon: "eraser", shortcut: "Mod+X", quick: true, disabled: !selected, onSelect: inEditor(() => document.execCommand("cut")) } as ClusterActionMenuItem] : []),
    { id: "copy", label: "Copy", icon: "copy", shortcut: "Mod+C", quick: true, disabled: !selected, onSelect: inEditor(() => document.execCommand("copy")) },
    ...(canWrite ? [{ id: "paste", label: "Paste", icon: "note", shortcut: "Mod+V", quick: true, onSelect: async () => {
      const text = await navigator.clipboard.readText().catch(() => null);
      if (text === null) throw new Error("The browser didn't allow pasting. Press Ctrl+V instead.");
      inEditor((editor) => editor.pasteText(text))();
    } } as ClusterActionMenuItem] : []),
    ...(canComment ? [{ id: "comment", label: "Comment", icon: "comment", quick: true, onSelect: commentOnSelection } as ClusterActionMenuItem] : []),
    ...(canEdit ? [{ id: "suggest", label: suggesting ? "Edit directly" : "Suggest edits", icon: "pen", separatorBefore: Boolean(menuCard), onSelect: () => setMode(suggesting ? "edit" : "suggest") } as ClusterActionMenuItem] : []),
    ...(menuExtra && view.current ? menuExtra(view.current) : []),
    ...(canEdit && !suggesting ? [
      { id: "format", label: "Format", icon: "type", items: [
        { id: "bold", label: "Bold", shortcut: "Mod+B", onSelect: () => command(toggleMark(S.marks.strong)) },
        { id: "italic", label: "Italic", shortcut: "Mod+I", onSelect: () => command(toggleMark(S.marks.em)) },
        { id: "strike", label: "Strikethrough", shortcut: "Mod+Shift+X", onSelect: () => command(toggleMark(S.marks.strike)) },
        { id: "highlight", label: "Highlight", shortcut: "Mod+Shift+H", onSelect: () => command(toggleMark(S.marks.highlight, { color: "yellow" })) },
        { id: "code", label: "Code", shortcut: "Mod+E", onSelect: () => command(toggleMark(S.marks.code)) },
      ] },
      { id: "turn-into", label: "Turn into", icon: "text", items: [
        { id: "paragraph", label: "Text", shortcut: "Mod+Alt+0", onSelect: () => command(setBlock("paragraph")) },
        ...([1, 2, 3] as const).map((level) => ({ id: `h${level}`, label: `Heading ${level}`, shortcut: `Mod+Alt+${level}`, onSelect: () => command(setBlock(`h${level}`)) })),
        { id: "bullet", label: "Bulleted list", shortcut: "Mod+Shift+8", separatorBefore: true, onSelect: () => command(toggleList("bullet")) },
        { id: "ordered", label: "Numbered list", shortcut: "Mod+Shift+7", onSelect: () => command(toggleList("ordered")) },
        { id: "task", label: "Checklist", shortcut: "Mod+Shift+9", onSelect: () => command(toggleList("task")) },
        { id: "quote", label: "Quote", separatorBefore: true, onSelect: () => command(setBlock("quote")) },
        { id: "code-block", label: "Code block", onSelect: () => command(setBlock("code")) },
      ] },
      { id: "link", label: "Link…", icon: "link", onSelect: () => void addLink() },
    ] as ClusterActionMenuItem[] : []),
    { id: "full", label: full ? "Leave full screen" : "Full screen", icon: full ? "minimize" : "fullscreen", shortcut: "Mod+Shift+F", separatorBefore: true, onSelect: toggleFull },
    { id: "select-all", label: "Select all", icon: "check", shortcut: "Mod+A", separatorBefore: true, onSelect: inEditor((editor) => editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 0, editor.state.doc.content.size)))) },
    ];
  };

  const counts = editorState ? documentCounts(editorState.doc) : { words: 0, characters: 0 };
  const pages = editorState ? notePageCount(editorState) : 1;
  const headings = editorState && outline ? documentOutline(editorState.doc) : [];
  const smaller = [...ZOOMS].reverse().find((value) => value < zoom - .001), larger = ZOOMS.find((value) => value > zoom + .001);
  /** The page as wide as the window, up to twice its size. */
  function fitWidth() {
    const room = (canvas.current?.clientWidth || PAGE_WIDTH) - 48;
    changeZoom(Math.min(2, Math.max(.75, Math.floor(room / PAGE_WIDTH / (full ? scale : 1) * 100) / 100)));
  }
  const sideButton = (key: "history", icon: string, label: string) => <button type="button" className="pj-notes__comments" title={label} aria-label={label} aria-pressed={side === key} onClick={() => setSide(side === key ? null : key)}><LibraryIcon set="tabler" name={icon} /></button>;

  return <article ref={article} className={`pj-notes__doc ${className}`.trim()} data-note-id={id} data-full={full || undefined} data-writing={script?.kind} style={{ "--note-font": noteFontFamily(style.font), "--note-size": `${style.size}px`, "--note-zoom": full ? zoom * scale : zoom } as CSSProperties}>
    <header className="pj-notes__bar">
      {onClose && !full ? <ClusterIconButton size="compact" className={closeIcon === "close" ? undefined : "pj-notes__back"} label={closeLabel} onClick={onClose}><ClusterIcon name={closeIcon} /></ClusterIconButton> : null}
      <div className="pj-notes__title">{doc ? <ClusterTextInput value={doc.title} readOnly={!canEdit} onChange={(event) => editTitle(event.target.value)} placeholder="Untitled" aria-label="Note title"
        onKeyDown={(event) => { if (event.key === "Enter" || event.key === "ArrowDown") { event.preventDefault(); view.current?.focus(); } }} /> : null}</div>
      {locked ? <span className="pj-notes__locked"><ClusterIcon name="lock" />Locked</span> : <span className="pj-notes__state" data-state={sync}>{syncLabel}</span>}
      <span className="pj-notes__people">{others.slice(0, 6).map((person) => <button type="button" key={`${person.userId}-${person.clientId}`} title={`${person.userName}${person.editing ? " is editing" : " is viewing"}${caretOf(person) ? " · go to" : ""}`} style={{ background: collaborationColor(person.userId), "--person-color": collaborationColor(person.userId) } as CSSProperties} onClick={() => jumpTo(person)}><PersonPicture userId={person.userId} name={person.userName} /></button>)}</span>
      <button type="button" className="pj-notes__comments" title="Outline" aria-label="Outline" aria-pressed={outline} onClick={toggleOutline}><LibraryIcon set="tabler" name="list-tree" /></button>
      {outside ? null : sideButton("history", "history", "Version history")}
      {canComment ? <button type="button" className="pj-notes__comments" title="All comments" aria-label="All comments" aria-pressed={railOpen} onClick={() => setRailOpen(!railOpen)}>
        <ClusterIcon name="comment" />{openCards.length ? <b>{openCards.length}</b> : null}
      </button> : null}
      {!outside || outside.canDownload ? <button type="button" className="pj-notes__comments" title="Print or save as PDF" aria-label="Print" onClick={print}><LibraryIcon set="tabler" name="printer" /></button> : null}
      <button type="button" className="pj-notes__comments" title={full ? "Leave full screen (Esc)" : "Full screen (Ctrl+Shift+F)"} aria-label={full ? "Leave full screen" : "Full screen"} aria-pressed={full} onClick={toggleFull}><ClusterIcon name={full ? "minimize" : "fullscreen"} /></button>
      {canEdit && onDelete && doc && !full ? <ClusterButton size="compact" variant={confirmDelete ? "danger" : "quiet"} onClick={() => void remove()} onBlur={() => setConfirmDelete(false)} aria-label="Move note to Trash">{confirmDelete ? "Move to Trash?" : <ClusterIcon name="trash" />}</ClusterButton> : null}
      {canEdit && !outside ? <ShareButton itemId={id} /> : null}
    </header>
      {canWrite && !preview ? <div className="pj-notes__ribbon"><div className="pj-notes__tools" aria-label="Formatting" data-suggesting={suggesting || undefined}>
        <input ref={fontInput} type="file" hidden multiple accept=".ttf,.otf,.woff,.woff2" onChange={(event) => void uploadFonts(event.target.files)} />
        {picking ? <ItemPicker key={picking} multiple filesOnly={picking === "media"} accept={picking === "media" ? "image/*,video/*" : undefined} title={picking === "media" ? "Images and videos" : "Link to"} action="Insert" onChoose={picking === "media" ? placeFromLibrary : placeLinks} onClose={() => { setPicking(null); view.current?.focus(); }} /> : null}
        <input ref={mediaInput} type="file" hidden multiple accept="image/*,video/*" data-upload-source="computer" onChange={(event) => {
          const files = Array.from(event.target.files || []);
          if (files.length && view.current) uploadFiles(view.current, files, view.current.state.selection.from, { upload: uploadMedia, onError: setError });
          event.target.value = "";
        }} />
        <button type="button" title="Undo (⌘Z)" aria-label="Undo" disabled={!editorState || !undoDepth(editorState)} onMouseDown={(event) => event.preventDefault()} onClick={() => command(undo)}><LibraryIcon set="tabler" name="arrow-back-up" /></button>
        <button type="button" title="Redo (⌘⇧Z)" aria-label="Redo" disabled={!editorState || !redoDepth(editorState)} onMouseDown={(event) => event.preventDefault()} onClick={() => command(redo)}><LibraryIcon set="tabler" name="arrow-forward-up" /></button>
        <i className="pj-notes__sep" aria-hidden="true" />
        <button type="button" className="pj-notes__mode" title={canEdit ? "Suggest changes instead of making them" : "Your changes are suggestions for the note's editors"} aria-pressed={suggesting} disabled={!canEdit} onMouseDown={(event) => event.preventDefault()} onClick={() => setMode(mode === "edit" ? "suggest" : "edit")}><ClusterIcon name="pen" />{suggesting ? "Suggesting" : "Editing"}</button>
        <button type="button" title="Comment" aria-label="Comment" onMouseDown={(event) => event.preventDefault()} onClick={commentOnSelection}><ClusterIcon name="comment" /></button>
        {suggesting ? null : <><i className="pj-notes__sep" aria-hidden="true" />
        <span className="pj-notes__menu-anchor">
          <button type="button" className="pj-notes__block" title="Text style" aria-expanded={menu === "block"} onMouseDown={(event) => event.preventDefault()} onClick={() => setMenu(menu === "block" ? null : "block")}>{block}<ClusterIcon name="chevron-down" /></button>
          {menu === "block" ? <div className="pj-notes__menu" role="menu">
            {([["paragraph", "Text"], ["h1", "Heading 1"], ["h2", "Heading 2"], ["h3", "Heading 3"], ["quote", "Quote"], ["code", "Code"]] as const).map(([key, label]) =>
              <button key={key} type="button" role="menuitemradio" aria-checked={block === label} data-block={key} onMouseDown={(event) => event.preventDefault()} onClick={() => runBlock(key)}>{label}</button>)}
          </div> : null}
        </span>
        {tool("B", "Bold (⌘B)", () => command(toggleMark(S.marks.strong)), active("strong"))}
        <button type="button" title="Italic (⌘I)" aria-pressed={active("em")} onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleMark(S.marks.em))}><i>I</i></button>
        <button type="button" title="Strikethrough (⌘⇧X)" aria-pressed={active("strike")} onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleMark(S.marks.strike))}><s>S</s></button>
        <button type="button" title="Highlight (⌘⇧H)" aria-pressed={active("highlight")} onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleMark(S.marks.highlight, { color: "yellow" }))}><span className="pj-notes__mark">H</span></button>
        <span className="pj-notes__menu-anchor">
          <button type="button" title="Color" aria-expanded={menu === "color"} onMouseDown={(event) => event.preventDefault()} onClick={() => setMenu(menu === "color" ? null : "color")}><span className="pj-notes__swatch-icon" /></button>
          {menu === "color" ? <div className="pj-notes__menu" role="menu">
            <small>Text</small>
            <div className="pj-notes__swatches">{NOTE_COLORS.map((color) => <button key={color} type="button" title={color} data-color={color} className="md-color" onMouseDown={(event) => event.preventDefault()} onClick={() => applyColor(color)}>A</button>)}</div>
            <small>Highlight</small>
            <div className="pj-notes__swatches">{NOTE_COLORS.map((color) => <button key={color} type="button" title={`${color} highlight`} onMouseDown={(event) => event.preventDefault()} onClick={() => applyColor(`hl-${color}`)}><mark data-color={color}>A</mark></button>)}</div>
            {paletteRows.map((entry) => <div key={entry.id} className="pj-notes__palette">
              <small>{entry.title || "Palette"}</small>
              <div className="pj-notes__swatches pj-notes__swatches--palette">{entry.palette.colors.map((color, index) => <button key={`${color.hex}-${index}`} type="button" className="pj-notes__recent" title={`${color.name ? `${color.name} · ` : ""}${color.hex.toUpperCase()} (Shift-click to highlight)`} aria-label={`Text in ${color.name || color.hex}`} style={{ background: color.hex }}
                onMouseDown={(event) => event.preventDefault()} onClick={(event) => applyColor(event.shiftKey ? `hl-${color.hex}` : color.hex)} />)}</div>
            </div>)}
            <small>Any color</small>
            <div className="pj-notes__custom">
              <input type="color" value={customColor} onChange={(event) => setCustomColor(event.target.value)} aria-label="Pick a color" />
              <button type="button" title="Text in this color" onMouseDown={(event) => event.preventDefault()} onClick={() => pickCustomColor(false)} style={{ color: customColor }}>A</button>
              <button type="button" title="Highlight in this color" onMouseDown={(event) => event.preventDefault()} onClick={() => pickCustomColor(true)}><mark data-color="custom" style={{ backgroundColor: `color-mix(in srgb, ${customColor} 32%, transparent)` }}>A</mark></button>
              {customColors.map((color) => <button key={color} type="button" className="pj-notes__recent" title={color} style={{ background: color }} onClick={() => setCustomColor(color)} />)}
            </div>
            <button type="button" className="pj-notes__clear" onMouseDown={(event) => event.preventDefault()} onClick={() => applyColor("none")}>No color</button>
          </div> : null}
        </span>
        <span className="pj-notes__menu-anchor">
          <button type="button" title="Font and size" aria-expanded={menu === "font"} onMouseDown={(event) => event.preventDefault()} onClick={openFontMenu}>Aa</button>
          {menu === "font" ? <div className="pj-notes__menu pj-notes__menu--font" role="menu">
            <small>{forSelection ? "Selection" : "Whole note"}</small>
            {BUILTIN_NOTE_FONTS.map(([value, label]) => <button key={value} type="button" role="menuitemradio" aria-checked={!forSelection && style.font === value} data-font="" style={{ "--md-font": noteFontFamily(value) } as CSSProperties} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseFont(value)}>{label}</button>)}
            {fonts.fonts.map((font) => <button key={font.id} type="button" role="menuitemradio" aria-checked={!forSelection && style.font === `lib-${font.id}`} data-font="" style={{ "--md-font": noteFontFamily(`lib-${font.id}`) } as CSSProperties} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseFont(`lib-${font.id}`)}>{font.name}</button>)}
            {outside ? null : <button type="button" className="pj-notes__upload" disabled={Boolean(fontBusy && fontBusy === "Uploading…")} onClick={() => fontInput.current?.click()}><ClusterIcon name="plus" />{fontBusy === "Uploading…" ? "Uploading…" : "Upload fonts"}</button>}
            {fontBusy && fontBusy !== "Uploading…" ? <p className="pj-notes__menu-error">{fontBusy}</p> : null}
            <small>Size</small>
            <div className="pj-notes__sizes">
              {SIZES.map((value) => <button key={value} type="button" role="menuitemradio" aria-checked={!forSelection && style.size === value} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseSize(value)}>{value}</button>)}
              <input type="number" min={8} max={96} placeholder={String(style.size)} value={sizeDraft} aria-label="Size in points" onChange={(event) => setSizeDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter" && sizeDraft) { event.preventDefault(); chooseSize(Number(sizeDraft)); } }} />
            </div>
          </div> : null}
        </span>
        <i className="pj-notes__sep" aria-hidden="true" />
        <button type="button" title="Bulleted list" onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleList("bullet"))}><ClusterIcon name="list" /></button>
        <button type="button" title="Numbered list" onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleList("ordered"))}>1.</button>
        <button type="button" title="Checklist" onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleList("task"))}><ClusterIcon name="check" /></button>
        <i className="pj-notes__sep" aria-hidden="true" />
        <button type="button" title="Link" aria-pressed={active("link")} onMouseDown={(event) => event.preventDefault()} onClick={() => void addLink()}><ClusterIcon name="link" /></button>
        <button type="button" title="Code (⌘E)" aria-pressed={active("code")} onMouseDown={(event) => event.preventDefault()} onClick={() => command(toggleMark(S.marks.code))}><ClusterIcon name="code" /></button>
        {editorState && isInTable(editorState) ? <span className="pj-notes__table-tools" role="group" aria-label="Table">
          {([["row-insert-bottom", "Add row", addRowAfter], ["column-insert-right", "Add column", addColumnAfter], ["row-remove", "Delete row", deleteRow], ["column-remove", "Delete column", deleteColumn], ["table-off", "Delete table", deleteTable]] as const).map(([icon, title, run]) =>
            <button key={icon} type="button" title={title} aria-label={title} onMouseDown={(event) => event.preventDefault()} onClick={() => command(run)}><LibraryIcon set="tabler" name={icon} /></button>)}
        </span> : null}
        <span className="pj-notes__menu-anchor">
          <button type="button" title="Insert image, GIF or video" aria-expanded={menu === "insert"} onMouseDown={(event) => event.preventDefault()} onClick={() => setMenu(menu === "insert" ? null : "insert")}><ClusterIcon name="image" /></button>
          {menu === "insert" ? <div className="pj-notes__menu" role="menu">
            <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => runBlock("media")}><ClusterIcon name="upload" />Upload image or video</button>
            {outside ? null : <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => runBlock("library")}><ClusterIcon name="library" />From Library</button>}
            {outside ? null : <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => runBlock("item")}><ClusterIcon name="link" />Link to a project, board, file…</button>}
            <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => runBlock("table")}><ClusterIcon name="grid" />Table</button>
            <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => runBlock("divider")}><ClusterIcon name="minus" />Divider</button>
          </div> : null}
        </span></>}
      </div></div> : null}
    {error ? <p className="pj-work__error" role="alert" onClick={() => setError("")}>{error}</p> : null}
    <div className="pj-notes__body" data-rail={side ? "open" : undefined}>
      {outline ? <nav className="pj-notes__outline" aria-label="Outline">
        {headings.length ? headings.map((heading) => <button key={heading.pos} type="button" data-level={heading.level} onClick={() => { const editor = view.current; if (!editor) return; editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, Math.min(heading.pos + 1, editor.state.doc.content.size))).scrollIntoView()); editor.focus(); }}>{heading.text}</button>)
          : <p>Headings show here.</p>}
      </nav> : null}
      <div ref={canvas} className="pj-notes__canvas">
        {preview ? <div className="pj-notes__preview-bar" role="status">
          <LibraryIcon set="tabler" name="history" />
          <span>{when(preview.createdAt)}{preview.actorName ? ` · ${preview.actorName}` : ""}</span>
          {canEdit ? <ClusterButton size="compact" variant="primary" onClick={restoreVersion}>Restore</ClusterButton> : null}
          <ClusterButton size="compact" variant="quiet" onClick={() => setPreview(null)}>Back to current</ClusterButton>
        </div> : null}
        <div className="pj-notes__page">
          {!doc ? <p className="pv-empty">{sync === "error" ? "" : "Opening…"}</p> : <>
            {preview ? <div className="pj-notes__read pj-notes__version">{preview.title && preview.title !== doc.title ? <h1>{preview.title}</h1> : null}{renderMarkdown(preview.body || "", undefined, { mediaUrl })}</div> : null}
            <div ref={host} className="pj-notes__editor-host" hidden={Boolean(preview)} />
          </>}
        </div>
        {!preview && !railOpen && !(full && !pendingAnchor) && (openCards.length || pendingAnchor) ? <div ref={margin} className="pj-notes__margin"><NoteMargin cards={openCards} active={activeCard} onActive={(key) => setActiveCard(key)} draft={pendingAnchor} onDraftDone={endDraft} tops={() => { const tops = cardTops(); return tops; }} measure={`${zoom}|${full}|${outline}|${body.current.length}|${editorState?.doc.content.size}|${editorState ? notePageSignature(editorState) : ""}`} people={people} actions={commentActions} canSettle={canEdit} canResolveAll={canEdit || !outside} /></div> : null}
      </div>
      <aside className="pj-notes__rail" hidden={!side} aria-label={side === "history" ? "Version history" : "Comments"}>
        {side === "history" ? <div className="pj-notes__history">
          <header><strong>Version history</strong></header>
          <button type="button" aria-current={!preview} onClick={() => setPreview(null)}><span>Current</span><small>{syncLabel}</small></button>
          {versions === null ? <p>Loading…</p> : !versions.length ? <p>Earlier versions appear here as the note is edited.</p>
            : versions.map((version) => <button key={version.id} type="button" aria-current={preview?.id === version.id} onClick={() => void openVersion(version)}>
              <span>{when(version.createdAt)}</span><small><i className="pj-notes__who"><PersonPicture userId={version.actorId} name={version.actorName || "Someone"} /></i>{version.actorName || "Someone"}</small>
            </button>)}
        </div> : null}
        {side === "comments" ? <>
          <NoteCommentList cards={canComment ? cards : openCards} active={activeCard} onActive={showCard} onNew={() => { setRailOpen(false); commentOnSelection(); }} people={people} actions={commentActions} canSettle={canEdit} canResolveAll={canEdit || !outside} />
          {canEdit && suggestions.length > 1 ? <div className="nc-all"><ClusterButton size="compact" variant="quiet" onClick={() => settleAll(false)}>Reject all</ClusterButton><ClusterButton size="compact" variant="secondary" onClick={() => settleAll(true)}>Accept all {suggestions.length}</ClusterButton></div> : null}
        </> : null}
      </aside>
    </div>
    <footer className="pj-notes__status">
      <span>{counts.words.toLocaleString()} word{counts.words === 1 ? "" : "s"}</span>
      <span>{counts.characters.toLocaleString()} characters</span>
      {script?.kind === "video" && editorState ? <span title="At a normal speaking pace">{runtimeLabel(spokenWords(editorState.doc))} spoken</span> : <span>{Math.max(1, Math.round(counts.words / 200))} min read</span>}
      {pages > 1 ? <span>{pages} pages</span> : null}
      <span className="pj-notes__zoom">
        <button type="button" aria-label="Zoom out" disabled={!smaller} onClick={() => changeZoom(smaller || zoom)}><LibraryIcon set="tabler" name="minus" /></button>
        <button type="button" className="pj-notes__zoom-value" title="Reset zoom" onClick={() => changeZoom(1)}>{Math.round(zoom * 100)}%</button>
        <button type="button" aria-label="Zoom in" disabled={!larger} onClick={() => changeZoom(larger || zoom)}><LibraryIcon set="tabler" name="plus" /></button>
        <button type="button" title="Fit to the window" onClick={fitWidth}>Fit</button>
      </span>
    </footer>
    {slashState && slashItems.length ? createPortal(<div className="pj-notes__slash" role="listbox" aria-label="Blocks" style={{ left: slashState.left, top: slashState.top + 6 }}>
      {slashItems.map((item, index) => <button key={item.id} type="button" role="option" aria-selected={index === slashIndex} onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setSlashIndex(index)} onClick={() => runSlash(item)}>
        <ClusterIcon name={item.icon} /><span>{item.label}</span><small>{item.hint}</small>
      </button>)}
    </div>, document.body) : null}
  </article>;
}
