import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { deckAspectRatio, type DeckDocument } from "@cluster/shared";
import type { CSSProperties } from "react";
import { LibraryIcon } from "../../components/LibraryIcon";
import { DeckSlideView, type DeckMediaUrl } from "./DeckSlideView";
import { shownSlides } from "./deck-model";

const clock = (ms: number) => { const total = Math.floor(ms / 1000); return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`; };

/**
 * The deck full screen. Arrows, Space, Page keys or a click move through it;
 * N shows the speaker notes with the next slide and a timer; Esc leaves.
 */
export function DeckPresenter({ deck, startId, mediaUrl, onClose, showNotes = true }: { deck: DeckDocument; startId?: string | null; mediaUrl: DeckMediaUrl; onClose: (lastSlideId: string) => void; showNotes?: boolean }) {
  const slides = shownSlides(deck);
  const [index, setIndex] = useState(() => Math.max(0, slides.findIndex((slide) => slide.id === startId)));
  const [direction, setDirection] = useState<1 | -1>(1);
  const [notes, setNotes] = useState(false);
  const [black, setBlack] = useState(false);
  const [idle, setIdle] = useState(false);
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  const root = useRef<HTMLDivElement | null>(null);
  const current = slides[Math.min(index, slides.length - 1)]!;
  const next = slides[index + 1] || null;
  const leaving = useRef(false);

  const go = (to: number) => {
    const target = Math.max(0, Math.min(slides.length - 1, to));
    if (target === index) return;
    setDirection(target > index ? 1 : -1);
    setBlack(false);
    setIndex(target);
  };
  const close = () => {
    if (leaving.current) return;
    leaving.current = true;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    onClose(current.id);
  };

  useEffect(() => {
    void root.current?.requestFullscreen?.().catch(() => undefined);
    root.current?.focus();
    const left = () => { if (!document.fullscreenElement && !leaving.current) close(); };
    let entered = false;
    const changed = () => { if (document.fullscreenElement) entered = true; else if (entered) left(); };
    document.addEventListener("fullscreenchange", changed);
    const ticker = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { document.removeEventListener("fullscreenchange", changed); window.clearInterval(ticker); };
    // Opening and closing belong to this one showing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key;
      if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(key)) go(index + 1);
      else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(key)) go(index - 1);
      else if (key === "Home") go(0);
      else if (key === "End") go(slides.length - 1);
      else if (key === "Escape") close();
      else if (key.toLowerCase() === "n" && showNotes) setNotes((value) => !value);
      else if (key.toLowerCase() === "b" || key === ".") setBlack((value) => !value);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // The cursor and the controls get out of the way while presenting.
  useEffect(() => {
    let timer = window.setTimeout(() => setIdle(true), 2200);
    const moved = () => { setIdle(false); window.clearTimeout(timer); timer = window.setTimeout(() => setIdle(true), 2200); };
    window.addEventListener("pointermove", moved);
    return () => { window.removeEventListener("pointermove", moved); window.clearTimeout(timer); };
  }, []);

  return createPortal(<div ref={root} className="deck-present" data-idle={idle || undefined} data-notes={notes || undefined} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Presenting"
    onClick={(event) => { if ((event.target as HTMLElement).closest("button, .deck-present__notes")) return; go(index + (event.clientX < window.innerWidth * 0.25 ? -1 : 1)); }}
    onContextMenu={(event) => { event.preventDefault(); go(index - 1); }}>
    <div className="deck-present__screen">
      <div className="deck-present__frame" key={current.id} data-transition={deck.transition} data-direction={direction} style={{ "--deck-ratio": deckAspectRatio(deck.aspect) } as CSSProperties}>
        <DeckSlideView slide={current} theme={deck.theme} aspect={deck.aspect} mediaUrl={mediaUrl} label={`Slide ${index + 1} of ${slides.length}`} />
      </div>
      {black ? <div className="deck-present__black" aria-label="Screen blanked. Press B to show the slide." /> : null}
    </div>
    {notes ? <aside className="deck-present__notes" aria-label="Speaker notes">
      <div className="deck-present__time"><strong>{clock(now - started)}</strong><span>Slide {index + 1} of {slides.length}</span></div>
      <div className="deck-present__speaker">{current.notes?.trim() ? current.notes : <em>No notes on this slide.</em>}</div>
      {next ? <figure><figcaption>Next</figcaption><DeckSlideView slide={next} theme={deck.theme} aspect={deck.aspect} mediaUrl={mediaUrl} /></figure> : <p className="deck-present__end">Last slide</p>}
    </aside> : null}
    <nav className="deck-present__controls" aria-label="Slide controls">
      <button type="button" aria-label="Previous slide" disabled={index === 0} onClick={() => go(index - 1)}><LibraryIcon set="tabler" name="chevron-left" /></button>
      <span>{index + 1} / {slides.length}</span>
      <button type="button" aria-label="Next slide" disabled={index >= slides.length - 1} onClick={() => go(index + 1)}><LibraryIcon set="tabler" name="chevron-right" /></button>
      {showNotes ? <button type="button" aria-pressed={notes} title="Speaker notes (N)" aria-label="Speaker notes" onClick={() => setNotes((value) => !value)}><LibraryIcon set="tabler" name="notes" /></button> : null}
      <button type="button" title="Stop presenting (Esc)" aria-label="Stop presenting" onClick={close}><LibraryIcon set="tabler" name="x" /></button>
    </nav>
  </div>, document.body);
}
