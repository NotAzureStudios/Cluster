// Items opened in their own tab fill it, and notes have a full screen for writing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { tsImport } = await import("tsx/esm/api");
const read = (file) => readFileSync(new URL(`../../packages/renderer/src/features/${file}`, import.meta.url), "utf8");
globalThis.window = { innerWidth: 1280 };
const { pageScale } = await tsImport("../../packages/renderer/src/features/notes/use-note-fullscreen.ts", import.meta.url);
assert.equal(pageScale(390), 1); assert.equal(pageScale(1400), 1); assert.equal(pageScale(1920), 1.37); assert.equal(pageScale(5120), 1.7);

const form = read("forms/FormEditor.tsx"), page = read("library/OpenItemPage.tsx"), note = read("notes/NoteDocument.tsx");
assert.match(form, /id=\{`form-window-\$\{formId\}`\} className="library-note-window fw"/, "menus attach to a window by its id");
assert.doesNotMatch(form, /ClusterModal/);
assert.match(form, /if \(dirty && !\(await confirmCluster\(/, "unsaved questions aren't dropped by the back button");
assert.match(form, /addEventListener\("beforeunload"/);
assert.match(page, /<LibraryViewerModal item=\{item\} [^>]*ownTab/);
assert.match(note, /Full screen \(Ctrl\+Shift\+F\)/);
assert.match(read("notes/notes.css"), /\[data-full\]\[data-quiet\] :is\(\.pj-notes__bar, \.pj-notes__ribbon/);
assert.match(read("decks/decks.css"), /\.library-deck-window\.library-deck-window \{[^}]*max-width: none; max-height: none/, "decks fill the window");
console.log("Full window tests: PASS");
