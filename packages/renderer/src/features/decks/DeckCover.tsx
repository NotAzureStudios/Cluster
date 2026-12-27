import type { DeckCoverData } from "@cluster/shared";
import { API_URL } from "../../core/api";
import { DeckSlideView } from "./DeckSlideView";
import "./decks.css";

/** A deck's first slide on its Library card, as it looks when presented. */
export function DeckCover({ itemId, cover }: { itemId: string; cover: DeckCoverData }) {
  return <span className="library-deck-card" aria-label={`Deck, ${cover.slideCount} slide${cover.slideCount === 1 ? "" : "s"}`}>
    <DeckSlideView slide={cover.slide} theme={cover.theme} aspect={cover.aspect} mediaUrl={(media) => `${API_URL}/api/library/${encodeURIComponent(itemId)}/media/${encodeURIComponent(media)}`} />
    <span className="library-deck-card__count">{cover.slideCount}</span>
  </span>;
}
