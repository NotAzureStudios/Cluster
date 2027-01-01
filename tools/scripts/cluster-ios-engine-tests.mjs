#!/usr/bin/env node
/* The code the iPhone app runs for grids, decks and forms: built from what's in
   the repository now, and working where there's nothing but the language itself. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const root = path.resolve(import.meta.dirname, "../..");
process.stdout.write(execFileSync(process.execPath, [path.join(root, "tools/scripts/build-ios-engine.mjs"), "--check"], { encoding: "utf8" }));
// No window, no console, no timers: what JavaScriptCore gives the app.
const context = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(root, "apps/ios/Cluster/Resources/engine.js"), "utf8"), context);
const Engine = vm.runInContext("Engine", context);

const grid = Engine.grid();
grid.load(JSON.stringify({ title: "Budget", seq: 0, epoch: "e", doc: { version: 1, sheets: [{ id: "s1", name: "Sheet 1", rows: 200, cols: 26, cells: { "0:0": { v: "12.5" }, "1:0": { v: "$30" } } }] } }));
assert.equal(grid.type("s1", 2, 0, "=SUM(A1:A2"), true);
const cells = JSON.parse(grid.cells("s1", 0, 0, 9, 9));
assert.deepEqual(cells.map((cell) => cell.text), ["12.5", "$30.00", "42.5"]);
assert.equal(JSON.parse(grid.summary("s1", { r1: 0, c1: 0, r2: 1, c2: 0 })).sum, 42.5);
const sent = JSON.parse(grid.next("phone"));
assert.equal(sent.baseSeq, 0);
assert.equal(JSON.parse(grid.next("phone")).editId, sent.editId, "asking again gives the edit on its way");
grid.accept(JSON.stringify({ seq: 1, ops: sent.ops }));
assert.equal(grid.next("phone"), "");
assert.equal(grid.absorb(JSON.stringify({ title: "Plan", entries: [{ seq: 2, clientId: "web", ops: [{ op: "cells", sheet: "s1", cells: { "0:0": { v: "1" } } }] }] }), "phone"), true);
assert.equal(JSON.parse(grid.cell("s1", 2, 0)).text, "31");
assert.equal(JSON.parse(grid.state()).title, "Plan");
assert.equal(grid.step("undo"), true);
assert.equal(JSON.parse(grid.cell("s1", 2, 0)).raw, "");

const deck = JSON.parse(Engine.deckOpen(""));
assert.equal(deck.slides.length, 1);
const laid = JSON.parse(Engine.deckLayout(JSON.stringify(deck), deck.slides[0].id, "two-column"));
assert.equal(laid.slides[0].elements.length, 3);

const parts = JSON.parse(Engine.formParts());
assert.ok(parts.types.length > 10 && parts.templates.length > 3);
const fields = [JSON.parse(Engine.formField(JSON.stringify(parts.ready[0])))];
const done = JSON.parse(Engine.formFinish(JSON.stringify(fields)));
assert.equal(done.problem, null);
assert.equal(done.fields[0].id, "what_should_we_call_you");
console.log("The iPhone app's engine works on its own.");
