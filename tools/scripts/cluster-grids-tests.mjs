#!/usr/bin/env node
// Grids: formulas, references that move with rows, columns and sheets, and
// live edits from two people at once ending in the same grid.
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync } from "node:fs";

// The shared sources import each other as .js; run them from .ts here.
const sharedGrid = new URL("../../packages/shared/src/", import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`
export async function resolve(specifier, context, next) {
  // @cluster/shared straight from source, so these checks need no build.
  if (specifier === "@cluster/shared") return { shortCircuit: true, url: "${sharedGrid}index.ts" };
  try { return await next(specifier, context); }
  catch (error) {
    if (specifier.startsWith(".") && specifier.endsWith(".js")) return next(specifier.slice(0, -3) + ".ts", context);
    throw error;
  }
}`)}`, import.meta.url);

const formula = await import("../../packages/shared/src/grid-formula.ts");
const grid = await import("../../packages/shared/src/grid-document.ts");
const {
  evaluateGridFormula, gridColumnName, gridColumnIndex, parseGridInput, shiftGridFormula, offsetGridFormula, renameGridSheetInFormula,
  dropGridSheetFromFormula, tokenizeGridFormula, gridDateSerial,
} = formula;
const {
  GridCalculator, applyGridOps, applyGridOp, transformGridOps, parseGridDocument, emptyGridDocument, cleanGridOp, formatGridValue,
  gridPlainText, gridSheetToDelimited, parseDelimitedText, gridCellKey,
} = grid;

const edits = await import("../../packages/shared/src/grid-edits.ts");

let passed = 0;
function check(name, run) { run(); passed += 1; console.log(`PASS ${name}`); }

/** A one-sheet grid from { A1: "raw" } pairs. */
function sheetOf(cells, name = "Sheet 1") {
  const doc = emptyGridDocument();
  doc.sheets[0].name = name;
  for (const [address, raw] of Object.entries(cells)) {
    const match = /^([A-Z]+)(\d+)$/.exec(address);
    doc.sheets[0].cells[gridCellKey(Number(match[2]) - 1, gridColumnIndex(match[1]))] = { v: raw };
  }
  return doc;
}
function valueOf(doc, address, sheet = 0) {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  return new GridCalculator(doc, new Date(2026, 11, 27, 12)).value(doc.sheets[sheet].id, Number(match[2]) - 1, gridColumnIndex(match[1]));
}
function showOf(doc, address, sheet = 0) {
  const match = /^([A-Z]+)(\d+)$/.exec(address);
  return new GridCalculator(doc).display(doc.sheets[sheet].id, Number(match[2]) - 1, gridColumnIndex(match[1]));
}

check("column names run A to Z, then AA", () => {
  assert.equal(gridColumnName(0), "A");
  assert.equal(gridColumnName(25), "Z");
  assert.equal(gridColumnName(26), "AA");
  assert.equal(gridColumnName(701), "ZZ");
  assert.equal(gridColumnIndex("AA"), 26);
  assert.equal(gridColumnIndex("zz"), 701);
});

check("typed values read as numbers, percents, money, dates and text", () => {
  assert.deepEqual(parseGridInput("1,200.5"), { kind: "number", value: 1200.5, format: null });
  assert.deepEqual(parseGridInput("12%"), { kind: "number", value: 0.12, format: "percent" });
  assert.deepEqual(parseGridInput("$4.50"), { kind: "number", value: 4.5, format: "currency" });
  assert.deepEqual(parseGridInput("-3"), { kind: "number", value: -3, format: null });
  assert.equal(parseGridInput("2026-12-27").kind, "number");
  assert.equal(parseGridInput("2026-02-30").kind, "text");
  assert.deepEqual(parseGridInput("'123"), { kind: "text", value: "123" });
  assert.deepEqual(parseGridInput("TRUE"), { kind: "boolean", value: true });
  assert.equal(parseGridInput("=A1").kind, "formula");
  assert.equal(parseGridInput("  ").kind, "blank");
});

check("tokens give the formula back exactly", () => {
  for (const text of ["SUM(A1:B2, 'My Sheet'!C3) * 2", "IF(A1>=10,\"big \"\"one\"\"\",\"small\")", "A:A+1:1", "$A$1&Sheet2!$B4"]) {
    assert.equal(tokenizeGridFormula(text).map((token) => token.text).join(""), text);
  }
});

check("arithmetic follows spreadsheet precedence", () => {
  const doc = sheetOf({ A1: "=1+2*3", A2: "=-2^2", A3: "=2^3^2", A4: "=10/4", A5: "=50%*10", A6: "=\"a\"&1&TRUE", A7: "=1/0", A8: "=(1+2)*3" });
  assert.equal(valueOf(doc, "A1"), 7);
  assert.equal(valueOf(doc, "A2"), 4);
  assert.equal(valueOf(doc, "A3"), 64);
  assert.equal(valueOf(doc, "A4"), 2.5);
  assert.equal(valueOf(doc, "A5"), 5);
  assert.equal(valueOf(doc, "A6"), "a1TRUE");
  assert.deepEqual(valueOf(doc, "A7"), { error: "#DIV/0!" });
  assert.equal(valueOf(doc, "A8"), 9);
});

check("references, ranges and the common functions", () => {
  const doc = sheetOf({
    A1: "3", A2: "4", A3: "hello", A4: "5", B1: "=SUM(A1:A4)", B2: "=AVERAGE(A1:A4)", B3: "=COUNT(A:A)", B4: "=COUNTA(A1:A4)", B5: "=MAX(A1:A4)-MIN(A1:A4)",
    B6: "=IF(A1>2,\"yes\",\"no\")", B7: "=ROUND(2.675,2)", B8: "=SUMIF(A1:A4,\">3\")", B9: "=COUNTIF(A1:A4,\"h*\")", B10: "=UPPER(A3)&LEN(A3)",
    B11: "=IFERROR(1/0,\"none\")", B12: "=A1+A3", B13: "=MEDIAN(A1,A2,A4)", B14: "=AND(A1>1,A2>1)", B15: "=TEXT(0.256,\"0.0%\")",
  });
  assert.equal(valueOf(doc, "B1"), 12);
  assert.equal(valueOf(doc, "B2"), 4);
  assert.equal(valueOf(doc, "B3"), 3);
  assert.equal(valueOf(doc, "B4"), 4);
  assert.equal(valueOf(doc, "B5"), 2);
  assert.equal(valueOf(doc, "B6"), "yes");
  assert.equal(valueOf(doc, "B7"), 2.68);
  assert.equal(valueOf(doc, "B8"), 9);
  assert.equal(valueOf(doc, "B9"), 1);
  assert.equal(valueOf(doc, "B10"), "HELLO5");
  assert.equal(valueOf(doc, "B11"), "none");
  assert.deepEqual(valueOf(doc, "B12"), { error: "#VALUE!" });
  assert.equal(valueOf(doc, "B13"), 4);
  assert.equal(valueOf(doc, "B14"), true);
  assert.equal(valueOf(doc, "B15"), "25.6%");
});

check("lookups find exact and sorted matches", () => {
  const doc = sheetOf({
    A1: "apple", B1: "1.5", A2: "banana", B2: "0.25", A3: "cherry", B3: "4",
    D1: "0", E1: "F", D2: "60", E2: "D", D3: "70", E3: "C", D4: "90", E4: "A",
    C1: "=VLOOKUP(\"banana\",A1:B3,2,FALSE)", C2: "=VLOOKUP(75,D1:E4,2)", C3: "=INDEX(A1:B3,3,2)", C4: "=MATCH(\"cherry\",A1:A3,0)",
    C5: "=XLOOKUP(\"kiwi\",A1:A3,B1:B3,\"missing\")", C6: "=VLOOKUP(\"kiwi\",A1:B3,2,FALSE)",
  });
  assert.equal(valueOf(doc, "C1"), 0.25);
  assert.equal(valueOf(doc, "C2"), "C");
  assert.equal(valueOf(doc, "C3"), 4);
  assert.equal(valueOf(doc, "C4"), 3);
  assert.equal(valueOf(doc, "C5"), "missing");
  assert.deepEqual(valueOf(doc, "C6"), { error: "#N/A" });
});

check("dates count days, and TODAY is the calculation's day", () => {
  const doc = sheetOf({ A1: "2026-12-25", A2: "=A1+7", A3: "=YEAR(A2)&\"-\"&MONTH(A2)&\"-\"&DAY(A2)", A4: "=TODAY()", A5: "=DAYS(A4,A1)" });
  assert.equal(valueOf(doc, "A1"), gridDateSerial(2026, 12, 25));
  assert.equal(valueOf(doc, "A3"), "2027-1-1");
  assert.equal(valueOf(doc, "A5"), 2);
  assert.equal(showOf(doc, "A1"), "2026-12-25");
  assert.equal(formatGridValue(gridDateSerial(2027, 1, 1), { fmt: "date" }), "2027-01-01");
});

check("circular references and unknown names are errors, not hangs", () => {
  const doc = sheetOf({ A1: "=B1", B1: "=A1+1", C1: "=NOPE(1)", D1: "=SUM(", E1: "=Missing!A1" });
  assert.deepEqual(valueOf(doc, "A1"), { error: "#CYCLE!" });
  assert.deepEqual(valueOf(doc, "C1"), { error: "#NAME?" });
  assert.deepEqual(valueOf(doc, "D1"), { error: "#NAME?" });
  assert.deepEqual(valueOf(doc, "E1"), { error: "#REF!" });
});

check("a chain thousands of rows long still adds up", () => {
  const cells = { A1: "1" };
  for (let row = 2; row <= 5000; row += 1) cells[`A${row}`] = `=A${row - 1}+1`;
  const doc = sheetOf(cells);
  doc.sheets[0].rows = 6000;
  assert.equal(valueOf(doc, "A5000"), 5000);
});

check("other sheets are reached by name, quoted when they have spaces", () => {
  const doc = sheetOf({ A1: "=SUM('Q1 Sales'!A1:A2)+Totals!B2" });
  const add = applyGridOps(doc, [{ op: "addSheet", id: "q1", name: "Q1 Sales" }, { op: "addSheet", id: "tot", name: "Totals" },
    { op: "cells", sheet: "q1", cells: { [gridCellKey(0, 0)]: { v: "10" }, [gridCellKey(1, 0)]: { v: "5" } } },
    { op: "cells", sheet: "tot", cells: { [gridCellKey(1, 1)]: { v: "100" } } }]).doc;
  assert.equal(valueOf(add, "A1"), 115);
});

check("inserting and deleting rows moves the references that point at them", () => {
  assert.equal(shiftGridFormula("SUM(A1:A5)+B3", "Sheet 1", { sheet: "Sheet 1", axis: "row", at: 2, count: 2 }), "SUM(A1:A7)+B5");
  assert.equal(shiftGridFormula("SUM(A1:A5)+B3", "Sheet 1", { sheet: "Sheet 1", axis: "row", at: 2, count: -1 }), "SUM(A1:A4)+#REF!");
  assert.equal(shiftGridFormula("Other!A3", "Sheet 1", { sheet: "Other", axis: "row", at: 0, count: 1 }), "Other!A4");
  assert.equal(shiftGridFormula("A3", "Sheet 1", { sheet: "Other", axis: "row", at: 0, count: 1 }), "A3");
  assert.equal(shiftGridFormula("SUM(B:D)", "S", { sheet: "S", axis: "col", at: 1, count: -1 }), "SUM(B:C)");
  assert.equal(shiftGridFormula("$C$2", "S", { sheet: "S", axis: "col", at: 0, count: 1 }), "$D$2");
});

check("copying a formula moves its relative references only", () => {
  assert.equal(offsetGridFormula("A1+$B$1+C$1+$D1", 2, 1), "B3+$B$1+D$1+$D3");
  assert.equal(offsetGridFormula("A1", -1, 0), "#REF!");
  assert.equal(offsetGridFormula("SUM(A1:A3)", 0, 2), "SUM(C1:C3)");
});

check("renaming or deleting a sheet rewrites the formulas that name it", () => {
  assert.equal(renameGridSheetInFormula("Data!A1+data!B2", "S", "Data", "Raw data"), "'Raw data'!A1+'Raw data'!B2");
  assert.equal(dropGridSheetFromFormula("Data!A1+1", "S", "Data"), "#REF!+1");
  let doc = sheetOf({ A1: "=Data!A1" });
  doc = applyGridOps(doc, [{ op: "addSheet", id: "d", name: "Data" }, { op: "renameSheet", sheet: "d", name: "Raw" }]).doc;
  assert.equal(doc.sheets[0].cells[gridCellKey(0, 0)].v, "=Raw!A1");
  doc = applyGridOps(doc, [{ op: "deleteSheet", sheet: "d" }]).doc;
  assert.equal(doc.sheets[0].cells[gridCellKey(0, 0)].v, "=#REF!");
});

check("row inserts move cells, sizes and the frozen header", () => {
  let doc = sheetOf({ A1: "head", A2: "x", A3: "=A2" });
  doc.sheets[0].rowHeights = { 1: 40 };
  doc = applyGridOps(doc, [{ op: "freeze", sheet: "s1", rows: 1, cols: 0 }, { op: "insert", sheet: "s1", axis: "row", at: 1, count: 2 }]).doc;
  const sheet = doc.sheets[0];
  assert.equal(sheet.cells[gridCellKey(3, 0)].v, "x");
  assert.equal(sheet.cells[gridCellKey(4, 0)].v, "=A4");
  assert.deepEqual(sheet.rowHeights, { 3: 40 });
  assert.equal(sheet.freeze.rows, 1);
  assert.equal(sheet.rows, 202);
});

check("two people editing at once end with the same grid", () => {
  const base = sheetOf({ A1: "1", A2: "2", A3: "3", B1: "=SUM(A1:A3)" });
  // Ana inserts a row above row 2; Ben, not yet knowing, types in A3 and adds a formula.
  const ana = [{ op: "insert", sheet: "s1", axis: "row", at: 1, count: 1 }];
  const ben = [{ op: "cells", sheet: "s1", cells: { [gridCellKey(2, 0)]: { v: "30" }, [gridCellKey(3, 1)]: { v: "=A3*2" } } }];
  const server = applyGridOps(base, ana);
  const benMoved = transformGridOps(ben, server.applied);
  const final = applyGridOps(server.doc, benMoved).doc;
  assert.equal(final.sheets[0].cells[gridCellKey(3, 0)].v, "30");
  assert.equal(final.sheets[0].cells[gridCellKey(4, 1)].v, "=A4*2");
  assert.equal(final.sheets[0].cells[gridCellKey(0, 1)].v, "=SUM(A1:A4)");
  // Ben's client applies Ana's op over his own and agrees.
  const benLocal = applyGridOps(applyGridOps(base, server.applied).doc, benMoved).doc;
  assert.deepEqual(benLocal, final);
});

check("an edit to a deleted sheet or deleted rows is dropped", () => {
  const base = sheetOf({ A1: "1" });
  const withSheet = applyGridOps(base, [{ op: "addSheet", id: "x", name: "Extra" }]).doc;
  const gone = applyGridOps(withSheet, [{ op: "deleteSheet", sheet: "x" }]);
  assert.deepEqual(transformGridOps([{ op: "cells", sheet: "x", cells: { "0:0": { v: "hi" } } }], gone.applied), []);
  const deleted = applyGridOps(base, [{ op: "delete", sheet: "s1", axis: "row", at: 0, count: 3 }]);
  assert.deepEqual(transformGridOps([{ op: "cells", sheet: "s1", cells: { "1:0": { v: "lost" } } }], deleted.applied)[0].cells, {});
  assert.equal(applyGridOp(base, { op: "deleteSheet", sheet: "s1" }), null, "the last sheet stays");
});

check("ops from outside are checked before they touch a grid", () => {
  assert.equal(cleanGridOp({ op: "cells", sheet: "../x", cells: {} }), null);
  assert.equal(cleanGridOp({ op: "explode" }), null);
  const cleaned = cleanGridOp({ op: "cells", sheet: "s1", cells: { "0:0": { v: "x", s: { b: true, color: "red", fill: "#FF0000", evil: 1 } }, "bad": { v: "y" } } });
  assert.deepEqual(cleaned, { op: "cells", sheet: "s1", cells: { "0:0": { v: "x", s: { b: true, fill: "#ff0000" } } } });
  const doc = parseGridDocument("{\"sheets\":[{\"id\":\"a\",\"name\":\"A\",\"rows\":5,\"cols\":5,\"cells\":{\"9:9\":{\"v\":\"outside\"},\"1:1\":{\"v\":\"in\"}}}]}");
  assert.deepEqual(Object.keys(doc.sheets[0].cells), ["1:1"]);
  assert.equal(parseGridDocument("not json").sheets.length, 1);
});

check("styles merge, and clearing a cell's text keeps its look", () => {
  let doc = sheetOf({ A1: "5" });
  doc = applyGridOps(doc, [{ op: "cells", sheet: "s1", cells: { "0:0": { s: { b: true, fmt: "currency" } } } }]).doc;
  assert.equal(showOf(doc, "A1"), "$5.00");
  doc = applyGridOps(doc, [{ op: "cells", sheet: "s1", cells: { "0:0": { v: null, s: { fill: "#00ff00" } } } }]).doc;
  assert.deepEqual(doc.sheets[0].cells["0:0"], { s: { b: true, fill: "#00ff00", fmt: "currency" } });
  doc = applyGridOps(doc, [{ op: "cells", sheet: "s1", cells: { "0:0": { s: null } } }]).doc;
  assert.equal(doc.sheets[0].cells["0:0"], undefined);
});

check("CSV goes out and comes back", () => {
  const doc = sheetOf({ A1: "name", B1: "note", A2: "Ana", B2: "says \"hi\", twice", A3: "=1+1" });
  const csv = gridSheetToDelimited(new GridCalculator(doc), "s1");
  assert.equal(csv, "name,note\r\nAna,\"says \"\"hi\"\", twice\"\r\n2,");
  assert.deepEqual(parseDelimitedText(csv), [["name", "note"], ["Ana", "says \"hi\", twice"], ["2", ""]]);
  assert.deepEqual(parseDelimitedText("a\tb\n1\t2\n"), [["a", "b"], ["1", "2"]]);
  assert.equal(gridPlainText(doc), "Sheet 1 name note Ana says \"hi\", twice");
});

// ----- The server's live grid -----
const { registerGridLiveRoutes } = await import("../../apps/server/src/domains/library/grid-live-routes.ts");
const { gridToXlsx } = await import("../../apps/server/src/domains/library/grid-xlsx.ts");
const { xlsxToGrid, delimitedToGrid } = await import("../../apps/server/src/domains/library/grid-import.ts");

function liveServer(body) {
  const routes = new Map();
  const sent = [];
  const item = { id: "g1", type: "grid", title: "Budget", body, revision: 1, status: "active" };
  const app = { get: (path, handler) => routes.set(`GET ${path}`, handler), post: (path, handler) => routes.set(`POST ${path}`, handler), addHook: () => undefined };
  const prisma = {
    libraryItem: {
      findUnique: async ({ where, select }) => where.id === item.id ? (select ? Object.fromEntries(Object.keys(select).map((key) => [key, item[key]])) : { ...item }) : null,
      update: async ({ data }) => { Object.assign(item, { ...data, revision: item.revision + 1 }); return { revision: item.revision }; },
    },
    libraryVersion: { findFirst: async () => null },
  };
  registerGridLiveRoutes({ app, prisma, getCurrentUser: async () => ({ id: "u1" }), enforceCollaborationResourceAccess: async () => true, collaborationRuntime: { sendToRoom: (...args) => { sent.push(args); return 1; } } });
  const reply = () => { const out = { status: 200, headers: {}, body: undefined, code(value) { out.status = value; return out; }, header(key, value) { out.headers[key] = value; return out; }, send(value) { out.body = value; return out; } }; return out; };
  const call = async (method, path, params, payload, query) => {
    const response = reply();
    const result = await routes.get(`${method} ${path}`)({ params, body: payload, query }, response);
    return { status: response.status, body: response.body ?? result, headers: response.headers };
  };
  return { call, sent, item };
}

await (async () => {
  const server = liveServer(null);
  const opened = await server.call("GET", "/api/library/:id/grid", { id: "g1" });
  assert.equal(opened.body.seq, 0);
  assert.equal(opened.body.doc.sheets.length, 1);
  const sheet = opened.body.doc.sheets[0].id;
  // Two people send at once, both against the version they opened.
  const ana = await server.call("POST", "/api/library/:id/grid", { id: "g1" }, { clientId: "ana", editId: "a1", baseSeq: 0, ops: [{ op: "insert", sheet, axis: "row", at: 0, count: 1 }] });
  const ben = await server.call("POST", "/api/library/:id/grid", { id: "g1" }, { clientId: "ben", editId: "b1", baseSeq: 0, ops: [{ op: "cells", sheet, cells: { "0:0": { v: "Rent" } } }] });
  assert.equal(ana.body.seq, 1);
  assert.equal(ben.body.seq, 2);
  assert.deepEqual(ben.body.ops[0].cells, { "1:0": { v: "Rent" } }, "Ben's cell moved down under Ana's new row");
  const again = await server.call("POST", "/api/library/:id/grid", { id: "g1" }, { clientId: "ben", editId: "b1", baseSeq: 0, ops: [{ op: "cells", sheet, cells: { "0:0": { v: "Rent" } } }] });
  assert.equal(again.body.seq, 2, "a retried edit is applied once");
  const missed = await server.call("GET", "/api/library/:id/grid/ops", { id: "g1" }, undefined, { since: "1", epoch: opened.body.epoch });
  assert.deepEqual(missed.body.entries.map((entry) => entry.seq), [2]);
  const stale = await server.call("POST", "/api/library/:id/grid", { id: "g1" }, { clientId: "cy", editId: "c1", epoch: "other-run", baseSeq: 0, ops: [] });
  assert.equal(stale.status, 409, "an edit from before a restart asks for a reload");
  const bad = await server.call("POST", "/api/library/:id/grid", { id: "g1" }, { clientId: "cy", editId: "c2", baseSeq: 2, ops: [{ op: "cells", sheet: "../../etc", cells: {} }] });
  assert.equal(bad.status, 400);
  assert.equal(server.sent.filter(([, , event]) => event === "grid").length, 2, "each new edit went to the room once");
  const xlsx = await server.call("GET", "/api/library/:id/grid/export.xlsx", { id: "g1" });
  assert.equal(xlsx.headers["Content-Type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.ok(Buffer.isBuffer(xlsx.body) && xlsx.body.subarray(0, 2).toString() === "PK");
  passed += 1;
  console.log("PASS the server orders live edits, moves late ones into place and applies retries once");
})();

check("Excel files keep formulas, their results, formats and frozen panes", () => {
  const long = "Quarterly numbers for the whole studio team";
  let doc = sheetOf({ A1: "Item", B1: "Cost", A2: "Rent", B2: "$1,200", A3: "Food", B3: "300.5", B4: "=SUM(B2:B3)", C1: `='${long}'!A1*2` });
  doc = applyGridOps(doc, [{ op: "freeze", sheet: "s1", rows: 1, cols: 0 }, { op: "addSheet", id: "o", name: long }, { op: "cells", sheet: "o", cells: { "0:0": { v: "21" } } },
    { op: "cells", sheet: "s1", cells: { "0:0": { s: { b: true, fill: "#fef9c3" } } } }]).doc;
  const file = gridToXlsx(doc).toString("latin1");
  assert.match(file, /<f>SUM\(B2:B3\)<\/f><v>1500.5<\/v>/);
  // Excel's 31-character limit shortens the sheet's name, and the formula follows it.
  assert.match(file, /<sheet name="Quarterly numbers for the whole" sheetId="2"/);
  assert.match(file, /<f>&apos;Quarterly numbers for the whole&apos;!A1\*2<\/f><v>42<\/v>/);
  assert.match(file, /state="frozen"/);
  assert.match(file, /formatCode="&quot;\$&quot;#,##0.00"/);
  assert.match(file, /<b\/>/);
});

check("an Excel file made from a grid comes back as the same grid", () => {
  let doc = sheetOf({ A1: "Item", B1: "Cost", A2: "Rent", B2: "$1,200", B3: "12%", B4: "=SUM(B2:B3)", C1: "2026-12-27", D1: "'007", E1: "TRUE" });
  doc = applyGridOps(doc, [{ op: "freeze", sheet: "s1", rows: 1, cols: 0 }, { op: "size", sheet: "s1", axis: "col", sizes: { 0: 210 } },
    { op: "cells", sheet: "s1", cells: { "0:0": { s: { b: true, i: true, fill: "#fef9c3", color: "#dc2626", h: "center", wrap: true, bd: "tb" } } } }]).doc;
  const back = xlsxToGrid(gridToXlsx(doc)).doc.sheets[0];
  assert.equal(back.cells["0:0"].v, "Item");
  assert.deepEqual(back.cells["0:0"].s, { b: true, i: true, color: "#dc2626", fill: "#fef9c3", bd: "tb", h: "center", wrap: true });
  assert.equal(back.cells["3:1"].v, "=SUM(B2:B3)");
  assert.equal(back.cells["1:1"].s.fmt, "currency");
  assert.equal(back.cells["2:1"].s.fmt, "percent");
  assert.equal(back.cells["0:2"].v, "2026-12-27");
  assert.equal(back.cells["0:3"].v, "'007");
  assert.equal(back.cells["0:4"].v, "TRUE");
  assert.deepEqual(back.freeze, { rows: 1, cols: 0 });
  assert.equal(back.colWidths["0"], 210);
  const csv = delimitedToGrid("name,score\nAna,10\n", "Scores");
  assert.equal(csv.sheets[0].name, "Scores");
  assert.equal(csv.sheets[0].cells["1:1"].v, "10");
});

check("grids travel in .clo and search by their words", () => {
  const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  assert.match(read("apps/server/src/domains/library/library-clo.ts"), /node\.type === "grid"/);
  assert.match(read("packages/renderer/src/features/library/LibraryWorkspacePage.tsx"), /item\.type === "grid"\) \? \[\{ id: "export-clo"/);
  assert.match(read("apps/server/src/domains/search/search-index-builder.ts"), /GRID_TYPE \? String\(item\.previewText/);
});

// ----- The live session and the edits both apps make -----
check("two live sessions end the same whatever order things arrive in, and undo only undoes your own", () => {
  const start = sheetOf({ A1: "1", A2: "2", A3: "=SUM(A1:A2)" }), id = start.sheets[0].id;
  const server = { doc: start, seq: 0, history: [] };
  const send = (pending, baseSeq) => {
    const ops = transformGridOps(pending.ops, server.history.filter((entry) => entry.seq > baseSeq).flatMap((entry) => entry.ops));
    const result = applyGridOps(server.doc, ops);
    server.doc = result.doc; server.seq += 1;
    const entry = { seq: server.seq, ops: result.applied };
    server.history.push(entry);
    return entry;
  };
  const one = new edits.GridSession(), two = new edits.GridSession();
  for (const session of [one, two]) session.load({ doc: start, title: "Plan", seq: 0, epoch: "e" });
  const at = (row, col, v) => [{ op: "cells", sheet: id, cells: { [gridCellKey(row, col)]: { v } } }];
  one.change([{ op: "insert", sheet: id, axis: "row", at: 0, count: 1 }]);
  two.change(at(1, 0, "20"));
  two.change(at(0, 1, "note"));
  const first = send(one.next(), one.seq), twoSent = two.next();
  assert.equal(two.next(), null, "one edit on its way at a time");
  // Two's edit reaches the server, and its answer arrives before one's edit does.
  const second = send(twoSent, two.seq);
  two.accept(second);
  assert.equal(two.missing, true);
  two.absorb(first.seq, first.ops, undefined, false);
  assert.equal(two.missing, false);
  one.accept(first);
  one.absorb(second.seq, second.ops, undefined, false);
  assert.deepEqual(one.shown, server.doc);
  assert.deepEqual(two.shown, server.doc);
  assert.equal(new GridCalculator(server.doc).value(id, 3, 0), 21);
  // Undo takes back the row, and leaves the other person's 20 alone.
  assert.equal(one.step("undo"), true);
  const undo = send(one.next(), one.seq);
  one.accept(undo); two.absorb(undo.seq, undo.ops, undefined, false);
  assert.deepEqual(one.shown, two.shown);
  assert.equal(new GridCalculator(one.shown).value(id, 2, 0), 21);
  // Turned away by the server: the edit waits and goes again on a fresh copy.
  one.change(at(5, 5, "late")); one.next(); one.giveBack();
  one.load({ doc: server.doc, title: "Plan", seq: server.seq, epoch: "f" });
  assert.equal(one.pending, true);
  one.accept(send(one.next(), one.seq));
  assert.equal(one.shown.sheets[0].cells["5:5"].v, "late");
});

check("paste, sort, fill and totals", () => {
  const doc = sheetOf({ A1: "b", B1: "2", A2: "a", B2: "10", A3: "c", B3: "=B1*2" }), sheet = doc.sheets[0], calc = new GridCalculator(doc);
  const run = (ops, from = doc) => applyGridOps(from, ops).doc.sheets[0].cells;
  const sorted = run(edits.sortGridRows(calc, sheet, { r1: 0, c1: 0, r2: 1, c2: 1 }, 0, false));
  assert.equal(sorted["0:0"].v, "a"); assert.equal(sorted["0:1"].v, "10");
  assert.deepEqual(edits.gridTotalFormula(calc, sheet.id, 3, 1), { formula: "=SUM(B1:B3)", down: true });
  assert.equal(edits.gridTotalFormula(calc, sheet.id, 9, 9), null);
  const filled = run(edits.fillGridCells(sheet, { r1: 0, c1: 1, r2: 1, c2: 1 }, { r1: 0, c1: 1, r2: 4, c2: 1 }));
  assert.equal(filled["3:1"].v, "26");
  const clip = edits.copyGridCells(calc, sheet, { r1: 2, c1: 1, r2: 2, c2: 1 });
  const pasted = edits.pasteGridCells(doc, sheet, { r1: 2, c1: 2, r2: 2, c2: 2 }, clip.text, clip);
  assert.equal(run(pasted.ops)["2:2"].v, "=C1*2");
  // A table from elsewhere makes the sheet wide enough.
  const wide = edits.pasteGridCells(doc, sheet, { r1: 0, c1: 25, r2: 0, c2: 25 }, "x\ty\n1\t2", null);
  const grown = applyGridOps(doc, wide.ops).doc.sheets[0];
  assert.equal(grown.cols, 27); assert.equal(grown.cells["1:26"].v, "2");
  assert.equal(edits.finishGridInput("=SUM(A1:A2"), "=SUM(A1:A2)");
});

console.log(`${passed} grid checks passed`);
