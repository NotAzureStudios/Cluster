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
  assert.match(read('apps/server/src/app/cluster-server.ts'), /registerLibraryPictureIndexJob\(\{ worker: jobWorker/);
  const derivative = read('apps/server/src/domains/library/library-9e2-jobs.ts');
  assert.match(derivative, /kind === "thumbnail"[^\n]*queueLibraryPictureIndex\(enqueue/);
});
await check('search route reuses the workspace filters and checks access on every result', () => {
  const search = read('apps/server/src/domains/library/library-picture-search.ts');
  assert.match(search, /app\.get\("\/api\/library\/picture-search"/);
  assert.match(search, /input\.workspaceWhere\(\{ \.\.\.query, q: ""/);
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
