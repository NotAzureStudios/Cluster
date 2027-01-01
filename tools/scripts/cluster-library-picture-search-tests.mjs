// Library picture search: tokenizer behaviour and the wiring that has to stay in place.
// Runs without dependencies (Node 24 strips the tokenizer's TypeScript types).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
let passed = 0;
const check = async (label, fn) => { await fn(); passed += 1; console.log('PASS', label); };

const { ClipTokenizer, cleanClipText, CLIP_CONTEXT_LENGTH } = await import(pathToFileURL(path.join(root, 'apps/server/src/core/clip-tokenizer.ts')).href);

const vocab = { '<|startoftext|>': 0, '<|endoftext|>': 1, c: 2, a: 3, t: 4, 't</w>': 5, ca: 6, 'cat</w>': 7, 'a</w>': 8, '!</w>': 9, "'s</w>": 10, 's</w>': 11, "'": 12 };
const merges = ['c a', 'ca t</w>', "' s</w>"];

await check('BPE merges by rank and marks the end of a word', () => {
  const tokenizer = new ClipTokenizer(vocab, merges);
  assert.deepEqual(tokenizer.encode('Cat'), [0, 7, 1]);
  assert.deepEqual(tokenizer.encode('a  CAT!'), [0, 8, 7, 9, 1]);
});
await check('contractions split the way CLIP splits them', () => {
  const tokenizer = new ClipTokenizer(vocab, merges);
  assert.deepEqual(tokenizer.encode("cat's"), [0, 7, 10, 1]);
});
await check('tokenizer.json merges work as strings and as pairs', () => {
  const fromStrings = ClipTokenizer.fromTokenizerJson({ model: { vocab, merges } });
  const fromPairs = ClipTokenizer.fromTokenizerJson({ model: { vocab, merges: merges.map((merge) => merge.split(' ')) } });
  assert.deepEqual(fromStrings.encode('cat!'), fromPairs.encode('cat!'));
});
await check('long text is cut to the 77-token window and still ends with the end token', () => {
  const tokenizer = new ClipTokenizer(vocab, merges);
  const ids = tokenizer.encode(Array.from({ length: 200 }, () => 'cat').join(' '));
  assert.equal(ids.length, CLIP_CONTEXT_LENGTH);
  assert.equal(ids[0], 0);
  assert.equal(ids.at(-1), 1);
});
await check('text is cleaned: entities decoded, spaces collapsed, lower case', () => {
  assert.equal(cleanClipText('  Red &amp;  BLUE\n car '), 'red & blue car');
});
await check('a vocabulary without start or end tokens is refused', () => {
  assert.throws(() => new ClipTokenizer({ a: 1 }, []), /CLIP_TOKENIZER_INVALID/);
});

await check('the indexing job is registered, owned by Library and queued after thumbnails', () => {
  const search = read('apps/server/src/domains/library/library-picture-search.ts');
  assert.match(search, /register\("library\.picture\.index"/);
  assert.match(read('apps/server/src/domains/jobs/job-tool-ownership.ts'), /"library\.picture\.index"/);
  assert.match(read('apps/server/src/app/cluster-server.ts'), /registerLibraryPictureJobs\(\{ worker: jobWorker/);
  const derivative = read('apps/server/src/domains/library/library-9e2-jobs.ts');
  assert.match(derivative, /"storyboard" : [^\n]*"pdf-preview" : "thumbnail"\)[^\n]*queueLibraryPictureIndex\(enqueue/);
});
await check('search route reuses the workspace filters and checks access on every result', () => {
  const search = read('apps/server/src/domains/library/library-picture-search.ts');
  assert.match(search, /app\.get\("\/api\/library\/picture-search"/);
  assert.match(search, /input\.workspaceWhere\(\{ \.\.\.query, q: byWords \? "" : query\.q/);
  assert.match(search, /input\.visibleFor\(context, item\)/);
  assert.match(read('apps/server/src/domains/library/library-routes.ts'), /registerLibraryPictureSearchRoutes\(\{/);
});
await check('embedding table has a migration that matches the schema', () => {
  const schema = read('apps/server/prisma/schema.prisma');
  assert.match(schema, /model LibraryPictureEmbedding \{/);
  assert.match(schema, /pictureEmbedding LibraryPictureEmbedding\?/);
  const migrations = fs.readdirSync(path.join(root, 'apps/server/prisma/migrations')).filter((name) => name.endsWith('_library_picture_embeddings'));
  assert.equal(migrations.length, 1);
  const sql = read(`apps/server/prisma/migrations/${migrations[0]}/migration.sql`);
  for (const column of ['itemId', 'sourceChecksumSha256', 'sourceKind', 'model', 'dimensions', 'vector', 'device', 'createdAt', 'updatedAt']) assert.ok(sql.includes(`"${column}"`), column);
  assert.match(sql, /ON DELETE CASCADE/);
});
await check('media info table has a migration that matches the schema', () => {
  const schema = read('apps/server/prisma/schema.prisma');
  const model = schema.match(/model LibraryMediaInfo \{([\s\S]*?)\n\}/)[1];
  const columns = [...model.matchAll(/^\s+(\w+)\s+(?:String|Int|Float|DateTime)/gm)].map((match) => match[1]);
  const sql = fs.readdirSync(path.join(root, 'apps/server/prisma/migrations')).filter((name) => /_library_(?:media_info|picture_text_and_frames|picture_lines)$/.test(name))
    .map((name) => read(`apps/server/prisma/migrations/${name}/migration.sql`)).join('\n');
  assert.ok(columns.length > 15);
  for (const column of columns) assert.ok(sql.includes(`"${column}"`), column);
  assert.match(sql, /ON DELETE CASCADE/);
});
await check('older pictures are indexed on their own, and a picture sent to search with is a read', () => {
  assert.match(read('apps/server/src/app/server-job-runtime.ts'), /library-picture-sweep-enqueue/);
  assert.match(read('apps/server/src/domains/access/request-policy.ts'), /pathname === "\/api\/library\/picture-search"\) return \{ kind: "tool", tool, level: "view" \}/);
});

const query = await import(pathToFileURL(path.join(root, 'packages/shared/src/media-query.ts')).href);
const now = new Date(2026, 11, 26, 15, 0);
const days = (value) => { const window = query.parseTakenWindow(value, now); return window && [window.start, window.end].map((at) => new Date(at).toISOString().slice(0, 10)).join(' '); };
await check('filters are read out of a search and the rest stays text', () => {
  const parsed = query.parseMediaQuery('red car taken:2025 near:"new york" https://example.com "blue sky"');
  assert.deepEqual(parsed.filters, { taken: ['2025'], place: ['new york'] });
  assert.deepEqual(parsed.words, ['red', 'car', 'https://example.com', 'blue sky']);
  assert.equal(query.setMediaQueryFilter('red date:2025 car', 'taken', 'last month'), 'red car taken:"last month"');
  assert.equal(query.setMediaQueryFilter('red date:2025 car', 'taken', ''), 'red car');
});
await check('taken understands days, months, names and ranges', () => {
  assert.equal(days('2025'), '2025-01-01 2025-12-31');
  assert.equal(days('2025-02'), '2025-02-01 2025-02-28');
  assert.equal(days('june'), '2026-06-01 2026-06-30');
  assert.equal(days('dec 2024'), '2024-12-01 2024-12-31');
  assert.equal(days('lastweek'), '2026-12-14 2026-12-20');
  assert.equal(days('lastmonth'), '2026-11-01 2026-11-30');
  assert.equal(days('2025-01..2025-03'), '2025-01-01 2025-03-31');
  for (const wrong of ['soon', '2025-13', '2025-02-30', '2025-03..2025-01', '..']) assert.equal(days(wrong), null, wrong);
});
await check('text from pictures matches through misread letters and lost spaces', () => {
  assert.equal(query.foldPictureText('0xC0000005'), query.foldPictureText('OxcOoooo05'));
  assert.ok(query.foldPictureText('found atthetwoextremepartsof the').includes(query.foldPictureText('two extreme parts')));
  assert.deepEqual(query.parseMediaQuery('text:"out of memory" crash').filters, { text: ['out of memory'] });
});
await check('a video found by a scene has an address that opens it there', () => {
  const source = read('packages/renderer/src/features/library/open-item.ts');
  const [, body, flags] = source.match(/const ITEM_HASH = \/(.+)\/([a-z]*);/);
  const address = new RegExp(body, flags);
  assert.deepEqual(address.exec('#item/cmy5a3_-').slice(1), ['cmy5a3_-', undefined]);
  assert.deepEqual(address.exec('#item/cmy5a3/at/20.87').slice(1), ['cmy5a3', '20.87']);
  for (const bad of ['#item/a/at/', '#item/a/at/-4', '#item/a/at/1e9', '#item/a/b']) assert.equal(address.exec(bad), null);
  assert.match(source, /\/at\/\$\{Number\(item\.matchSeconds\.toFixed\(2\)\)\}/);
  assert.match(read('packages/renderer/src/features/library/OpenItemPage.tsx'), /startSeconds=\{moment\}/);
});
const imageText = await import(pathToFileURL(path.join(root, 'packages/renderer/src/features/viewer/image-text.ts')).href);
await check('text in a picture is selected by where it is', () => {
  const lines = [
    { text: 'Harbor Level', x: 0.1, y: 0.1, width: 0.4, height: 0.1, turn: 0, at: [0, 0.5, 1] },
    { text: 'Build 42', x: 0.6, y: 0.1, width: 0.2, height: 0.1, turn: 0, at: [0, 0.7, 1] },
    { text: 'Last saved', x: 0.1, y: 0.3, width: 0.4, height: 0.1, turn: 0, at: [0, 0.4, 1] },
    { text: 'up', x: 0.9, y: 0.5, width: 0.05, height: 0.4, turn: 90, at: [0, 1] },
    { text: 'down', x: 0.8, y: 0.5, width: 0.05, height: 0.4, turn: 270, at: [0, 1] },
  ];
  const spot = (x, y) => imageText.spotAt(lines, { width: 1000, height: 1000 }, { x, y }, (text) => text.length);
  assert.deepEqual(spot(101, 150), { line: 0, word: 0, offset: 0 });
  assert.deepEqual(spot(499, 150), { line: 0, word: 1, offset: 5 });
  assert.deepEqual(spot(-500, 350), { line: 2, word: 0, offset: 0 }, 'past the edge is still the nearest line');
  assert.deepEqual([spot(925, 899).offset, spot(925, 501).offset], [0, 2], 'text running up starts at the bottom');
  assert.deepEqual([spot(825, 501).offset, spot(825, 899).offset], [0, 4], 'text running down starts at the top');
  assert.equal(imageText.spotAt([], { width: 1, height: 1 }, { x: 0, y: 0 }, () => 1), null);
  const between = (from, to) => imageText.textBetween(lines, { line: from[0], word: from[1], offset: from[2] }, { line: to[0], word: to[1], offset: to[2] });
  assert.equal(between([0, 0, 3], [0, 1, 3]), 'bor Lev');
  assert.equal(between([0, 1, 0], [2, 0, 4]), 'Level  Build 42\nLast', 'side by side stays on one line');
});
await check('picture text is served by itself, under the file\'s own access rules', () => {
  const routes = read('apps/server/src/domains/library/library-picture-search.ts');
  assert.match(routes, /"\/api\/library\/:id\/picture-text"[\s\S]{0,420}findAccessibleItem\(request, reply, id\)[\s\S]{0,40}if \(!access\) return/);
  assert.match(read('apps/server/src/domains/library/library-routes.ts'), /mediaInfo: \{ omit: \{ pictureLines: true \} \}/);
});
await check('time of day runs past midnight', () => {
  const night = query.parseTimeOfDay('night');
  assert.ok(query.inTimeOfDay(23 * 60, night) && query.inTimeOfDay(60, night) && !query.inTimeOfDay(12 * 60, night) && !query.inTimeOfDay(null, night));
  assert.deepEqual(query.parseTimeOfDay('10pm-2am'), { start: 1320, end: 120 });
  assert.deepEqual(query.parseTimeOfDay('6pm'), { start: 1080, end: 1140 });
  assert.equal(query.parseTimeOfDay('25'), null);
});
await check('model downloads stay on https and allowed hosts, with checksums checked', () => {
  const runtime = read('apps/server/src/core/picture-embedding-runtime.ts');
  assert.match(runtime, /url\.protocol !== "https:" \|\| !hostAllowed\(url\.hostname\)/);
  assert.match(runtime, /PICTURE_SEARCH_MODEL_CHECKSUM/);
  assert.match(runtime, /verifyFiles\(\)/);
});
await check('installer ships only the Windows x64 ONNX Runtime and Linux CI skips CUDA downloads', () => {
  assert.match(read('tools/scripts/build-cluster-installer.mjs'), /node_modules\/onnxruntime-node\/bin\/napi-v6\/win32\/x64\//);
  assert.match(read('.npmrc'), /^onnxruntime-node-install=skip$/m);
});

console.log(`${passed}/${passed} Library picture search checks passed`);
