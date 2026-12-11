// Live Notes editor: Markdown ↔ document round trips (including media, blank
// lines, nesting and styled spans) and the note media routes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { noteSchema as S, parseNote, serializeNote } from "../../packages/renderer/src/features/notes/note-schema.ts";

const exact = [
  "# Title\n\nHello **bold** and *it* and ***both*** ok",
  "Line one\nline two\n\n​\n\nAfter blank",
  "- a\n- b\n  - nested\n  - [x] done\n- c",
  "1. one\n2. two\n\n- [ ] task\n- [x] done",
  "> quote line\n> second",
  "```\ncode here\n  indented\n```",
  "---",
  "![A shot](library:abcdefgh123){video 60% left}",
  "![](library:abcdefgh123)",
  "[red text]{red} and [big]{24px hl-green} and ==mark== and [x](https://e.com)",
  "*it **b** x* then **a *b* c**",
  "Text with ~~strike~~ and `code`",
  "para\n\n​",
  "- \n- [ ] ",
  "| Asset | Owner |\n| --- | --- |\n| Dock **crate** | Alex |\n|  |  |",
  "| a\\|b | c |\n| --- | --- |",
  "Before\n\n| One |\n| --- |\n| 1 |\n\nAfter",
];
for (const source of exact) assert.equal(serializeNote(parseNote(source)), source, JSON.stringify(source));
assert.equal(serializeNote(parseNote("")), "");
// Tables: loose pipe tables come back in one tidy shape; short rows are padded; a rule under text stays a rule.
assert.equal(serializeNote(parseNote("|a|b|\n|:-|-:|\n|1|")), "| a | b |\n| --- | --- |\n| 1 |  |");
assert.equal(parseNote("| A | B |\n| --- | --- |").firstChild.type.name, "table");
assert.equal(parseNote("| A | B |\n| --- | --- |").firstChild.firstChild.firstChild.type.name, "table_header");
assert.equal(parseNote("A | B\n---").firstChild.type.name, "paragraph", "a rule without bars isn't a table");
assert.equal(parseNote("text\n| A |\n| --- |").childCount, 2, "a table can follow text directly");

const media = parseNote("![Cut](library:abcdefgh123){video 60% left}").firstChild;
assert.equal(media.type.name, "media");
assert.deepEqual({ ...media.attrs }, { ref: "library:abcdefgh123", caption: "Cut", kind: "video", width: 60, align: "left" });
assert.equal(parseNote("![x](https://evil.test/a.png)").firstChild.type.name, "paragraph", "only Library media embeds");
assert.equal(parseNote("[x](javascript:alert(1))").textContent, "[x](javascript:alert(1))", "unsafe links stay text");

// Marks across runs nest so they read back the same.
const t = (text, ...marks) => S.text(text, marks);
const em = S.marks.em.create(), strong = S.marks.strong.create(), red = S.marks.color.create({ color: "red" });
for (const content of [[t("it ", em), t("b", strong, em), t(" x", em)], [t("a "), t("red bold", red, strong), t(" plain")], [t("x", strong), t("y", em)]]) {
  const doc = S.nodes.doc.create(null, S.nodes.paragraph.create(null, content));
  assert.ok(parseNote(serializeNote(doc)).eq(doc), serializeNote(doc));
}

const routes = readFileSync(new URL("../../apps/server/src/domains/library/library-routes.ts", import.meta.url), "utf8");
assert.match(routes, /app\.post\("\/api\/library\/:noteId\/media"/);
assert.match(routes, /app\.get\("\/api\/library\/:noteId\/media\/:itemId"/);
assert.match(routes, /source: "note-media-root"/);
assert.match(routes, /NOTE_MEDIA_MIME/);
const page = readFileSync(new URL("../../packages/renderer/src/features/library/LibraryWorkspacePage.tsx", import.meta.url), "utf8");
assert.match(page, /if \(item\.type === "folder"\) \{ libraryDetailHistory\.closeDetail\(\); setLibrarySection\("folder"\)/, "folders open from any section");
assert.match(page, /function startMarquee/, "drag-to-select box in the Library");
assert.match(page, /onPointerDown=\{startMarquee\}/);
console.log("note editor tests passed");
