import { useEffect, useState } from "react";
import type { DeckDocument } from "@cluster/shared";
import { ClusterButton } from "../../components/ClusterButton";
import { LibraryIcon } from "../../components/LibraryIcon";
import { DeckPresenter } from "./DeckPresenter";
import { DeckSlideView, type DeckMediaUrl } from "./DeckSlideView";
import { shownSlides } from "./deck-model";
import "./decks.css";

/** A deck shared outside the studio: page through it or present it. Speaker notes aren't sent. */
export function DeckShareView({ deck, mediaUrl }: { deck: DeckDocument; mediaUrl: DeckMediaUrl }) {
  const slides = shownSlides(deck);
  const [index, setIndex] = useState(0);
  const [presenting, setPresenting] = useState(false);
  const current = slides[Math.min(index, slides.length - 1)]!;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (presenting || event.ctrlKey || event.metaKey || (event.target as HTMLElement | null)?.closest?.("input, textarea")) return;
      if (event.key === "ArrowRight" || event.key === "PageDown") setIndex((value) => Math.min(slides.length - 1, value + 1));
      else if (event.key === "ArrowLeft" || event.key === "PageUp") setIndex((value) => Math.max(0, value - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [presenting, slides.length]);
  return <div className="share-deck">
    <div className="share-deck__stage"><DeckSlideView slide={current} theme={deck.theme} aspect={deck.aspect} mediaUrl={mediaUrl} label={`Slide ${index + 1} of ${slides.length}`} /></div>
    <div className="share-deck__bar">
      <ClusterButton size="compact" variant="quiet" aria-label="Previous slide" disabled={index === 0} onClick={() => setIndex(index - 1)}><LibraryIcon set="tabler" name="chevron-left" /></ClusterButton>
      <span>{index + 1} / {slides.length}</span>
      <ClusterButton size="compact" variant="quiet" aria-label="Next slide" disabled={index >= slides.length - 1} onClick={() => setIndex(index + 1)}><LibraryIcon set="tabler" name="chevron-right" /></ClusterButton>
      <ClusterButton size="compact" variant="primary" onClick={() => setPresenting(true)}><LibraryIcon set="tabler" name="player-play" />Present</ClusterButton>
    </div>
    {slides.length > 1 ? <div className="share-deck__strip" role="list" aria-label="Slides">{slides.map((slide, position) => <button type="button" role="listitem" key={slide.id} aria-current={position === index ? "true" : undefined} aria-label={`Slide ${position + 1}`} onClick={() => setIndex(position)}>
      <DeckSlideView slide={slide} theme={deck.theme} aspect={deck.aspect} mediaUrl={mediaUrl} />
    </button>)}</div> : null}
    {presenting ? <DeckPresenter deck={deck} startId={current.id} mediaUrl={mediaUrl} showNotes={false} onClose={(last) => { setPresenting(false); const at = slides.findIndex((slide) => slide.id === last); if (at >= 0) setIndex(at); }} /> : null}
  </div>;
}
