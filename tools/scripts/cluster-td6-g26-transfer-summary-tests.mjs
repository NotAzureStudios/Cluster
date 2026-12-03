#!/usr/bin/env node
// The Transfers view model: one row shape for every transport, honest
// percentages and time remaining, and queue sections like Steam's Downloads.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url), ts = require('typescript');
function load(path, modules = {}) {
  const js = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(js, { module: mod, exports: mod.exports, require: (name) => modules[name], Set, Number, Math, Date, Object, String, Boolean });
  return mod.exports;
}
const telemetry = load('packages/renderer/src/features/shell/transfer-telemetry.ts');
const { buildTransferView, transferByteSnapshots } = load('packages/renderer/src/features/transfers/transfer-rows.ts', { '../shell/transfer-telemetry': telemetry });
const empty = { live: [], finished: [], queued: [], downloads: [], native: [], serverHeld: false };
const view = (sources, t = telemetry.EMPTY_TRANSFER_TELEMETRY, now = 10_000) => JSON.parse(JSON.stringify(buildTransferView({ ...empty, ...sources }, t, now)));
let n = 0;
function check(name, fn) { fn(); n++; console.log('PASS G26 Transfer ' + name); }

check('failed and paused transfers are not active', () => {
  const v = view({ queued: [{ id: 'a', status: 'failed', fileName: 'a', sizeBytes: 1 }, { id: 'b', status: 'paused', pauseReason: 'manual', fileName: 'b', sizeBytes: 1 }],
    native: [{ id: 'c', state: 'failed', direction: 'download' }, { id: 'd', state: 'paused', direction: 'upload' }] });
  assert.equal(v.activeCount, 0); assert.equal(v.attention.length, 2); assert.equal(v.upNext.length, 2); assert.equal(v.percent, null);
});
check('sections follow the queue: moving, attention, up next, completed', () => {
  const v = view({ native: [{ id: 'q', state: 'queued', direction: 'download', totalBytes: 10 }, { id: 'r', state: 'running', direction: 'upload', totalBytes: 10, transferredBytes: 5 }, { id: 'c', state: 'complete', direction: 'download', totalBytes: 10, canOpen: true }] });
  assert.equal(v.current.key, 'desktop:r');
  assert.deepEqual(v.upNext.map((row) => row.key), ['desktop:q']);
  assert.deepEqual(v.done[0].commands, ['open', 'remove']);
  assert.equal(v.uploadingCount, 1); assert.equal(v.downloadingCount, 1);
});
check('known byte progress is size weighted, not arithmetic mean', () => {
  const v = view({ native: [{ id: 'a', state: 'running', direction: 'download', totalBytes: 900, transferredBytes: 450 }, { id: 'b', state: 'running', direction: 'download', totalBytes: 100, transferredBytes: 100 }] });
  assert.equal(v.percent, 55);
});
check('unknown sizes make the aggregate percentage unknown rather than misleading', () => {
  const v = view({ queued: [{ id: 'u', status: 'uploading', fileName: 'u', sizeBytes: 0 }], native: [{ id: 'a', state: 'running', direction: 'download', totalBytes: 100, transferredBytes: 100 }] });
  assert.equal(v.percent, null);
});
check('an upload sending from this window is listed once', () => {
  const v = view({ live: [{ id: 'l', fileName: 'x.mov', totalBytes: 100, receivedBytes: 40, phase: 'staging', startedAt: 0, queueId: 'q1', pausable: true }],
    queued: [{ id: 'q1', status: 'uploading', fileName: 'x.mov', sizeBytes: 100 }] });
  assert.equal(v.rows.length, 1);
  assert.deepEqual(v.rows[0].commands, ['pause']);
  assert.equal(v.rows[0].sourceId, 'q1');
});
check('only a pausable live upload offers Pause', () => {
  const v = view({ live: [{ id: 'l', fileName: 'x', totalBytes: 100, receivedBytes: 10, phase: 'staging', startedAt: 0 }] });
  assert.deepEqual(v.rows[0].commands, []);
});
check('speed and time left come from measured bytes', () => {
  let t = telemetry.appendTransferTelemetry(telemetry.EMPTY_TRANSFER_TELEMETRY, transferByteSnapshots({ live: [], downloads: [], native: [{ id: 'a', state: 'running', direction: 'download', totalBytes: 10_000, transferredBytes: 0 }] }), 1000);
  t = telemetry.appendTransferTelemetry(t, transferByteSnapshots({ live: [], downloads: [], native: [{ id: 'a', state: 'running', direction: 'download', totalBytes: 10_000, transferredBytes: 2000 }] }), 2000);
  const v = view({ native: [{ id: 'a', state: 'running', direction: 'download', totalBytes: 10_000, transferredBytes: 2000 }] }, t, 2500);
  assert.ok(v.current.bps > 0);
  assert.ok(v.current.eta > 0);
  assert.ok(v.downBps > 0 && v.upBps === 0);
  assert.equal(v.sessionDown, 2000);
});
check('stale samples show no speed', () => {
  let t = telemetry.appendTransferTelemetry(telemetry.EMPTY_TRANSFER_TELEMETRY, [{ id: 'desktop:a', direction: 'download', state: 'running', transferredBytes: 0, totalBytes: 100 }], 1000);
  t = telemetry.appendTransferTelemetry(t, [{ id: 'desktop:a', direction: 'download', state: 'running', transferredBytes: 50, totalBytes: 100 }], 2000);
  const v = view({ native: [{ id: 'a', state: 'running', direction: 'download', totalBytes: 100, transferredBytes: 50 }] }, t, 60_000);
  assert.equal(v.current.bps, null); assert.equal(v.downBps, 0); assert.equal(v.eta, null);
});
check('evidence linking keeps its own wording and never re-uploads', () => {
  const v = view({ native: [{ id: 'e', state: 'failed', stage: 'evidence-link-failed', direction: 'upload', fileSaved: true, evidenceStatus: 'failed', canRetry: true }] });
  assert.equal(v.rows[0].status, 'File saved · evidence link needs attention');
  assert.equal(v.rows[0].labels.retry, 'Retry link');
  assert.equal(v.rows[0].labels.cancel, 'Stop linking');
});
check('another window owns the queue: rows are read-only', () => {
  const v = view({ native: [{ id: 'o', state: 'running', direction: 'download', ownedByAnotherWindow: true, canPause: true }] });
  assert.deepEqual(v.rows[0].commands, []);
  assert.match(v.rows[0].note, /read-only/);
});
check('plain cancelled Desktop transfers disappear; cancelled linking stays until dismissed', () => {
  const v = view({ native: [{ id: 'x', state: 'cancelled', direction: 'download' }, { id: 'y', state: 'cancelled', direction: 'upload', fileSaved: true, evidenceStatus: 'cancelled' }] });
  assert.deepEqual(v.rows.map((row) => row.key), ['desktop:y']);
  assert.deepEqual(v.rows[0].commands, ['remove']);
});
check('held server disables Retry but keeps the file', () => {
  const v = view({ queued: [{ id: 'f', status: 'failed', fileName: 'f', sizeBytes: 1, lastError: 'boom' }], serverHeld: true });
  assert.deepEqual(v.rows[0].commands, ['remove']);
});
console.log(`${n}/${n} transfer view checks passed`);
