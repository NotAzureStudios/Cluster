// Automatic signed Server updates: download when published, install only in
// the maintenance window (nightly 03:00 studio time without one), and leave
// failed or rolled-back installs for an owner.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = mkdtempSync(path.join(tmpdir(), 'cluster-auto-update-'));
const built = buildSync({ entryPoints: [path.join(root, 'apps/server/src/core/server-auto-update.ts')], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
writeFileSync(path.join(out, 'auto-update.mjs'), built.outputFiles[0].text);
const { inServerUpdateWindow, serverAutoUpdateTick, serverUpdateNotice } = await import(pathToFileURL(path.join(out, 'auto-update.mjs')).href);
rmSync(out, { recursive: true, force: true });

let n = 0;
async function check(label, fn) { await fn(); n++; console.log('PASS', label); }
const MIN = 60_000, HOUR = 60 * MIN;
// 2026-11-22 is a Sunday. 08:30Z = 03:30 New York; 17:00Z = 12:00.
const night = Date.parse('2026-11-22T08:30:00Z');
const noon = Date.parse('2026-11-22T17:00:00Z');
const studio = { studioTimezone: 'America/New_York' };

function harness(status, { settings = studio, now = night, available = true, latest = {}, feedDown = false } = {}) {
  const calls = [];
  const deps = {
    dataRoot: '/nowhere', readSettings: async () => settings, log: { info() {} }, now: () => now,
    feed: { checkedAt: 0 },
    native: async (action) => { calls.push(action); if (action === 'check' && feedDown) throw new Error('feed down'); return action === 'status' ? { ok: true, installSupported: true, ...status } : action === 'check' ? { ok: true, state: 'checked', available, installSupported: false, ...latest } : { ok: true, state: 'queued', release: '2.0.800', installSupported: true }; },
    stage: async () => { calls.push('stage'); return true; },
  };
  return { deps, calls };
}

await check('default window is nightly 03:00-04:00 studio time', () => {
  assert.equal(inServerUpdateWindow(studio, night), true);
  assert.equal(inServerUpdateWindow(studio, noon), false);
});
await check('an enabled maintenance window replaces the default', () => {
  const settings = { ...studio, maintenanceWindowEnabled: true, maintenanceWindowTimezone: 'America/New_York', maintenanceWindowDaysCsv: 'Sun', maintenanceWindowStart: '12:00', maintenanceWindowDurationMinutes: 60 };
  assert.equal(inServerUpdateWindow(settings, noon), true);
  assert.equal(inServerUpdateWindow(settings, night), false);
});
await check('turned off: never touches the native updater', async () => {
  const { deps, calls } = harness({ state: 'installed' }, { settings: { ...studio, serverAutoUpdate: false } });
  assert.deepEqual(await serverAutoUpdateTick(deps), { nextDelayMs: HOUR });
  assert.deepEqual(calls, []);
});
await check('a newer release is downloaded right away, any time of day', async () => {
  const { deps, calls } = harness({ state: 'installed' }, { now: noon });
  await serverAutoUpdateTick(deps);
  assert.deepEqual(calls, ['status', 'check', 'stage']);
});
await check('nothing newer: check again in 30 minutes', async () => {
  const { deps, calls } = harness({ state: 'installed' }, { available: false });
  assert.deepEqual(await serverAutoUpdateTick(deps), { nextDelayMs: 30 * MIN });
  assert.deepEqual(calls, ['status', 'check']);
});
await check('a verified download waits for the window', async () => {
  const { deps, calls } = harness({ state: 'verified', sequence: 10 }, { now: noon });
  await serverAutoUpdateTick(deps);
  assert.deepEqual(calls, ['status', 'check']);
});
await check('a verified download installs inside the window', async () => {
  const { deps, calls } = harness({ state: 'verified', sequence: 10 }, { latest: { sequence: 10 } });
  await serverAutoUpdateTick(deps);
  assert.deepEqual(calls, ['status', 'check', 'install']);
});
await check('a newer release replaces the staged one instead of installing it', async () => {
  const { deps, calls } = harness({ state: 'verified', release: '2.5.13', sequence: 10 }, { latest: { release: '2.6.0', sequence: 12 } });
  assert.deepEqual(await serverAutoUpdateTick(deps), { nextDelayMs: 5 * MIN });
  assert.deepEqual(calls, ['status', 'check', 'stage']);
});
await check('the feed is asked at most hourly, and an unreachable one never blocks the install', async () => {
  const recent = harness({ state: 'verified', sequence: 10 });
  recent.deps.feed.checkedAt = night - 10 * MIN;
  await serverAutoUpdateTick(recent.deps);
  assert.deepEqual(recent.calls, ['status', 'install']);
  const down = harness({ state: 'verified', sequence: 10 }, { feedDown: true });
  await serverAutoUpdateTick(down.deps);
  assert.deepEqual(down.calls, ['status', 'check', 'install']);
});
await check('no protected broker: never installs', async () => {
  const { deps, calls } = harness({ state: 'verified', installSupported: false });
  await serverAutoUpdateTick(deps);
  assert.deepEqual(calls, ['status', 'check']);
});
await check('the notice names each state', () => {
  const at = (status, settings = studio, now = noon) => serverUpdateNotice(status && { ok: true, message: '', installSupported: true, release: '2.6.0', ...status }, settings, now);
  assert.equal(at(null).state, 'none');
  assert.equal(at({ state: 'installed' }).state, 'none');
  assert.equal(at({ state: 'staging', progress: 40 }).state, 'downloading');
  assert.equal(at({ state: 'staging', progress: 40 }).progress, 40);
  for (const state of ['queued', 'installing']) assert.equal(at({ state }).state, 'installing');
  const scheduled = at({ state: 'verified' });
  assert.equal(scheduled.state, 'scheduled');
  assert.equal(scheduled.installAt, '2026-11-23T08:00:00.000Z');
  assert.equal(at({ state: 'verified' }, studio, night).installAt, new Date(night).toISOString());
  assert.equal(at({ state: 'verified' }, { ...studio, serverAutoUpdate: false }).state, 'ready');
  assert.equal(at({ state: 'verified', installSupported: false }).state, 'ready');
  for (const state of ['blocked', 'failed', 'recovered']) assert.equal(at({ state }).state, 'attention');
});
await check('the launcher, route and app shell carry the notice', () => {
  const read = (file) => readFileSync(path.join(root, file), 'utf8');
  assert.match(read('apps/server-launcher-go/server_update_web_actions_windows.go'), /!result\.Available \|\| candidate\.Sequence>=result\.Sequence/);
  assert.match(read('apps/server/src/app/server-routes-configuration-integrations.ts'), /\/api\/server\/update-notice/);
  const shell = read('packages/renderer/src/features/application/ClusterApplication.tsx');
  assert.match(shell, /<ServerUpdateStrip /);
  assert.match(shell, /<ServerUpdatingScreen \/>/);
  assert.match(read('packages/renderer/src/components/AppVersionFooter.tsx'), /<ServerUpdateLine /);
});
await check('a blocked install waits for a person', async () => {
  const { deps, calls } = harness({ state: 'blocked' });
  assert.deepEqual(await serverAutoUpdateTick(deps), { nextDelayMs: HOUR });
  assert.deepEqual(calls, ['status']);
});
await check('a rolled-back release is never retried, but a newer one still downloads', async () => {
  const { deps, calls } = harness({ state: 'recovered' });
  assert.deepEqual(await serverAutoUpdateTick(deps), { nextDelayMs: 6 * HOUR });
  assert.ok(!calls.includes('install'));
  assert.deepEqual(calls.slice(0, 2), ['status', 'check']);
});
await check('a failed download retries after an hour, not sooner', async () => {
  const recent = harness({ state: 'failed', updatedAt: new Date(night - 10 * MIN).toISOString() });
  await serverAutoUpdateTick(recent.deps);
  assert.deepEqual(recent.calls, ['status']);
  const old = harness({ state: 'failed', updatedAt: new Date(night - 2 * HOUR).toISOString() });
  await serverAutoUpdateTick(old.deps);
  assert.deepEqual(old.calls, ['status', 'check', 'stage']);
});
await check('in-flight work is only polled', async () => {
  for (const state of ['staging', 'queued', 'installing']) {
    const { deps, calls } = harness({ state });
    assert.deepEqual(await serverAutoUpdateTick(deps), { nextDelayMs: 5 * MIN });
    assert.deepEqual(calls, ['status']);
  }
});
console.log(`Server auto-update: ${n}/${n} passed`);
