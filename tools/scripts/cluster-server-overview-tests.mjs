// The one status the Server Manager, web and iPhone app share: storage
// forecasts, backup freshness, outside access, release notes, and who an
// overnight restart would interrupt.
import assert from 'node:assert/strict';
import { buildSync } from 'esbuild';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = mkdtempSync(path.join(tmpdir(), 'cluster-overview-'));
async function load(file) {
  const built = buildSync({ entryPoints: [path.join(root, file)], bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent' });
  const target = path.join(out, `${path.basename(file, '.ts')}.mjs`);
  writeFileSync(target, built.outputFiles[0].text);
  return import(pathToFileURL(target).href);
}
const { backupOverview, checkOutsideAccess, daysUntilFull, serverInUse, storageOverview } = await load('apps/server/src/core/server-overview.ts');
const { notesBetween, releaseChanges } = await load('apps/server/src/core/server-release-notes.ts');
rmSync(out, { recursive: true, force: true });

let n = 0;
async function check(label, fn) { await fn(); n++; console.log('PASS', label); }
const DAY = 86_400_000, GB = 1024 ** 3, now = Date.parse('2026-12-25T12:00:00Z');
const filling = (perDay, days = 10) => Array.from({ length: days * 4 }, (_, i) => ({ at: now - days * DAY + i * DAY / 4, usedBytes: 80 * GB + perDay * i / 4 }));

await check('storage says when the drive will be full, and only when it is filling up', () => {
  assert.equal(daysUntilFull(filling(2 * GB), 40 * GB), 20);
  assert.equal(daysUntilFull(filling(0), 40 * GB), null);
  assert.equal(daysUntilFull(filling(-GB), 40 * GB), null);
  assert.equal(daysUntilFull(filling(2 * GB, 2), 40 * GB), null, 'two days is not a trend');
  assert.equal(storageOverview({ freeBytes: 40 * GB, totalBytes: 120 * GB }, filling(2 * GB)).state, 'warn');
  assert.equal(storageOverview({ freeBytes: 40 * GB, totalBytes: 120 * GB }, []).state, 'ok');
  assert.equal(storageOverview({ freeBytes: 3 * GB, totalBytes: 120 * GB }, []).state, 'warn');
  assert.equal(storageOverview({ freeBytes: 200 * GB, totalBytes: 4000 * GB }, []).state, 'ok', '200 GB is plenty, whatever the share');
});
await check('backups warn when off, missing, old or damaged', () => {
  const latest = (age, extra = {}) => ({ latest: { createdAt: new Date(now - age * DAY).toISOString(), ...extra } });
  assert.equal(backupOverview(latest(1, { evidence: { verification: { ok: true }, restoreDrill: { ok: true } } }), true, now).state, 'ok');
  assert.equal(backupOverview(latest(1, { evidence: { restoreDrill: { ok: true } } }), true, now).tested, true);
  assert.match(backupOverview(latest(1), false, now).problem, /off/);
  assert.match(backupOverview({ latest: null }, true, now).problem, /No backup/);
  assert.match(backupOverview(latest(9), true, now).problem, /week/);
  assert.match(backupOverview(latest(1, { evidence: { verification: { ok: false } } }), true, now).problem, /check/);
  // Then whether losing this PC would lose the backups too.
  const good = latest(1, { files: { library: { skippedFiles: 0 }, config: null } });
  const safe = { onlyOnThisDrive: false, copyError: null, recoveryKeySaved: true };
  assert.equal(backupOverview(good, true, now, safe).problem, null);
  assert.match(backupOverview(good, true, now, { ...safe, onlyOnThisDrive: true }).problem, /second copy/);
  assert.match(backupOverview(good, true, now, { ...safe, copyError: 'E:\\ is full.' }).problem, /failed: E:/);
  assert.match(backupOverview(good, true, now, { ...safe, recoveryKeySaved: false }).problem, /recovery key/);
  assert.match(backupOverview(latest(1, { files: { library: { skippedFiles: 2 } } }), true, now, safe).problem, /2 files/);
});
await check('outside access tells a wrong server, a bad certificate and no answer apart', async () => {
  const answer = (body, ok = true) => async () => ({ ok, json: async () => body });
  const fail = (code) => async () => { throw Object.assign(new Error('fetch failed'), { cause: { code } }); };
  const in60 = async () => new Date(now + 60 * DAY).toISOString();
  const at = (request, expiry = in60, address = 'https://cluster.example.com') => checkOutsideAccess(address, now, request, expiry);
  assert.equal((await at(answer({ ok: true }))).state, 'ok');
  assert.equal((await checkOutsideAccess('', now)).state, 'off');
  assert.match((await at(answer(null))).problem, /not from this server/);
  assert.match((await at(fail('CERT_HAS_EXPIRED'))).problem, /certificate isn't valid/);
  assert.match((await at(fail('ENOTFOUND'))).problem, /doesn't point anywhere/);
  assert.match((await at(fail('ETIMEDOUT'))).problem, /may still work from outside/);
  assert.match((await at(answer({ ok: true }), async () => new Date(now + 3.5 * DAY).toISOString())).problem, /expires in 3 days/);
});
await check('an overnight restart waits for people and uploads', async () => {
  const prisma = (people, uploads) => ({ uploadSession: { count: async () => uploads }, user: { findMany: async () => people.map((lastSeenAt) => ({ lastSeenAt })) } });
  assert.equal(await serverInUse(prisma([], 0), now), null);
  assert.equal(await serverInUse(prisma([new Date(now - 9 * 60_000)], 0), now), null, 'someone who left is not working');
  assert.equal(await serverInUse(prisma([new Date(now)], 0), now), 'Someone is working.');
  assert.match(await serverInUse(prisma([], 2), now), /2 files are uploading/);
});
await check('release notes cover every version in between, without bookkeeping', () => {
  const release = (tag_name, body, extra = {}) => ({ tag_name, body, published_at: '2026-12-25T00:00:00Z', ...extra });
  const releases = [release('v2.8.1', '- Fix A'), release('v2.8.0', '**Changes**\n\n- release: Cluster 2.8\n- New B'), release('v2.7.0', '- New C'), release('v2.6.0', '- Old'),
    release('server-v2.8.0', '- not a version'), release('v2.9.0', '- Later'), release('v2.7.5', '- Draft', { draft: true })];
  assert.deepEqual(notesBetween(releases, '2.6.0', '2.8.1').map((row) => [row.version, row.changes]), [['2.8.1', ['Fix A']], ['2.8.0', ['New B']], ['2.7.0', ['New C']]]);
  assert.deepEqual(notesBetween(releases, '2.8.1', '2.8.1').map((row) => row.version), ['2.8.1'], 'what changed in the version that is running');
  assert.deepEqual(notesBetween(releases, '2.6.0', 'latest'), []);
  assert.deepEqual(releaseChanges('text\n* One\n- ci: tidy\n- Two'), ['One', 'Two']);
});
console.log(`${n} server overview checks passed`);
