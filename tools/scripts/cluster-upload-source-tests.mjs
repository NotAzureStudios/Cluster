import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { acceptPatterns, acceptsLibraryFile, libraryGroupFor } from '../../packages/renderer/src/core/upload-source.ts';

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const chooser = read('packages/renderer/src/components/UploadSourceChooser.tsx');
const app = read('packages/renderer/src/features/application/ClusterApplication.tsx');
const library = read('packages/renderer/src/features/library/LibraryWorkspacePage.tsx');
const notes = read('packages/renderer/src/features/notes/NoteDocument.tsx');

let checks = 0;
function check(name, fn) { fn(); checks++; console.log(`PASS ${name}`); }
const file = (title, mimeType, extension = title.split('.').pop()) => ({ title, mimeType, extension, originalName: title });

check('accept lists split into lowercase patterns', () => {
  assert.deepEqual(acceptPatterns(' image/*, .PDF ,video/mp4'), ['image/*', '.pdf', 'video/mp4']);
  assert.deepEqual(acceptPatterns(''), []);
  assert.deepEqual(acceptPatterns(undefined), []);
});
check('no accept list takes any file', () => assert.ok(acceptsLibraryFile(file('notes.zip', 'application/zip'), [])));
check('wildcard mime types match their family only', () => {
  assert.ok(acceptsLibraryFile(file('a.png', 'image/png'), ['image/*']));
  assert.ok(!acceptsLibraryFile(file('a.mp4', 'video/mp4'), ['image/*']));
});
check('extensions match case-insensitively, with or without a dot on the item', () => {
  assert.ok(acceptsLibraryFile(file('Font.WOFF2', 'font/woff2', 'WOFF2'), ['.woff2']));
  assert.ok(acceptsLibraryFile({ title: 'deck.pdf', mimeType: '', extension: '.pdf' }, ['.pdf']));
  assert.ok(acceptsLibraryFile({ title: 'deck.pdf', mimeType: '' }, ['.pdf']));
  assert.ok(!acceptsLibraryFile(file('deck.pptx', 'application/vnd.ms-powerpoint'), ['.pdf']));
});
check('exact mime types match exactly', () => {
  assert.ok(acceptsLibraryFile(file('a.csv', 'text/csv'), ['text/csv']));
  assert.ok(!acceptsLibraryFile(file('a.txt', 'text/plain'), ['text/csv']));
});
check('search narrows to one Library group only when the accept list is one kind', () => {
  assert.equal(libraryGroupFor(['image/*']), 'image');
  assert.equal(libraryGroupFor(['image/png', 'image/jpeg']), 'image');
  assert.equal(libraryGroupFor(['video/*']), 'video');
  assert.equal(libraryGroupFor(['.pdf']), 'pdf');
  assert.equal(libraryGroupFor(['image/*', 'video/*']), 'all');
  assert.equal(libraryGroupFor(['.ttf']), 'all');
  assert.equal(libraryGroupFor([]), 'all');
});
check('chooser listens for file input clicks and offers both sources', () => {
  assert.ok(chooser.includes('document.addEventListener("click", onClick, true)'));
  assert.ok(chooser.includes('input.type !== "file"'));
  assert.ok(chooser.includes('From this computer'));
  assert.ok(chooser.includes('From Library'));
});
check('choosing this computer opens the original input once', () => {
  assert.ok(chooser.includes('passThrough = input;'));
  assert.ok(chooser.includes('if (passThrough === input) { passThrough = null; return; }'));
});
check('Library files reach the page through its own change handler', () => {
  assert.ok(chooser.includes('new DataTransfer()'));
  assert.ok(chooser.includes('input.files = transfer.files'));
  assert.ok(chooser.includes('new Event("change", { bubbles: true })'));
  assert.ok(chooser.includes('credentials: "include"'));
});
check('folder pickers, camera capture and opted-out inputs skip the chooser', () => {
  assert.ok(chooser.includes('webkitdirectory'));
  assert.ok(chooser.includes('capture'));
  assert.ok(chooser.includes("[data-upload-source='computer']"));
  assert.ok(library.includes('type="file" multiple hidden data-upload-source="computer" onChange={uploadFiles}'));
  assert.ok(notes.includes('accept="image/*,video/*" data-upload-source="computer"'));
});
check('only signed-in people with Library access get the chooser', () => {
  assert.ok(app.includes('<UploadSourceChooser enabled={!signedOutKiosk && canUseTool(activeUser, "library", "view")} />'));
});
check('large Library picks are refused before download', () => {
  assert.ok(chooser.includes('MAX_LIBRARY_BYTES'));
});

console.log(`${checks} upload source checks passed`);
