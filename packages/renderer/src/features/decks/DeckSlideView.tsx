import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { DECK_SLIDE_WIDTH, deckAspectRatio, type DeckAspect, type DeckElement, type DeckSlide, type DeckTheme } from "@cluster/shared";
import { DECK_FONTS, mediaId } from "./deck-model";

export type DeckMediaUrl = (id: string) => string;

const PLACEHOLDER: Record<string, string> = { title: "Add a title", subtitle: "Add a subtitle", body: "Add text", caption: "Add a caption" };

/** How wide the box is, so the 1600-wide slide inside can be scaled to fit. */
export function useBoxWidth<T extends HTMLElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

export function deckTextLines(element: DeckElement, placeholder: boolean): ReactNode {
  const value = element.text || "";
  if (!value.trim()) return placeholder ? <span className="deck-el__placeholder">{PLACEHOLDER[element.role || "body"]}</span> : null;
  if (!element.bullets) return value;
  const lines = value.split("\n");
  return <ul>{lines.map((line, index) => line.trim() ? <li key={index} data-indent={/^\s{2,}|\t/.test(line) ? "1" : undefined}>{line.trim().replace(/^[-•*]\s+/, "")}</li> : <li key={index} className="deck-el__gap" aria-hidden="true" />)}</ul>;
}

export function deckElementStyle(element: DeckElement, theme: DeckTheme): CSSProperties {
  const style: CSSProperties = { left: `${element.x}%`, top: `${element.y}%`, width: `${element.w}%`, height: `${element.h}%` };
  if (element.kind === "text") {
    style.fontSize = `${element.size || 28}px`;
    style.fontWeight = element.bold ? 700 : element.role === "title" ? 650 : 400;
    style.fontStyle = element.italic ? "italic" : undefined;
    style.textAlign = element.align || "left";
    style.color = element.color || (element.role === "caption" ? `color-mix(in srgb, ${theme.text} 70%, transparent)` : theme.text);
  }
  if (element.kind === "shape") {
    const fill = element.fill || theme.accent;
    style.background = fill;
    style.borderRadius = element.shape === "ellipse" ? "50%" : element.shape === "rounded" ? "24px" : element.shape === "line" ? "999px" : 0;
  }
  return style;
}

/** One element as it appears on the slide. */
export function DeckElementView({ element, theme, mediaUrl, placeholders, children }: { element: DeckElement; theme: DeckTheme; mediaUrl: DeckMediaUrl; placeholders: boolean; children?: ReactNode }) {
  const style = deckElementStyle(element, theme);
  if (element.kind === "image") {
    const id = mediaId(element.ref);
    return <div className="deck-el deck-el--image" data-element-id={element.id} style={style}>
      {id ? <img src={mediaUrl(id)} alt="" loading="lazy" draggable={false} style={{ objectFit: element.fit || "cover" }} /> : placeholders ? <span className="deck-el__picture-slot">Add a picture</span> : null}
      {children}
    </div>;
  }
  if (element.kind === "shape") return <div className={`deck-el deck-el--shape deck-el--${element.shape || "rect"}`} data-element-id={element.id} style={style}>{children}</div>;
  return <div className={`deck-el deck-el--text deck-el--${element.role || "body"}`} data-element-id={element.id} style={style}>
    <div className="deck-el__text">{deckTextLines(element, placeholders)}</div>
    {children}
  </div>;
}

export function slideHeight(aspect: DeckAspect) { return Math.round(DECK_SLIDE_WIDTH / deckAspectRatio(aspect)); }

export function deckThemeStyle(theme: DeckTheme, slide: DeckSlide | null): CSSProperties {
  return {
    "--deck-bg": slide?.background || theme.background, "--deck-text": theme.text, "--deck-accent": theme.accent,
    "--deck-font": DECK_FONTS[theme.font] || DECK_FONTS.sans,
  } as CSSProperties;
}

/**
 * A slide drawn at any width. Inside it is always 1600 wide, so text wraps
 * the same way in a thumbnail, the editor, a share and when presenting.
 */
export function DeckSlideView({ slide, theme, aspect, mediaUrl, className = "", placeholders = false, overlay, label }: {
  slide: DeckSlide; theme: DeckTheme; aspect: DeckAspect; mediaUrl: DeckMediaUrl; className?: string; placeholders?: boolean; overlay?: (scale: number) => ReactNode; label?: string;
}) {
  const [box, width] = useBoxWidth<HTMLDivElement>();
  const scale = width ? width / DECK_SLIDE_WIDTH : 0;
  return <div ref={box} className={`deck-slide ${className}`.trim()} style={{ aspectRatio: `${deckAspectRatio(aspect)}`, ...deckThemeStyle(theme, slide) }} role={label ? "img" : undefined} aria-label={label}>
    <div className="deck-slide__stage" style={{ width: DECK_SLIDE_WIDTH, height: slideHeight(aspect), transform: `scale(${scale})`, visibility: scale ? undefined : "hidden" }}>
      {slide.elements.map((element) => <DeckElementView key={element.id} element={element} theme={theme} mediaUrl={mediaUrl} placeholders={placeholders} />)}
      {overlay?.(scale)}
    </div>
  </div>;
}
