/* Source control against real Git and Git LFS: a managed Unreal repository, a
   clone, non-ASCII asset names, review merges, browsing, history, branches,
   tags, undoing and restoring. Run: npm run -w apps/server source-control:check */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createGitRepositoryRuntime } from "../domains/source-control/git-repository-runtime.js";
import { createRepositoryEditor, type EditTarget } from "../domains/source-control/repository-editor.js";
import { createRepositoryReader } from "../domains/source-control/repository-reader.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-gitrt-"));
const rt = createGitRepositoryRuntime({ repositoriesRoot: path.join(root, "repos"), workspacesRoot: path.join(root, "ws") });
const reader = createRepositoryReader(rt), editor = createRepositoryEditor(rt, reader);
const ok = (cond: unknown, msg: string) => { if (!cond) { console.error("FAIL", msg); process.exitCode = 1; } else console.log("PASS", msg); };
const refuses = async (work: Promise<unknown>, code: string, msg: string) => { const error: any = await work.then(() => null, (reason) => reason); ok(error?.code === code, `${msg} (${error ? `${error.code}: ${error.message}` : "it went through"})`); };

const init = await rt.initializeManagedRepository({ repositoryId: "r1", defaultBranch: "main", projectName: "Azure Archipelago", lfs: true, ignoreTemplate: "unreal" });
ok(init.mirrorState === "ready", "managed Unreal repository initialized with LFS");
const mirror = path.join(root, "repos", "r1.git"), work = path.join(root, "clone");
const git = (...args: string[]) => execFileSync("git", ["-C", work, ...args], { env: { ...process.env, GIT_AUTHOR_NAME: "Alex", GIT_COMMITTER_NAME: "Alex", GIT_AUTHOR_EMAIL: "alex@example.invalid", GIT_COMMITTER_EMAIL: "alex@example.invalid" }, stdio: ["ignore", "pipe", "pipe"] }).toString();
const bare = (...args: string[]) => execFileSync("git", ["--git-dir", mirror, ...args]).toString().trim();
const save = async (name: string, data: string | Buffer) => { await fs.mkdir(path.dirname(path.join(work, name)), { recursive: true }); await fs.writeFile(path.join(work, name), data); };
const commit = (message: string) => { git("add", "-A"); git("commit", "-m", message); return git("rev-parse", "HEAD").trim(); };
ok(bare("show", "main:.gitattributes").includes("*.uasset filter=lfs diff=lfs merge=lfs -text lockable"), ".gitattributes marks uasset lockable");

execFileSync("git", ["clone", "-q", mirror, work]);
git("config", "lfs.storage", path.join(mirror, "lfs"));
git("checkout", "-q", "-b", "feature/hero");
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(80, 1), Buffer.from([0, 0, 0, 0]), Buffer.from("IEND"), Buffer.from([0xae, 0x42, 0x60, 0x82])]);
const head = Buffer.alloc(12); head.writeInt32LE(256, 0); head.writeInt32LE(256, 4); head.writeInt32LE(png.length, 8);
const asset = Buffer.concat([Buffer.alloc(5_000, 7), head, png, Buffer.alloc(900, 9)]);
const names = ["Content/Characters/Hero Mesh.uasset", "Content/Props/Café Table.uasset", "Content/UI/タイトル.umap"];
for (const name of names) await save(name, asset);
await save("Source/Raft.cpp", "int main() {\n  return 0;\n}\n");
const hero = commit("Hero assets");
git("push", "-q", "origin", "feature/hero");
ok(bare("cat-file", "-p", "feature/hero:Content/Characters/Hero Mesh.uasset").startsWith("version https://git-lfs"), "uasset stored as LFS pointer");

/* reviews */
const merge = await rt.evaluateMerge({ repositoryId: "r1", repositoryPath: mirror, sourceBranch: "feature/hero", targetBranch: "main" });
ok(merge.sourceAhead === 1 && !merge.conflicts && merge.filesChanged === 4, "merge evaluation");
const merged = await rt.mergeReview({ repositoryId: "r1", repositoryPath: mirror, sourceBranch: "feature/hero", targetBranch: "main", expectedSourceRevision: merge.sourceRevision, expectedTargetRevision: merge.targetRevision, authorName: "Alex", title: "Hero" });
ok(bare("rev-parse", "main") === merged.mergedRevision && bare("log", "-1", "--format=%P", "main").split(" ").length === 2, "review merged into main with both parents, no checkout");
const stale = await rt.mergeReview({ repositoryId: "r1", repositoryPath: mirror, sourceBranch: "feature/hero", targetBranch: "main", expectedSourceRevision: merge.sourceRevision, expectedTargetRevision: merge.targetRevision, authorName: "Alex", title: "Again" }).catch((error: Error) => error.message);
ok(/Target branch changed/.test(String(stale)), "a merge checked against an older target is refused");

/* A linked repository keeps a mirror; its reviews must find the same branches. */
execFileSync("git", ["clone", "-q", "--mirror", mirror, path.join(root, "repos", "r2.git")]);
ok((await rt.evaluateMerge({ repositoryId: "r2", sourceBranch: "feature/hero", targetBranch: "main" })).sourceRevision === hero, "merge check works on a mirrored remote repository");

/* browsing */
const top = await reader.tree(mirror, "main", "");
ok(top.entries.map((entry) => entry.name).join() === "Content,Source,.gitattributes,.gitignore,README.md", `folders first (${top.entries.map((entry) => entry.name)})`);
const props = await reader.tree(mirror, "main", "Content/Props");
ok(props.entries[0].name === "Café Table.uasset" && props.entries[0].lfs && props.entries[0].size === asset.length && props.entries[0].last?.message === "Hero assets", "large files show their real size and last change");
const code = await reader.file(mirror, "main", "Source/Raft.cpp");
ok(code.text?.includes("return 0;") && !code.binary && code.last?.authorName === "Alex", "text file with its last change");
ok((await reader.file(mirror, "main", names[0])).stored, "large file is on the server");
const chunks: Buffer[] = []; for await (const chunk of (await reader.open(mirror, "main", names[2])).stream()) chunks.push(chunk as Buffer);
ok(Buffer.concat(chunks).equals(asset), "large file downloads whole");
ok((await reader.thumbnail(mirror, "main", names[0]))?.data.equals(png), "thumbnail found inside a uasset");
await refuses(reader.tree(mirror, "main", "Nope"), "SOURCE_FOLDER_NOT_FOUND", "missing folder");
await refuses(reader.file(mirror, "main", "../../etc/passwd"), "SOURCE_PATH_INVALID", "paths can't leave the repository");
await refuses(reader.tree(mirror, "--output=/tmp/x", ""), "SOURCE_REF_NOT_FOUND", "a ref can't be an option");

/* history and differences */
git("fetch", "-q"); git("checkout", "-q", "main"); git("reset", "-q", "--hard", "origin/main");
git("checkout", "-q", "-b", "feature/engine");
await save("Source/Raft.cpp", "int main() {\n  return 1;\n}\n"); const one = commit("Return one");
git("mv", names[1], "Content/Props/Café Table 2.uasset"); const renamed = commit("Rename table\n\nBody line");
git("push", "-q", "origin", "feature/engine");
const history = await reader.log(mirror, { ref: "feature/engine", limit: 2 });
ok(history.more && history.commits.map((row) => row.revision).join() === [renamed, one].join() && history.commits[0].message === "Rename table\n\nBody line", "history of a branch, in pages");
ok((await reader.log(mirror, { ref: "feature/engine", path: "Content/Props/Café Table 2.uasset" })).commits.length === 2, "one file's history follows a rename");
ok((await reader.log(mirror, { search: "return ONE" })).commits[0]?.revision === one && (await reader.log(mirror, { search: one.slice(0, 9) })).commits[0]?.revision === one, "search by words or by revision");
const details = await reader.commit(mirror, renamed);
ok(details.files.length === 1 && details.files[0].changeType === "renamed" && details.files[0].previousPath === names[1], "rename detected");
ok((await reader.commit(mirror, merged.mergedRevision)).files.length === 4, "a merge shows what it brought in");
const first = bare("rev-list", "--max-parents=0", "main");
ok((await reader.commit(mirror, first)).files.length === 3, "the first commit shows its files");
const compared = await reader.compare(mirror, "main", "feature/engine");
ok(compared.ahead === 2 && compared.behind === 0 && compared.files.length === 2 && !compared.conflicts.length, "compare two branches");
const diff = await reader.fileDiff(mirror, { base: compared.mergeBase, head: "feature/engine", path: "Source/Raft.cpp" });
ok(diff.patch.includes("-  return 0;") && diff.patch.includes("+  return 1;"), "line changes");
const moved = await reader.fileDiff(mirror, { base: compared.mergeBase, head: "feature/engine", path: "Content/Props/Café Table 2.uasset", previousPath: names[1] });
ok(moved.binary && moved.before?.size === asset.length && moved.after?.size === asset.length, "asset change shows both sizes, not its pointer");

/* branches and tags */
const target: EditTarget = { dir: mirror, repositoryId: "r1", repositoryPath: mirror, remoteUrl: null, token: null, providerId: null }, by = { name: "Alex", email: "alex@example.invalid" };
await editor.createBranch(target, { name: "fix/water", from: "main" });
await refuses(editor.createBranch(target, { name: "fix/water", from: "main" }), "SOURCE_BRANCH_EXISTS", "a branch name is used once");
await refuses(editor.createBranch(target, { name: "bad name", from: "main" }), "SOURCE_NAME_INVALID", "bad branch name");
await editor.renameBranch(target, { name: "fix/water", newName: "fix/waves" });
await editor.createTag(target, { name: "v0.1", at: "main", message: "First playable", author: by });
const refs = await reader.refs(mirror, "main");
ok(refs.branches.find((branch) => branch.name === "feature/engine")?.ahead === 2 && refs.branches.find((branch) => branch.name === "fix/waves")?.merged && !refs.branches.some((branch) => branch.name === "fix/water"), "ahead counts, merged branches and renames");
ok(refs.tags[0]?.name === "v0.1" && refs.tags[0].revision === merged.mergedRevision && refs.tags[0].subject === "First playable" && refs.tags[0].author === "Alex", `tag with a note (${JSON.stringify(refs.tags[0])})`);
await editor.deleteTag(target, { name: "v0.1" }); await editor.deleteBranch(target, { name: "fix/waves" });
await refuses(editor.deleteBranch(target, { name: "fix/waves" }), "SOURCE_BRANCH_NOT_FOUND", "deleting twice");

/* undoing */
const free = () => undefined, held = () => { throw Object.assign(new Error("held"), { code: "HELD" }); };
const undone = await editor.revert(target, { revision: one, branch: "feature/engine", direct: true, author: by, blocked: free });
ok(undone.branch === "feature/engine" && bare("show", "feature/engine:Source/Raft.cpp").includes("return 0;") && bare("cat-file", "-e", `feature/engine:${"Content/Props/Café Table 2.uasset"}`) === "", "undo one commit and keep the later one");
await refuses(editor.revert(target, { revision: one, branch: "feature/engine", direct: true, author: by, blocked: free }), "SOURCE_REVERT_EMPTY", "undoing twice");
const aside = await editor.revert(target, { revision: merged.mergedRevision, branch: "main", direct: false, author: by, blocked: free });
ok(aside.created && aside.branch.startsWith("undo/") && bare("rev-parse", "main") === merged.mergedRevision && !bare("ls-tree", "-r", "--name-only", aside.branch).includes("Raft.cpp"), "undoing a merge on a protected branch waits on its own branch");
await refuses(editor.revert(target, { revision: one, branch: "feature/hero", direct: true, author: by, blocked: held }), "HELD", "files someone holds stop an undo");
const restored = await editor.restoreFile(target, { path: "Source/Raft.cpp", revision: one, branch: "feature/engine", direct: true, author: by, blocked: free });
ok(restored.branch === "feature/engine" && bare("show", "feature/engine:Source/Raft.cpp").includes("return 1;"), "one file back to an older version");
await editor.restoreFile(target, { path: "Source/Raft.cpp", revision: first, branch: "feature/engine", direct: true, author: by, blocked: free });
ok(!bare("ls-tree", "-r", "--name-only", "feature/engine").includes("Raft.cpp") && bare("ls-tree", "-r", "--name-only", "feature/engine").includes("README.md"), "restoring to before a file existed removes only it");

/* the same against a linked repository: the change reaches the remote */
const linked: EditTarget = { ...target, dir: path.join(root, "repos", "r2.git"), repositoryId: "r2" };
ok((await editor.createBranch(linked, { name: "local/one", from: "main" })).name === "local/one", "branch in a second repository");

/* space */
const usage = await reader.usage(mirror, "main");
ok(usage.lfsFiles === 1 && usage.lfsBytes === asset.length && usage.largest[0].size === asset.length && usage.types[0].type === "uasset", "what the repository holds");
editor.tidy(target);
for (let index = 0; index < 100 && editor.tidyState(mirror).running; index += 1) await new Promise((resolve) => setTimeout(resolve, 100));
ok(!editor.tidyState(mirror).running && !editor.tidyState(mirror).error && bare("fsck", "--no-dangling") === "", "tidied and still sound");

const local = await rt.readLocalHistory({ repositoryId: "r1", repositoryPath: mirror, defaultBranch: "main", detailed: 5 });
ok(local.defaultBranch === "main" && local.commits[0]?.revision === merged.mergedRevision && Object.values(local.changes).flat().some((row) => row.path === names[2]), "history reaches Cluster's index, non-ASCII paths included");
await fs.rm(root, { recursive: true, force: true });
