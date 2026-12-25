// Recovery refuses to run while a server is up. A marker left by a crash must
// not count, even when its process number now belongs to something else.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = mkdtempSync(path.join(os.tmpdir(), 'cluster-marker-'));
const built = buildSync({ entryPoints: [path.join(root, 'apps/server/src/core/server-runtime-marker.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
writeFileSync(path.join(out, 'marker.mjs'), built.outputFiles[0].text);
const { assertServerOffline, serverRuntimeMarkerPath, writeServerRuntimeMarker } = await import(pathToFileURL(path.join(out, 'marker.mjs')).href);
const age = (file, minutes) => { const at = new Date(Date.now() - minutes * 60_000); utimesSync(file, at, at); };

await writeServerRuntimeMarker(out, '2.8.1');
await assert.rejects(assertServerOffline(out, { clearStaleMarker: true }), /1 active node/, 'this process is running');
const file = serverRuntimeMarkerPath(out);
age(file, 9);
await assert.rejects(assertServerOffline(out, { clearStaleMarker: true }), /active node/, 'a busy server gets ten minutes');
age(file, 11);
assert.equal((await assertServerOffline(out, { clearStaleMarker: true })).clearedMarkers, 1, 'the number is in use, but not by a server');

const foreign = path.join(out, 'server-nodes', 'old-name-1.json');
writeFileSync(foreign, JSON.stringify({ schemaVersion: 2, nodeId: 'old-name-1', pid: 1, hostname: 'old-name', startedAt: new Date().toISOString() }));
await assert.rejects(assertServerOffline(out, { clearStaleMarker: true }), /active node/, 'another computer on the same data');
age(foreign, 11);
await assert.rejects(assertServerOffline(out), /stale/, 'never cleared without being told to');
await assertServerOffline(out, { clearStaleMarker: true });
assert.deepEqual(readdirSync(path.join(out, 'server-nodes')), []);
rmSync(out, { recursive: true, force: true });
console.log('Runtime marker: 7 checks passed');
