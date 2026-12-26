import { Writable } from "node:stream";
import fs from "node:fs/promises";
import path from "node:path";

import { verifyBackupManifestSignature } from "./backup-manifest.js";
import { BACKUP_INDEX_FORMAT, contentPath, sweepContents, type BackupIndex } from "./backup-store.js";
import { decryptClusterFileTo } from "./crypto-service.js";
import { throwIfAborted } from "./operation-cancellation.js";

/** One folder of backups, wherever it is: the server's own, or a second copy. */
export const FILE_DOMAINS = ["uploads", "branding", "projects", "library", "archive", "users"] as const;
export type FileDomain = (typeof FILE_DOMAINS)[number];

/** Backups before version 4 never held the Library's archive. */
export function backupFileDomains(manifest: Record<string, any>) {
  return FILE_DOMAINS.filter((key) => key !== "archive" || Number(manifest.schemaVersion) >= 4);
}
const ARTIFACTS = ["database", "config", ...FILE_DOMAINS] as const;
const DAY = 24 * 60 * 60_000;
// 3 is what Cluster made before backups shared their contents. Those stay
// restorable until they age out.
const READABLE_SCHEMAS = [3, 4];

export function isManifestName(name: string) {
  return name.startsWith("cluster-backup-") && name.endsWith(".json") && !name.endsWith(".config.json");
}

/** Newest first: the time is the first thing in the name. */
export async function manifestNames(folder: string) {
  return (await fs.readdir(folder)).filter(isManifestName).sort().reverse();
}

export async function readManifest(folder: string, fileName: string, env: NodeJS.ProcessEnv = process.env) {
  const safeName = path.basename(fileName);
  if (!isManifestName(safeName)) throw new Error("Invalid backup manifest name.");
  const manifestPath = path.join(folder, safeName);
  const parsed = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Backup manifest must contain a JSON object.");
  const manifest = parsed as Record<string, any>;
  const schemaVersion = Number(manifest.schemaVersion);
  if (!READABLE_SCHEMAS.includes(schemaVersion)) throw new Error(`This backup was made by a different Cluster version (schema ${manifest.schemaVersion}).`);
  if (!verifyBackupManifestSignature(manifest, env)) throw new Error("Backup manifest signature is invalid or requires an unavailable Cluster secret key.");
  return { manifestPath, manifest, schemaVersion };
}

export function manifestArtifacts(manifest: Record<string, any>) {
  return ARTIFACTS.map((key) => manifest.files?.[key]?.fileName).filter(Boolean).map((name) => {
    const plain = String(name);
    if (path.basename(plain) !== plain) throw new Error("Backup artifact points outside the backup directory.");
    return plain;
  });
}

/** The file lists of one backup, straight from its encrypted artifacts. */
export async function readManifestIndexes(folder: string, manifest: Record<string, any>, env: NodeJS.ProcessEnv = process.env): Promise<Partial<Record<FileDomain, BackupIndex>>> {
  const indexes: Partial<Record<FileDomain, BackupIndex>> = {};
  for (const key of FILE_DOMAINS) {
    const file = manifest.files?.[key];
    if (file?.format !== BACKUP_INDEX_FORMAT) continue;
    const name = path.basename(String(file.fileName));
    const chunks: Buffer[] = [];
    const memory = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
    await decryptClusterFileTo(String(manifest.artifactEncryption?.[name]?.purpose), path.join(folder, name), memory, env);
    const index = JSON.parse(Buffer.concat(chunks).toString("utf8")) as BackupIndex;
    if (index?.format !== BACKUP_INDEX_FORMAT || !Array.isArray(index.entries)) throw new Error("The backup's file list is damaged.");
    indexes[key] = index;
  }
  return indexes;
}

const madeAt = (manifest: Record<string, any>) => Date.parse(String(manifest.createdAt || "")) || 0;

/** Drops backups past their age, never the newest three, then the contents
 *  nothing lists any more. If any backup can't be read, contents stay. */
export async function pruneGenerations(folder: string, options: {
  retentionDays: number;
  now?: number;
  beforeRemove?: (manifest: Record<string, any>, name: string) => Promise<unknown>;
  onProblem?: (name: string, error: unknown) => void;
}) {
  const now = options.now ?? Date.now();
  const names = await manifestNames(folder);
  const cutoff = options.retentionDays >= 1 ? now - options.retentionDays * DAY : 0;
  const removed: string[] = [];
  const indexes: BackupIndex[] = [];
  let everyBackupRead = true;
  for (const [position, name] of names.entries()) {
    try {
      const { manifest, manifestPath } = await readManifest(folder, name);
      if (position < 3 || madeAt(manifest) >= cutoff) { indexes.push(...Object.values(await readManifestIndexes(folder, manifest))); continue; }
      await options.beforeRemove?.(manifest, name);
      for (const artifact of manifestArtifacts(manifest)) await fs.rm(path.join(folder, artifact), { force: true });
      await fs.rm(manifestPath, { force: true });
      removed.push(name);
    } catch (error) {
      everyBackupRead = false;
      options.onProblem?.(name, error);
    }
  }
  const swept = everyBackupRead ? await sweepContents(folder, indexes, now) : { removed: 0, freedBytes: 0 };
  return { generations: removed, freedBytes: swept.freedBytes };
}

async function copyWhenMissing(source: string, target: string) {
  const [from, to] = await Promise.all([fs.stat(source), fs.stat(target).catch(() => null)]);
  if (to?.isFile() && to.size === from.size) return 0;
  await fs.mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.partial-${process.pid}`;
  try {
    await fs.copyFile(source, partial);
    if ((await fs.stat(partial)).size !== from.size) throw new Error(`${path.basename(target)} wasn't copied completely.`);
    await fs.rm(target, { force: true });
    await fs.rename(partial, target);
  } finally {
    await fs.rm(partial, { force: true }).catch(() => undefined);
  }
  return from.size;
}

/** Brings a second copy up to date. Each backup's manifest goes last, so a copy
 *  that was cut off is never mistaken for a backup. It only ever removes by
 *  age: backups lost from the server stay in the copy. */
export async function copyGenerations(from: string, to: string, options: { retentionDays: number; now?: number; signal?: AbortSignal; onProblem?: (name: string, error: unknown) => void }) {
  const now = options.now ?? Date.now();
  await fs.mkdir(to, { recursive: true });
  let copiedBytes = 0;
  let copied = 0;
  const names = await manifestNames(from);
  for (const [position, name] of names.entries()) {
    throwIfAborted(options.signal);
    if (await fs.stat(path.join(to, name)).then((row) => row.isFile(), () => false)) continue;
    let backup: Awaited<ReturnType<typeof readManifest>>;
    let indexes: BackupIndex[];
    try {
      backup = await readManifest(from, name);
      if (position >= 3 && madeAt(backup.manifest) < now - options.retentionDays * DAY) continue;
      indexes = Object.values(await readManifestIndexes(from, backup.manifest));
    } catch (error) {
      // An old backup that can't be read must not keep the good ones from being copied.
      if (position === 0) throw error;
      options.onProblem?.(name, error);
      continue;
    }
    const seen = new Set<string>();
    for (const index of indexes) for (const entry of index.entries) for (const piece of entry.pieces) {
      if (seen.has(piece)) continue;
      seen.add(piece);
      throwIfAborted(options.signal);
      copiedBytes += await copyWhenMissing(contentPath(from, index.keyId, piece), contentPath(to, index.keyId, piece));
    }
    for (const artifact of manifestArtifacts(backup.manifest)) copiedBytes += await copyWhenMissing(path.join(from, artifact), path.join(to, artifact));
    await copyWhenMissing(backup.manifestPath, path.join(to, name));
    copied += 1;
  }
  const pruned = await pruneGenerations(to, { retentionDays: options.retentionDays, now, onProblem: options.onProblem });
  return { copied, copiedBytes, newest: names[0] ?? null, backups: (await manifestNames(to)).length, removed: pruned.generations.length };
}
