import fs from "node:fs/promises";
import path from "node:path";

import { copyGenerations, manifestNames } from "./backup-generations.js";
import { networkShare, openBackupShare } from "./backup-share.js";
import { decryptClusterValue, encryptClusterValue } from "./crypto-service.js";
import { driveSpace } from "./storage-moves.js";

/**
 * A second copy of the backups on another drive or a NAS, brought up to date
 * after every backup. Its settings and last result are one small file, so the
 * restore tool can read them without the database.
 */
type CopyFile = {
  path: string;
  username: string;
  password: string; // encrypted
  lastAt: string | null;
  newest: string | null;
  backups: number;
  error: string | null;
  triedAt: string | null;
  recoveryKeySavedFor: string | null;
};
export type BackupCopyStatus = {
  path: string | null;
  username: string;
  hasPassword: boolean;
  network: boolean;
  running: boolean;
  lastAt: string | null;
  backups: number;
  error: string | null;
  freeBytes: number | null;
  recoveryKeySaved: boolean;
};

const HOUR = 60 * 60_000;
const EMPTY: CopyFile = { path: "", username: "", password: "", lastAt: null, newest: null, backups: 0, error: null, triedAt: null, recoveryKeySavedFor: null };
const PASSWORD_PURPOSE = "backup-copy-password";

export function backupCopyFile(dataRoot: string) {
  return path.join(dataRoot, "system", "operations", "backup-copy.json");
}

/** One folder per server, so two servers can share a drive. */
export function backupCopyFolder(base: string, serverInstanceId: string) {
  return path.join(base, `Cluster backups ${serverInstanceId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8) || "server"}`);
}

export function plainCopyError(error: unknown, folder: string) {
  const code = String((error as NodeJS.ErrnoException)?.code || "");
  if (code === "ENOSPC") return `${folder} is full.`;
  if (code === "ENOENT" || code === "ENODEV" || code === "ENOTCONN") return networkShare(folder) ? `${networkShare(folder)} didn't answer.` : `${folder} isn't there. Is the drive connected?`;
  if (code === "EACCES" || code === "EPERM") return `Cluster isn't allowed to write to ${folder}.`;
  return error instanceof Error ? error.message : "The copy didn't finish.";
}

const nearest = async (folder: string): Promise<number | null> => {
  for (let probe = path.resolve(folder); ; probe = path.dirname(probe)) {
    const stat = await fs.stat(probe).catch(() => null);
    if (stat) return stat.dev;
    if (path.dirname(probe) === probe) return null;
  }
};
export async function sameDrive(a: string, b: string) {
  const [one, two] = await Promise.all([nearest(a), nearest(b)]);
  return one !== null && one === two;
}

export function createBackupCopyRuntime(deps: {
  dataRoot: string;
  backupsRoot: string;
  serverInstanceId: () => Promise<string>;
  retentionDays: () => Promise<number>;
  secretKeyId: () => string | null;
  backupRunning: () => boolean;
  onSameDrive?: typeof sameDrive;
  onProblem?: (name: string, error: unknown) => void;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const isSameDrive = deps.onSameDrive ?? sameDrive;
  const file = backupCopyFile(deps.dataRoot);
  let running: Promise<BackupCopyStatus> | null = null;

  async function read(): Promise<CopyFile> {
    try { return { ...EMPTY, ...JSON.parse(await fs.readFile(file, "utf8")) }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ...EMPTY }; throw error; }
  }
  async function write(change: Partial<CopyFile>) {
    const next = { ...await read(), ...change };
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.next`, JSON.stringify(next, null, 2), { mode: 0o600 });
    await fs.rename(`${file}.next`, file);
    return next;
  }

  async function status(): Promise<BackupCopyStatus> {
    const saved = await read();
    // A NAS that's off can take a long time to say so.
    const space = saved.path ? await Promise.race([driveSpace(saved.path), new Promise<null>((resolve) => setTimeout(resolve, 2_000, null).unref())]) : null;
    return {
      path: saved.path || null, username: saved.username, hasPassword: Boolean(saved.password), network: Boolean(networkShare(saved.path)), running: Boolean(running),
      lastAt: saved.lastAt, backups: saved.backups, error: saved.error, freeBytes: saved.error ? null : space?.freeBytes ?? null,
      recoveryKeySaved: Boolean(saved.recoveryKeySavedFor && saved.recoveryKeySavedFor === deps.secretKeyId()),
    };
  }

  /** Signs in when it's a NAS, and makes sure it's somewhere that helps. */
  async function open(target: Pick<CopyFile, "path" | "username" | "password">) {
    if (networkShare(target.path)) await openBackupShare(deps.dataRoot, target.path, target.username, target.password ? decryptClusterValue(PASSWORD_PURPOSE, target.password) : "");
    // Only the last folder is made: a drive that isn't connected must fail, not turn into a folder.
    await fs.mkdir(target.path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST" && !(error.code === "EPERM" && path.dirname(target.path) === target.path)) throw error; });
    await fs.access(target.path);
    if (await isSameDrive(target.path, deps.backupsRoot)) throw new Error("That's the same drive the backups are on, so it wouldn't survive that drive failing.");
    const folder = backupCopyFolder(target.path, await deps.serverInstanceId());
    await fs.mkdir(folder, { recursive: true });
    const probe = path.join(folder, `.cluster-write-test-${process.pid}`);
    await fs.writeFile(probe, "ok");
    await fs.rm(probe, { force: true });
    return folder;
  }

  async function configure(input: { path: string; username?: string; password?: string }) {
    if (running) throw new Error("A copy is running. Try again when it's done.");
    const target = input.path.trim();
    if (!target) { await write({ ...EMPTY, recoveryKeySavedFor: (await read()).recoveryKeySavedFor }); return status(); }
    if (!path.isAbsolute(target) && !networkShare(target)) throw new Error("Use a full path, like E:\\Backups or \\\\nas\\backups.");
    const saved = await read();
    const username = networkShare(target) ? String(input.username ?? "").trim() : "";
    const password = !username ? "" : input.password ? encryptClusterValue(PASSWORD_PURPOSE, input.password) : saved.username === username ? saved.password : "";
    try { await open({ path: target, username, password }); }
    catch (error) { throw new Error(plainCopyError(error, target)); }
    await write({ path: target, username, password, error: null, triedAt: null, ...(target === saved.path ? {} : { lastAt: null, newest: null, backups: 0 }) });
    void run().catch(() => undefined);
    return status();
  }

  function run() {
    running ??= (async () => {
      const saved = await read();
      if (!saved.path) throw new Error("No second copy is set up.");
      try {
        const folder = await open(saved);
        const result = await copyGenerations(deps.backupsRoot, folder, { retentionDays: await deps.retentionDays(), onProblem: deps.onProblem });
        await write({ lastAt: new Date(now()).toISOString(), triedAt: null, newest: result.newest, backups: result.backups, error: null });
      } catch (error) {
        await write({ error: plainCopyError(error, saved.path), triedAt: new Date(now()).toISOString() });
      }
    })().then(() => status()).finally(() => { running = null; }).then(async (value) => ({ ...value, running: false }));
    return running;
  }

  /** Copies whatever is new; after a failure it tries again an hour later. */
  async function tick() {
    if (running || deps.backupRunning()) return;
    const saved = await read();
    if (!saved.path || (saved.triedAt && now() - Date.parse(saved.triedAt) < HOUR)) return;
    const [newest] = await manifestNames(deps.backupsRoot).catch(() => [] as string[]);
    if (newest && (newest !== saved.newest || saved.error)) await run();
  }

  return { status, configure, run, tick, recoveryKeySaved: () => write({ recoveryKeySavedFor: deps.secretKeyId() }) };
}

/** Signs in to the share a backup is on, for the restore tool. */
export async function openShareForRestore(dataRoot: string, manifestPath: string) {
  if (!networkShare(manifestPath)) return;
  const saved = { ...EMPTY, ...JSON.parse(await fs.readFile(backupCopyFile(dataRoot), "utf8")) } as CopyFile;
  await openBackupShare(dataRoot, saved.path, saved.username, saved.password ? decryptClusterValue(PASSWORD_PURPOSE, saved.password) : "");
}
