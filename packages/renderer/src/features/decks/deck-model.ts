import { DECK_MAX_ELEMENTS, DECK_MAX_SLIDES, deckId, deckLayoutElements, deckRoleSize, newDeckSlide, type DeckDocument, type DeckElement, type DeckLayout, type DeckSlide, type DeckTheme } from "@cluster/shared";

/** Edits on a deck. Each returns a new document and leaves the old one alone, so undo is a list of documents. */

export const DECK_FONTS: Record<DeckTheme["font"], string> = {
  sans: "-apple-system, BlinkMacSystemFont, \"SF Pro Display\", \"Segoe UI\", Inter, system-ui, sans-serif",
  serif: "\"New York\", \"Iowan Old Style\", Georgia, \"Times New Roman\", serif",
  mono: "\"SF Mono\", ui-monospace, Menlo, Consolas, monospace",
  rounded: "\"SF Pro Rounded\", ui-rounded, \"Nunito\", \"Segoe UI\", system-ui, sans-serif",
};

const round = (value: number) => Math.round(value * 100) / 100;

export function updateSlide(deck: DeckDocument, slideId: string, change: (slide: DeckSlide) => DeckSlide): DeckDocument {
  return { ...deck, slides: deck.slides.map((slide) => slide.id === slideId ? change(slide) : slide) };
}

export function updateElements(deck: DeckDocument, slideId: string, ids: ReadonlySet<string>, change: (element: DeckElement) => DeckElement): DeckDocument {
  return updateSlide(deck, slideId, (slide) => ({ ...slide, elements: slide.elements.map((element) => ids.has(element.id) ? change(element) : element) }));
}

export function addSlide(deck: DeckDocument, afterId: string | null, layout: DeckLayout): { deck: DeckDocument; slide: DeckSlide } | null {
  if (deck.slides.length >= DECK_MAX_SLIDES) return null;
  const slide = newDeckSlide(layout);
  const index = afterId ? deck.slides.findIndex((entry) => entry.id === afterId) + 1 : deck.slides.length;
  const slides = [...deck.slides];
  slides.splice(index <= 0 ? slides.length : index, 0, slide);
  return { deck: { ...deck, slides }, slide };
}

export function duplicateSlide(deck: DeckDocument, slideId: string): { deck: DeckDocument; slide: DeckSlide } | null {
  const index = deck.slides.findIndex((entry) => entry.id === slideId);
  if (index < 0 || deck.slides.length >= DECK_MAX_SLIDES) return null;
  const source = deck.slides[index]!;
  const slide: DeckSlide = { ...source, id: deckId("s"), elements: source.elements.map((element) => ({ ...element, id: deckId("e") })) };
  const slides = [...deck.slides];
  slides.splice(index + 1, 0, slide);
  return { deck: { ...deck, slides }, slide };
}

export function removeSlides(deck: DeckDocument, ids: ReadonlySet<string>): DeckDocument {
  const slides = deck.slides.filter((slide) => !ids.has(slide.id));
  return { ...deck, slides: slides.length ? slides : [newDeckSlide("title")] };
}

/** Move one slide to sit before `beforeId`, or at the end. */
export function moveSlide(deck: DeckDocument, slideId: string, beforeId: string | null): DeckDocument {
  const moving = deck.slides.find((slide) => slide.id === slideId);
  if (!moving || slideId === beforeId) return deck;
  const rest = deck.slides.filter((slide) => slide.id !== slideId);
  const index = beforeId ? rest.findIndex((slide) => slide.id === beforeId) : -1;
  rest.splice(index < 0 ? rest.length : index, 0, moving);
  return { ...deck, slides: rest };
}

export function shiftSlide(deck: DeckDocument, slideId: string, by: -1 | 1): DeckDocument {
  const index = deck.slides.findIndex((slide) => slide.id === slideId);
  const target = index + by;
  if (index < 0 || target < 0 || target >= deck.slides.length) return deck;
  const slides = [...deck.slides];
  [slides[index], slides[target]] = [slides[target]!, slides[index]!];
  return { ...deck, slides };
}

export function addElement(deck: DeckDocument, slideId: string, element: Omit<DeckElement, "id">): { deck: DeckDocument; element: DeckElement } | null {
  const slide = deck.slides.find((entry) => entry.id === slideId);
  if (!slide || slide.elements.length >= DECK_MAX_ELEMENTS) return null;
  const made = { ...element, id: deckId("e") } as DeckElement;
  return { deck: updateSlide(deck, slideId, (current) => ({ ...current, elements: [...current.elements, made] })), element: made };
}

export function removeElements(deck: DeckDocument, slideId: string, ids: ReadonlySet<string>): DeckDocument {
  return updateSlide(deck, slideId, (slide) => ({ ...slide, elements: slide.elements.filter((element) => !ids.has(element.id)) }));
}

export function duplicateElements(deck: DeckDocument, slideId: string, ids: ReadonlySet<string>): { deck: DeckDocument; ids: Set<string> } {
  const made = new Set<string>();
  const next = updateSlide(deck, slideId, (slide) => {
    const copies = slide.elements.filter((element) => ids.has(element.id)).slice(0, Math.max(0, DECK_MAX_ELEMENTS - slide.elements.length))
      .map((element) => { const copy = { ...element, id: deckId("e"), x: round(element.x + 2), y: round(element.y + 2) }; made.add(copy.id); return copy; });
    return { ...slide, elements: [...slide.elements, ...copies] };
  });
  return { deck: next, ids: made };
}

/** Front and back: later elements draw on top. */
export function reorderElements(deck: DeckDocument, slideId: string, ids: ReadonlySet<string>, where: "front" | "back" | "forward" | "backward"): DeckDocument {
  return updateSlide(deck, slideId, (slide) => {
    const list = [...slide.elements];
    if (where === "front" || where === "back") {
      const picked = list.filter((element) => ids.has(element.id));
      const rest = list.filter((element) => !ids.has(element.id));
      return { ...slide, elements: where === "front" ? [...rest, ...picked] : [...picked, ...rest] };
    }
    const order = where === "forward" ? [...list.keys()].reverse() : [...list.keys()];
    for (const index of order) {
      const target = index + (where === "forward" ? 1 : -1);
      if (!ids.has(list[index]!.id) || target < 0 || target >= list.length || ids.has(list[target]!.id)) continue;
      [list[index], list[target]] = [list[target]!, list[index]!];
    }
    return { ...slide, elements: list };
  });
}

/** A new layout keeps the slide's words and pictures, placed where the layout puts them. */
export function applyLayout(deck: DeckDocument, slideId: string, layout: DeckLayout): DeckDocument {
  return updateSlide(deck, slideId, (slide) => {
    const placed = deckLayoutElements(layout);
    const texts = slide.elements.filter((element) => element.kind === "text" && element.text?.trim());
    const images = slide.elements.filter((element) => element.kind === "image" && element.ref);
    const used = new Set<string>();
    const filled = placed.map((element) => {
      if (element.kind === "text") {
        const match = texts.find((entry) => !used.has(entry.id) && entry.role === element.role) || texts.find((entry) => !used.has(entry.id));
        if (match) { used.add(match.id); return { ...element, text: match.text, bold: match.bold ?? element.bold, italic: match.italic ?? element.italic, color: match.color ?? null }; }
      }
      if (element.kind === "image") {
        const match = images.find((entry) => !used.has(entry.id));
        if (match) { used.add(match.id); return { ...element, ref: match.ref }; }
      }
      return element;
    });
    // Nothing is lost: what the layout has no place for stays where it was.
    const leftover = slide.elements.filter((element) => !used.has(element.id) && ((element.kind === "text" && element.text?.trim()) || (element.kind === "image" && element.ref) || element.kind === "shape"));
    return { ...slide, layout, elements: [...filled, ...leftover.filter((element) => !(element.kind === "shape" && placed.some((entry) => entry.kind === "shape")))] };
  });
}

export function textElement(role: "title" | "body" = "body"): Omit<DeckElement, "id"> {
  return role === "title"
    ? { kind: "text", role: "title", x: 10, y: 10, w: 80, h: 16, text: "", size: deckRoleSize("title"), bold: true, align: "left" }
    : { kind: "text", role: "body", x: 20, y: 38, w: 60, h: 24, text: "", size: deckRoleSize("body"), align: "left" };
}

export function shapeElement(shape: NonNullable<DeckElement["shape"]>): Omit<DeckElement, "id"> {
  if (shape === "line") return { kind: "shape", shape, x: 25, y: 49.5, w: 50, h: 1, fill: null };
  return { kind: "shape", shape, x: 35, y: 30, w: 30, h: shape === "ellipse" ? 40 : 30, fill: null };
}

export function imageElement(ref: string, ratio: number, aspect: number): Omit<DeckElement, "id"> {
  // As big as fits in the middle 70% of the slide, keeping the picture's own shape.
  const slideRatio = aspect;
  let w = 70;
  let h = (w / ratio) * slideRatio;
  if (h > 70) { h = 70; w = (h * ratio) / slideRatio; }
  return { kind: "image", ref, fit: "contain", x: round((100 - w) / 2), y: round((100 - h) / 2), w: round(w), h: round(h) };
}

/** Where the slide's guides sit, so a dragged box lines up with the middle, the edges and the other boxes. */
export function snapTargets(slide: DeckSlide, moving: ReadonlySet<string>) {
  const xs = [0, 50, 100];
  const ys = [0, 50, 100];
  for (const element of slide.elements) {
    if (moving.has(element.id)) continue;
    xs.push(element.x, element.x + element.w / 2, element.x + element.w);
    ys.push(element.y, element.y + element.h / 2, element.y + element.h);
  }
  return { xs, ys };
}

export function snap(value: number, size: number, targets: number[], tolerance: number) {
  let best: { delta: number; guide: number } | null = null;
  for (const anchor of [0, size / 2, size]) {
    for (const target of targets) {
      const delta = target - (value + anchor);
      if (Math.abs(delta) <= tolerance && (!best || Math.abs(delta) < Math.abs(best.delta))) best = { delta, guide: target };
    }
  }
  return best ? { value: round(value + best.delta), guide: best.guide } : { value: round(value), guide: null };
}

/** The slides people see when presenting. */
export const shownSlides = (deck: DeckDocument) => {
  const shown = deck.slides.filter((slide) => !slide.hidden);
  return shown.length ? shown : deck.slides.slice(0, 1);
};

export const mediaId = (ref: string | null | undefined) => String(ref || "").replace(/^library:/, "");
