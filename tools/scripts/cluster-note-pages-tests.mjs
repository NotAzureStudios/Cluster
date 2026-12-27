#!/usr/bin/env node
// Notes show their pages while you write: where the breaks fall, and that the note itself is untouched.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const { layoutPages, pageUnits, NOTE_PAGE, NOTE_PAGE_CONTENT, NOTE_PAGE_PERIOD } = await tsImport("../../packages/renderer/src/features/notes/note-pages.ts", import.meta.url);
const { parseNote, serializeNote } = await tsImport("../../packages/renderer/src/features/notes/note-schema.ts", import.meta.url);
let passed = 0;
const check = (name, fn) => { fn(); passed += 1; console.log(`PASS ${name}`); };
// Paragraphs of a given height, one after another with a 16px gap.
const stack = (heights, gap = 16) => { let top = 0; return heights.map((height, pos) => { const block = { pos, top, bottom: top + height, left: 88 }; top += height + gap; return block; }); };

check("Letter pages with the on-screen margins leave 888px of writing room", () => {
  assert.equal(NOTE_PAGE.width, 816);
  assert.equal(NOTE_PAGE_CONTENT, 888);
  assert.equal(NOTE_PAGE_PERIOD, 1080);
});
check("a short note is one page with no breaks", () => {
  assert.deepEqual(layoutPages(stack([40, 40, 40])), { breaks: [], pages: 1 });
});
check("the block that would run off the page starts the next one", () => {
  const blocks = stack(Array(20).fill(60)); // 76px apart: block 11 starts at 836 and ends at 896
  const { breaks, pages } = layoutPages(blocks);
  assert.equal(breaks.length, 1);
  assert.equal(breaks[0].pos, 11);
  assert.equal(breaks[0].page, 2);
  assert.equal(breaks[0].height, NOTE_PAGE_PERIOD - 836);
  assert.equal(pages, 2);
});
check("every later page breaks on the same grid", () => {
  const { breaks, pages } = layoutPages(stack(Array(60).fill(60)));
  assert.deepEqual(breaks.map((item) => item.page), [2, 3, 4, 5, 6]);
  assert.equal(pages, 6);
  // Each moved block lands at the top of its page's writing area.
  let shift = 0;
  const blocks = stack(Array(60).fill(60));
  for (const item of breaks) { shift += item.height; assert.equal((blocks[item.pos].top + shift) % NOTE_PAGE_PERIOD, 0); }
});
check("a block taller than a page runs on instead of leaving a blank page", () => {
  const { breaks } = layoutPages(stack([100, 2000, 100]));
  assert.ok(!breaks.some((item) => item.pos === 1));
});
check("a block already at the top of a page is never pushed again", () => {
  const { breaks } = layoutPages([{ pos: 0, top: 0, bottom: 900, left: 88 }]);
  assert.equal(breaks.length, 0);
});
check("the gap remembers how far in its block sits, for the band across the sheet", () => {
  const blocks = stack(Array(20).fill(60)).map((block) => ({ ...block, left: 112 }));
  assert.equal(layoutPages(blocks).breaks[0].left, 112);
});
check("long lists break between items; other blocks move whole", () => {
  const doc = parseNote("Intro\n\n- one\n- two\n- three\n\nEnd");
  const units = pageUnits(doc);
  const kinds = units.map((pos) => doc.resolve(pos).nodeAfter?.type.name);
  assert.deepEqual(kinds, ["paragraph", "list_item", "list_item", "list_item", "paragraph"]);
});
check("pages are drawn, never written into the note", () => {
  const markdown = "Intro\n\n- one\n- two";
  assert.equal(serializeNote(parseNote(markdown)).trim(), markdown);
  const source = readFileSync("packages/renderer/src/features/notes/note-pages.ts", "utf8");
  assert.ok(source.includes("Decoration.widget") && !/tr\.(insert|replace)/.test(source));
});
check("print hides the gaps and uses the same page size and margins", () => {
  const css = readFileSync("packages/renderer/src/features/notes/notes.css", "utf8");
  assert.match(css, /@page cluster-note \{ size: letter; margin: 0\.75in 0\.917in 1in; \}/);
  assert.match(css, /html\.note-printing \.note-page-gap \{ display: none !important; \}/);
  assert.match(css, /\.pj-notes__page \{[^}]*padding: 72px 88px 96px/);
});
console.log(`Note pages checks: ${passed}/${passed} passed`);
