import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { safeStorageSegment } from "../../core/data-layout.js";

type GitRuntimeInspection = {
  available: boolean;
  version: string | null;
  lfsAvailable: boolean;
  lfsVersion: string | null;
  executable: string;
  checkedAt: string;
  message: string;
};

type MirrorStatus = {
  runtime: GitRuntimeInspection;
  mirrorState: "ready" | "missing" | "unavailable";
};

export function safeRemoteUrl(value: unknown) {
  const text = String(value || "").trim();
  if (!text) throw new Error("Repository clone URL is not configured.");
  let parsed: URL;
  try { parsed = new URL(text); } catch { throw new Error("Repository clone URL is invalid."); }
  if (!["http:", "https:", "ssh:"].includes(parsed.protocol)) throw new Error("Managed repository mirrors support HTTP, HTTPS, or SSH clone URLs.");
  if (parsed.username || parsed.password) throw new Error("Repository clone URLs must not contain embedded passwords or tokens.");
  return text;
}

export function safeBranchName(value: unknown) {
  const branch = String(value || "").normalize("NFKC").trim().slice(0, 200);
  if (!branch || branch.startsWith("-") || branch.startsWith("/") || branch.endsWith("/") || branch.endsWith(".") || branch.includes("..") || branch.includes("@{") || /[~^:?*[\\\s\u0000-\u001f]/.test(branch) || /(^|\/)\./.test(branch) || /\.lock(?:\/|$)/i.test(branch)) {
    throw new Error("Branch name is not valid for Git.");
  }
  return branch;
}

function gitAuthorizationHeader(providerId: string | null | undefined, token: string) {
  if (providerId === "source.github") return `Authorization: Basic ${Buffer.from(`x-access-token:${token}`, "utf8").toString("base64")}`;
  if (providerId === "source.gitlab") return `Authorization: Basic ${Buffer.from(`oauth2:${token}`, "utf8").toString("base64")}`;
  return `Authorization: token ${token}`;
}

function sanitizeGitError(error: unknown, secret?: string | null) {
  const source = error instanceof Error ? error.message : String(error || "Git command failed.");
  const redacted = secret ? source.split(secret).join("[redacted]") : source;
  return redacted.replace(/\s+/g, " ").trim().slice(0, 800) || "Git command failed.";
}

/* Ceilings for hung Git, not expectations. A mirror of an Unreal project
   moves gigabytes of LFS content; a timeout that fires on real work kills Git
   mid-write. Tunable for unusual installs. */
const LOCAL_TIMEOUT_MS = Number(process.env.CLUSTER_GIT_LOCAL_TIMEOUT_MS) || 30 * 60_000;
const NETWORK_TIMEOUT_MS = Number(process.env.CLUSTER_GIT_NETWORK_TIMEOUT_MS) || 6 * 60 * 60_000;
const OUTPUT_LIMIT_BYTES = 256 * 1024 * 1024;
export const PATCH_LIMIT_BYTES = 512 * 1024;

/** `git diff --name-status -z`: verbatim paths, renames as "R100\0old\0new". */
export function parseNameStatusZ(value: string) {
  const parts = value.split("\u0000");
  const rows: Array<{ status: string; previousPath: string | null; path: string }> = [];
  for (let index = 0; index < parts.length; index += 1) {
    const code = parts[index];
    if (!code) continue;
    if (code.startsWith("R") || code.startsWith("C")) {
      const previousPath = parts[index + 1] || null;
      const path = parts[index + 2] || previousPath || "";
      index += 2;
      if (path) rows.push({ status: code[0], previousPath, path });
    } else {
      const path = parts[index + 1] || "";
      index += 1;
      if (path) rows.push({ status: code[0] || "M", previousPath: null, path });
    }
  }
  return rows;
}

/* git log -z with fields split by \x1f; the message (%B) is last. */
export const LOG_FORMAT = ["%H", "%h", "%P", "%an", "%ae", "%aI", "%cI", "%B"].join("%x1f");

/* git diff-tree --numstat -z: "added\tdeleted\tpath\0", or for a rename
   "added\tdeleted\t\0old\0new\0". Binary files report "-". */
export function parseNumstatZ(value: string) {
  const parts = value.split("\u0000");
  const rows = new Map<string, { additions: number | null; deletions: number | null; binary: boolean }>();
  for (let index = 0; index < parts.length; index += 1) {
    const head = parts[index];
    if (!head) continue;
    const [added, deleted, inline] = head.split("\t");
    let filePath = inline || "";
    if (!filePath) { filePath = parts[index + 2] || parts[index + 1] || ""; index += 2; }
    if (!filePath) continue;
    const binary = added === "-" && deleted === "-";
    rows.set(filePath, { additions: binary ? null : Number(added) || 0, deletions: binary ? null : Number(deleted) || 0, binary });
  }
  return rows;
}

export const CHANGE_TYPES: Record<string, string> = { A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "modified" };

export type GitRunOptions = {
  cwd?: string; token?: string | null; providerId?: string | null; timeoutMs?: number; env?: Record<string, string>; stdin?: string;
  /** Exit codes that carry an answer rather than a failure. */
  allowExit?: number[];
};

export function createGitRepositoryRuntime(input: { repositoriesRoot: string; workspacesRoot: string; executable?: string }) {
  const executable = String(input.executable || process.env.CLUSTER_GIT_EXECUTABLE || "git").trim() || "git";
  const workspacesRoot = path.resolve(input.workspacesRoot);
  let inspectionCache: { expiresAt: number; value: GitRuntimeInspection } | null = null;

  function repositoryPath(repositoryId: string, repositoryPathOverride?: string | null) {
    return repositoryPathOverride ? path.resolve(repositoryPathOverride) : path.join(input.repositoriesRoot, `${safeStorageSegment(repositoryId, "repository")}.git`);
  }

  /* One Git invocation. Its own process group, so a timeout also stops
     git-lfs and remote helpers; stdout and stderr kept apart; paths printed
     unquoted. */
  function run(args: string[], options: GitRunOptions = {}) {
    return runBuffer(args, options).then(({ stdout, stderr, code }) => ({ stdout: stdout.toString("utf8"), stderr, code }));
  }

  function runBuffer(args: string[], options: GitRunOptions = {}) {
    const env = { ...process.env, ...options.env, GIT_TERMINAL_PROMPT: "0" } as Record<string, string>;
    if (options.token) {
      env.GIT_CONFIG_COUNT = "1";
      env.GIT_CONFIG_KEY_0 = "http.extraHeader";
      env.GIT_CONFIG_VALUE_0 = gitAuthorizationHeader(options.providerId, options.token);
    }
    const timeoutMs = options.timeoutMs ?? LOCAL_TIMEOUT_MS;
    const started = Date.now();
    return new Promise<{ stdout: Buffer; stderr: string; code: number }>((resolve, reject) => {
      const child = spawn(executable, ["-c", "core.quotepath=false", ...args], {
        cwd: options.cwd,
        env,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let size = 0;
      let failure: string | null = null;
      const kill = (reason: string) => {
        if (failure) return;
        failure = reason;
        try {
          if (process.platform === "win32") spawn("taskkill", ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true });
          else if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch { child.kill("SIGKILL"); }
      };
      const timer = setTimeout(() => kill(`git ${args.find((arg) => !arg.startsWith("-")) || ""} timed out after ${Math.round(timeoutMs / 1000)}s`), timeoutMs);
      const collect = (into: Buffer[]) => (chunk: Buffer) => {
        size += chunk.length;
        if (size > OUTPUT_LIMIT_BYTES) return kill("Git output exceeded the safety limit.");
        into.push(chunk);
      };
      child.stdout?.on("data", collect(stdout));
      child.stderr?.on("data", collect(stderr));
      if (options.stdin !== undefined) child.stdin?.end(options.stdin);
      child.on("error", (error) => { clearTimeout(timer); reject(new Error(sanitizeGitError(error, options.token))); });
      child.on("close", (code) => {
        clearTimeout(timer);
        const out = Buffer.concat(stdout);
        const err = Buffer.concat(stderr).toString("utf8");
        if (failure || (code !== 0 && !options.allowExit?.includes(code ?? -1))) {
          if (failure && options.cwd) void removeOwnIndexLock(options.cwd, started);
          return reject(new Error(sanitizeGitError(`${failure || `git exited with ${code}`}\n${err}`, options.token)));
        }
        resolve({ stdout: out, stderr: err, code: code ?? 0 });
      });
    });
  }

  /* A killed Git leaves index.lock behind and every later command fails.
     Only a lock created after our command started is ours to remove. */
  async function removeOwnIndexLock(cwd: string, started: number) {
    const lockPath = path.join(cwd, ".git", "index.lock");
    try {
      const info = await fs.stat(lockPath);
      if (info.mtimeMs >= started - 1_000) await fs.rm(lockPath, { force: true });
    } catch {}
  }

  /* Writes to one mirror or working copy run one at a time: two jobs on the
     same checkout otherwise race for index.lock. */
  const exclusiveTails = new Map<string, Promise<unknown>>();
  function exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    const previous = exclusiveTails.get(key) || Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    const tail = next.catch(() => undefined);
    exclusiveTails.set(key, tail);
    void tail.then(() => { if (exclusiveTails.get(key) === tail) exclusiveTails.delete(key); });
    return next;
  }

  async function succeeds(args: string[], options: { cwd?: string; token?: string | null; providerId?: string | null; timeoutMs?: number } = {}) {
    try { await run(args, options); return true; } catch { return false; }
  }

  async function inspect(force = false): Promise<GitRuntimeInspection> {
    if (!force && inspectionCache && inspectionCache.expiresAt > Date.now()) return inspectionCache.value;
    let value: GitRuntimeInspection;
    try {
      const result = await run(["--version"], { timeoutMs: 5_000 });
      const version = result.stdout.trim().replace(/^git version\s+/i, "") || null;
      let lfsAvailable = false;
      let lfsVersion: string | null = null;
      try {
        const lfsResult = await run(["lfs", "version"], { timeoutMs: 5_000 });
        lfsAvailable = true;
        lfsVersion = lfsResult.stdout.trim().replace(/^git-lfs\//i, "") || null;
      } catch {}
      value = {
        available: true,
        version,
        lfsAvailable,
        lfsVersion,
        executable: path.basename(executable),
        checkedAt: new Date().toISOString(),
        message: `${version ? `Git ${version}` : "Git"} is available${lfsAvailable ? ` with Git LFS${lfsVersion ? ` ${lfsVersion}` : ""}` : "; Git LFS is unavailable"}.`,
      };
    } catch (error) {
      const reason = /ENOENT/.test(String((error as Error)?.message)) ? `${executable} was not found on the Server's PATH` : String((error as Error)?.message || error).split("\n")[0];
      value = { available: false, version: null, lfsAvailable: false, lfsVersion: null, executable: path.basename(executable), checkedAt: new Date().toISOString(), message: `Git runtime is unavailable: ${reason}.` };
    }
    inspectionCache = { expiresAt: Date.now() + 30_000, value };
    return value;
  }

  async function status(repositoryId: string, repositoryPathOverride?: string | null): Promise<MirrorStatus> {
    const runtime = await inspect();
    if (!runtime.available) return { runtime, mirrorState: "unavailable" };
    try {
      await fs.access(path.join(repositoryPath(repositoryId, repositoryPathOverride), "HEAD"));
      return { runtime, mirrorState: "ready" };
    } catch {
      return { runtime, mirrorState: "missing" };
    }
  }

  async function initializeManagedRepository(inputData: { repositoryId: string; repositoryPath?: string | null; defaultBranch?: string; projectName?: string; lfs?: boolean; ignoreTemplate?: "generic" | "unreal" | "software" }) {
    const runtime = await inspect();
    if (!runtime.available) throw new Error(runtime.message);
    if (inputData.lfs && !runtime.lfsAvailable) throw new Error("Git LFS is required for this project type but is not available in the configured Git runtime.");
    const defaultBranch = safeBranchName(inputData.defaultBranch || "main");
    const target = repositoryPath(inputData.repositoryId, inputData.repositoryPath);
    const seedRoot = path.join(workspacesRoot, "provisioning");
    await fs.mkdir(seedRoot, { recursive: true });
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Exclusive reservation: never wipe or reinitialize a repository that
    // already exists. It may hold commits from an interrupted provision.
    let targetOwnedByThisAttempt = false;
    let seed: string | null = null;
    try {
      try {
        await fs.mkdir(target);
        targetOwnedByThisAttempt = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
          throw new Error("Repository storage already exists. Preserve it and inspect the interrupted project setup before retrying; Cluster will not overwrite existing Git history.");
        }
        throw error;
      }
      // Each attempt owns only its own scratch checkout, not another job's.
      seed = await fs.mkdtemp(path.join(seedRoot, safeStorageSegment(inputData.repositoryId, "repository-seed") + "-"));
      await run(["init", "--bare", "--initial-branch", defaultBranch, target], { timeoutMs: 60_000 });
      if (inputData.lfs) await fs.mkdir(path.join(target, "lfs"), { recursive: true });
      await run(["init", "--initial-branch", defaultBranch, seed], { timeoutMs: 60_000 });
      const name = String(inputData.projectName || "Cluster Project").replace(/[\r\n\u0000]/g, " ").trim().slice(0, 160) || "Cluster Project";
      const ignore = inputData.ignoreTemplate === "unreal"
        ? ["Binaries/", "DerivedDataCache/", "Intermediate/", "Saved/", "Build/*/", "!Build/*/*.ini", ".vs/", ".vscode/", ".idea/", "*.sln", "*.suo", "*.sdf", "*.VC.db", "*.opensdf", "*.xcworkspace", "*.xcodeproj", "Plugins/**/Intermediate/", "Plugins/**/Binaries/", "Plugins/**/DerivedDataCache/", "Plugins/**/Saved/"].join("\n")
        : inputData.ignoreTemplate === "software"
          ? ["node_modules/", "dist/", "build/", ".cache/", ".env", ".env.*", "*.log"].join("\n")
          : [".DS_Store", "Thumbs.db", "*.log", ".env", ".env.*"].join("\n");
      await fs.writeFile(path.join(seed, "README.md"), `# ${name}\n\nManaged by Cluster Source Control.\n`);
      await fs.writeFile(path.join(seed, ".gitignore"), `${ignore}\n`);
      if (inputData.lfs) {
        // Unreal packages are binary and cannot be merged, so they are
        // lockable: editors check them out before changing them.
        const lockable = ["uasset", "umap"];
        const binary = ["ubulk", "uexp", "upk", "udk", "fbx", "obj", "abc", "blend", "max", "ma", "mb", "psd", "tga", "exr", "hdr", "png", "jpg", "jpeg", "wav", "mp3", "ogg", "bank", "mp4", "mov", "ttf", "otf", "zip", "7z"];
        await fs.writeFile(path.join(seed, ".gitattributes"), [
          "* text=auto",
          ...lockable.map((ext) => `*.${ext} filter=lfs diff=lfs merge=lfs -text lockable`),
          ...binary.map((ext) => `*.${ext} filter=lfs diff=lfs merge=lfs -text`),
        ].join("\n") + "\n");
      }
      await run(["add", "-A"], { cwd: seed });
      await run(["commit", "-m", "Initialize Cluster project repository"], { cwd: seed, env: { GIT_AUTHOR_NAME: "Cluster", GIT_COMMITTER_NAME: "Cluster", GIT_AUTHOR_EMAIL: "cluster@localhost.invalid", GIT_COMMITTER_EMAIL: "cluster@localhost.invalid" } });
      const headRevision = (await run(["rev-parse", "HEAD"], { cwd: seed })).stdout.trim();
      await run(["remote", "add", "origin", target], { cwd: seed });
      await run(["push", "-u", "origin", `HEAD:refs/heads/${defaultBranch}`], { cwd: seed, timeoutMs: NETWORK_TIMEOUT_MS });
      return { defaultBranch, headRevision, lfs: Boolean(inputData.lfs), lfsVersion: inputData.lfs ? runtime.lfsVersion : null, mirrorState: "ready" as const };
    } catch (error) {
      // Only a directory created exclusively by this attempt can be cleaned.
      // An existing repository is never deleted due to a provisioning retry.
      if (targetOwnedByThisAttempt) await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
      throw new Error(sanitizeGitError(error));
    } finally {
      if (seed) await fs.rm(seed, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  async function deleteManagedRepository(repositoryId: string, repositoryPathOverride?: string | null) { await fs.rm(repositoryPath(repositoryId, repositoryPathOverride), { recursive: true, force: true }); }

  function syncMirror(inputData: { repositoryId: string; repositoryPath?: string | null; remoteUrl?: string | null; token?: string | null; providerId?: string | null }) {
    return exclusive(`mirror:${repositoryPath(inputData.repositoryId, inputData.repositoryPath)}`, () => syncMirrorNow(inputData));
  }

  async function syncMirrorNow(inputData: { repositoryId: string; repositoryPath?: string | null; remoteUrl?: string | null; token?: string | null; providerId?: string | null }) {
    const runtime = await inspect();
    if (!runtime.available) return { runtime, mirrorState: "unavailable" as const, action: "skipped" as const, message: runtime.message };
    const target = repositoryPath(inputData.repositoryId, inputData.repositoryPath);
    const remoteUrl = inputData.remoteUrl ? safeRemoteUrl(inputData.remoteUrl) : null;
    await fs.mkdir(path.dirname(target), { recursive: true });
    let exists = true;
    try { await fs.access(path.join(target, "HEAD")); } catch { exists = false; }
    try {
      if (!remoteUrl) { if (!exists) throw new Error("Cluster-managed repository storage is missing."); return { runtime, mirrorState: "ready" as const, action: "local" as const, message: "Cluster-managed repository is ready." }; }
      if (!exists) {
        await run(["clone", "--mirror", "--", remoteUrl, target], { token: inputData.token, providerId: inputData.providerId, timeoutMs: NETWORK_TIMEOUT_MS });
        return { runtime, mirrorState: "ready" as const, action: "cloned" as const, message: "Managed repository mirror created." };
      }
      await run(["--git-dir", target, "remote", "set-url", "origin", remoteUrl], { token: inputData.token, providerId: inputData.providerId, timeoutMs: 15_000 });
      await run(["--git-dir", target, "fetch", "--prune", "origin"], { token: inputData.token, providerId: inputData.providerId, timeoutMs: NETWORK_TIMEOUT_MS });
      return { runtime, mirrorState: "ready" as const, action: "fetched" as const, message: "Managed repository mirror updated." };
    } catch (error) {
      throw new Error(sanitizeGitError(error, inputData.token));
    }
  }

  function evaluateMerge(inputData: { repositoryId: string; repositoryPath?: string | null; sourceBranch: string; targetBranch: string; token?: string | null; providerId?: string | null }) {
    return exclusive(`mirror:${repositoryPath(inputData.repositoryId, inputData.repositoryPath)}`, () => evaluateMergeNow(inputData));
  }

  async function evaluateMergeNow(inputData: { repositoryId: string; repositoryPath?: string | null; sourceBranch: string; targetBranch: string; token?: string | null; providerId?: string | null }) {
    const runtime = await inspect();
    if (!runtime.available) throw new Error(runtime.message);
    const sourceBranch = safeBranchName(inputData.sourceBranch);
    const targetBranch = safeBranchName(inputData.targetBranch);
    const mirror = repositoryPath(inputData.repositoryId, inputData.repositoryPath);
    try { await fs.access(path.join(mirror, "HEAD")); } catch { throw new Error("Managed repository mirror is not ready. Synchronize the repository first."); }
    const hasOrigin = await succeeds(["--git-dir", mirror, "remote", "get-url", "origin"], { timeoutMs: 10_000 });
    if (hasOrigin) await run(["--git-dir", mirror, "fetch", "--prune", "origin"], { token: inputData.token, providerId: inputData.providerId, timeoutMs: NETWORK_TIMEOUT_MS });
    // A mirror maps refs/* to refs/*, so the remote's branches are its own heads.
    const sourceRef = `refs/heads/${sourceBranch}`;
    const targetRef = `refs/heads/${targetBranch}`;
    const sourceExists = await succeeds(["--git-dir", mirror, "show-ref", "--verify", "--quiet", sourceRef], { timeoutMs: 10_000 });
    const targetExists = await succeeds(["--git-dir", mirror, "show-ref", "--verify", "--quiet", targetRef], { timeoutMs: 10_000 });
    if (!sourceExists) throw new Error(`Source branch ${sourceBranch} is not available on the remote.`);
    if (!targetExists) throw new Error(`Target branch ${targetBranch} is not available on the remote.`);
    const [sourceRevision, targetRevision, mergeBase] = await Promise.all([
      run(["--git-dir", mirror, "rev-parse", sourceRef], { timeoutMs: 15_000 }),
      run(["--git-dir", mirror, "rev-parse", targetRef], { timeoutMs: 15_000 }),
      run(["--git-dir", mirror, "merge-base", sourceRef, targetRef], { timeoutMs: 15_000 }).catch(() => ({ stdout: "", stderr: "" })),
    ]);
    const counts = await run(["--git-dir", mirror, "rev-list", "--left-right", "--count", `${targetRef}...${sourceRef}`], { timeoutMs: 30_000 });
    const [targetOnlyText, sourceOnlyText] = counts.stdout.trim().split(/\s+/);
    let conflicts = false;
    try {
      await run(["--git-dir", mirror, "merge-tree", "--write-tree", targetRef, sourceRef], { timeoutMs: 60_000 });
    } catch {
      conflicts = true;
    }
    const numstat = await run(["--git-dir", mirror, "diff", "--numstat", `${targetRef}...${sourceRef}`, "--"], { timeoutMs: 60_000 }).catch(() => ({ stdout: "", stderr: "" }));
    let filesChanged = 0;
    let additions = 0;
    let deletions = 0;
    for (const line of numstat.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [addText, deleteText] = line.split("\t");
      filesChanged += 1;
      if (/^\d+$/.test(addText || "")) additions += Number(addText);
      if (/^\d+$/.test(deleteText || "")) deletions += Number(deleteText);
    }
    return {
      sourceRevision: sourceRevision.stdout.trim(),
      targetRevision: targetRevision.stdout.trim(),
      mergeBaseRevision: mergeBase.stdout.trim() || null,
      sourceAhead: Number(sourceOnlyText) || 0,
      targetAhead: Number(targetOnlyText) || 0,
      filesChanged,
      additions,
      deletions,
      conflicts,
    };
  }

  /* The merge is written straight into the repository: no checkout, so its
     size doesn't matter and large files are never copied. */
  function mergeReview(inputData: { repositoryId: string; repositoryPath?: string | null; remoteUrl?: string | null; token?: string | null; providerId?: string | null; sourceBranch: string; targetBranch: string; expectedSourceRevision: string; expectedTargetRevision: string; authorName: string; authorEmail?: string | null; title: string }) {
    const mirror = repositoryPath(inputData.repositoryId, inputData.repositoryPath);
    return exclusive(`mirror:${mirror}`, async () => {
      const runtime = await inspect();
      if (!runtime.available) throw new Error(runtime.message);
      const sourceBranch = safeBranchName(inputData.sourceBranch), targetBranch = safeBranchName(inputData.targetBranch);
      const git = (args: string[], options: GitRunOptions = {}) => run(["--git-dir", mirror, ...args], { timeoutMs: LOCAL_TIMEOUT_MS, ...options });
      if (inputData.remoteUrl) await git(["fetch", "--prune", "origin"], { token: inputData.token, providerId: inputData.providerId, timeoutMs: NETWORK_TIMEOUT_MS });
      const [source, target] = await Promise.all([sourceBranch, targetBranch].map(async (branch) => (await git(["rev-parse", "--verify", `refs/heads/${branch}^{commit}`])).stdout.trim()));
      if (source !== inputData.expectedSourceRevision) throw new Error("Source branch changed after review eligibility was checked. Refresh the review before merging.");
      if (target !== inputData.expectedTargetRevision) throw new Error("Target branch changed after review eligibility was checked. Refresh the review before merging.");
      const merged = await git(["merge-tree", "--write-tree", target, source], { allowExit: [1] });
      if (merged.code) throw new Error("The branches conflict. Resolve that on your computer, push, and try again.");
      const authorName = String(inputData.authorName || "Cluster User").replace(/[\r\n<>\u0000]/g, " ").trim().slice(0, 200) || "Cluster User";
      const authorEmail = String(inputData.authorEmail || "cluster@localhost.invalid").replace(/[\s<>\u0000]/g, "").slice(0, 320) || "cluster@localhost.invalid";
      const title = String(inputData.title || "").replace(/\u0000/g, "").trim().slice(0, 500);
      const mergedRevision = (await git(["commit-tree", merged.stdout.split("\n")[0].trim(), "-p", target, "-p", source, "-F", "-"], {
        stdin: `Merge ${sourceBranch} into ${targetBranch}\n${title ? `\n${title}\n` : ""}`,
        env: { GIT_AUTHOR_NAME: authorName, GIT_COMMITTER_NAME: authorName, GIT_AUTHOR_EMAIL: authorEmail, GIT_COMMITTER_EMAIL: authorEmail },
      })).stdout.trim();
      if (inputData.remoteUrl) await git(["push", safeRemoteUrl(inputData.remoteUrl), `${mergedRevision}:refs/heads/${targetBranch}`], { token: inputData.token, providerId: inputData.providerId, timeoutMs: NETWORK_TIMEOUT_MS });
      await git(["update-ref", `refs/heads/${targetBranch}`, mergedRevision, target]);
      return { mergedRevision, sourceBranch, targetBranch, title };
    });
  }

  /* Branches, recent default-branch commits and per-file changes, read
     straight from a Cluster-managed bare repository. Native repositories
     have no provider API, so this is how their history reaches Cluster. */
  async function readLocalHistory(inputData: { repositoryId: string; repositoryPath?: string | null; defaultBranch?: string | null; limit?: number; detailed?: number }) {
    const target = repositoryPath(inputData.repositoryId, inputData.repositoryPath);
    const limit = Math.max(1, Math.min(500, inputData.limit || 100));
    const refs = (await run(["--git-dir", target, "for-each-ref", "--format=%(refname:short)%00%(objectname)%00%(committerdate:iso-strict)", "refs/heads"], { timeoutMs: 60_000 })).stdout;
    const heads = refs.split("\n").filter(Boolean).map((line) => { const [name, revision, date] = line.split("\u0000"); return { name, revision, date }; }).filter((row) => row.name && row.revision);
    if (!heads.length) return { defaultBranch: safeBranchName(inputData.defaultBranch || "main"), branches: [], commits: [], changes: {} as Record<string, Array<{ path: string; previousPath: string | null; changeType: string; additions: number | null; deletions: number | null; binary: boolean }>> };
    const symbolic = await run(["--git-dir", target, "symbolic-ref", "--short", "HEAD"], { timeoutMs: 15_000 }).then((result) => result.stdout.trim()).catch(() => "");
    const preferred = [inputData.defaultBranch, symbolic, "main", "master"].find((name) => name && heads.some((head) => head.name === name)) || heads[0].name;
    const branches = heads.map((head) => ({ name: head.name, headRevision: head.revision, isDefault: head.name === preferred, protected: false, aheadCount: 0, behindCount: 0, lastCommitAt: head.date ? new Date(head.date) : null }));
    const log = (await run(["--git-dir", target, "log", `--max-count=${limit}`, "-z", `--format=${LOG_FORMAT}`, `refs/heads/${preferred}`], { timeoutMs: 120_000 })).stdout;
    const commits = log.split("\u0000").filter((record) => record.trim()).map((record) => {
      const [revision, shortRevision, parents, authorName, authorEmail, authoredAt, committedAt, ...message] = record.replace(/^\n/, "").split("\u001f");
      return {
        revision, shortRevision,
        message: message.join("\u001f").trim() || "(no message)",
        authorName: authorName || null, authorEmail: authorEmail || null,
        authoredAt: authoredAt ? new Date(authoredAt) : null, committedAt: committedAt ? new Date(committedAt) : null,
        parentRevisions: parents ? parents.split(" ").filter(Boolean) : [],
        branchNames: [] as string[], metadata: {}, webUrl: null,
        additions: null as number | null, deletions: null as number | null, filesChanged: null as number | null,
      };
    }).filter((commit) => /^[0-9a-f]{7,64}$/i.test(commit.revision));
    const changes: Record<string, Array<{ path: string; previousPath: string | null; changeType: string; additions: number | null; deletions: number | null; binary: boolean }>> = {};
    for (const commit of commits.slice(0, Math.max(0, inputData.detailed ?? 20))) {
      const [names, numbers] = await Promise.all([
        run(["--git-dir", target, "diff-tree", "--no-commit-id", "-r", "-z", "-M", "--root", "--name-status", commit.revision], { timeoutMs: 120_000 }),
        run(["--git-dir", target, "diff-tree", "--no-commit-id", "-r", "-z", "-M", "--root", "--numstat", commit.revision], { timeoutMs: 120_000 }),
      ]);
      const counts = parseNumstatZ(numbers.stdout);
      const rows = parseNameStatusZ(names.stdout).map((row) => {
        const count = counts.get(row.path);
        return { path: row.path, previousPath: row.previousPath, changeType: CHANGE_TYPES[row.status] || "modified", additions: count?.additions ?? null, deletions: count?.deletions ?? null, binary: Boolean(count?.binary) };
      });
      changes[commit.revision] = rows;
      commit.filesChanged = rows.length;
      commit.additions = rows.reduce((sum, row) => sum + (row.additions || 0), 0);
      commit.deletions = rows.reduce((sum, row) => sum + (row.deletions || 0), 0);
    }
    return { defaultBranch: preferred, branches, commits, changes };
  }

  /** One blob as a stream, for files too large to hold in memory. */
  function streamBlob(gitDir: string, blob: string) {
    const child = spawn(executable, ["--git-dir", gitDir, "cat-file", "blob", blob], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    child.stdout.on("close", () => { if (child.exitCode === null) child.kill(); });
    return child.stdout;
  }

  return { run, runBuffer, exclusive, streamBlob, repositoryPath, inspect, status, initializeManagedRepository, readLocalHistory, deleteManagedRepository, syncMirror, evaluateMerge, mergeReview };
}
