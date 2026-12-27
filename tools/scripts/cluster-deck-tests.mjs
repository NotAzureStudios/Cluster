// Decks: what a deck stores, the edits on it, and where the rest of Cluster knows about it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { tsImport } = await import("tsx/esm/api");
const load = (file) => tsImport(`../../${file}`, import.meta.url);
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const c = await load("packages/shared/src/deck-contracts.ts");
const m = await load("packages/renderer/src/features/decks/deck-model.ts");

// Whatever is stored, a deck comes back in its own shape.
for (const raw of [null, "", "not json", "{}", JSON.stringify({ slides: "x" }), 42]) {
  const deck = c.parseDeckDocument(raw);
  assert.equal(deck.slides.length, 1, `empty input gives one slide: ${raw}`);
  assert.equal(deck.slides[0].layout, "title");
}
const messy = c.parseDeckDocument(JSON.stringify({
  aspect: "21:9", transition: "spin", theme: { id: "night", background: "red", text: "#fff", accent: "#123456", font: "comic" },
  slides: [{ id: "bad id with spaces", layout: "weird", notes: 5, elements: [
    { kind: "text", text: "Hello", x: 900, y: -900, w: 0, h: "x", size: 999, align: "justify", color: "url(evil)" },
    { kind: "image", ref: "https://example.com/x.png" }, { kind: "image", ref: "library:abcdefgh12" },
    { kind: "shape", shape: "star", fill: "#ff0000" }, null, "text",
  ] }],
}));
assert.equal(messy.aspect, "16:9"); assert.equal(messy.transition, "fade");
assert.equal(messy.theme.background, c.DECK_THEMES.find((theme) => theme.id === "night").background, "a bad color falls back to the theme's");
assert.equal(messy.theme.font, "sans");
const [slide] = messy.slides;
assert.match(slide.id, /^s[a-z0-9]+$/); assert.equal(slide.layout, "blank"); assert.equal(slide.notes, "");
assert.equal(slide.elements.length, 4, "nulls and strings are dropped");
const [text, outside, inside, shape] = slide.elements;
assert.deepEqual([text.x, text.y, text.w, text.size, text.align, text.color], [150, -50, 0.5, 200, "left", undefined]);
assert.equal(outside.ref, null, "only pictures kept with Cluster show on a slide");
assert.equal(inside.ref, "library:abcdefgh12");
assert.equal(shape.shape, "rect"); assert.equal(shape.fill, "#ff0000");
assert.equal(c.parseDeckDocument(JSON.stringify({ slides: Array.from({ length: 400 }, () => ({ elements: [] })) })).slides.length, c.DECK_MAX_SLIDES);

// Stored, read back, the same.
const fresh = c.newDeckDocument("studio");
assert.deepEqual(c.parseDeckDocument(c.serializeDeckDocument(fresh)), fresh);
for (const layout of c.DECK_LAYOUTS) assert.deepEqual(c.parseDeckDocument(c.serializeDeckDocument({ ...fresh, slides: [c.newDeckSlide(layout)] })).slides[0].elements.length, c.deckLayoutElements(layout).length);

// Words for search and cards, and the pictures a share may serve.
const words = { ...fresh, slides: [{ ...fresh.slides[0], elements: [{ ...fresh.slides[0].elements[0], text: "Roadmap" }, { id: "p1", kind: "image", x: 0, y: 0, w: 10, h: 10, ref: "library:pic12345678" }] }, { ...c.newDeckSlide("blank"), hidden: true }] };
assert.equal(c.deckPlainText(JSON.stringify(words)), "Roadmap");
assert.deepEqual(c.deckMediaRefs(words), ["library:pic12345678"]);

// Slides: add after the current one, duplicate with new ids, move, never empty.
let deck = c.newDeckDocument();
const first = deck.slides[0].id;
({ deck } = m.addSlide(deck, first, "title-content"));
({ deck } = m.addSlide(deck, first, "section"));
assert.deepEqual(deck.slides.map((entry) => entry.layout), ["title", "section", "title-content"]);
const copy = m.duplicateSlide(deck, first);
assert.equal(copy.deck.slides[1].id, copy.slide.id); assert.notEqual(copy.slide.elements[0].id, deck.slides[0].elements[0].id);
deck = copy.deck;
assert.deepEqual(m.moveSlide(deck, first, null).slides.at(-1).id, first);
assert.equal(m.shiftSlide(deck, first, -1), deck, "the first slide can't move up");
assert.equal(m.removeSlides(deck, new Set(deck.slides.map((entry) => entry.id))).slides.length, 1);

// Elements: add, duplicate a little lower, arrange, delete.
const target = deck.slides[0].id;
const shape1 = m.addElement(deck, target, m.shapeElement("ellipse"));
deck = shape1.deck;
const twin = m.duplicateElements(deck, target, new Set([shape1.element.id]));
const made = [...twin.ids][0];
const twinElement = twin.deck.slides[0].elements.find((entry) => entry.id === made);
assert.equal(twinElement.x, shape1.element.x + 2);
deck = twin.deck;
assert.equal(m.reorderElements(deck, target, new Set([shape1.element.id]), "front").slides[0].elements.at(-1).id, shape1.element.id);
assert.equal(m.reorderElements(deck, target, new Set([made]), "back").slides[0].elements[0].id, made);
assert.equal(m.removeElements(deck, target, new Set([made])).slides[0].elements.some((entry) => entry.id === made), false);

// A new layout keeps the words already written.
const filled = m.updateElements(deck, target, new Set([deck.slides[0].elements[0].id]), (entry) => ({ ...entry, text: "Kickoff" }));
const relaid = m.applyLayout(filled, target, "title-content").slides[0];
assert.equal(relaid.layout, "title-content");
assert.equal(relaid.elements.filter((entry) => entry.text === "Kickoff").length, 1);
assert.ok(relaid.elements.some((entry) => entry.kind === "shape"), "shapes stay");

// Pictures keep their shape and stay on the slide.
const tall = m.imageElement("library:abcdefgh12", 0.5, 16 / 9);
assert.ok(tall.h <= 70 && tall.w < 70 && tall.x > 0);
assert.ok(Math.abs((tall.w / tall.h) * (16 / 9) - 0.5) < 0.01, "a tall picture stays tall");

// Snapping lines boxes up with the middle of the slide.
assert.deepEqual(m.snap(24.6, 50, [0, 50, 100], 0.8), { value: 25, guide: 50 });
assert.equal(m.snap(10, 10, [50], 0.8).guide, null);
assert.equal(m.shownSlides({ ...fresh, slides: [{ ...fresh.slides[0], hidden: true }] }).length, 1, "a deck of skipped slides still shows one");

// Cluster knows a deck is a Library item of its own.
const routes = read("apps/server/src/domains/library/library-routes.ts");
assert.match(routes, /libraryCreateTypeSchema = z\.enum\(\[[^\]]*"deck"/);
assert.match(routes, /existing\.type === "deck" && body\.body !== undefined\) data\.body = serializeDeckDocument\(parseDeckDocument/);
assert.match(routes, /found\.item\.type !== "note" && found\.item\.type !== "deck"/, "decks keep pictures like notes");
assert.match(read("apps/server/src/domains/sharing/share-access.ts"), /SHAREABLE_TYPES = \[[^\]]*"deck"/);
assert.match(read("apps/server/src/domains/sharing/share-routes.ts"), /notes: "" \}\)\) \}/, "speaker notes stay in the studio");
assert.match(read("apps/server/src/domains/library/library-clo.ts"), /node\.type === "deck"/);
assert.match(read("apps/server/src/domains/library/library-item-serialization.ts"), /deckCover: item\.type === DECK_ITEM_TYPE/);
const library = read("packages/renderer/src/features/library/LibraryWorkspacePage.tsx");
assert.match(library, /id: "new-deck", label: "New deck"/);
assert.match(library, /item\.type === "deck"\) \{ setDeckOpenId\(item\.id\); return; \}/);
assert.match(read("packages/renderer/src/features/library/OpenItemPage.tsx"), /item\.type === "deck"\) return <DeckWindow/);
assert.match(read("packages/renderer/src/features/packets/PacketsPage.tsx"), /id: "deck", label: "Deck"/);
assert.match(read("packages/renderer/src/features/sharing/SharePage.tsx"), /<DeckShareView/);
const editor = read("packages/renderer/src/features/decks/DeckEditor.tsx");
assert.match(editor, /expectedRevision: revision\.current/, "saves can't overwrite someone else's");
assert.match(editor, /addEventListener\("pagehide"/, "leaving sends what's unsaved");
assert.match(read("packages/renderer/src/features/decks/DeckPresenter.tsx"), /requestFullscreen/);
// Printing a deck uses a page of its own; other prints keep the browser's page.
const deckCss = read("packages/renderer/src/features/decks/decks.css");
assert.match(deckCss, /@page cluster-deck \{/);
assert.doesNotMatch(deckCss, /@page \{/, "no unnamed @page: decks.css loads with every Library card");
assert.match(read("apps/server/src/domains/search/search-index-builder.ts"), /DECK_ITEM_TYPE \? deckPlainText\(item\.body\)/, "Search reads a deck's words, not its JSON");
console.log("Deck tests: PASS");
