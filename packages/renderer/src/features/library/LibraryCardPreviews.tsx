import { useEffect, useRef, useState } from "react";
import { markdownToPlain, renderMarkdown } from "../../core/markdown";
import { loadLibraryFont, noteFontFamily } from "../../core/note-fonts";
import type { LibraryItem } from "./library-types";
import "./library-cards.css";

const FONT_EXTENSIONS = new Set(["ttf", "otf", "woff", "woff2"]);
export function isFontFile(item: LibraryItem) { return item.type === "file" && FONT_EXTENSIONS.has(String(item.extension || "").toLowerCase()); }

function useVisible<T extends Element>() {
  const ref = useRef<T | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: "300px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, visible] as const;
}

/** A font file shown in itself. */
export function LibraryFontSpecimen({ item }: { item: LibraryItem }) {
  const [ref, visible] = useVisible<HTMLSpanElement>();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => { if (visible) void loadLibraryFont(item.id).then(() => setLoaded(true)); }, [visible, item.id]);
  return <span ref={ref} className={`library-font-card${loaded ? " loaded" : ""}`} style={{ fontFamily: noteFontFamily(`lib-${item.id}`) }}>
    <b>Aa</b><small>The quick brown fox</small>
  </span>;
}

/** The start of a note, rendered as it reads. */
export function LibraryNoteExcerpt({ item }: { item: LibraryItem }) {
  const text = String(item.snippet || "").trim();
  return <span className="library-note-card" aria-label={markdownToPlain(text).slice(0, 120) || "Empty note"}>
    {text ? <span className="library-note-card__body">{renderMarkdown(text.slice(0, 280))}</span> : <span className="library-note-card__empty">Empty note</span>}
  </span>;
}

/** A grid on its card: a few of its words laid out on spreadsheet lines. */
export function LibraryGridExcerpt({ item }: { item: LibraryItem }) {
  // The preview text starts with the first sheet's name.
  const words = String(item.snippet || "").split(/\s+/).filter(Boolean).slice(1, 13);
  return <span className="library-grid-card" aria-label={words.length ? words.join(" ").slice(0, 120) : "Empty grid"}>
    {Array.from({ length: 4 }, (_, row) => <span key={row} className="library-grid-card__row">
      {Array.from({ length: 3 }, (_, col) => <span key={col}>{words[row * 3 + col] || ""}</span>)}
    </span>)}
  </span>;
}
