#!/usr/bin/env node
// Project → Source Control → History opens one file's diff. The server reads it from its
// copy of the repository, for a path the commit recorded, and never runs it as an option.
// Needs the server build (cd apps/server && npm run build).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGitRepositoryRuntime } from "../../apps/server/dist/domains/source-control/git-repository-runtime.js";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const service = read("apps/server/src/domains/source-control/source-control-service.ts");
const routes = read("apps/server/src/domains/source-control/source-control-routes.ts");
const panel = read("packages/renderer/src/features/projects/ProjectChangesPanel.tsx");

let count = 0;
const check = async (label, fn) => { await fn(); count += 1; console.log("PASS", label); };

const root = mkdtempSync(join(tmpdir(), "cluster-patch-"));
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Alex", "-c", "user.email=alex@example.test", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf8" }).trim();
try {
  const work = join(root, "work");
  execFileSync("git", ["init", "-q", "-b", "main", work]);
  writeFileSync(join(work, "Config.ini"), "speed = 4\njump = 2\n");
  git(work, "add", "."); git(work, "commit", "-qm", "Add config");
  writeFileSync(join(work, "Config.ini"), "speed = 6\njump = 2\ndash = true\n");
  writeFileSync(join(work, "Big.txt"), "line\n".repeat(200_000));
  git(work, "add", "."); git(work, "commit", "-qm", "Tune");
  const revision = git(work, "rev-parse", "HEAD");
  const mirror = join(root, "mirrors", "repo-1.git");
  execFileSync("git", ["clone", "-q", "--bare", work, mirror]);
  const runtime = createGitRepositoryRuntime({ repositoriesRoot: join(root, "mirrors"), workspacesRoot: join(root, "workspaces") });

  await check("A file's diff shows the lines the commit changed", async () => {
    const { patch, truncated } = await runtime.readFilePatch({ repositoryId: "repo-1", revision, path: "Config.ini" });
    assert.equal(truncated, false);
    assert.match(patch, /^-speed = 4$/m);
    assert.match(patch, /^\+speed = 6$/m);
    assert.match(patch, /^\+dash = true$/m);
    assert.doesNotMatch(patch, /Big\.txt/);
  });
  await check("Very large diffs are cut short on a line boundary", async () => {
    const { patch, truncated } = await runtime.readFilePatch({ repositoryId: "repo-1", revision, path: "Big.txt" });
    assert.equal(truncated, true);
    assert.ok(Buffer.byteLength(patch) <= 512 * 1024);
    assert.match(patch.split("\n").at(-1), /^\+line$/);
  });
  await check("Only commit ids are accepted as revisions", async () => {
    await assert.rejects(runtime.readFilePatch({ repositoryId: "repo-1", revision: "--output=/tmp/x", path: "Config.ini" }), /Invalid revision/);
    await assert.rejects(runtime.readFilePatch({ repositoryId: "repo-1", revision: "HEAD", path: "Config.ini" }), /Invalid revision/);
  });
  await check("Paths are passed after -- so they can't act as options", async () => {
    const { patch } = await runtime.readFilePatch({ repositoryId: "repo-1", revision, path: "--stat" });
    assert.equal(patch, "");
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}

await check("The server only reads paths the commit recorded, and binary files not at all", () => {
  const fn = service.slice(service.indexOf("async function commitFilePatch"), service.indexOf("async function versionSuggestion"));
  assert.match(fn, /sourceChange\.findFirst\(\{ where: \{ repositoryId, commitId, path: filePath \}/);
  assert.match(fn, /if \(change\.binary\) return/);
  assert.match(fn, /path: change\.path, previousPath: change\.previousPath/);
});
await check("Viewing a diff needs view access to the project", () => {
  const route = routes.slice(routes.indexOf('"/api/projects/:projectId/source-control/commits/:commitId/patch"'), routes.indexOf('"/api/projects/:projectId/source-control/sync"'));
  assert.match(route, /projectSourceContext\(deps, request, reply, projectId, "view"\)/);
});
await check("History opens a file's diff in place", () => {
  assert.match(panel, /source-control\/commits\/\$\{commit\.id\}\/patch\?\$\{query\}/);
  assert.match(panel, /<SourcePatch state=\{patches\[key\]\} \/>/);
});

console.log(`${count} source file patch checks passed`);
