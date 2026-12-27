import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import {
  DECK_ASPECTS, DECK_LAYOUT_LABELS, DECK_LAYOUTS, DECK_SLIDE_WIDTH, DECK_THEME_LABELS, DECK_THEMES, DECK_TRANSITIONS, deckAspectRatio, deckRoleSize,
  parseDeckDocument, serializeDeckDocument, type DeckDocument, type DeckElement, type DeckLayout, type DeckSlide, type DeckTextRole,
} from "@cluster/shared";
import { api, API_URL, ApiError, isApiNetworkFailure, uploadApi } from "../../core/api";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { LibraryIcon } from "../../components/LibraryIcon";
import { showClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ShareButton } from "../sharing/ShareDialog";
import type { LibraryItem } from "../library/library-types";
import { DeckPresenter } from "./DeckPresenter";
import { DeckElementView, DeckSlideView, deckThemeStyle, slideHeight, useBoxWidth, type DeckMediaUrl } from "./DeckSlideView";
import {
  addElement, addSlide, applyLayout, duplicateElements, duplicateSlide, imageElement, moveSlide, removeElements, removeSlides, reorderElements,
  shapeElement, shiftSlide, snap, snapTargets, textElement, updateElements, updateSlide,
} from "./deck-model";
import "./decks.css";

type Sync = "loading" | "saved" | "saving" | "offline" | "error";
type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
const HISTORY_LIMIT = 120;
const SAVE_DELAY = 700;
const TEXT_ROLES: Array<[DeckTextRole, string]> = [["title", "Title"], ["subtitle", "Subtitle"], ["body", "Body"], ["caption", "Caption"]];
const SWATCHES = ["#1d1d1f", "#ffffff", "#8e8e93", "#0a84ff", "#30d158", "#ffd60a", "#ff9f0a", "#ff453a", "#bf5af2", "#64d2ff"];
const LAYOUT_ICON: Record<DeckLayout, string> = { title: "presentation", "title-content": "layout-list", "two-column": "layout-columns", section: "section", image: "photo", quote: "quote", blank: "square" };

const said = (reason: unknown, fallback: string) => reason instanceof ApiError ? reason.userMessage : reason instanceof Error ? reason.message : fallback;
const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
const clampPct = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function imageRatio(file: File) {
  return new Promise<number>((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { resolve(image.naturalWidth && image.naturalHeight ? image.naturalWidth / image.naturalHeight : 16 / 9); URL.revokeObjectURL(url); };
    image.onerror = () => { resolve(16 / 9); URL.revokeObjectURL(url); };
    image.src = url;
  });
}

/**
 * A deck: slides on the left, the slide being edited in the middle, its
 * settings on the right and speaker notes underneath. Saves as you go.
 */
export function DeckEditor({ id, canEdit, autoFocusTitle = false, closeLabel = "Back", onClose, onDelete }: {
  id: string; canEdit: boolean; autoFocusTitle?: boolean; closeLabel?: string; onClose: () => void; onDelete?: () => void;
}) {
  const [title, setTitle] = useState("");
  const [deck, setDeck] = useState<DeckDocument | null>(null);
  const [sync, setSync] = useState<Sync>("loading");
  const [error, setError] = useState("");
  const [slideId, setSlideId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [guides, setGuides] = useState<{ x: number | null; y: number | null }>({ x: null, y: null });
  const [presenting, setPresenting] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [railDrag, setRailDrag] = useState<{ id: string; over: string | null } | null>(null);
  const [panel, setPanel] = useState(true);
  const [, setTick] = useState(0);

  const deckRef = useRef<DeckDocument | null>(null);
  const titleRef = useRef("");
  const revision = useRef(0);
  /** The body as the server last had it from us, to tell a rename elsewhere from someone else editing slides. */
  const storedBody = useRef<string | null>(null);
  const dirty = useRef<{ title: boolean; body: boolean }>({ title: false, body: false });
  const saveTimer = useRef<number | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const past = useRef<DeckDocument[]>([]);
  const future = useRef<DeckDocument[]>([]);
  const gestureStart = useRef<DeckDocument | null>(null);
  const clipboard = useRef<DeckElement[]>([]);
  const pictureInput = useRef<HTMLInputElement | null>(null);
  const replaceTarget = useRef<string | null>(null);
  const root = useRef<HTMLDivElement | null>(null);
  const stage = useRef<HTMLDivElement | null>(null);
  const [stageBox, stageWidth] = useBoxWidth<HTMLDivElement>();
  const write = canEdit && sync !== "loading";

  const mediaUrl: DeckMediaUrl = useCallback((media) => `${API_URL}/api/library/${encodeURIComponent(id)}/media/${encodeURIComponent(media)}`, [id]);
  const slide = deck?.slides.find((entry) => entry.id === slideId) || deck?.slides[0] || null;
  const slideIndex = deck && slide ? deck.slides.indexOf(slide) : 0;
  const picked = slide?.elements.filter((element) => selected.has(element.id)) || [];
  const single = picked.length === 1 ? picked[0]! : null;

  // ---- Loading and saving --------------------------------------------------

  useEffect(() => {
    let live = true;
    setSync("loading");
    api<LibraryItem & { body?: string | null }>(`/api/library/${encodeURIComponent(id)}`).then((item) => {
      if (!live) return;
      const parsed = parseDeckDocument(item.body);
      revision.current = Number(item.revision || 0);
      storedBody.current = serializeDeckDocument(parsed);
      titleRef.current = item.title || "";
      deckRef.current = parsed;
      setTitle(item.title || "");
      setDeck(parsed);
      setSlideId(parsed.slides[0]?.id || null);
      setSync("saved");
      // A new deck starts with its name ready to type over.
      if (autoFocusTitle && canEdit) window.setTimeout(() => document.querySelector<HTMLInputElement>(`[data-deck-id="${id}"] .deck-doc__title input`)?.select(), 60);
    }).catch((reason) => { if (live) { setSync("error"); setError(said(reason, "This deck couldn't be opened.")); } });
    return () => { live = false; };
    // Opening happens once per deck.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const save = useCallback(async (): Promise<void> => {
    if (saving.current) { await saving.current; if (dirty.current.title || dirty.current.body) return save(); return; }
    if (!dirty.current.title && !dirty.current.body) return;
    const payload: Record<string, unknown> = { expectedRevision: revision.current };
    if (dirty.current.body && deckRef.current) payload.body = serializeDeckDocument(deckRef.current);
    if (dirty.current.title) payload.title = titleRef.current.trim() || "Untitled deck";
    dirty.current = { title: false, body: false };
    setSync("saving");
    const run = (async () => {
      try {
        const saved = await api<LibraryItem>(`/api/library/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(payload) });
        revision.current = Number(saved.revision || revision.current + 1);
        if (typeof payload.body === "string") storedBody.current = serializeDeckDocument(parseDeckDocument(payload.body));
        setSync(dirty.current.title || dirty.current.body ? "saving" : "saved");
        setError("");
      } catch (reason) {
        const current = reason instanceof ApiError && reason.status === 409 ? (reason.payload as { current?: (LibraryItem & { body?: string | null }) | null } | undefined)?.current : null;
        if (current && serializeDeckDocument(parseDeckDocument(current.body)) === storedBody.current) {
          // Only something else about the item changed (a rename, a tag, a move): keep the slides and send them again.
          revision.current = Number(current.revision || 0);
          if (payload.body !== undefined) dirty.current.body = true;
          if (payload.title !== undefined && current.title === titleRef.current) dirty.current.title = false;
          else if (payload.title !== undefined) dirty.current.title = true;
          return;
        }
        if (current) {
          // Someone else saved first. Theirs is what's stored now, so that's what shows.
          const parsed = parseDeckDocument(current.body);
          revision.current = Number(current.revision || 0);
          storedBody.current = serializeDeckDocument(parsed);
          deckRef.current = parsed;
          titleRef.current = current.title || titleRef.current;
          setDeck(parsed);
          setTitle(titleRef.current);
          past.current = [];
          future.current = [];
          setSync("saved");
          setError("Someone else changed this deck at the same time, so it now shows their version. Your last change wasn't kept.");
          return;
        }
        if (payload.body !== undefined) dirty.current.body = true;
        if (payload.title !== undefined) dirty.current.title = true;
        setSync(isApiNetworkFailure(reason) ? "offline" : "error");
        setError(isApiNetworkFailure(reason) ? "" : said(reason, "The deck couldn't be saved."));
      }
    })();
    saving.current = run;
    try { await run; } finally { saving.current = null; }
    if (dirty.current.title || dirty.current.body) schedule();
    // `schedule` is defined below and stable for this deck.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const schedule = useCallback((delay = SAVE_DELAY) => {
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { saveTimer.current = null; void save(); }, delay);
  }, [save]);

  // Offline or a failed save: try again now and then.
  useEffect(() => {
    if (sync !== "offline" && sync !== "error") return;
    const timer = window.setTimeout(() => void save(), sync === "offline" ? 5000 : 15000);
    return () => window.clearTimeout(timer);
  }, [sync, save]);

  // Leaving with unsaved changes sends them on the way out.
  useEffect(() => {
    const flush = () => { if (dirty.current.title || dirty.current.body) void save(); };
    window.addEventListener("pagehide", flush);
    return () => { window.removeEventListener("pagehide", flush); flush(); };
  }, [save]);

  /** Show a change. With `history`, it can be undone; without, it's part of a drag or typing still going on. */
  function change(next: DeckDocument, history = true) {
    if (!write) return;
    const before = deckRef.current;
    if (history && before) {
      past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), gestureStart.current || before];
      future.current = [];
      gestureStart.current = null;
    }
    deckRef.current = next;
    dirty.current.body = true;
    setDeck(next);
    schedule();
  }
  /** Begin a change made of many small steps (dragging, typing); it undoes as one. */
  function beginGesture() { if (!gestureStart.current) gestureStart.current = deckRef.current; }
  function endGesture() {
    const start = gestureStart.current;
    gestureStart.current = null;
    if (start && deckRef.current && start !== deckRef.current) {
      past.current = [...past.current.slice(-(HISTORY_LIMIT - 1)), start];
      future.current = [];
      setTick((value) => value + 1);
    }
  }
  function undo() {
    const previous = past.current.at(-1);
    if (!previous || !deckRef.current) return;
    past.current = past.current.slice(0, -1);
    future.current = [deckRef.current, ...future.current].slice(0, HISTORY_LIMIT);
    restore(previous);
  }
  function redo() {
    const next = future.current[0];
    if (!next || !deckRef.current) return;
    future.current = future.current.slice(1);
    past.current = [...past.current, deckRef.current];
    restore(next);
  }
  function restore(value: DeckDocument) {
    // Going back to a slide that came or went shows it.
    const before = new Set(deckRef.current?.slides.map((entry) => entry.id));
    const returned = value.slides.find((entry) => !before.has(entry.id));
    const changed = returned || value.slides.find((entry) => deckRef.current?.slides.find((old) => old.id === entry.id) !== entry);
    deckRef.current = value;
    dirty.current.body = true;
    setDeck(value);
    setEditingId(null);
    if (changed && changed.id !== slideId) setSlideId(changed.id);
    else if (!value.slides.some((entry) => entry.id === slideId)) setSlideId(value.slides[0]?.id || null);
    setSelected((current) => new Set([...current].filter((element) => value.slides.some((entry) => entry.elements.some((item) => item.id === element)))));
    schedule();
  }

  function editTitle(value: string) {
    if (!canEdit) return;
    titleRef.current = value;
    setTitle(value);
    dirty.current.title = true;
    schedule(900);
  }

  // ---- Slides --------------------------------------------------------------

  function selectSlide(next: string) { setSlideId(next); setSelected(new Set()); setEditingId(null); }
  function newSlide(layout: DeckLayout, after = slide?.id || null) {
    if (!deck) return;
    const made = addSlide(deck, after, layout);
    if (!made) { setError("A deck holds up to 300 slides."); return; }
    change(made.deck);
    selectSlide(made.slide.id);
  }
  function copySlide(target: string) {
    if (!deck) return;
    const made = duplicateSlide(deck, target);
    if (made) { change(made.deck); selectSlide(made.slide.id); }
  }
  function deleteSlide(target: string) {
    if (!deck) return;
    const index = deck.slides.findIndex((entry) => entry.id === target);
    const next = removeSlides(deck, new Set([target]));
    change(next);
    selectSlide(next.slides[Math.min(index, next.slides.length - 1)]!.id);
  }
  const layoutItems = (pick: (layout: DeckLayout) => void): ClusterActionMenuItem[] => DECK_LAYOUTS.map((layout) => ({ id: `layout-${layout}`, label: DECK_LAYOUT_LABELS[layout], onSelect: () => pick(layout) }));
  function slideMenu(target: DeckSlide, point: { x: number; y: number }, source: HTMLElement | null) {
    if (!deck) return;
    const index = deck.slides.indexOf(target);
    showClusterMenu(point, source, "Slide actions", [
      { id: "present", label: "Present from here", icon: "play", onSelect: () => setPresenting(target.id) },
      ...(write ? [
        { id: "new", label: "New slide after", icon: "plus" as const, separatorBefore: true, items: layoutItems((layout) => newSlide(layout, target.id)) },
        { id: "duplicate", label: "Duplicate", icon: "copy" as const, shortcut: "Mod+D", onSelect: () => copySlide(target.id) },
        { id: "hide", label: target.hidden ? "Show when presenting" : "Skip when presenting", icon: "minimize" as const, onSelect: () => change(updateSlide(deck, target.id, (entry) => ({ ...entry, hidden: !entry.hidden || undefined }))) },
        { id: "up", label: "Move up", disabled: index <= 0, onSelect: () => change(shiftSlide(deck, target.id, -1)) },
        { id: "down", label: "Move down", disabled: index >= deck.slides.length - 1, onSelect: () => change(shiftSlide(deck, target.id, 1)) },
        { id: "delete", label: "Delete slide", icon: "trash" as const, danger: true, separatorBefore: true, onSelect: () => deleteSlide(target.id) },
      ] : []),
    ]);
  }

  // ---- Elements ------------------------------------------------------------

  function place(element: Omit<DeckElement, "id">, edit = false) {
    if (!deck || !slide) return;
    const made = addElement(deck, slide.id, element);
    if (!made) { setError("A slide holds up to 60 things."); return; }
    change(made.deck);
    setSelected(new Set([made.element.id]));
    setEditingId(edit && made.element.kind === "text" ? made.element.id : null);
  }
  function patchPicked(patch: Partial<DeckElement> | ((element: DeckElement) => DeckElement), history = true) {
    if (!deck || !slide || !selected.size) return;
    change(updateElements(deck, slide.id, selected, typeof patch === "function" ? patch : (element) => ({ ...element, ...patch })), history);
  }
  function deletePicked() {
    if (!deck || !slide || !selected.size) return;
    change(removeElements(deck, slide.id, selected));
    setSelected(new Set());
    setEditingId(null);
  }
  function duplicatePicked() {
    if (!deck || !slide || !selected.size) return;
    const made = duplicateElements(deck, slide.id, selected);
    change(made.deck);
    setSelected(made.ids);
  }
  function pasteElements() {
    if (!deck || !slide || !clipboard.current.length) return;
    let next = deck;
    const ids = new Set<string>();
    for (const element of clipboard.current) {
      const { id: _old, ...rest } = element;
      const made = addElement(next, slide.id, { ...rest, x: rest.x + 2, y: rest.y + 2 });
      if (!made) break;
      next = made.deck;
      ids.add(made.element.id);
    }
    change(next);
    setSelected(ids);
    clipboard.current = clipboard.current.map((element) => ({ ...element, x: element.x + 2, y: element.y + 2 }));
  }

  async function uploadPictures(files: File[], replace: string | null = null) {
    if (!write || !slide) return;
    const pictures = files.filter((file) => file.type.startsWith("image/")).slice(0, 12);
    if (!pictures.length) { if (files.length) setError("Slides take pictures (PNG, JPEG, GIF, WebP, AVIF)."); return; }
    setSync("saving");
    for (const file of pictures) {
      try {
        const [ratio, upload] = await Promise.all([imageRatio(file), uploadApi<{ ok: true; ref: string }>(`/api/library/${encodeURIComponent(id)}/media`, {
          file, label: `Deck picture ${file.name || ""}`.trim(), persistBeforeTransfer: false, queueWhenOffline: false,
          body: { originalName: file.name || `picture.${(file.type.split("/")[1] || "png").replace(/[^a-z0-9]/gi, "")}`, mimeType: file.type || "application/octet-stream" },
        })]);
        const ref = upload.result?.ref;
        if (!ref || !deckRef.current) throw new Error("That upload didn't finish.");
        const current = deckRef.current;
        if (replace) change(updateElements(current, slide.id, new Set([replace]), (element) => ({ ...element, ref })));
        else {
          // An empty picture slot on the slide takes the first picture.
          const slot = current.slides.find((entry) => entry.id === slide.id)?.elements.find((element) => element.kind === "image" && !element.ref);
          if (slot) { change(updateElements(current, slide.id, new Set([slot.id]), (element) => ({ ...element, ref }))); setSelected(new Set([slot.id])); }
          else {
            const made = addElement(current, slide.id, imageElement(ref, ratio, deckAspectRatio(current.aspect)));
            if (made) { change(made.deck); setSelected(new Set([made.element.id])); }
          }
        }
        replace = null;
      } catch (reason) { setError(said(reason, "That picture couldn't be added.")); }
    }
    setSync(dirty.current.body ? "saving" : "saved");
  }

  // ---- Dragging and resizing ----------------------------------------------

  function pointerPct(event: { clientX: number; clientY: number }) {
    const rect = stage.current!.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width) * 100, y: ((event.clientY - rect.top) / rect.height) * 100 };
  }

  function startMove(event: ReactPointerEvent, element: DeckElement) {
    if (!deck || !slide || event.button !== 0) return;
    event.stopPropagation();
    if (editingId === element.id) return;
    setEditingId(null);
    let ids = selected;
    if (event.shiftKey || event.metaKey || event.ctrlKey) {
      ids = new Set(selected);
      if (ids.has(element.id)) ids.delete(element.id); else ids.add(element.id);
      setSelected(ids);
      return;
    }
    if (!ids.has(element.id)) { ids = new Set([element.id]); setSelected(ids); }
    if (!write) return;
    const origin = pointerPct(event);
    const starts = new Map(slide.elements.filter((entry) => ids.has(entry.id)).map((entry) => [entry.id, { x: entry.x, y: entry.y, w: entry.w, h: entry.h }]));
    const bounds = [...starts.values()].reduce((box, entry) => ({ x: Math.min(box.x, entry.x), y: Math.min(box.y, entry.y), r: Math.max(box.r, entry.x + entry.w), b: Math.max(box.b, entry.y + entry.h) }), { x: Infinity, y: Infinity, r: -Infinity, b: -Infinity });
    const targets = snapTargets(slide, ids);
    let moved = false;
    const onMove = (move: PointerEvent) => {
      const at = pointerPct(move);
      let dx = at.x - origin.x;
      let dy = at.y - origin.y;
      if (!moved && Math.hypot(dx, dy) < 0.4) return;
      if (!moved) { moved = true; beginGesture(); }
      let guideX: number | null = null;
      let guideY: number | null = null;
      if (!move.altKey) {
        const tolerance = 0.8;
        const sx = snap(bounds.x + dx, bounds.r - bounds.x, targets.xs, tolerance);
        const sy = snap(bounds.y + dy, bounds.b - bounds.y, targets.ys, tolerance * deckAspectRatio(deck.aspect));
        dx = sx.value - bounds.x; dy = sy.value - bounds.y; guideX = sx.guide; guideY = sy.guide;
      }
      if (move.shiftKey) { if (Math.abs(dx) > Math.abs(dy)) dy = 0; else dx = 0; }
      setGuides({ x: guideX, y: guideY });
      const current = deckRef.current!;
      change(updateElements(current, slide.id, ids, (entry) => {
        const start = starts.get(entry.id)!;
        return { ...entry, x: Math.round((start.x + dx) * 100) / 100, y: Math.round((start.y + dy) * 100) / 100 };
      }), false);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setGuides({ x: null, y: null });
      if (moved) endGesture();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startResize(event: ReactPointerEvent, element: DeckElement, handle: Handle) {
    if (!deck || !slide || !write) return;
    event.stopPropagation();
    event.preventDefault();
    const origin = pointerPct(event);
    const start = { x: element.x, y: element.y, w: element.w, h: element.h };
    const ratio = start.w / start.h;
    beginGesture();
    const onMove = (move: PointerEvent) => {
      const at = pointerPct(move);
      const dx = at.x - origin.x;
      const dy = at.y - origin.y;
      let { x, y, w, h } = start;
      if (handle.includes("e")) w = start.w + dx;
      if (handle.includes("w")) { w = start.w - dx; x = start.x + dx; }
      if (handle.includes("s")) h = start.h + dy;
      if (handle.includes("n")) { h = start.h - dy; y = start.y + dy; }
      // Pictures keep their shape unless Shift is held; anything else keeps it with Shift.
      const keep = (element.kind === "image") !== move.shiftKey && handle.length === 2;
      if (keep) {
        const nextH = w / ratio;
        if (handle.includes("n")) y = start.y + start.h - nextH;
        h = nextH;
      }
      w = Math.max(1, w); h = Math.max(element.shape === "line" ? 0.3 : 1, h);
      if (handle.includes("w")) x = Math.min(x, start.x + start.w - 1);
      if (handle.includes("n")) y = Math.min(y, start.y + start.h - 0.3);
      const current = deckRef.current!;
      change(updateElements(current, slide.id, new Set([element.id]), (entry) => ({ ...entry, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, w: Math.round(w * 100) / 100, h: Math.round(h * 100) / 100 })), false);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      endGesture();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function editText(element: DeckElement, value: string) {
    if (!deck || !slide) return;
    beginGesture();
    change(updateElements(deckRef.current!, slide.id, new Set([element.id]), (entry) => ({ ...entry, text: value.slice(0, 4000) })), false);
  }

  // ---- Keys, paste and drop -------------------------------------------------

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (presenting || !deck || !slide) return;
      if (!root.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      if (document.querySelector(".cluster-action-menu-panel-v428, .modal")) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === "enter" || event.key === "F5") { event.preventDefault(); setPresenting(event.shiftKey ? slide.id : deck.slides[0]!.id); return; }
      if (isTyping(event.target)) return;
      if (mod && key === "z") { event.preventDefault(); if (event.shiftKey) redo(); else undo(); return; }
      if (mod && key === "y") { event.preventDefault(); redo(); return; }
      if (!write) {
        if (["ArrowDown", "ArrowRight", "PageDown"].includes(event.key)) { event.preventDefault(); selectSlide(deck.slides[Math.min(slideIndex + 1, deck.slides.length - 1)]!.id); }
        if (["ArrowUp", "ArrowLeft", "PageUp"].includes(event.key)) { event.preventDefault(); selectSlide(deck.slides[Math.max(slideIndex - 1, 0)]!.id); }
        return;
      }
      if (mod && key === "a") { event.preventDefault(); setSelected(new Set(slide.elements.map((element) => element.id))); return; }
      if (mod && key === "d") { event.preventDefault(); if (selected.size) duplicatePicked(); else copySlide(slide.id); return; }
      if (mod && key === "c" && selected.size) { clipboard.current = picked.map((element) => ({ ...element })); return; }
      if (mod && key === "x" && selected.size) { clipboard.current = picked.map((element) => ({ ...element })); deletePicked(); return; }
      if (mod && key === "v" && clipboard.current.length) { event.preventDefault(); pasteElements(); return; }
      if (mod && key === "m") { event.preventDefault(); newSlide("title-content"); return; }
      if (event.key === "Escape") { if (selected.size) { event.preventDefault(); setSelected(new Set()); } return; }
      if (!selected.size) {
        if (event.key === "PageDown") { event.preventDefault(); selectSlide(deck.slides[Math.min(slideIndex + 1, deck.slides.length - 1)]!.id); }
        if (event.key === "PageUp") { event.preventDefault(); selectSlide(deck.slides[Math.max(slideIndex - 1, 0)]!.id); }
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); deletePicked(); return; }
      if (event.key === "Enter" && single?.kind === "text") { event.preventDefault(); setEditingId(single.id); return; }
      const step = event.shiftKey ? 5 : 0.5;
      const nudge = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key as "ArrowLeft"];
      if (nudge) { event.preventDefault(); patchPicked((element) => ({ ...element, x: Math.round((element.x + nudge[0]!) * 100) / 100, y: Math.round((element.y + nudge[1]!) * 100) / 100 })); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (!write || presenting || isTyping(event.target) || !root.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      const files = Array.from(event.clipboardData?.files || []).filter((file) => file.type.startsWith("image/"));
      if (!files.length) return;
      event.preventDefault();
      void uploadPictures(files);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  });

  // ---- Printing ------------------------------------------------------------

  useEffect(() => {
    if (!printing) return;
    document.documentElement.classList.add("deck-printing");
    const done = () => { document.documentElement.classList.remove("deck-printing"); setPrinting(false); };
    window.addEventListener("afterprint", done, { once: true });
    // Pictures need a moment to arrive before the page is printed.
    const timer = window.setTimeout(() => window.print(), 400);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", done); document.documentElement.classList.remove("deck-printing"); };
  }, [printing]);

  async function remove() {
    if (!confirmDelete) { setConfirmDelete(true); return; }
    try {
      const item = await api<LibraryItem>(`/api/library/${id}`);
      await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: [id], action: "trash", expectedRevisions: { [id]: Number(item.revision || 0) } }) });
      onDelete?.();
    } catch (reason) { setError(said(reason, "The deck couldn't be moved to Trash.")); setConfirmDelete(false); }
  }

  const syncLabel = sync === "loading" ? "Opening…" : sync === "saving" ? "Saving…" : sync === "offline" ? "Offline, will save" : sync === "error" ? "Not saved" : "Saved";
  const theme = deck?.theme;
  const scale = stageWidth && deck ? Math.min(stageWidth / DECK_SLIDE_WIDTH, Number.POSITIVE_INFINITY) : 0;

  const insertMenu = (event: { currentTarget: HTMLElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    showClusterMenu({ x: rect.left, y: rect.bottom + 4 }, event.currentTarget, "Add a shape", ([["rect", "Rectangle", "square"], ["rounded", "Rounded rectangle", "square"], ["ellipse", "Circle", "circle"], ["line", "Line", "line"]] as const)
      .map(([shape, label, icon]) => ({ id: shape, label, icon, onSelect: () => place(shapeElement(shape)) })));
  };
  const newSlideMenu = (event: { currentTarget: HTMLElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    showClusterMenu({ x: rect.left, y: rect.bottom + 4 }, event.currentTarget, "New slide", layoutItems((layout) => newSlide(layout)));
  };
  const presentMenu = (event: { currentTarget: HTMLElement }) => {
    const rect = event.currentTarget.getBoundingClientRect();
    showClusterMenu({ x: rect.left, y: rect.bottom + 4 }, event.currentTarget, "Present", [
      { id: "start", label: "From the beginning", icon: "play", shortcut: "Mod+Enter", onSelect: () => setPresenting(deck!.slides[0]!.id) },
      { id: "here", label: "From this slide", icon: "play", onSelect: () => setPresenting(slide!.id) },
    ]);
  };

  const elementTools = single || picked.length ? <section className="deck-panel__group" aria-label="Selected">
    {single?.kind === "text" ? <>
      <h3>Text</h3>
      <div className="deck-panel__row">
        <select aria-label="Text style" value={single.role || "body"} disabled={!write} onChange={(event) => { const role = event.target.value as DeckTextRole; patchPicked({ role, size: deckRoleSize(role), bold: role === "title" ? true : single.bold }); }}>
          {TEXT_ROLES.map(([role, label]) => <option key={role} value={role}>{label}</option>)}
        </select>
        <label className="deck-panel__number"><input type="number" min={8} max={200} value={single.size || 28} disabled={!write} aria-label="Text size" onChange={(event) => patchPicked({ size: Math.min(200, Math.max(8, Number(event.target.value) || 28)) })} /><span>pt</span></label>
      </div>
      <div className="deck-panel__toggles" role="group" aria-label="Text format">
        <button type="button" aria-pressed={Boolean(single.bold)} title="Bold" aria-label="Bold" disabled={!write} onClick={() => patchPicked({ bold: !single.bold || undefined })}><LibraryIcon set="tabler" name="bold" /></button>
        <button type="button" aria-pressed={Boolean(single.italic)} title="Italic" aria-label="Italic" disabled={!write} onClick={() => patchPicked({ italic: !single.italic || undefined })}><LibraryIcon set="tabler" name="italic" /></button>
        <button type="button" aria-pressed={Boolean(single.bullets)} title="Bulleted list" aria-label="Bulleted list" disabled={!write} onClick={() => patchPicked({ bullets: !single.bullets || undefined })}><LibraryIcon set="tabler" name="list" /></button>
        <i aria-hidden="true" />
        {(["left", "center", "right"] as const).map((align) => <button type="button" key={align} aria-pressed={(single.align || "left") === align} title={`Align ${align}`} aria-label={`Align ${align}`} disabled={!write} onClick={() => patchPicked({ align })}><LibraryIcon set="tabler" name={`align-${align}`} /></button>)}
      </div>
      <ColorRow label="Text color" value={single.color || null} auto={theme?.text || "#000"} disabled={!write} onChange={(color) => patchPicked({ color })} />
    </> : null}
    {single?.kind === "image" ? <>
      <h3>Picture</h3>
      <div className="deck-panel__segmented" role="group" aria-label="Picture fit">
        <button type="button" aria-pressed={(single.fit || "cover") === "cover"} disabled={!write} onClick={() => patchPicked({ fit: "cover" })}>Fill</button>
        <button type="button" aria-pressed={single.fit === "contain"} disabled={!write} onClick={() => patchPicked({ fit: "contain" })}>Fit</button>
      </div>
      <ClusterButton size="compact" variant="secondary" disabled={!write} onClick={() => { replaceTarget.current = single.id; pictureInput.current?.click(); }}><LibraryIcon set="tabler" name="photo" />{single.ref ? "Replace picture" : "Choose picture"}</ClusterButton>
    </> : null}
    {single?.kind === "shape" ? <>
      <h3>Shape</h3>
      <select aria-label="Shape" value={single.shape || "rect"} disabled={!write} onChange={(event) => patchPicked({ shape: event.target.value as DeckElement["shape"] })}>
        <option value="rect">Rectangle</option><option value="rounded">Rounded rectangle</option><option value="ellipse">Circle</option><option value="line">Line</option>
      </select>
      <ColorRow label="Fill" value={single.fill || null} auto={theme?.accent || "#0a84ff"} disabled={!write} onChange={(fill) => patchPicked({ fill })} />
    </> : null}
    {picked.length > 1 ? <h3>{picked.length} selected</h3> : null}
    {write ? <>
      <h3>Arrange</h3>
      <div className="deck-panel__toggles" role="group" aria-label="Arrange">
        <button type="button" title="Bring to front" aria-label="Bring to front" onClick={() => change(reorderElements(deck!, slide!.id, selected, "front"))}><LibraryIcon set="tabler" name="stack-front" /></button>
        <button type="button" title="Bring forward" aria-label="Bring forward" onClick={() => change(reorderElements(deck!, slide!.id, selected, "forward"))}><LibraryIcon set="tabler" name="arrow-up" /></button>
        <button type="button" title="Send backward" aria-label="Send backward" onClick={() => change(reorderElements(deck!, slide!.id, selected, "backward"))}><LibraryIcon set="tabler" name="arrow-down" /></button>
        <button type="button" title="Send to back" aria-label="Send to back" onClick={() => change(reorderElements(deck!, slide!.id, selected, "back"))}><LibraryIcon set="tabler" name="stack-back" /></button>
        <i aria-hidden="true" />
        <button type="button" title="Center on the slide" aria-label="Center on the slide" onClick={() => patchPicked((element) => ({ ...element, x: Math.round((50 - element.w / 2) * 100) / 100 }))}><LibraryIcon set="tabler" name="layout-align-center" /></button>
        <button type="button" title="Middle of the slide" aria-label="Middle of the slide" onClick={() => patchPicked((element) => ({ ...element, y: Math.round((50 - element.h / 2) * 100) / 100 }))}><LibraryIcon set="tabler" name="layout-align-middle" /></button>
      </div>
      <div className="deck-panel__row">
        <ClusterButton size="compact" variant="quiet" onClick={duplicatePicked}><LibraryIcon set="tabler" name="copy" />Duplicate</ClusterButton>
        <ClusterButton size="compact" variant="quiet" onClick={deletePicked}><ClusterIcon name="trash" />Delete</ClusterButton>
      </div>
    </> : null}
  </section> : null;

  const slideTools = deck && slide && !picked.length ? <>
    <section className="deck-panel__group" aria-label="Slide">
      <h3>Slide {slideIndex + 1}</h3>
      <div className="deck-panel__layouts" role="group" aria-label="Layout">
        {DECK_LAYOUTS.map((layout) => <button type="button" key={layout} aria-pressed={slide.layout === layout} disabled={!write} title={DECK_LAYOUT_LABELS[layout]} onClick={() => change(applyLayout(deck, slide.id, layout))}>
          <LibraryIcon set="tabler" name={LAYOUT_ICON[layout]} /><span>{DECK_LAYOUT_LABELS[layout]}</span>
        </button>)}
      </div>
      <ColorRow label="Background" value={slide.background || null} auto={deck.theme.background} disabled={!write} onChange={(background) => change(updateSlide(deck, slide.id, (entry) => ({ ...entry, background })))} />
      <label className="deck-panel__check"><input type="checkbox" checked={Boolean(slide.hidden)} disabled={!write} onChange={(event) => change(updateSlide(deck, slide.id, (entry) => ({ ...entry, hidden: event.target.checked || undefined })))} />Skip when presenting</label>
    </section>
    <section className="deck-panel__group" aria-label="Deck">
      <h3>Theme</h3>
      <div className="deck-panel__themes" role="group" aria-label="Theme">
        {DECK_THEMES.map((entry) => <button type="button" key={entry.id} aria-pressed={deck.theme.id === entry.id} disabled={!write} title={DECK_THEME_LABELS[entry.id]} onClick={() => change({ ...deck, theme: { ...entry } })}
          style={{ background: entry.background, color: entry.text, fontFamily: `var(--deck-font-${entry.font})` } as CSSProperties}><b style={{ background: entry.accent }} />Aa<span>{DECK_THEME_LABELS[entry.id]}</span></button>)}
      </div>
      <ColorRow label="Accent" value={deck.theme.accent} auto={deck.theme.accent} disabled={!write} onChange={(accent) => accent && change({ ...deck, theme: { ...deck.theme, accent } })} hideAuto />
      <div className="deck-panel__row">
        <label className="deck-panel__field"><span>Shape</span><select value={deck.aspect} disabled={!write} onChange={(event) => change({ ...deck, aspect: event.target.value as DeckDocument["aspect"] })}>{DECK_ASPECTS.map((aspect) => <option key={aspect} value={aspect}>{aspect === "16:9" ? "Widescreen 16:9" : "Standard 4:3"}</option>)}</select></label>
      </div>
      <div className="deck-panel__row">
        <label className="deck-panel__field"><span>Between slides</span><select value={deck.transition} disabled={!write} onChange={(event) => change({ ...deck, transition: event.target.value as DeckDocument["transition"] })}>{DECK_TRANSITIONS.map((transition) => <option key={transition} value={transition}>{transition === "none" ? "Cut" : transition === "fade" ? "Fade" : "Slide"}</option>)}</select></label>
      </div>
    </section>
  </> : null;

  return <div ref={root} className="deck-doc" data-deck-id={id}>
    <header className="deck-doc__bar">
      <ClusterIconButton size="compact" className="deck-doc__back" label={closeLabel} onClick={() => { void save(); onClose(); }}><ClusterIcon name="chevron-left" /></ClusterIconButton>
      <LibraryIcon set="tabler" name="presentation" className="deck-doc__kind" />
      <div className="deck-doc__title"><ClusterTextInput value={title} readOnly={!canEdit} onChange={(event) => editTitle(event.target.value)} placeholder="Untitled deck" aria-label="Deck title"
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }} /></div>
      <span className="deck-doc__state" data-state={sync}>{syncLabel}</span>
      <span className="deck-doc__spacer" />
      <button type="button" className="deck-doc__tool" title="Print or save as PDF" aria-label="Print or save as PDF" disabled={!deck} onClick={() => setPrinting(true)}><LibraryIcon set="tabler" name="printer" /></button>
      <button type="button" className="deck-doc__tool" title={panel ? "Hide settings" : "Show settings"} aria-label="Settings panel" aria-pressed={panel} onClick={() => setPanel(!panel)}><LibraryIcon set="tabler" name="layout-sidebar-right" /></button>
      {canEdit && onDelete && deck ? <ClusterButton size="compact" variant={confirmDelete ? "danger" : "quiet"} onClick={() => void remove()} onBlur={() => setConfirmDelete(false)} aria-label="Move deck to Trash">{confirmDelete ? "Move to Trash?" : <ClusterIcon name="trash" />}</ClusterButton> : null}
      {canEdit ? <ShareButton itemId={id} /> : null}
      <ClusterButton size="compact" variant="primary" className="deck-doc__present" disabled={!deck} onClick={() => setPresenting(deck!.slides[0]!.id)} onContextMenu={(event) => { event.preventDefault(); presentMenu(event); }} title="Present (Ctrl+Enter)"><LibraryIcon set="tabler" name="player-play" /><span>Present</span></ClusterButton>
      <ClusterIconButton size="compact" label="Present options" disabled={!deck} onClick={presentMenu}><ClusterIcon name="chevron-down" /></ClusterIconButton>
    </header>
    {write ? <div className="deck-doc__ribbon" role="toolbar" aria-label="Deck tools">
      <input ref={pictureInput} type="file" hidden multiple accept="image/png,image/jpeg,image/gif,image/webp,image/avif" onChange={(event) => { const files = Array.from(event.target.files || []); event.target.value = ""; const target = replaceTarget.current; replaceTarget.current = null; void uploadPictures(files, target); }} />
      <button type="button" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!past.current.length} onClick={undo}><LibraryIcon set="tabler" name="arrow-back-up" /></button>
      <button type="button" title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!future.current.length} onClick={redo}><LibraryIcon set="tabler" name="arrow-forward-up" /></button>
      <i aria-hidden="true" />
      <button type="button" className="deck-doc__labelled" onClick={newSlideMenu} title="New slide (Ctrl+M)"><LibraryIcon set="tabler" name="square-plus" /><span>Slide</span></button>
      <button type="button" className="deck-doc__labelled" onClick={() => place(textElement("body"), true)} title="Text box"><LibraryIcon set="tabler" name="typography" /><span>Text</span></button>
      <button type="button" className="deck-doc__labelled" onClick={() => { replaceTarget.current = null; pictureInput.current?.click(); }} title="Picture (or paste one)"><LibraryIcon set="tabler" name="photo" /><span>Picture</span></button>
      <button type="button" className="deck-doc__labelled" onClick={insertMenu} title="Shape"><LibraryIcon set="tabler" name="shapes" /><span>Shape</span></button>
    </div> : null}
    {error ? <div className="deck-doc__error" role="alert"><span>{error}</span><button type="button" aria-label="Dismiss" onClick={() => setError("")}><LibraryIcon set="tabler" name="x" /></button></div> : null}
    {deck && slide && theme ? <div className="deck-doc__body" data-panel={panel || undefined}>
      <nav className="deck-rail" aria-label="Slides">
        <ol>
          {deck.slides.map((entry, index) => <li key={entry.id} data-over={railDrag?.over === entry.id || undefined}
            draggable={write} onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/x-cluster-deck-slide", entry.id); setRailDrag({ id: entry.id, over: null }); }}
            onDragOver={(event) => { if (!railDrag) return; event.preventDefault(); if (railDrag.over !== entry.id) setRailDrag({ ...railDrag, over: entry.id }); }}
            onDrop={(event) => { event.preventDefault(); if (railDrag && railDrag.id !== entry.id) { const from = deck.slides.findIndex((item) => item.id === railDrag.id); change(moveSlide(deck, railDrag.id, from < index ? deck.slides[index + 1]?.id || null : entry.id)); } setRailDrag(null); }}
            onDragEnd={() => setRailDrag(null)}>
            <button type="button" className="deck-rail__slide" aria-current={entry.id === slide.id ? "true" : undefined} aria-label={`Slide ${index + 1}${entry.hidden ? ", skipped when presenting" : ""}`}
              onClick={() => selectSlide(entry.id)} onDoubleClick={() => setPresenting(entry.id)} onContextMenu={(event) => { event.preventDefault(); selectSlide(entry.id); slideMenu(entry, { x: event.clientX, y: event.clientY }, event.currentTarget); }}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); const next = deck.slides[index + (event.key === "ArrowDown" ? 1 : -1)]; if (next) { selectSlide(next.id); (event.currentTarget.parentElement?.[event.key === "ArrowDown" ? "nextElementSibling" : "previousElementSibling"]?.querySelector("button") as HTMLButtonElement | null)?.focus(); } }
                if (write && (event.key === "Delete" || event.key === "Backspace")) { event.preventDefault(); deleteSlide(entry.id); }
              }}>
              <span className="deck-rail__number">{index + 1}</span>
              <DeckSlideView slide={entry} theme={theme} aspect={deck.aspect} mediaUrl={mediaUrl} className={entry.hidden ? "is-hidden" : ""} />
              {entry.hidden ? <LibraryIcon set="tabler" name="eye-off" className="deck-rail__hidden" /> : null}
            </button>
          </li>)}
        </ol>
        {write ? <button type="button" className="deck-rail__add" onClick={newSlideMenu}><LibraryIcon set="tabler" name="plus" />New slide</button> : null}
      </nav>
      <main className="deck-canvas" onPointerDown={(event) => { if (event.target === event.currentTarget) { setSelected(new Set()); setEditingId(null); } }}
        onDragOver={(event) => { if (write && Array.from(event.dataTransfer.types).includes("Files")) event.preventDefault(); }}
        onDrop={(event) => { if (!write || !event.dataTransfer.files.length) return; event.preventDefault(); void uploadPictures(Array.from(event.dataTransfer.files)); }}>
        <div className="deck-canvas__fit" style={{ "--deck-ratio": deckAspectRatio(deck.aspect) } as CSSProperties}>
          <div ref={stageBox} className="deck-slide deck-slide--edit" style={{ aspectRatio: `${deckAspectRatio(deck.aspect)}`, ...deckThemeStyle(theme, slide) }}
            onPointerDown={(event) => { if (event.target === event.currentTarget || (event.target as HTMLElement).classList.contains("deck-slide__stage")) { setSelected(new Set()); setEditingId(null); } }}>
            <div ref={stage} className="deck-slide__stage" style={{ width: DECK_SLIDE_WIDTH, height: slideHeight(deck.aspect), transform: `scale(${scale})`, visibility: scale ? undefined : "hidden" }}>
              {slide.elements.map((element) => {
                const isSelected = selected.has(element.id);
                const editing = editingId === element.id;
                return <div key={element.id} className="deck-edit-el" data-selected={isSelected || undefined} data-editing={editing || undefined}
                  onPointerDown={(event) => startMove(event, element)}
                  onDoubleClick={(event) => { event.stopPropagation(); if (!write) return; if (element.kind === "text") { setSelected(new Set([element.id])); setEditingId(element.id); } else if (element.kind === "image") { replaceTarget.current = element.id; pictureInput.current?.click(); } }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    if (!selected.has(element.id)) setSelected(new Set([element.id]));
                    const ids = selected.has(element.id) ? selected : new Set([element.id]);
                    if (!write) return;
                    showClusterMenu({ x: event.clientX, y: event.clientY }, event.currentTarget, "Element actions", [
                      ...(element.kind === "text" ? [{ id: "edit", label: "Edit text", icon: "pen" as const, onSelect: () => setEditingId(element.id) }] : []),
                      ...(element.kind === "image" ? [{ id: "replace", label: element.ref ? "Replace picture" : "Choose picture", icon: "image" as const, onSelect: () => { replaceTarget.current = element.id; pictureInput.current?.click(); } }] : []),
                      { id: "copy", label: "Copy", shortcut: "Mod+C", onSelect: () => { clipboard.current = slide.elements.filter((entry) => ids.has(entry.id)).map((entry) => ({ ...entry })); } },
                      { id: "duplicate", label: "Duplicate", shortcut: "Mod+D", onSelect: () => { const made = duplicateElements(deckRef.current!, slide.id, ids); change(made.deck); setSelected(made.ids); } },
                      { id: "front", label: "Bring to front", separatorBefore: true, onSelect: () => change(reorderElements(deckRef.current!, slide.id, ids, "front")) },
                      { id: "back", label: "Send to back", onSelect: () => change(reorderElements(deckRef.current!, slide.id, ids, "back")) },
                      { id: "delete", label: "Delete", icon: "trash", danger: true, separatorBefore: true, shortcut: "Delete", onSelect: () => { change(removeElements(deckRef.current!, slide.id, ids)); setSelected(new Set()); } },
                    ]);
                  }}>
                  <DeckElementView element={element} theme={theme} mediaUrl={mediaUrl} placeholders={write}>
                    {editing ? <textarea className="deck-el__editor" autoFocus defaultValue={element.text || ""} aria-label="Slide text" spellCheck
                      onPointerDown={(event) => event.stopPropagation()}
                      onFocus={(event) => { const length = event.currentTarget.value.length; event.currentTarget.setSelectionRange(length, length); }}
                      onChange={(event) => editText(element, event.target.value)}
                      onBlur={() => { endGesture(); setEditingId(null); }}
                      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); event.currentTarget.blur(); } }} /> : null}
                    {isSelected && single?.id === element.id && write && !editing ? HANDLES.map((handle) => <span key={handle} className={`deck-handle deck-handle--${handle}`} style={{ "--deck-handle": `${Math.max(10, 10 / (scale || 1))}px` } as CSSProperties} onPointerDown={(event) => startResize(event, element, handle)} />) : null}
                  </DeckElementView>
                </div>;
              })}
              {guides.x !== null ? <span className="deck-guide deck-guide--x" style={{ left: `${guides.x}%` }} /> : null}
              {guides.y !== null ? <span className="deck-guide deck-guide--y" style={{ top: `${guides.y}%` }} /> : null}
            </div>
          </div>
        </div>
        <label className="deck-notes">
          <span>Speaker notes</span>
          <textarea key={slide.id} defaultValue={slide.notes || ""} readOnly={!write} placeholder={write ? "What you'll say on this slide. Only you see these while presenting." : "No notes on this slide."}
            onChange={(event) => { beginGesture(); change(updateSlide(deckRef.current!, slide.id, (entry) => ({ ...entry, notes: event.target.value.slice(0, 8000) })), false); }}
            onBlur={endGesture} />
        </label>
      </main>
      {panel ? <aside className="deck-panel" aria-label="Settings">{elementTools}{slideTools}</aside> : null}
    </div> : sync === "loading" ? <div className="deck-doc__loading">Opening deck…</div> : null}
    {presenting && deck ? <DeckPresenter deck={deck} startId={presenting} mediaUrl={mediaUrl} onClose={(last) => { setPresenting(null); if (deck.slides.some((entry) => entry.id === last)) selectSlide(last); root.current?.focus(); }} /> : null}
    {printing && deck ? createPortal(<div className="deck-print" aria-hidden="true">
      {deck.slides.filter((entry) => !entry.hidden).map((entry) => <div key={entry.id} className="deck-print__page" data-aspect={deck.aspect}><DeckSlideView slide={entry} theme={deck.theme} aspect={deck.aspect} mediaUrl={mediaUrl} /></div>)}
    </div>, document.body) : null}
  </div>;
}

function ColorRow({ label, value, auto, disabled, onChange, hideAuto = false }: { label: string; value: string | null; auto: string; disabled?: boolean; onChange: (value: string | null) => void; hideAuto?: boolean }) {
  return <div className="deck-color" role="group" aria-label={label}>
    <span>{label}</span>
    <div>
      {hideAuto ? null : <button type="button" className="deck-color__auto" aria-pressed={!value} disabled={disabled} title="From the theme" aria-label="From the theme" style={{ background: auto }} onClick={() => onChange(null)} />}
      {SWATCHES.map((swatch) => <button type="button" key={swatch} aria-pressed={value?.toLowerCase() === swatch} disabled={disabled} title={swatch} aria-label={`Color ${swatch}`} style={{ background: swatch }} onClick={() => onChange(swatch)} />)}
      <input type="color" value={/^#[0-9a-f]{6}$/i.test(value || "") ? value! : /^#[0-9a-f]{6}$/i.test(auto) ? auto : "#000000"} disabled={disabled} aria-label={`Custom ${label.toLowerCase()}`} onChange={(event) => onChange(event.target.value)} />
    </div>
  </div>;
}
