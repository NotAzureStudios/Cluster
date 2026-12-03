#!/usr/bin/env node
// Folder manager summary: recursive totals, subfolder rollups, duplicates and stale files.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
const require = createRequire(import.meta.url), ts = require("typescript");
const js = ts.transpileModule(readFileSync("apps/server/src/domains/library/library-folder-summary.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const mod = { exports: {} };
const libraryMimeGroup = (mime, ext) => String(mime || "").startsWith("image/") ? "image" : ext === "zip" ? "archive" : "other";
vm.runInNewContext(js, { module: mod, exports: mod.exports, require: () => ({ libraryMimeGroup }), Date, Map, Set, Math, Number, String, JSON });
const { summarizeLibraryFolder } = mod.exports;
const plain = (value) => JSON.parse(JSON.stringify(value));
const now = Date.parse("2026-12-01T00:00:00Z");
const old = "2026-01-01T00:00:00Z", fresh = "2026-11-30T00:00:00Z";
const rows = [
  { id: "root", parentId: null, type: "folder", title: "Art", updatedAt: fresh },
  { id: "a", parentId: "root", type: "folder", title: "Concepts", updatedAt: fresh, metadata: JSON.stringify({ folderColor: "#ff0000", folderIcon: "image" }) },
  { id: "b", parentId: "a", type: "folder", title: "Old", updatedAt: old },
  { id: "f1", parentId: "root", type: "file", title: "cover.png", sizeBytes: 100, mimeType: "image/png", checksumSha256: "x", updatedAt: fresh },
  { id: "f2", parentId: "a", type: "file", title: "cover copy.png", sizeBytes: 100, mimeType: "image/png", checksumSha256: "x", updatedAt: old },
  { id: "f3", parentId: "b", type: "file", title: "pack.zip", sizeBytes: 900, extension: "zip", checksumSha256: "y", updatedAt: old },
  { id: "n1", parentId: "b", type: "note", title: "Notes", updatedAt: fresh },
  { id: "elsewhere", parentId: null, type: "file", title: "other.png", sizeBytes: 5000, mimeType: "image/png", checksumSha256: "x", updatedAt: fresh },
];
let n = 0;
const check = (name, fn) => { fn(); n++; console.log("PASS " + name); };
const s = plain(summarizeLibraryFolder("root", rows, now));
check("totals are recursive and exclude the folder itself and other folders' files", () => {
  assert.deepEqual(s.totals, { items: 6, files: 4, folders: 2, bytes: 1100 });
});
check("space by kind is sorted by bytes", () => {
  assert.deepEqual(s.byKind.map((k) => [k.kind, k.count, k.bytes]), [["archive", 1, 900], ["image", 2, 200], ["note", 1, 0]]);
});
check("subfolders roll up everything beneath them, with their look", () => {
  assert.equal(s.subfolders.length, 1);
  assert.deepEqual([s.subfolders[0].items, s.subfolders[0].files, s.subfolders[0].bytes, s.subfolders[0].folderColor], [4, 3, 1000, "#ff0000"]);
});
check("duplicates count only copies inside the folder", () => {
  assert.equal(s.duplicates.groups, 1);
  assert.equal(s.duplicates.wastedBytes, 100);
  assert.deepEqual(s.duplicates.top[0].items.map((i) => i.id).sort(), ["f1", "f2"]);
});
check("files untouched for 180+ days are listed oldest first", () => {
  assert.equal(s.stale.count, 2);
  assert.equal(s.stale.bytes, 1000);
});
check("largest skips empty items", () => {
  assert.deepEqual(s.largest.map((i) => i.sizeBytes), [900, 100, 100]);
});
check("cyclic parent data cannot loop forever", () => {
  const cyclic = plain(summarizeLibraryFolder("p", [{ id: "p", parentId: "q", type: "folder", title: "p", updatedAt: fresh }, { id: "q", parentId: "p", type: "folder", title: "q", updatedAt: fresh }], now));
  assert.equal(cyclic.totals.items, 1);
});
console.log(`${n}/${n} folder summary checks passed`);
// Folder grants are additive: stored "none" rows never block, and saving never writes them.
const access = readFileSync("apps/server/src/domains/library/library-access-service.ts", "utf8");
const routes = readFileSync("apps/server/src/domains/library/library-routes.ts", "utf8");
assert.match(access, /if \(rank > 0 && \(!best \|\| rank > best\.rank\)\)/);
assert.match(access, /teamId: \{ in: teamIds \}/);
assert.match(access, /departmentId: \{ in: departmentIds \}/);
assert.match(access, /grantRank >= \(FOLDER_ACCESS_RANK\[effective\] \?\? 0\)/);
assert.match(routes, /permissions\/:kind\/:subjectId/);
const auth = readFileSync("apps/server/src/domains/access/authorization.ts", "utf8");
assert.match(auth, /Allow rules only add/);
assert.doesNotMatch(auth, /isExclusiveAccessAllow/);
assert.match(auth, /rule\.subjectKind === "department"/);
console.log("PASS folder grants and allow rules only add access, for people, teams and departments");
