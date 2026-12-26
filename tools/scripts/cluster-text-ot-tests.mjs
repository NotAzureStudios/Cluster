import { applyTextOp, composeTextOps, transformTextOps, diffTextOp, transformTextIndex, diffTextOpByLine, rebaseTextOp } from "../../packages/shared/src/text-ot.ts";
import assert from "node:assert/strict";
const rand = (n) => Math.floor(Math.random() * n);
const randomEdit = (doc) => { const s = rand(doc.length + 1), e = s + rand(Math.min(5, doc.length - s) + 1); const ins = ["", "x", "yz", "hello"][rand(4)]; return doc.slice(0, s) + ins + doc.slice(e); };
for (let t = 0; t < 3000; t++) {
  const doc = "The quick brown fox".slice(0, rand(20));
  const a = diffTextOp(doc, randomEdit(doc)), b = diffTextOp(doc, randomEdit(doc));
  const [a2, b2] = transformTextOps(a, b);
  assert.equal(applyTextOp(applyTextOp(doc, a), b2), applyTextOp(applyTextOp(doc, b), a2));
  const c = diffTextOp(applyTextOp(doc, a), randomEdit(applyTextOp(doc, a)));
  assert.equal(applyTextOp(doc, composeTextOps(a, c)), applyTextOp(applyTextOp(doc, a), c));
}
assert.equal(transformTextIndex(5, ["ab", 10]), 7);
assert.equal(transformTextIndex(5, [2, -2, 6]), 3);
assert.equal(transformTextIndex(1, [3, "zz", 5]), 1);
for (let t = 0; t < 1500; t++) {
  const lines = (n) => Array.from({ length: rand(n) }, () => ["a", "bb", "", "ccc", "d"][rand(5)]).join("\n");
  const from = lines(12), to = lines(12);
  assert.equal(applyTextOp(from, diffTextOpByLine(from, to)), to);
}
// Written offline while someone else changed lines above and below: all three survive.
const shared = "one\ntwo\nthree\nfour\n";
const offline = rebaseTextOp(shared, diffTextOp(shared, "one\ntwo\nthree and a half\nfour\n"), "ONE\ntwo\nthree\nFOUR\n");
assert.equal(applyTextOp("ONE\ntwo\nthree\nFOUR\n", offline), "ONE\ntwo\nthree and a half\nFOUR\n");
console.log("text OT: 3000 random convergence + compose checks passed");
