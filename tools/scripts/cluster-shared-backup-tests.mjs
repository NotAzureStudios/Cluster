// Backups share their contents: a backup costs what changed, stays restorable
// on its own, and a second copy never loses a good backup.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWriteStream } from "node:fs";

process.env.CLUSTER_SECRET_KEY = "first-secret-key-for-backup-tests-0000001";
const dist = "../../apps/server/dist/core/";
const { indexFolder, readContent, restoreIndex, sweepContents, verifyIndex, contentPath, contentRoot } = await import(`${dist}backup-store.js`);
const { copyGenerations, manifestNames, pruneGenerations, readManifest, readManifestIndexes } = await import(`${dist}backup-generations.js`);
const { signBackupManifest } = await import(`${dist}backup-manifest.js`);
const { encryptClusterFile } = await import(`${dist}crypto-service.js`);
const { loadRecoveryGeneration } = await import(`${dist}recovery-generation.js`);
const { drillFilesystemRestore, verifyFilesystemBackup } = await import(`${dist}filesystem-backup.js`);
const { networkShare } = await import(`${dist}backup-share.js`);

const base = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-shared-backup-"));
const DAY = 86_400_000;
const files = async (folder) => (await fs.readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])).filter((row) => row.isFile()).map((row) => path.relative(folder, path.join(row.parentPath, row.name)).replaceAll("\\", "/")).sort();
const put = async (file, text) => { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, text); };
const age = async (folder, days) => { for (const file of await files(folder)) { const at = new Date(Date.now() - days * DAY); await fs.utimes(path.join(folder, file), at, at); } };

/** One committed backup of a library folder, as the server writes it. */
async function backUp(backups, library, name, daysAgo, previous) {
  const { index, summary } = await indexFolder({ root: library, backupsRoot: backups, previous });
  const file = `${name}.library.index`;
  const plain = path.join(base, `${name}.plain`);
  await fs.writeFile(plain, JSON.stringify(index));
  const purpose = `backup-artifact:v1:${name}:library`;
  await encryptClusterFile(purpose, plain, path.join(backups, file));
  const manifest = signBackupManifest({ schemaVersion: 4, generationId: name, createdAt: new Date(Date.now() - daysAgo * DAY).toISOString(), artifactEncryption: { [file]: { purpose, plaintextFileName: file } },
    files: { library: { format: index.format, fileName: file, contentFiles: summary.files, contentBytes: summary.bytes } } });
  await fs.writeFile(path.join(backups, `${name}.json`), JSON.stringify(manifest));
  return { index, summary };
}

try {
  const library = path.join(base, "Library");
  const backups = path.join(base, "Backups");
  await fs.mkdir(backups);
  await put(path.join(library, "Clips/one.mp4"), "one".repeat(1000));
  await put(path.join(library, "Clips/same.mp4"), "one".repeat(1000));
  await put(path.join(library, `Deep/${"long folder name ".repeat(12).trim()}/${"x".repeat(120)}.txt`), "a path the old archives couldn't hold");
  await put(path.join(library, "empty.txt"), "");

  // The first backup stores everything once, the next only what changed.
  const first = await backUp(backups, library, "cluster-backup-2026-01-01-a", 40);
  assert.equal(first.summary.files, 4);
  assert.equal((await files(contentRoot(backups))).length, 2, "the same content is stored once");
  const again = await indexFolder({ root: library, backupsRoot: backups, previous: first.index });
  assert.equal(again.summary.addedBytes, 0);
  await put(path.join(library, "Clips/one.mp4"), "two".repeat(1000));
  await fs.rm(path.join(library, "Clips/same.mp4"));
  const second = await backUp(backups, library, "cluster-backup-2026-01-02-b", 30, first.index);
  assert.deepEqual([second.summary.files, second.summary.addedFiles, second.summary.addedBytes], [3, 1, 3000]);
  assert.ok(!(await files(contentRoot(backups))).some((file) => file.startsWith(".partial")));
  const readable = await fs.readFile(contentPath(backups, second.index.keyId, second.index.entries[0].pieces[0]), "utf8");
  assert.ok(!readable.includes("twotwo"), "contents are encrypted");

  // Each backup comes back exactly as it was, whatever happened since.
  const out = path.join(base, "out-first");
  assert.equal((await restoreIndex(first.index, backups, out, { files: 4 })).ok, true);
  assert.equal(await fs.readFile(path.join(out, "Clips/one.mp4"), "utf8"), "one".repeat(1000));
  assert.deepEqual(await files(out), first.index.entries.map((entry) => entry.path).sort());
  assert.ok(Math.abs((await fs.stat(path.join(out, "Clips/one.mp4"))).mtimeMs - first.index.entries.find((entry) => entry.path === "Clips/one.mp4").mtimeMs) < 2, "dates come back too");
  await assert.rejects(restoreIndex({ ...first.index, entries: [{ path: "../escape", size: 0, mtimeMs: 0, ctimeMs: 0, pieces: [] }] }, backups, path.join(base, "out-bad")), /outside/);

  // The restore tool reads the same thing from the manifest.
  const generation = await loadRecoveryGeneration(path.join(backups, "cluster-backup-2026-01-02-b.json"));
  assert.equal(generation.schemaVersion, 4);

  // Damage and loss are both found.
  const target = contentPath(backups, second.index.keyId, second.index.entries.find((entry) => entry.path === "Clips/one.mp4").pieces[0]);
  const good = await fs.readFile(target);
  await fs.writeFile(target, Buffer.concat([good.subarray(0, good.length - 40), Buffer.alloc(40)]));
  assert.equal((await verifyIndex(second.index, backups)).ok, true, "a quick look only checks it's there");
  assert.equal((await verifyIndex(second.index, backups, {}, { deep: true })).ok, false);
  await assert.rejects(restoreIndex(second.index, backups, path.join(base, "out-damaged")));
  await fs.rm(target);
  assert.equal((await verifyIndex(second.index, backups)).ok, false);
  // A lost piece is stored again even though the file itself hasn't changed.
  assert.equal((await indexFolder({ root: library, backupsRoot: backups, previous: second.index })).summary.addedBytes, 3000);
  assert.equal((await verifyIndex(second.index, backups, {}, { deep: true })).ok, true);

  // A second copy gets both, then only what's new, and keeps what the server lost.
  const copy = path.join(base, "Second");
  const made = await copyGenerations(backups, copy, { retentionDays: 60 });
  assert.deepEqual([made.copied, made.backups], [2, 2]);
  assert.deepEqual([(await copyGenerations(backups, copy, { retentionDays: 60 })).copiedBytes], [0]);
  assert.deepEqual(await files(contentRoot(copy)), await files(contentRoot(backups)));
  const copied = await readManifest(copy, "cluster-backup-2026-01-01-a.json");
  assert.equal((await restoreIndex((await readManifestIndexes(copy, copied.manifest)).library, copy, path.join(base, "out-copy"))).ok, true);
  const empty = path.join(base, "Empty");
  await fs.mkdir(empty);
  assert.equal((await copyGenerations(empty, copy, { retentionDays: 60 })).backups, 2, "an emptied server never empties the copy");

  // Old backups go, never the newest three, and only what nothing else uses.
  for (const [name, days] of [["cluster-backup-2026-01-03-c", 3], ["cluster-backup-2026-01-04-d", 2], ["cluster-backup-2026-01-05-e", 1]]) await backUp(backups, library, name, days, second.index);
  await age(contentRoot(backups), 10);
  const pruned = await pruneGenerations(backups, { retentionDays: 14, now: Date.now() });
  assert.deepEqual(pruned.generations, ["cluster-backup-2026-01-02-b.json", "cluster-backup-2026-01-01-a.json"]);
  const after = await manifestNames(backups);
  assert.equal(after.length, 3);
  for (const name of after) assert.equal((await verifyIndex((await readManifestIndexes(backups, (await readManifest(backups, name)).manifest)).library, backups, {}, { deep: true })).ok, true);
  assert.equal((await sweepContents(backups, [], Date.now())).removed, 0, "anything from the last day stays");
  assert.ok((await sweepContents(backups, [], Date.now() + 2 * DAY)).removed > 0);

  // One backup that can't be read stops the sweep: its files may be needed.
  const fragile = path.join(base, "Fragile");
  await fs.mkdir(fragile);
  await backUp(fragile, library, "cluster-backup-2026-01-01-a", 2);
  await fs.writeFile(path.join(fragile, "cluster-backup-2026-01-02-b.json"), "{broken");
  await put(contentPath(fragile, "0123456789abcdef", "a".repeat(64)), "nobody's");
  await pruneGenerations(fragile, { retentionDays: 14, now: Date.now() + 5 * DAY });
  assert.ok(await fs.stat(contentPath(fragile, "0123456789abcdef", "a".repeat(64))));

  // After a new secret key, new backups need only the new key.
  const oldKey = process.env.CLUSTER_SECRET_KEY;
  process.env.CLUSTER_SECRET_KEY = "second-secret-key-for-backup-tests-000002";
  process.env.CLUSTER_SECRET_KEY_PREVIOUS = oldKey;
  const rekeyed = await indexFolder({ root: library, backupsRoot: backups, previous: second.index });
  assert.notEqual(rekeyed.index.keyId, second.index.keyId);
  delete process.env.CLUSTER_SECRET_KEY_PREVIOUS;
  assert.equal((await verifyIndex(rekeyed.index, backups, {}, { deep: true })).ok, true);
  await assert.rejects(readContent(backups, second.index.keyId, second.index.entries[0].pieces[0]));
  await assert.rejects(readManifest(copy, "cluster-backup-2026-01-01-a.json"), /signature/);

  // Backups from before this still open.
  const tarFile = path.join(base, "old.tar");
  execFileSync("tar", ["--format=ustar", "-cf", tarFile, "-C", library, "Clips/one.mp4", "empty.txt"]);
  assert.equal((await verifyFilesystemBackup(tarFile, { files: 2, bytes: 3000 })).ok, true);
  assert.equal((await drillFilesystemRestore(tarFile, path.join(base, "out-old"))).ok, true);
  assert.equal(await fs.readFile(path.join(base, "out-old/Clips/one.mp4"), "utf8"), "two".repeat(1000));

  assert.equal(networkShare("\\\\nas\\backups\\cluster"), "\\\\nas\\backups");
  assert.equal(networkShare("E:\\Backups"), null);

  // A big file is stored in pieces and comes back whole.
  const big = path.join(base, "Big");
  await fs.mkdir(big);
  const handle = createWriteStream(path.join(big, "take.mov"));
  handle.write("start"); await new Promise((done) => handle.end(done));
  await fs.truncate(path.join(big, "take.mov"), 1024 ** 3 + 5);
  const pieces = await indexFolder({ root: big, backupsRoot: path.join(base, "BigBackups") });
  assert.equal(pieces.index.entries[0].pieces.length, 2);
  await restoreIndex(pieces.index, path.join(base, "BigBackups"), path.join(base, "BigOut"));
  assert.equal((await fs.stat(path.join(base, "BigOut/take.mov"))).size, 1024 ** 3 + 5);
  // Setting one up says what's wrong before anything is saved.
  const { createBackupCopyRuntime } = await import(`${dist}backup-copy.js`);
  const data = path.join(base, "data");
  const server = path.join(data, "Backups");
  await fs.mkdir(server, { recursive: true });
  await backUp(server, library, "cluster-backup-2026-02-01-a", 1);
  let clock = Date.now();
  let same = true;
  const drive = path.join(base, "Drive");
  const runtime = createBackupCopyRuntime({ dataRoot: data, backupsRoot: server, serverInstanceId: async () => "37d5746c-f0a1", retentionDays: async () => 14, secretKeyId: () => "key-1", backupRunning: () => false, onSameDrive: async () => same, now: () => clock });
  await assert.rejects(runtime.configure({ path: drive }), /same drive/);
  same = false;
  await assert.rejects(runtime.configure({ path: "Backups" }), /full path/);
  await assert.rejects(runtime.configure({ path: path.join(base, "gone", "Backups") }), /Is the drive connected/);
  assert.equal((await runtime.status()).path, null);
  await runtime.configure({ path: drive });
  await runtime.run();
  assert.deepEqual([(await runtime.status()).backups, (await runtime.status()).error], [1, null]);
  assert.deepEqual(await manifestNames(path.join(drive, "Cluster backups 37d5746c")), ["cluster-backup-2026-02-01-a.json"]);
  // A drive that's unplugged is reported, and tried again an hour later.
  await fs.rename(drive, `${drive}-away`);
  await fs.writeFile(drive, "not a folder");
  await backUp(server, library, "cluster-backup-2026-02-02-b", 0);
  await runtime.tick();
  assert.ok((await runtime.status()).error);
  await fs.rm(drive);
  await fs.rename(`${drive}-away`, drive);
  await runtime.tick();
  assert.ok((await runtime.status()).error, "not again within the hour");
  clock += 61 * 60_000;
  await runtime.tick();
  assert.deepEqual([(await runtime.status()).backups, (await runtime.status()).error], [2, null]);
  assert.equal((await runtime.status()).recoveryKeySaved, false);
  await runtime.recoveryKeySaved();
  assert.equal((await runtime.status()).recoveryKeySaved, true);

  // Alerts go to Discord and nowhere else.
  const { alertWebhookFile, saveAlertWebhook, sendTestAlert } = await import(`${dist}server-alerts.js`);
  for (const bad of ["http://discord.com/api/webhooks/123456/abcdefghijkl", "https://discord.com.evil.test/api/webhooks/123456/abcdefghijkl", "https://example.com/hook"]) await assert.rejects(saveAlertWebhook(data, bad), /isn't a Discord webhook/);
  await assert.rejects(sendTestAlert(data, "Cluster"), /Add a Discord webhook/);
  assert.deepEqual(await saveAlertWebhook(data, " https://discordapp.com/api/webhooks/123456/abcdefghijkl "), { configured: true });
  assert.equal(await fs.readFile(alertWebhookFile(data), "utf8"), "https://discord.com/api/webhooks/123456/abcdefghijkl");
  let asked;
  await sendTestAlert(data, "Studio", async (url, options) => { asked = [url, JSON.parse(options.body)]; return { ok: true }; });
  assert.ok(asked[0].startsWith("https://discord.com/") && asked[1].content.includes("Studio"));
  await assert.rejects(sendTestAlert(data, "Studio", async () => ({ ok: false, status: 404 })), /deleted/);
  assert.deepEqual(await saveAlertWebhook(data, ""), { configured: false });

  console.log("PASS: shared backup contents, second copies, pruning and old backups");
} finally {
  await fs.rm(base, { recursive: true, force: true });
}
