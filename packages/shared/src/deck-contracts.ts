/**
 * Decks: presentations in the Create suite. A deck is a Library item of
 * type "deck" whose body holds this JSON. Positions and sizes are percents
 * of the slide, so a deck looks the same at any size; text sizes are in
 * points of a 1600-wide slide and scale with it.
 */
export const DECK_ITEM_TYPE = "deck";
export const DECK_FORMAT_VERSION = 1;
export const DECK_MAX_SLIDES = 300;
export const DECK_MAX_ELEMENTS = 60;
export const DECK_SLIDE_WIDTH = 1600;

export const DECK_LAYOUTS = ["title", "title-content", "two-column", "section", "image", "quote", "blank"] as const;
export type DeckLayout = (typeof DECK_LAYOUTS)[number];
export const DECK_LAYOUT_LABELS: Record<DeckLayout, string> = {
  title: "Title", "title-content": "Title and text", "two-column": "Two columns", section: "Section header",
  image: "Picture with caption", quote: "Quote", blank: "Blank",
};

export const DECK_ASPECTS = ["16:9", "4:3"] as const;
export type DeckAspect = (typeof DECK_ASPECTS)[number];
export const deckAspectRatio = (aspect: DeckAspect) => aspect === "4:3" ? 4 / 3 : 16 / 9;

export const DECK_TRANSITIONS = ["none", "fade", "slide"] as const;
export type DeckTransition = (typeof DECK_TRANSITIONS)[number];

export type DeckTextRole = "title" | "subtitle" | "body" | "caption";
export type DeckAlign = "left" | "center" | "right";

export type DeckElement = {
  id: string;
  kind: "text" | "image" | "shape";
  x: number; y: number; w: number; h: number;
  /** Text elements. */
  text?: string;
  role?: DeckTextRole;
  size?: number;
  bold?: boolean;
  italic?: boolean;
  align?: DeckAlign;
  color?: string | null;
  bullets?: boolean;
  /** Image elements: `library:<id>` of media stored with the deck. */
  ref?: string | null;
  fit?: "cover" | "contain";
  /** Shapes. */
  shape?: "rect" | "rounded" | "ellipse" | "line";
  fill?: string | null;
};

export type DeckSlide = {
  id: string;
  layout: DeckLayout;
  background?: string | null;
  notes?: string;
  hidden?: boolean;
  elements: DeckElement[];
};

export type DeckTheme = {
  id: string;
  background: string;
  text: string;
  accent: string;
  font: "sans" | "serif" | "mono" | "rounded";
};

export type DeckDocument = {
  v: number;
  aspect: DeckAspect;
  transition: DeckTransition;
  theme: DeckTheme;
  slides: DeckSlide[];
};

/** What a Library card needs to draw a deck: its first shown slide and its look. */
export type DeckCoverData = { aspect: DeckAspect; theme: DeckTheme; slide: DeckSlide; slideCount: number };

export const DECK_THEMES: readonly DeckTheme[] = [
  { id: "paper", background: "#ffffff", text: "#1d1d1f", accent: "#0a84ff", font: "sans" },
  { id: "night", background: "#14161c", text: "#f5f5f7", accent: "#64d2ff", font: "sans" },
  { id: "studio", background: "#0f2a3f", text: "#f2f7fb", accent: "#ffb340", font: "rounded" },
  { id: "editorial", background: "#f6f1e7", text: "#2b2118", accent: "#b5452b", font: "serif" },
  { id: "terminal", background: "#0b0f0b", text: "#d7f7d7", accent: "#32d74b", font: "mono" },
  { id: "bloom", background: "#fff4f7", text: "#3a1730", accent: "#d63384", font: "rounded" },
];
export const DECK_THEME_LABELS: Record<string, string> = { paper: "Paper", night: "Night", studio: "Studio", editorial: "Editorial", terminal: "Terminal", bloom: "Bloom" };

const ROLE_SIZE: Record<DeckTextRole, number> = { title: 64, subtitle: 32, body: 28, caption: 22 };
export const deckRoleSize = (role: DeckTextRole | undefined) => ROLE_SIZE[role || "body"];

let counter = 0;
export function deckId(prefix = "d") {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

const text = (role: DeckTextRole, x: number, y: number, w: number, h: number, value = "", extra: Partial<DeckElement> = {}): DeckElement =>
  ({ id: deckId("e"), kind: "text", role, x, y, w, h, text: value, size: deckRoleSize(role), align: "left", ...extra });

/** The starting elements of a new slide with this layout. Empty text shows its placeholder while editing. */
export function deckLayoutElements(layout: DeckLayout): DeckElement[] {
  switch (layout) {
    case "title": return [text("title", 8, 30, 84, 22, "", { align: "center", bold: true, size: 72 }), text("subtitle", 14, 56, 72, 12, "", { align: "center" })];
    case "title-content": return [text("title", 7, 7, 86, 15, "", { bold: true, size: 52 }), text("body", 7, 26, 86, 64, "", { bullets: true })];
    case "two-column": return [text("title", 7, 7, 86, 15, "", { bold: true, size: 52 }), text("body", 7, 26, 41, 64, "", { bullets: true }), text("body", 52, 26, 41, 64, "", { bullets: true })];
    case "section": return [text("title", 8, 38, 84, 18, "", { bold: true, size: 68 }), { id: deckId("e"), kind: "shape", shape: "rect", x: 8, y: 58, w: 12, h: 1.2 }];
    case "image": return [{ id: deckId("e"), kind: "image", x: 7, y: 7, w: 86, h: 70, ref: null, fit: "cover" }, text("caption", 7, 80, 86, 12, "", { align: "center" })];
    case "quote": return [text("title", 12, 26, 76, 36, "", { italic: true, size: 54, align: "center" }), text("caption", 12, 66, 76, 10, "", { align: "center" })];
    default: return [];
  }
}

export function newDeckSlide(layout: DeckLayout = "title-content"): DeckSlide {
  return { id: deckId("s"), layout, notes: "", elements: deckLayoutElements(layout) };
}

export function newDeckDocument(themeId = "paper"): DeckDocument {
  const theme = DECK_THEMES.find((entry) => entry.id === themeId) || DECK_THEMES[0]!;
  return { v: DECK_FORMAT_VERSION, aspect: "16:9", transition: "fade", theme: { ...theme }, slides: [newDeckSlide("title")] };
}

const COLOR = /^#[0-9a-f]{3,8}$/i;
const color = (value: unknown, fallback: string | null) => typeof value === "string" && COLOR.test(value) ? value : fallback;
const clamp = (value: unknown, min: number, max: number, fallback: number) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
};
const oneOf = <T extends string>(value: unknown, options: readonly T[], fallback: T): T => options.includes(value as T) ? value as T : fallback;
const id = (value: unknown, prefix: string) => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : deckId(prefix);
const REF = /^library:[A-Za-z0-9_-]{8,128}$/;

function normalizeElement(raw: any): DeckElement | null {
  if (!raw || typeof raw !== "object") return null;
  const kind = oneOf(raw.kind, ["text", "image", "shape"] as const, "text");
  const element: DeckElement = {
    id: id(raw.id, "e"), kind,
    x: clamp(raw.x, -50, 150, 10), y: clamp(raw.y, -50, 150, 10),
    w: clamp(raw.w, 0.5, 200, 40), h: clamp(raw.h, 0.5, 200, 20),
  };
  if (kind === "text") {
    element.text = typeof raw.text === "string" ? raw.text.slice(0, 4000) : "";
    element.role = oneOf(raw.role, ["title", "subtitle", "body", "caption"] as const, "body");
    element.size = clamp(raw.size, 8, 200, deckRoleSize(element.role));
    element.align = oneOf(raw.align, ["left", "center", "right"] as const, "left");
    if (raw.bold) element.bold = true;
    if (raw.italic) element.italic = true;
    if (raw.bullets) element.bullets = true;
    const textColor = color(raw.color, null);
    if (textColor) element.color = textColor;
  } else if (kind === "image") {
    element.ref = typeof raw.ref === "string" && REF.test(raw.ref) ? raw.ref : null;
    element.fit = oneOf(raw.fit, ["cover", "contain"] as const, "cover");
  } else {
    element.shape = oneOf(raw.shape, ["rect", "rounded", "ellipse", "line"] as const, "rect");
    const fill = color(raw.fill, null);
    if (fill) element.fill = fill;
  }
  return element;
}

/** Read whatever is stored, keeping what is valid. Never throws. */
export function parseDeckDocument(raw: unknown): DeckDocument {
  let value: any = raw;
  if (typeof raw === "string") { try { value = raw.trim() ? JSON.parse(raw) : null; } catch { value = null; } }
  if (!value || typeof value !== "object" || !Array.isArray(value.slides)) return newDeckDocument();
  const base = DECK_THEMES.find((entry) => entry.id === value.theme?.id) || DECK_THEMES[0]!;
  const theme: DeckTheme = {
    id: typeof value.theme?.id === "string" ? value.theme.id.slice(0, 40) : base.id,
    background: color(value.theme?.background, base.background)!,
    text: color(value.theme?.text, base.text)!,
    accent: color(value.theme?.accent, base.accent)!,
    font: oneOf(value.theme?.font, ["sans", "serif", "mono", "rounded"] as const, base.font),
  };
  const slides: DeckSlide[] = [];
  for (const rawSlide of value.slides.slice(0, DECK_MAX_SLIDES)) {
    if (!rawSlide || typeof rawSlide !== "object") continue;
    const elements = (Array.isArray(rawSlide.elements) ? rawSlide.elements : []).slice(0, DECK_MAX_ELEMENTS).map(normalizeElement).filter(Boolean) as DeckElement[];
    const background = color(rawSlide.background, null);
    slides.push({
      id: id(rawSlide.id, "s"), layout: oneOf(rawSlide.layout, DECK_LAYOUTS, "blank"),
      ...(background ? { background } : {}), notes: typeof rawSlide.notes === "string" ? rawSlide.notes.slice(0, 8000) : "",
      ...(rawSlide.hidden ? { hidden: true } : {}), elements,
    });
  }
  return {
    v: DECK_FORMAT_VERSION, aspect: oneOf(value.aspect, DECK_ASPECTS, "16:9"),
    transition: oneOf(value.transition, DECK_TRANSITIONS, "fade"), theme,
    slides: slides.length ? slides : [newDeckSlide("title")],
  };
}

export const serializeDeckDocument = (deck: DeckDocument) => JSON.stringify(deck);

/** The words in a deck, slide by slide, for search, previews and export. */
export function deckSlideText(slide: DeckSlide) {
  return slide.elements.filter((element) => element.kind === "text" && element.text?.trim()).map((element) => element.text!.trim()).join("\n");
}
export function deckPlainText(raw: unknown) {
  const deck = parseDeckDocument(raw);
  return deck.slides.map(deckSlideText).filter(Boolean).join("\n\n");
}
/** Every `library:` picture the deck shows, so shares can serve exactly these. */
export function deckMediaRefs(raw: unknown) {
  const deck = parseDeckDocument(raw);
  return [...new Set(deck.slides.flatMap((slide) => slide.elements).map((element) => element.ref).filter((ref): ref is string => Boolean(ref)))];
}
