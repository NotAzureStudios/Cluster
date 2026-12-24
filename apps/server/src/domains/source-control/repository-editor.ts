import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHttpError } from "../../core/http-errors.js";
import { safeBranchName, safeRemoteUrl } from "./git-repository-runtime.js";
import type { GitRuntime, RepositoryReader } from "./repository-reader.js";

/* Changes made from the web: branches, tags, undoing a commit, bringing a file
   back. They write commits directly, so there is no checkout and large files
   are never copied. */

export type EditTarget = { dir: string; repositoryId: string; repositoryPath: string | null; remoteUrl: string | null; token: string | null; providerId: string | null };
export type EditAuthor = { name: string; email: string | null };
const NONE = "0".repeat(40);

export function createRepositoryEditor(git: GitRuntime, reader: RepositoryReader) {
  const run = (target: EditTarget, args: string[], options: Parameters<GitRuntime["run"]>[1] = {}) => git.run(["--git-dir", target.dir, ...args], { timeoutMs: 2 * 60_000, ...options });
  const alone = <T,>(target: EditTarget, work: () => Promise<T>) => git.exclusive(`mirror:${target.dir}`, work);

  async function validName(target: EditTarget, value: string, kind: "branch" | "tag") {
    let name: string;
    try { name = safeBranchName(value); } catch { throw createHttpError("SOURCE_NAME_INVALID", `That ${kind} name isn't valid. Use letters, numbers, - and /.`, 400); }
    if ((await run(target, ["check-ref-format", `refs/heads/${name}`], { allowExit: [1] })).code) throw createHttpError("SOURCE_NAME_INVALID", `That ${kind} name isn't valid.`, 400);
    return name;
  }
  const current = async (target: EditTarget, ref: string) => (await run(target, ["rev-parse", "--verify", "--quiet", ref], { allowExit: [1] })).stdout.trim() || null;

  /** Point a ref somewhere, only if it's still where we last saw it. Null removes it. */
  async function setRef(target: EditTarget, ref: string, next: string | null, expected: string | null) {
    if (target.remoteUrl) {
      await run(target, ["push", `--force-with-lease=${ref}:${expected || ""}`, safeRemoteUrl(target.remoteUrl), `${next || ""}:${ref}`], { token: target.token, providerId: target.providerId, timeoutMs: 10 * 60_000 });
    }
    if (next) await run(target, ["update-ref", ref, next, ...(target.remoteUrl ? [] : [expected || NONE])]);
    else await run(target, ["update-ref", "-d", ref, ...(expected && !target.remoteUrl ? [expected] : [])]);
  }

  const createBranch = (target: EditTarget, input: { name: string; from: string }) => alone(target, async () => {
    const name = await validName(target, input.name, "branch"), revision = await reader.resolve(target.dir, input.from);
    if (await current(target, `refs/heads/${name}`)) throw createHttpError("SOURCE_BRANCH_EXISTS", `${name} already exists.`, 409);
    await setRef(target, `refs/heads/${name}`, revision, null);
    return { name, revision };
  });

  const deleteBranch = (target: EditTarget, input: { name: string }) => alone(target, async () => {
    const ref = `refs/heads/${safeBranchName(input.name)}`, revision = await current(target, ref);
    if (!revision) throw createHttpError("SOURCE_BRANCH_NOT_FOUND", "That branch is already gone.", 404);
    await setRef(target, ref, null, revision);
    return { name: input.name, revision };
  });

  const renameBranch = (target: EditTarget, input: { name: string; newName: string }) => alone(target, async () => {
    const name = await validName(target, input.newName, "branch"), from = `refs/heads/${safeBranchName(input.name)}`, revision = await current(target, from);
    if (!revision) throw createHttpError("SOURCE_BRANCH_NOT_FOUND", "That branch is gone.", 404);
    if (await current(target, `refs/heads/${name}`)) throw createHttpError("SOURCE_BRANCH_EXISTS", `${name} already exists.`, 409);
    await setRef(target, `refs/heads/${name}`, revision, null);
    await setRef(target, from, null, revision);
    return { name, revision };
  });

  const setDefault = (target: EditTarget, input: { name: string }) => alone(target, async () => {
    const ref = `refs/heads/${safeBranchName(input.name)}`, revision = await current(target, ref);
    if (!revision) throw createHttpError("SOURCE_BRANCH_NOT_FOUND", "That branch is gone.", 404);
    await run(target, ["symbolic-ref", "HEAD", ref]);
    return { name: input.name, revision };
  });

  const createTag = (target: EditTarget, input: { name: string; at: string; message?: string | null; author: EditAuthor }) => alone(target, async () => {
    const name = await validName(target, input.name, "tag"), ref = `refs/tags/${name}`, commit = await reader.resolve(target.dir, input.at);
    if (await current(target, ref)) throw createHttpError("SOURCE_TAG_EXISTS", `The tag ${name} already exists.`, 409);
    const body = `object ${commit}\ntype commit\ntag ${name}\ntagger ${input.author.name.replace(/[<>\n]/g, " ")} <${(input.author.email || "cluster@localhost.invalid").replace(/[<>\s]/g, "")}> ${Math.floor(Date.now() / 1000)} +0000\n\n${(input.message || name).trim()}\n`;
    const object = (await run(target, ["mktag"], { stdin: body })).stdout.trim();
    await setRef(target, ref, object, null);
    return { name, revision: commit };
  });

  const deleteTag = (target: EditTarget, input: { name: string }) => alone(target, async () => {
    const ref = `refs/tags/${safeBranchName(input.name)}`, object = await current(target, ref);
    if (!object) throw createHttpError("SOURCE_TAG_NOT_FOUND", "That tag is already gone.", 404);
    await setRef(target, ref, null, object);
    return { name: input.name };
  });

  /** Commit a tree onto a branch, or onto a new one that starts from it. */
  async function commitTree(target: EditTarget, input: { tree: string; base: string; branch: string; newBranch: boolean; message: string; author: EditAuthor }) {
    const name = input.author.name.replace(/[\r\n<>]/g, " ").trim() || "Cluster User", email = input.author.email || "cluster@localhost.invalid";
    const revision = (await run(target, ["commit-tree", input.tree, "-p", input.base, "-F", "-"], { stdin: `${input.message.trim()}\n`, env: { GIT_AUTHOR_NAME: name, GIT_COMMITTER_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email } })).stdout.trim();
    const branch = await validName(target, input.branch, "branch");
    await setRef(target, `refs/heads/${branch}`, revision, input.newBranch ? null : input.base);
    return { branch, revision, created: input.newBranch };
  }
  const treeOf = async (target: EditTarget, revision: string) => (await run(target, ["rev-parse", `${revision}^{tree}`])).stdout.trim();

  /** The first free name: undo/abc1234, then undo/abc1234-2 and so on. */
  async function freeBranch(target: EditTarget, wanted: string) {
    for (let index = 1; index < 50; index += 1) { const name = index === 1 ? wanted : `${wanted}-${index}`; if (!await current(target, `refs/heads/${name}`)) return name; }
    throw createHttpError("SOURCE_BRANCH_EXISTS", `${wanted} already exists.`, 409);
  }

  const revert = (target: EditTarget, input: { revision: string; branch: string; direct: boolean; author: EditAuthor; blocked: (paths: string[]) => void }) => alone(target, async () => {
    const { commit, files } = await reader.commit(target.dir, input.revision), base = await reader.resolve(target.dir, input.branch);
    if (!commit.parents[0]) throw createHttpError("SOURCE_REVERT_FIRST", "The first commit can't be undone.", 409);
    input.blocked(files.flatMap((file) => [file.path, file.previousPath || ""]).filter(Boolean));
    // Undoing is a merge that treats the commit as the starting point and its parent as the goal.
    const merged = await run(target, ["merge-tree", "--write-tree", "--name-only", "-z", `--merge-base=${commit.revision}`, base, commit.parents[0]], { allowExit: [1] });
    const [tree, ...names] = merged.stdout.split("\u0000");
    if (merged.code) throw createHttpError("SOURCE_REVERT_CONFLICT", `Later work changed the same places in ${names.slice(0, Math.max(1, names.indexOf(""))).slice(0, 3).join(", ")}. Undo it on your computer instead.`, 409);
    if (tree === await treeOf(target, base)) throw createHttpError("SOURCE_REVERT_EMPTY", "That commit is already undone here.", 409);
    const subject = commit.message.split("\n")[0];
    return commitTree(target, { tree, base, newBranch: !input.direct, branch: input.direct ? input.branch : await freeBranch(target, `undo/${commit.shortRevision}`), author: input.author, message: `Undo "${subject}"\n\nThis reverts commit ${commit.revision}.` });
  });

  /** Put one file back to how it was; if it didn't exist then, it goes away. */
  const restoreFile = (target: EditTarget, input: { path: string; revision: string; branch: string; direct: boolean; author: EditAuthor; blocked: (paths: string[]) => void }) => alone(target, async () => {
    const base = await reader.resolve(target.dir, input.branch), from = await reader.resolve(target.dir, input.revision);
    const [old, now] = await Promise.all([reader.fileAt(target.dir, from, input.path), reader.fileAt(target.dir, base, input.path)]);
    if (!old && !now) throw createHttpError("SOURCE_FILE_NOT_FOUND", "That file isn't in either version.", 404);
    if (old?.blob === now?.blob && old?.mode === now?.mode) throw createHttpError("SOURCE_RESTORE_SAME", "The file is already the same as that version.", 409);
    input.blocked([input.path]);
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-index-"));
    try {
      const options = { cwd: scratch, env: { GIT_INDEX_FILE: path.join(scratch, "index"), GIT_WORK_TREE: scratch } };
      await run(target, ["read-tree", base], options);
      await run(target, ["update-index", ...(old ? ["--add", "--cacheinfo", `${old.mode},${old.blob},${input.path}`] : ["--force-remove", "--", input.path])], options);
      const tree = (await run(target, ["write-tree"], options)).stdout.trim(), name = input.path.split("/").pop()!, short = from.slice(0, 7);
      return await commitTree(target, { tree, base, newBranch: !input.direct, branch: input.direct ? input.branch : await freeBranch(target, `restore/${name.replace(/[^\w.-]+/g, "-").replace(/^[.-]+|\.+$/g, "") || "file"}-${short}`), author: input.author, message: old ? `Restore ${name} from ${short}` : `Remove ${name}, as it was at ${short}` });
    } finally { await fs.rm(scratch, { recursive: true, force: true }); }
  });

  const tidying = new Map<string, { running: boolean; finishedAt: string | null; error: string | null }>();
  /** Repack Git's data. Pushes wait their turn; anything unreferenced for two weeks goes. */
  function tidy(target: EditTarget) {
    if (!tidying.get(target.dir)?.running) {
      tidying.set(target.dir, { running: true, finishedAt: null, error: null });
      void alone(target, () => run(target, ["gc", "--quiet"], { timeoutMs: 6 * 60 * 60_000 }))
        .then(() => tidying.set(target.dir, { running: false, finishedAt: new Date().toISOString(), error: null }))
        .catch((error) => tidying.set(target.dir, { running: false, finishedAt: new Date().toISOString(), error: error instanceof Error ? error.message : String(error) }));
    }
    return tidyState(target.dir);
  }
  const tidyState = (dir: string) => tidying.get(dir) || { running: false, finishedAt: null, error: null };

  return { createBranch, deleteBranch, renameBranch, setDefault, createTag, deleteTag, revert, restoreFile, tidy, tidyState };
}
