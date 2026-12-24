#!/usr/bin/env node
// Project → Source Control. Files, history, branches, reviews, undo and locks, run against
// real Git where Git LFS is installed. Needs the server build (cd apps/server && npm run build).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { commitGraph, parsePatch } from "../../packages/renderer/src/features/source/source-lines.ts";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const routes = read("apps/server/src/domains/source-control/repository-routes.ts");
const service = read("apps/server/src/domains/source-control/source-control-service.ts");
const panel = read("packages/renderer/src/features/source/SourceControlPanel.tsx");
const reviews = read("packages/renderer/src/features/source/SourceReviews.tsx");
const css = read("packages/renderer/src/features/source/source.css");

let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

check("A diff keeps both sides' line numbers", () => {
  const lines = parsePatch("diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -4,3 +4,4 @@ void Tick()\n one\n-two\n+TWO\n+three\n four\n\\ No newline at end of file\n");
  assert.deepEqual(lines.map((line) => [line.kind, line.old, line.new, line.text]), [["hunk", null, null, "void Tick()"], ["same", 4, 4, "one"], ["del", 5, null, "two"], ["add", null, 5, "TWO"], ["add", null, 6, "three"], ["same", 6, 7, "four"]]);
});
check("A removed line that starts with dashes is still a line, not a header", () => {
  assert.deepEqual(parsePatch("--- a/a\n+++ b/a\n@@ -1 +0,0 @@\n--- old\n").at(-1), { kind: "del", old: 1, new: null, text: "-- old" });
});
check("A merged branch gets its own column and gives it back", () => {
  const rows = commitGraph([{ revision: "m", parents: ["b", "f"] }, { revision: "f", parents: ["a"] }, { revision: "b", parents: ["a"] }, { revision: "a", parents: [] }]);
  assert.deepEqual(rows.map((row) => row.column), [0, 1, 0, 0]);
  assert.deepEqual(rows[0].after, ["b", "f"]);
  assert.deepEqual(rows.at(-1).after, []);
});
check("Two branch tips on one parent sit side by side", () => assert.deepEqual(commitGraph([{ revision: "x", parents: ["a"] }, { revision: "y", parents: ["a"] }, { revision: "a", parents: [] }]).map((row) => row.column), [0, 1, 0]));

check("Every change to a repository needs more than view access", () => {
  const writes = [...routes.matchAll(/app\.(post|put|patch|delete)\([\s\S]*?\n  \}\);/g)].map((match) => match[0]);
  assert.ok(writes.length >= 9, `found ${writes.length}`);
  for (const route of writes) assert.match(route, /"(contribute|manage)"/, route.slice(0, 120));
});
check("New rules reach the reviews that are already open", () => {
  const policy = service.slice(service.indexOf("async function updateBranchPolicy"), service.indexOf("async function validateArtifactLinks"));
  assert.match(policy, /await reviewEligibility\(review\.id\)/);
});
check("Undoing on a protected branch leads to a review of it", () => assert.match(panel, /if \(made\?\.created\) \{ setDraft\(\{ head: made\.branch, base: branch \}\)/));
check("A review can't be approved by the person who opened it", () => { assert.match(reviews, /canContribute && !mine \?/); assert.match(service, /row\.userId !== review\.createdById/); });
check("Every class the screen uses is styled", () => {
  const used = new Set(["SourceBranches", "SourceChanges", "SourceControlPanel", "SourceFiles", "SourceHistory", "SourceReviews", "SourceSettings", "source-parts"].flatMap((name) => [...read(`packages/renderer/src/features/source/${name}.tsx`).matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)].flatMap((match) => (match[1] || match[2]).match(/\bsx-[a-z_-]+[a-z]\b/g) || [])));
  assert.deepEqual([...used].filter((name) => !new RegExp(`\\.${name}(?![\\w-])`).test(css)), []);
});
check("The tab strip never drags the page back up", () => assert.doesNotMatch(read("packages/renderer/src/components/CompactSectionNav.tsx"), /\.scrollIntoView\(/));
check("Queued work is timed in UTC whatever the database is set to", () => assert.match(read("apps/server/src/core/prisma-client.ts"), /-c timezone=UTC/));

if (spawnSync("git", ["lfs", "version"]).status === 0) check("Browsing, history, branches, tags, undo, restore and merging against real Git", () => {
  const run = spawnSync(process.execPath, ["dist/scripts/source-control-check.js"], { cwd: new URL("../../apps/server", import.meta.url), encoding: "utf8", timeout: 240_000 });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`.split("\n").filter((line) => !line.startsWith("PASS")).join("\n"));
});
console.log(`${count} source screen checks passed`);
