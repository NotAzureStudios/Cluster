import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHttpError } from "../../core/http-errors.js";
import { CHANGE_TYPES, LOG_FORMAT, PATCH_LIMIT_BYTES, parseNameStatusZ, parseNumstatZ, safeBranchName, type createGitRepositoryRuntime } from "./git-repository-runtime.js";
import { packageThumbnail } from "./unreal-package.js";

export type GitRuntime = ReturnType<typeof createGitRepositoryRuntime>;

/* Everything Source Control shows, read straight from the server's bare copy:
   files, history, branches, tags and differences. Nothing here writes. */

const READ_TIMEOUT_MS = 60_000;
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const TEXT_LIMIT_BYTES = 2 * 1024 * 1024;
const LITERAL = { GIT_LITERAL_PATHSPECS: "1" };
const REVISION = /^[0-9a-f]{7,64}$/i;

export type LfsPointer = { oid: string; size: number };
export type SourceFileInfo = { path: string; blob: string; mode: string; size: number; lfs: LfsPointer | null };

export function parseLfsPointer(text: string): LfsPointer | null {
  if (!text.startsWith("version https://git-lfs.github.com/spec/v1")) return null;
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1];
  const size = Number(/^size (\d+)$/m.exec(text)?.[1]);
  return oid && Number.isFinite(size) ? { oid, size } : null;
}
/** Pointers are a few short lines; nothing larger is worth opening to check. */
const maybePointer = (size: number) => size >= 100 && size <= 400;
export const lfsObjectPath = (gitDir: string, oid: string) => path.join(gitDir, "lfs", "objects", oid.slice(0, 2), oid.slice(2, 4), oid);

export function cleanRepositoryPath(value: unknown) {
  const text = String(value || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (text.includes("\u0000") || text.split("/").some((part) => part === ".." || part === ".")) throw createHttpError("SOURCE_PATH_INVALID", "That path isn't valid.", 400);
  return text;
}

function parseLog(output: string) {
  return output.split("\u0000").filter((record) => record.trim()).map((record) => {
    const [revision, shortRevision, parents, authorName, authorEmail, authoredAt, committedAt, ...message] = record.replace(/^\n/, "").split("\u001f");
    return { revision, shortRevision, parents: parents ? parents.split(" ").filter(Boolean) : [], authorName: authorName || null, authorEmail: authorEmail || null, authoredAt: authoredAt || null, committedAt: committedAt || null, message: message.join("\u001f").trim() || "(no message)" };
  }).filter((commit) => REVISION.test(commit.revision));
}

export function createRepositoryReader(git: GitRuntime) {
  const run = (dir: string, args: string[], options: Parameters<GitRuntime["run"]>[1] = {}) => git.run(["--git-dir", dir, ...args], { timeoutMs: READ_TIMEOUT_MS, ...options });

  /** A branch, tag or commit as the commit it names. */
  async function resolve(dir: string, ref: string) {
    const name = String(ref || "").trim();
    if (!name) throw createHttpError("SOURCE_REF_REQUIRED", "Choose a branch or commit.", 400);
    const candidates: string[] = [];
    try { const branch = safeBranchName(name); candidates.push(`refs/heads/${branch}`, `refs/tags/${branch}`); } catch { /* not a name; maybe a revision */ }
    if (REVISION.test(name)) candidates.push(name);
    for (const candidate of candidates) {
      const found = (await run(dir, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], { allowExit: [1, 128] })).stdout.trim();
      if (REVISION.test(found)) return found;
    }
    throw createHttpError("SOURCE_REF_NOT_FOUND", `${name} isn't in this repository.`, 404);
  }

  async function pointers(dir: string, blobs: string[]) {
    const found = new Map<string, LfsPointer>();
    if (!blobs.length) return found;
    const { stdout } = await git.runBuffer(["--git-dir", dir, "cat-file", "--batch"], { stdin: `${[...new Set(blobs)].join("\n")}\n`, timeoutMs: READ_TIMEOUT_MS });
    let at = 0;
    while (at < stdout.length) {
      const end = stdout.indexOf(10, at);
      if (end < 0) break;
      const [sha, type, size] = stdout.subarray(at, end).toString("latin1").split(" ");
      at = end + 1;
      if (type !== "blob") continue;
      const pointer = parseLfsPointer(stdout.subarray(at, at + Number(size)).toString("utf8"));
      if (pointer) found.set(sha, pointer);
      at += Number(size) + 1;
    }
    return found;
  }

  function parseTree(output: string) {
    return output.split("\u0000").filter(Boolean).map((line) => {
      const tab = line.indexOf("\t");
      const [mode, type, sha, size] = line.slice(0, tab).split(/\s+/);
      return { mode, type, sha, size: Number(size) || 0, name: line.slice(tab + 1) };
    });
  }

  /** The commit that last touched each entry, as far back as a quick look reaches. */
  async function lastChanges(dir: string, revision: string, folder: string) {
    const prefix = folder ? `${folder}/` : "";
    const found = new Map<string, { revision: string; message: string; authorName: string; committedAt: string }>();
    const output = await run(dir, ["log", "--max-count=600", "--no-renames", "--name-only", "-z", "--format=%x01%H%x1f%an%x1f%cI%x1f%s", revision, ...(folder ? ["--", folder] : [])], { env: LITERAL, timeoutMs: 4_000 }).then((result) => result.stdout).catch(() => "");
    for (const record of output.split("\u0001").slice(1)) {
      const [head, ...files] = record.split("\u0000");
      const [sha, authorName, committedAt, message] = head.split("\u001f");
      for (const file of files) {
        const name = file.replace(/^\n+/, "");
        if (!name.startsWith(prefix)) continue;
        const child = name.slice(prefix.length).split("/")[0];
        if (child && !found.has(child)) found.set(child, { revision: sha, message: (message || "").trim(), authorName, committedAt });
      }
    }
    return found;
  }

  async function tree(dir: string, ref: string, folderInput: string) {
    const folder = cleanRepositoryPath(folderInput), revision = await resolve(dir, ref);
    const listing = await run(dir, ["ls-tree", "-z", "-l", folder ? `${revision}:${folder}` : revision], { allowExit: [128] });
    if (listing.code) throw createHttpError("SOURCE_FOLDER_NOT_FOUND", "That folder isn't on this branch.", 404);
    const rows = parseTree(listing.stdout);
    const [lfs, changes] = await Promise.all([
      pointers(dir, rows.filter((row) => row.type === "blob" && maybePointer(row.size)).map((row) => row.sha)),
      lastChanges(dir, revision, folder),
    ]);
    const entries = rows.map((row) => ({
      name: row.name, path: folder ? `${folder}/${row.name}` : row.name,
      type: row.type === "tree" ? "folder" as const : row.type === "commit" ? "submodule" as const : row.mode === "120000" ? "link" as const : "file" as const,
      size: row.type === "blob" ? lfs.get(row.sha)?.size ?? row.size : null, lfs: lfs.has(row.sha), last: changes.get(row.name) || null,
    })).sort((a, b) => Number(b.type === "folder") - Number(a.type === "folder") || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    return { revision, path: folder, entries };
  }

  async function fileAt(dir: string, revision: string, file: string): Promise<SourceFileInfo | null> {
    if (revision === EMPTY_TREE) return null;
    const row = parseTree((await run(dir, ["ls-tree", "-z", "-l", revision, "--", file], { env: LITERAL })).stdout)[0];
    if (!row || row.type !== "blob") return null;
    const lfs = maybePointer(row.size) ? (await pointers(dir, [row.sha])).get(row.sha) || null : null;
    return { path: file, blob: row.sha, mode: row.mode, size: lfs?.size ?? row.size, lfs };
  }

  async function requireFile(dir: string, ref: string, fileInput: string) {
    const file = cleanRepositoryPath(fileInput), revision = await resolve(dir, ref);
    const info = file ? await fileAt(dir, revision, file) : null;
    if (!info) throw createHttpError("SOURCE_FILE_NOT_FOUND", "That file isn't on this branch.", 404);
    return { revision, info };
  }

  async function file(dir: string, ref: string, fileInput: string) {
    const { revision, info } = await requireFile(dir, ref, fileInput);
    const last = parseLog((await run(dir, ["log", "-1", "-z", `--format=${LOG_FORMAT}`, revision, "--", info.path], { env: LITERAL })).stdout)[0] || null;
    const base = { revision, path: info.path, size: info.size, lfs: Boolean(info.lfs), stored: info.lfs ? fs.existsSync(lfsObjectPath(dir, info.lfs.oid)) : true, last };
    if (info.lfs) return { ...base, binary: true, text: null, tooLarge: false };
    if (info.size > TEXT_LIMIT_BYTES) return { ...base, binary: false, text: null, tooLarge: true };
    const { stdout } = await git.runBuffer(["--git-dir", dir, "cat-file", "blob", info.blob], { timeoutMs: READ_TIMEOUT_MS });
    const binary = stdout.subarray(0, 8_000).includes(0);
    return { ...base, binary, text: binary ? null : stdout.toString("utf8"), tooLarge: false };
  }

  /** A file's bytes, from Git or from large-file storage. */
  async function open(dir: string, ref: string, fileInput: string) {
    const { info } = await requireFile(dir, ref, fileInput);
    if (!info.lfs) return { info, size: info.size, stream: () => git.streamBlob(dir, info.blob) };
    const stored = lfsObjectPath(dir, info.lfs.oid);
    const stat = await fsp.stat(stored).catch(() => null);
    if (!stat) throw createHttpError("SOURCE_LFS_MISSING", "This large file is stored with the repository's host, not on this server.", 409);
    return { info, size: stat.size, stream: () => fs.createReadStream(stored) };
  }

  /** The picture Unreal saves inside an asset, if it has one. */
  async function thumbnail(dir: string, ref: string, fileInput: string) {
    const source = await open(dir, ref, fileInput);
    if (source.size > 256 * 1024 * 1024) return null;
    const chunks: Buffer[] = [];
    for await (const chunk of source.stream()) chunks.push(chunk as Buffer);
    return packageThumbnail(Buffer.concat(chunks));
  }

  async function log(dir: string, input: { ref?: string | null; path?: string | null; search?: string | null; skip?: number; limit?: number }) {
    const limit = Math.max(1, Math.min(100, input.limit || 50)), skip = Math.max(0, input.skip || 0);
    const file = input.path ? cleanRepositoryPath(input.path) : "", search = String(input.search || "").trim().slice(0, 200);
    const from = input.ref ? [await resolve(dir, input.ref)] : ["--branches"];
    const isFile = Boolean(file) && Boolean(input.ref) && Boolean(await fileAt(dir, from[0], file));
    const read = async (extra: string[], count: number, start: number) => parseLog((await run(dir, ["log", "-z", ...(file || search ? [] : ["--topo-order"]), `--max-count=${count}`, `--skip=${start}`, `--format=${LOG_FORMAT}`, ...extra, ...(isFile ? ["--follow"] : []), ...from, ...(file ? ["--", file] : [])], { env: isFile ? {} : LITERAL })).stdout);
    if (search) {
      const exact = REVISION.test(search) ? await resolve(dir, search).then((revision) => run(dir, ["log", "-1", "-z", `--format=${LOG_FORMAT}`, revision])).then((result) => parseLog(result.stdout)).catch(() => []) : [];
      const [messages, authors] = await Promise.all([read(["-i", "-F", `--grep=${search}`], 100, 0), read(["-i", "-F", `--author=${search}`], 100, 0)]);
      const unique = new Map([...exact, ...messages, ...authors].map((commit) => [commit.revision, commit]));
      return { commits: [...unique.values()].sort((a, b) => String(b.committedAt).localeCompare(String(a.committedAt))).slice(0, 100), more: false };
    }
    const commits = await read([], limit + 1, skip);
    return { commits: commits.slice(0, limit), more: commits.length > limit };
  }

  async function changedFiles(dir: string, base: string, head: string) {
    const [names, numbers] = await Promise.all([
      run(dir, ["diff", "-z", "-M", "--name-status", base, head]),
      run(dir, ["diff", "-z", "-M", "--numstat", base, head]),
    ]);
    const counts = parseNumstatZ(numbers.stdout), rows = parseNameStatusZ(names.stdout);
    // A large file changes by a pointer's three lines; counting those would say nothing about it.
    const small = [...counts].filter(([, count]) => (count.additions || 0) <= 5 && (count.deletions || 0) <= 5).map(([path]) => path).slice(0, 5_000);
    if (small.length) {
      const raw = (await run(dir, ["diff", "-z", "-M", "--raw", "--no-abbrev", base, head])).stdout.split("\u0000"), blobs = new Map<string, string[]>();
      for (let at = 0; at < raw.length - 1;) {
        const [, , before, after, status] = raw[at].split(" ");
        at += /^[RC]/.test(status) ? 3 : 2;
        blobs.set(raw[at - 1], [before, after].filter((sha) => !/^0+$/.test(sha)));
      }
      const wanted = small.flatMap((path) => blobs.get(path) || []);
      const sizes = wanted.length ? (await git.run(["--git-dir", dir, "cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"], { stdin: `${wanted.join("\n")}\n`, timeoutMs: READ_TIMEOUT_MS })).stdout.split("\n").map((line) => line.split(" ")) : [];
      const lfs = await pointers(dir, sizes.filter(([, type, size]) => type === "blob" && maybePointer(Number(size))).map(([sha]) => sha));
      for (const path of small) if (blobs.get(path)?.some((sha) => lfs.has(sha))) counts.set(path, { additions: null, deletions: null, binary: true });
    }
    return {
      total: rows.length,
      additions: rows.reduce((sum, row) => sum + (counts.get(row.path)?.additions || 0), 0),
      deletions: rows.reduce((sum, row) => sum + (counts.get(row.path)?.deletions || 0), 0),
      files: rows.slice(0, 3_000).map((row) => ({ path: row.path, previousPath: row.previousPath, changeType: CHANGE_TYPES[row.status] || "modified", ...(counts.get(row.path) || { additions: null, deletions: null, binary: false }) })),
    };
  }

  async function commit(dir: string, ref: string) {
    const revision = await resolve(dir, ref);
    const row = parseLog((await run(dir, ["log", "-1", "-z", `--format=${LOG_FORMAT}`, revision])).stdout)[0];
    const base = row.parents[0] || EMPTY_TREE;
    return { commit: row, base, ...await changedFiles(dir, base, revision) };
  }

  async function aheadBehind(dir: string, base: string, head: string) {
    const [behind, ahead] = (await run(dir, ["rev-list", "--left-right", "--count", `${base}...${head}`])).stdout.trim().split(/\s+/).map(Number);
    return { ahead: ahead || 0, behind: behind || 0 };
  }

  async function compare(dir: string, baseRef: string, headRef: string) {
    const [baseRevision, headRevision] = await Promise.all([resolve(dir, baseRef), resolve(dir, headRef)]);
    const mergeBase = (await run(dir, ["merge-base", baseRevision, headRevision], { allowExit: [1] })).stdout.trim() || EMPTY_TREE;
    const [counts, changes, commits, merge] = await Promise.all([
      aheadBehind(dir, baseRevision, headRevision),
      changedFiles(dir, mergeBase, headRevision),
      run(dir, ["log", "-z", "--max-count=200", `--format=${LOG_FORMAT}`, `${baseRevision}..${headRevision}`]).then((result) => parseLog(result.stdout)),
      run(dir, ["merge-tree", "--write-tree", "--name-only", "-z", baseRevision, headRevision], { allowExit: [1] }).catch(() => null),
    ]);
    const conflicts: string[] = [];
    if (merge?.code === 1) for (const name of merge.stdout.split("\u0000").slice(1)) { if (!name) break; conflicts.push(name); }
    return { baseRevision, headRevision, mergeBase, ...counts, ...changes, commits, conflicts };
  }

  /** What changed in one file between two points, with both versions' sizes. */
  async function fileDiff(dir: string, input: { base: string; head: string; path: string; previousPath?: string | null; context?: number }) {
    const file = cleanRepositoryPath(input.path), previous = input.previousPath ? cleanRepositoryPath(input.previousPath) : file;
    const head = await resolve(dir, input.head), base = input.base === EMPTY_TREE ? EMPTY_TREE : await resolve(dir, input.base);
    const [before, after] = await Promise.all([fileAt(dir, base, previous), fileAt(dir, head, file)]);
    if (!before && !after) throw createHttpError("SOURCE_FILE_NOT_FOUND", "That file isn't in this change.", 404);
    const side = (info: SourceFileInfo | null) => info ? { path: info.path, size: info.size, lfs: Boolean(info.lfs), stored: !info.lfs || fs.existsSync(lfsObjectPath(dir, info.lfs.oid)) } : null;
    const answer = { path: file, base, head, before: side(before), after: side(after) };
    if (before?.lfs || after?.lfs) return { ...answer, binary: true, patch: "", truncated: false };
    const { stdout } = await run(dir, ["diff", "--no-color", "--no-ext-diff", "-M", `--unified=${Math.max(0, Math.min(200, input.context ?? 3))}`, base, head, "--", ...new Set([file, previous])], { env: LITERAL });
    const truncated = Buffer.byteLength(stdout) > PATCH_LIMIT_BYTES;
    return { ...answer, binary: /^Binary files .* differ$/m.test(stdout), patch: truncated ? Buffer.from(stdout).subarray(0, PATCH_LIMIT_BYTES).toString("utf8").replace(/\n[^\n]*$/, "") : stdout, truncated };
  }

  async function refs(dir: string, defaultBranch: string) {
    const fields = ["%(refname:short)", "%(objectname)", "%(*objectname)", "%(creatordate:iso-strict)", "%(authorname)%(taggername)", "%(contents:subject)"].join("%1f");
    const read = async (kind: string, sort: string) => (await run(dir, ["for-each-ref", `--sort=${sort}`, `--format=${fields}`, kind])).stdout.split("\n").filter(Boolean).map((line) => {
      const [name, object, peeled, date, author, subject] = line.split("\u001f");
      return { name, revision: peeled || object, date: date || null, author: author || null, subject: subject || "" };
    });
    const [heads, tags] = await Promise.all([read("refs/heads", "-committerdate"), read("refs/tags", "-creatordate")]);
    const main = heads.find((head) => head.name === defaultBranch) || heads[0] || null;
    // Counting is quick, but not a thousand times over: the newest branches get numbers.
    const counts = new Map<string, { ahead: number; behind: number }>();
    if (main) {
      const queue = heads.filter((head) => head !== main).slice(0, 80);
      await Promise.all(Array.from({ length: 4 }, async () => { for (let head = queue.shift(); head; head = queue.shift()) counts.set(head.name, await aheadBehind(dir, main.revision, head.revision).catch(() => ({ ahead: 0, behind: 0 }))); }));
    }
    return { defaultBranch: main?.name || defaultBranch, branches: heads.map((head) => ({ ...head, isDefault: head === main, ahead: counts.get(head.name)?.ahead ?? null, behind: counts.get(head.name)?.behind ?? null, merged: head !== main && counts.get(head.name)?.ahead === 0 })), tags: tags.slice(0, 500) };
  }

  const usageCache = new Map<string, { at: number; value: Promise<any> }>();
  /** What fills the repository: Git's own data, large files, and the biggest files on a branch. */
  function usage(dir: string, ref: string, fresh = false) {
    const cached = usageCache.get(dir);
    if (!fresh && cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
    const value = measure(dir, ref);
    usageCache.set(dir, { at: Date.now(), value });
    value.catch(() => usageCache.delete(dir));
    return value;
  }
  async function measure(dir: string, ref: string) {
    const counted = Object.fromEntries((await run(dir, ["count-objects", "-v"])).stdout.split("\n").map((line) => line.split(": ")).filter((pair) => pair.length === 2));
    let lfsBytes = 0, lfsFiles = 0;
    const walk = async (folder: string) => { for (const entry of await fsp.readdir(folder, { withFileTypes: true }).catch(() => [])) { const full = path.join(folder, entry.name); if (entry.isDirectory()) await walk(full); else { lfsBytes += (await fsp.stat(full)).size; lfsFiles += 1; } } };
    await walk(path.join(dir, "lfs", "objects"));
    const revision = await resolve(dir, ref).catch(() => null);
    const rows = revision ? parseTree((await run(dir, ["ls-tree", "-r", "-z", "-l", revision], { timeoutMs: 5 * 60_000 })).stdout).filter((row) => row.type === "blob") : [];
    const lfs = await pointers(dir, rows.filter((row) => maybePointer(row.size)).map((row) => row.sha));
    const files = rows.map((row) => ({ path: row.name, size: lfs.get(row.sha)?.size ?? row.size, lfs: lfs.has(row.sha) }));
    const types = new Map<string, { type: string; bytes: number; files: number }>();
    for (const file of files) {
      const type = /\.([a-z0-9]{1,12})$/i.exec(file.path)?.[1].toLowerCase() || "other", row = types.get(type) || { type, bytes: 0, files: 0 };
      row.bytes += file.size; row.files += 1; types.set(type, row);
    }
    const currentLfs = [...new Map([...lfs.values()].map((pointer) => [pointer.oid, pointer.size])).values()].reduce((sum, size) => sum + size, 0);
    return {
      gitBytes: (Number(counted["size-pack"]) + Number(counted.size)) * 1024 || 0, looseObjects: Number(counted.count) || 0, packs: Number(counted.packs) || 0,
      lfsBytes, lfsFiles, oldVersionBytes: Math.max(0, lfsBytes - currentLfs), files: files.length,
      largest: files.sort((a, b) => b.size - a.size).slice(0, 15),
      types: [...types.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 8), measuredAt: new Date().toISOString(),
    };
  }

  return { resolve, tree, file, fileAt, open, thumbnail, log, commit, compare, fileDiff, refs, usage, aheadBehind };
}
export type RepositoryReader = ReturnType<typeof createRepositoryReader>;
