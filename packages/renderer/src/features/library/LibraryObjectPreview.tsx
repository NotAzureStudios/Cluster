import { useEffect, useRef, useState } from "react";
import { queryApi } from "../../core/api";
import type { LibraryItem } from "./library-types";
import "./library-cards.css";

type Shape = { k: "rect" | "ellipse" | "diamond"; x: number; y: number; w: number; h: number; fill?: string; stroke?: string; text?: string; textColor?: string };
type Line = { k: "line"; x1: number; y1: number; x2: number; y2: number; stroke?: string; arrow?: boolean };
type Path = { k: "path"; points: number[]; stroke?: string };
export type WhiteboardDrawing = Extract<Preview, { kind: "whiteboard" }>;
type Preview =
  | { kind: "whiteboard"; background: string; bounds: [number, number, number, number]; elements: Array<Shape | Line | Path>; count: number }
  | { kind: "board"; columns: Array<{ title: string; color: string | null; count: number; cards: Array<{ title: string; color: string | null }> }>; cardCount: number }
  | { kind: "form"; questions: Array<{ label: string; type: string; required: boolean }>; questionCount: number; submissionCount: number; status: string };

export function isLibraryObject(item: LibraryItem) { return item.type === "board" || item.type === "whiteboard" || item.type === "form"; }

const QUESTION_TYPE: Record<string, string> = { short_text: "Short answer", long_text: "Paragraph", paragraph: "Paragraph", radio: "Choice", checkbox: "Checkboxes", checkboxes: "Checkboxes", select: "Dropdown", dropdown: "Dropdown", number: "Number", date: "Date", email: "Email", file: "File", rating: "Rating", scale: "Scale", timezone: "Time zone" };

/** A live miniature of a board, whiteboard or form; `large` for the inspector. */
export function LibraryObjectPreview({ item, large = false }: { item: LibraryItem; large?: boolean }) {
  const host = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState(large);
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (visible) return;
    const node = host.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: "300px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void queryApi<Preview | null>(`/api/library/${encodeURIComponent(item.id)}/object-preview`, { staleMs: 15_000, maxAgeMs: 5 * 60_000, tags: ["library", `library:${item.id}`] })
      .then((result) => { if (!cancelled && result && typeof result === "object") setPreview(result); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [visible, item.id, item.updatedAt]);

  return <span ref={host} className={`library-object-preview${large ? " large" : ""}`} data-kind={item.type}>
    {preview?.kind === "board" ? <span className="lop-board">{preview.columns.length ? preview.columns.slice(0, large ? 8 : 4).map((column, index) => <span key={index} className="lop-board__col">
      <b style={column.color ? { boxShadow: `inset 0 2px 0 ${column.color}` } : undefined}>{column.title}<i>{column.count}</i></b>
      {column.cards.slice(0, large ? 5 : 3).map((card, cardIndex) => <span key={cardIndex} className="lop-board__card" style={card.color ? { boxShadow: `inset 3px 0 0 ${card.color}` } : undefined}>{large ? card.title : null}</span>)}
    </span>) : <span className="lop-empty">Empty board</span>}</span>
      : preview?.kind === "whiteboard" ? <WhiteboardMini preview={preview} showText={large} />
      : preview?.kind === "form" ? <span className="lop-form">{preview.questions.length ? preview.questions.slice(0, large ? 6 : 3).map((question, index) => <span key={index} className="lop-form__q">
          <b>{question.label}{question.required ? <em>*</em> : null}</b><span>{QUESTION_TYPE[question.type] || question.type.replace(/_/g, " ")}</span>
        </span>) : <span className="lop-empty">No questions yet</span>}
        {large ? <small>{preview.questionCount} {preview.questionCount === 1 ? "question" : "questions"} · {preview.submissionCount} {preview.submissionCount === 1 ? "response" : "responses"}</small> : null}
      </span>
      : null}
  </span>;
}

export function WhiteboardMini({ preview, showText, viewBox }: { preview: WhiteboardDrawing; showText: boolean; viewBox?: string }) {
  const [x, y, w, h] = preview.bounds;
  const pad = Math.max(w, h) * 0.06;
  const stroke = Math.max(w, h) / 220;
  if (!preview.elements.length) return <span className="lop-empty">Empty whiteboard</span>;
  return <svg className="lop-wb" viewBox={viewBox || `${x - pad} ${y - pad} ${w + pad * 2} ${h + pad * 2}`} preserveAspectRatio="xMidYMid meet" style={{ background: preview.background }} aria-hidden="true">
    {preview.elements.map((element, index) => {
      if (element.k === "line") return <line key={index} x1={element.x1} y1={element.y1} x2={element.x2} y2={element.y2} stroke={element.stroke || "#64748b"} strokeWidth={stroke * 1.5} strokeLinecap="round" />;
      if (element.k === "path") return <polyline key={index} points={element.points.join(" ")} fill="none" stroke={element.stroke || "#334155"} strokeWidth={stroke * 1.5} strokeLinecap="round" strokeLinejoin="round" />;
      const fill = element.fill || "rgba(148,163,184,.18)", line = element.stroke || "rgba(100,116,139,.6)";
      const shape = element.k === "ellipse" ? <ellipse cx={element.x + element.w / 2} cy={element.y + element.h / 2} rx={element.w / 2} ry={element.h / 2} fill={fill} stroke={line} strokeWidth={stroke} />
        : element.k === "diamond" ? <polygon points={`${element.x + element.w / 2},${element.y} ${element.x + element.w},${element.y + element.h / 2} ${element.x + element.w / 2},${element.y + element.h} ${element.x},${element.y + element.h / 2}`} fill={fill} stroke={line} strokeWidth={stroke} />
        : <rect x={element.x} y={element.y} width={element.w} height={element.h} rx={Math.min(element.w, element.h) * 0.06} fill={fill} stroke={line} strokeWidth={stroke} />;
      const size = Math.min(element.h / 5, element.w / 7, Math.max(w, h) / 30);
      const fits = Math.max(0, Math.floor(element.w * 0.86 / (size * 0.56)));
      const label = element.text && fits >= 3 ? (element.text.length > fits ? `${element.text.slice(0, fits - 1)}…` : element.text) : "";
      return <g key={index}>{shape}{showText && label ? <text x={element.x + element.w / 2} y={element.y + element.h / 2} fontSize={size} textAnchor="middle" dominantBaseline="middle" fill={element.textColor || "currentColor"}>{label}</text> : null}</g>;
    })}
  </svg>;
}
