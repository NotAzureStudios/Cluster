import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { renderMarkdown } from "../../core/markdown";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { WhiteboardMini, type WhiteboardDrawing } from "../library/LibraryObjectPreview";
import "../library/library-cards.css";
import "../notes/notes.css";
import "./share-page.css";

/* Read-only views of files, boards and whiteboards, for share links and packets. */

const SharePdf = lazy(() => import("./SharePdf"));

export type ViewedFile = { title: string; type: string; mimeType: string | null; extension: string | null; sizeBytes: number | null };
export type BoardList = { id: string; title: string; color: string | null; cards: Array<{ id: string; title: string; description: string; dueDate: string | null; priority: string | null; color: string | null; done: boolean; checklist: [number, number] }> };

export const bytes = (value: number | null) => { if (!value) return ""; const step = Math.min(4, Math.floor(Math.log(value) / Math.log(1024))); return `${(value / 1024 ** step).toFixed(step > 1 ? 1 : 0)} ${["B", "KB", "MB", "GB", "TB"][step]}`; };
export const mediaKind = (item: Pick<ViewedFile, "mimeType" | "extension">) => { const mime = item.mimeType || ""; return mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : mime === "application/pdf" ? "pdf" : mime.startsWith("text/") || mime === "application/json" ? "text" : "file"; };
export const iconOf = (item: { type: string; mimeType: string | null; extension: string | null; externalUrl?: string | null }): ClusterIconName => item.type === "folder" ? "folder" : item.type === "note" ? "note" : item.type === "board" ? "board" : item.type === "whiteboard" ? "whiteboard" : item.type === "deck" ? "pages" : item.type === "grid" ? "grid" : item.type === "link" ? "globe" : ({ image: "image", video: "video", audio: "audio", pdf: "file", text: "text", file: "file" } as const)[mediaKind(item)];

export function FileView({ item, src, canDownload }: { item: ViewedFile; src: string; canDownload: boolean }) {
  const kind = mediaKind(item);
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (kind !== "text") return;
    if ((item.sizeBytes || 0) > 2_000_000) { setFailed(true); return; }
    void fetch(src, { credentials: "include" }).then((response) => response.ok ? response.text() : Promise.reject()).then(setText).catch(() => setFailed(true));
  }, [src, kind]);
  if (!failed && kind === "image") return <img className="share-file__image" src={src} alt={item.title} onError={() => setFailed(true)} />;
  if (!failed && kind === "video") return <video className="share-file__video" src={src} controls playsInline onError={() => setFailed(true)} />;
  if (!failed && kind === "audio") return <audio className="share-file__audio" src={src} controls onError={() => setFailed(true)} />;
  if (!failed && kind === "pdf") return <Suspense fallback={null}><SharePdf src={src} title={item.title} onFailed={() => setFailed(true)} /></Suspense>;
  if (!failed && kind === "text") return text === null ? null : item.extension === "md" ? <article className="share-file__text pj-notes__read">{renderMarkdown(text)}</article> : <pre className="share-file__text">{text}</pre>;
  return <div className="share-file__none"><ClusterIcon name={iconOf(item)} /><strong>{item.title}</strong><p>{canDownload ? "No preview for this kind of file. You can download it." : "No preview for this kind of file."}</p></div>;
}

export function BoardView({ lists }: { lists: BoardList[] }) {
  if (!lists.length) return <p className="portal__empty">Nothing here yet.</p>;
  return <div className="share-board">{lists.map((list) => <section key={list.id} style={{ "--list": list.color || "var(--muted)" } as React.CSSProperties}>
    <header><i /><strong>{list.title}</strong><small>{list.cards.length}</small></header>
    {list.cards.map((card) => <details key={card.id} data-done={card.done || undefined} data-plain={card.description.trim() ? undefined : true}>
      <summary><strong>{card.title}</strong>{card.dueDate || card.checklist[1] || card.priority === "urgent" || card.priority === "high" ? <small>
        {card.dueDate ? <span>{new Date(card.dueDate).toLocaleDateString([], { month: "short", day: "numeric" })}</span> : null}
        {card.checklist[1] ? <span>{card.checklist[0]}/{card.checklist[1]}</span> : null}
        {card.priority === "urgent" || card.priority === "high" ? <em>{card.priority === "urgent" ? "Urgent" : "High"}</em> : null}</small> : null}</summary>
      {card.description.trim() ? <div>{renderMarkdown(card.description)}</div> : null}
    </details>)}
  </section>)}</div>;
}

/** Drag to move around, scroll or pinch to zoom, double-click to fit. */
export function WhiteboardView({ drawing }: { drawing: WhiteboardDrawing }) {
  const [x, y, w, h] = drawing.bounds, pad = Math.max(w, h, 1) * 0.06;
  const fit = { x: x - pad, y: y - pad, w: w + pad * 2, h: h + pad * 2 };
  const [box, setBox] = useState(fit);
  const host = useRef<HTMLDivElement | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const scale = () => { const rect = host.current!.getBoundingClientRect(); return Math.max(box.w / rect.width, box.h / rect.height); };
  function zoom(factor: number, clientX: number, clientY: number) {
    const rect = host.current!.getBoundingClientRect(), per = scale();
    // The point under the pointer stays put.
    const px = box.x + box.w / 2 + (clientX - rect.left - rect.width / 2) * per, py = box.y + box.h / 2 + (clientY - rect.top - rect.height / 2) * per;
    const next = Math.max(fit.w / 40, Math.min(fit.w * 3, box.w * factor)), by = next / box.w;
    setBox({ x: px - (px - box.x) * by, y: py - (py - box.y) * by, w: next, h: box.h * by });
  }
  const wheel = useRef(zoom); wheel.current = zoom;
  useEffect(() => {
    const node = host.current!;
    const onWheel = (event: WheelEvent) => { event.preventDefault(); wheel.current(Math.exp(Math.max(-60, Math.min(60, event.deltaY)) / 240), event.clientX, event.clientY); };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);
  return <div ref={host} className="share-whiteboard" style={{ background: drawing.background }} onDoubleClick={() => setBox(fit)}
    onPointerDown={(event) => { if (event.button) return; event.currentTarget.setPointerCapture(event.pointerId); pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); }}
    onPointerMove={(event) => {
      const map = pointers.current, last = map.get(event.pointerId);
      if (!last) return;
      const other = [...map].find(([id]) => id !== event.pointerId)?.[1];
      map.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (other) zoom(Math.hypot(last.x - other.x, last.y - other.y) / Math.max(1, Math.hypot(event.clientX - other.x, event.clientY - other.y)), other.x, other.y);
      else { const per = scale(); setBox({ ...box, x: box.x - (event.clientX - last.x) * per, y: box.y - (event.clientY - last.y) * per }); }
    }}
    onPointerUp={(event) => pointers.current.delete(event.pointerId)} onPointerCancel={(event) => pointers.current.delete(event.pointerId)}>
    <WhiteboardMini preview={drawing} showText viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`} />
  </div>;
}
