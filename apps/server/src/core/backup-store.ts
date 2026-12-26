import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";

import { activeClusterKeyId, decryptClusterFileTo, encryptClusterFile } from "./crypto-service.js";
import { throwIfAborted } from "./operation-cancellation.js";

/**
 * What's inside backups, kept once. A backup lists its files; their contents
 * live beside the backups under the hash of what's in them, encrypted. A file
 * that hasn't changed since the last backup isn't read or stored again, so a
 * nightly backup costs what changed that day, not the whole Library.
 *
 *   Backups/contents/<key>/<first two>/<sha-256>
 *
 * The key is in the path because a new Cluster secret key must be able to open
 * new backups on its own.
 */
export const BACKUP_INDEX_FORMAT = "cluster-backup-index-v1";
const CONTENT_PURPOSE = "backup-content:v1";
// Big files are kept in pieces: one encrypted piece can't pass 64 GB, and a
// recording that grew only stores its last piece again.
const PIECE_BYTES = 1024 ** 3;
const DAY = 24 * 60 * 60_000;

export type BackupIndexEntry = { path: string; size: number; mtimeMs: number; ctimeMs: number; pieces: string[] };
export type BackupIndex = { format: typeof BACKUP_INDEX_FORMAT; keyId: string; skipped: string[]; entries: BackupIndexEntry[] };
export type BackupIndexSummary = { files: number; bytes: number; addedFiles: number; addedBytes: number; skipped: number };

const PIECE = /^[a-f0-9]{64}$/;
const KEY = /^[A-Za-z0-9_-]{4,64}$/;

export function contentRoot(backupsRoot: string) {
  return path.join(backupsRoot, "contents");
}

export function contentPath(backupsRoot: string, keyId: string, piece: string) {
  if (!KEY.test(keyId) || !PIECE.test(piece)) throw new Error("The backup's file list is damaged.");
  return path.join(contentRoot(backupsRoot), keyId, piece.slice(0, 2), piece);
}

export function contentKey(keyId: string, piece: string) {
  return `system/backups/contents/${keyId}/${piece.slice(0, 2)}/${piece}`;
}

class HashSink extends Writable {
  readonly hash = createHash("sha256");
  bytes = 0;
  constructor(private readonly also: Writable | null = null) { super(); }
  _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
    this.hash.update(chunk);
    this.bytes += chunk.length;
    if (this.also) this.also.write(chunk, done); else done();
  }
}

/** Opens one stored piece and proves it's what its name says. */
export async function readContent(backupsRoot: string, keyId: string, piece: string, into: Writable | null = null, env: NodeJS.ProcessEnv = process.env) {
  const sink = new HashSink(into);
  await decryptClusterFileTo(CONTENT_PURPOSE, contentPath(backupsRoot, keyId, piece), sink, env);
  if (sink.hash.digest("hex") !== piece) throw new Error("A stored file in this backup doesn't match its checksum.");
  return sink.bytes;
}

async function storePiece(backupsRoot: string, keyId: string, source: string, start: number, end: number, env: NodeJS.ProcessEnv) {
  const partial = path.join(contentRoot(backupsRoot), ".partial", randomUUID());
  await fs.mkdir(path.dirname(partial), { recursive: true, mode: 0o700 });
  try {
    await encryptClusterFile(CONTENT_PURPOSE, source, partial, env, { start, end });
    // Hashing what was written, not the source, both names it and proves it opens.
    const sink = new HashSink();
    await decryptClusterFileTo(CONTENT_PURPOSE, partial, sink, env);
    const piece = sink.hash.digest("hex");
    const target = contentPath(backupsRoot, keyId, piece);
    if (await fs.stat(target).then((row) => row.isFile(), () => false)) return { piece, bytes: sink.bytes, added: false };
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const handle = await fs.open(partial, "r+");
    try { await handle.sync(); } finally { await handle.close(); }
    await fs.rename(partial, target);
    return { piece, bytes: sink.bytes, added: true };
  } finally {
    await fs.rm(partial, { force: true }).catch(() => undefined);
  }
}

type Found = { path: string; absolute: string };

async function* walk(root: string, leaveOut: readonly string[], skipped: string[], signal?: AbortSignal, folder = root): AsyncGenerator<Found> {
  throwIfAborted(signal);
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    if (folder === root) throw error;
    skipped.push(path.relative(root, folder).replaceAll("\\", "/"));
    return [];
  });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const absolute = path.join(folder, entry.name);
    if (leaveOut.includes(absolute)) continue;
    const relative = path.relative(root, absolute).replaceAll("\\", "/");
    if (entry.isDirectory()) yield* walk(root, leaveOut, skipped, signal, absolute);
    else if (entry.isFile()) yield { path: relative, absolute };
    else skipped.push(relative);
  }
}

/** Lists everything under `root` and stores what no earlier backup has. A file
 *  that can't be read is named rather than failing the whole backup. */
export async function indexFolder(input: {
  root: string;
  backupsRoot: string;
  previous?: BackupIndex | null;
  leaveOut?: string[];
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}): Promise<{ index: BackupIndex; summary: BackupIndexSummary }> {
  const env = input.env ?? process.env;
  const keyId = activeClusterKeyId(env);
  const root = path.resolve(input.root);
  const before = new Map((input.previous?.keyId === keyId ? input.previous.entries : []).map((entry) => [entry.path, entry]));
  const index: BackupIndex = { format: BACKUP_INDEX_FORMAT, keyId, skipped: [], entries: [] };
  const summary: BackupIndexSummary = { files: 0, bytes: 0, addedFiles: 0, addedBytes: 0, skipped: 0 };
  const stored = (piece: string) => fs.stat(contentPath(input.backupsRoot, keyId, piece)).then((row) => row.isFile(), () => false);

  for await (const file of walk(root, (input.leaveOut ?? []).map((folder) => path.resolve(folder)), index.skipped, input.signal)) {
    throwIfAborted(input.signal);
    try {
      let stat = await fs.stat(file.absolute);
      const known = before.get(file.path);
      let entry: BackupIndexEntry | null = null;
      if (known && known.size === stat.size && known.mtimeMs === stat.mtimeMs && known.ctimeMs === stat.ctimeMs && (await Promise.all(known.pieces.map(stored))).every(Boolean)) entry = known;
      let added = 0;
      for (let attempt = 1; !entry; attempt += 1) {
        const pieces: string[] = [];
        let size = 0;
        added = 0;
        let failure: unknown = null;
        try {
          for (let start = 0; start < stat.size; start += PIECE_BYTES) {
            throwIfAborted(input.signal);
            const piece = await storePiece(input.backupsRoot, keyId, file.absolute, start, Math.min(stat.size, start + PIECE_BYTES) - 1, env);
            pieces.push(piece.piece);
            size += piece.bytes;
            if (piece.added) added += piece.bytes;
          }
        } catch (error) { failure = error; }
        const after = await fs.stat(file.absolute);
        // A file cut short while it was read can fail; only that is worth another try.
        if (failure && (attempt === 3 || after.size === stat.size)) throw failure;
        if (failure) { stat = after; continue; }
        const settled = after.size === stat.size && after.mtimeMs === stat.mtimeMs;
        // Still being written after three tries: keep what was read. A changed
        // time makes the next backup read it again.
        if ((settled && size === stat.size) || attempt === 3) entry = { path: file.path, size, mtimeMs: settled ? stat.mtimeMs : 0, ctimeMs: settled ? stat.ctimeMs : 0, pieces };
        stat = after;
      }
      index.entries.push(entry);
      summary.files += 1;
      summary.bytes += entry.size;
      if (added) { summary.addedFiles += 1; summary.addedBytes += added; }
    } catch (error) {
      throwIfAborted(input.signal);
      const { code, path: where } = error as NodeJS.ErrnoException;
      // Only trouble with the file itself; trouble with the backup folder fails the backup.
      if (where === file.absolute && code === "ENOENT") continue; // deleted while the backup ran
      if (where === file.absolute && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) { index.skipped.push(file.path); continue; }
      throw error;
    }
  }
  summary.skipped = index.skipped.length;
  return { index, summary };
}

export async function readIndex(filePath: string): Promise<BackupIndex> {
  const parsed = JSON.parse(await fs.readFile(filePath, "utf8")) as BackupIndex;
  if (parsed?.format !== BACKUP_INDEX_FORMAT || !KEY.test(String(parsed.keyId)) || !Array.isArray(parsed.entries)) throw new Error("The backup's file list is damaged.");
  return parsed;
}

export type IndexExpectation = { files?: number; bytes?: number };

/** `deep` opens every stored file; otherwise it only checks they're all there. */
export async function verifyIndex(index: BackupIndex, backupsRoot: string, expected: IndexExpectation = {}, options: { deep?: boolean; signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}) {
  const mismatches: string[] = [];
  const checked = new Map<string, boolean>();
  let bytes = 0;
  for (const entry of index.entries) {
    throwIfAborted(options.signal);
    bytes += entry.size;
    for (const piece of entry.pieces) {
      if (!checked.has(piece)) checked.set(piece, options.deep
        ? await readContent(backupsRoot, index.keyId, piece, null, options.env).then(() => true, () => false)
        : await fs.stat(contentPath(backupsRoot, index.keyId, piece)).then((row) => row.isFile(), () => false));
      if (!checked.get(piece)) { mismatches.push(`${entry.path} is missing or damaged`); break; }
    }
  }
  if (typeof expected.files === "number" && expected.files !== index.entries.length) mismatches.push(`file count ${index.entries.length} != ${expected.files}`);
  if (typeof expected.bytes === "number" && expected.bytes !== bytes) mismatches.push(`byte count ${bytes} != ${expected.bytes}`);
  return { ok: mismatches.length === 0, files: index.entries.length, bytes, mismatches };
}

/** Writes the listed files under `target`. Every piece is checked as it's read. */
export async function restoreIndex(index: BackupIndex, backupsRoot: string, target: string, expected: IndexExpectation = {}, options: { signal?: AbortSignal; env?: NodeJS.ProcessEnv } = {}) {
  const root = path.resolve(target);
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  let bytes = 0;
  for (const entry of index.entries) {
    throwIfAborted(options.signal);
    const destination = path.resolve(root, entry.path);
    if (!destination.startsWith(`${root}${path.sep}`)) throw new Error(`The backup lists a file outside its folder: ${entry.path}`);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const output = createWriteStream(destination, { flags: "wx", mode: 0o600 });
    let written = 0;
    try {
      for (const piece of entry.pieces) written += await readContent(backupsRoot, index.keyId, piece, output, options.env);
    } finally {
      await new Promise<void>((resolve, reject) => { output.once("error", reject); output.end(() => resolve()); });
    }
    if (written !== entry.size) throw new Error(`${entry.path} came back with the wrong size.`);
    if (entry.mtimeMs) await fs.utimes(destination, new Date(entry.mtimeMs), new Date(entry.mtimeMs)).catch(() => undefined);
    bytes += written;
  }
  const mismatches: string[] = [];
  if (typeof expected.files === "number" && expected.files !== index.entries.length) mismatches.push("restored file count differs");
  if (typeof expected.bytes === "number" && expected.bytes !== bytes) mismatches.push("restored size differs");
  return { ok: mismatches.length === 0, files: index.entries.length, bytes, extracted: true, mismatches };
}

/** Removes contents no backup lists any more. Anything from the last day stays,
 *  so a backup that's still being made never loses what it just stored. */
export async function sweepContents(backupsRoot: string, indexes: readonly BackupIndex[], now = Date.now()) {
  const used = new Set(indexes.flatMap((index) => index.entries.flatMap((entry) => entry.pieces.map((piece) => `${index.keyId}/${piece}`))));
  let removed = 0;
  let freedBytes = 0;
  const root = contentRoot(backupsRoot);
  const list = (folder: string) => fs.readdir(folder).catch(() => [] as string[]);
  const consider = async (file: string) => {
    const stat = await fs.stat(file).catch(() => null);
    if (!stat?.isFile() || now - Math.max(stat.mtimeMs, stat.ctimeMs) < DAY) return;
    await fs.rm(file, { force: true });
    removed += 1;
    freedBytes += stat.size;
  };
  for (const keyId of await list(root)) {
    if (keyId === ".partial") { for (const name of await list(path.join(root, keyId))) await consider(path.join(root, keyId, name)); continue; }
    for (const shelf of await list(path.join(root, keyId))) {
      for (const piece of await list(path.join(root, keyId, shelf))) if (!used.has(`${keyId}/${piece}`)) await consider(path.join(root, keyId, shelf, piece));
    }
  }
  return { removed, freedBytes };
}
