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

// Word-processor page: outline from headings, word counts, version history, live cursors.
{
  const { documentOutline, documentCounts } = await import("../../packages/renderer/src/features/notes/note-schema.ts");
  const doc = parseNote("# Harbor\n\nThree **piers** fan out.\n\n## Layout\n\n- one two\n\n### \n\n### Open questions\n\n​");
  assert.deepEqual(documentOutline(doc).map((heading) => [heading.level, heading.text]), [[1, "Harbor"], [2, "Layout"], [3, "Open questions"]], "empty headings stay out of the outline");
  assert.equal(doc.nodeAt(documentOutline(doc)[1].pos).type.name, "heading", "outline positions point at the heading");
  assert.deepEqual(documentCounts(doc), { words: 10, characters: 48 }, "blank-line markers aren't counted");
  const live = readFileSync(new URL("../../apps/server/src/domains/library/note-live-routes.ts", import.meta.url), "utf8");
  assert.match(live, /const VERSION_EVERY_MS = 10 \* 60_000;/);
  assert.match(live, /await snapshotBeforeSave\(id, current, note\);\s*const metadata/, "the note as it stood is kept before the save");
  assert.match(live, /createLibraryVersionSnapshot\(prisma, current, \{ actorId: current\.lastEditorId/);
  const routes = readFileSync(new URL("../../apps/server/src/domains/library/library-routes.ts", import.meta.url), "utf8");
  assert.match(routes, /summary \? \{ omit: \{ body: true, metadata: true \} \}/, "history lists leave each version's text out");
  assert.match(routes, /app\.get\("\/api\/library\/:itemId\/versions\/:versionId", async[\s\S]{0,200}findAccessibleItem\(request, reply, params\.itemId, "view"\)/, "one version needs view access to the note");
  const editor = readFileSync(new URL("../../packages/renderer/src/features/notes/note-editor.ts", import.meta.url), "utf8");
  assert.match(editor, /export function replaceDocument[\s\S]{0,200}tr\.replaceWith\(0, view\.state\.doc\.content\.size/, "restoring is an ordinary, undoable edit");
  assert.match(editor, /remoteCursors\(\),/, "other people's carets are drawn");
  const page = readFileSync(new URL("../../packages/renderer/src/features/notes/NoteDocument.tsx", import.meta.url), "utf8");
  assert.match(page, /collab\.updatePresence\(\{ selection: \{ entityType: "note-text", entityId: key \} \}\)/, "my caret is shared through presence");
  console.log("PASS note page, outline, counts, history and cursors");
}
