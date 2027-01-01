// Pages scanned as JBIG2, fax or JPEG 2000: they stay readable when a file from outside is
// cleaned, and the words on them can be searched. All three samples hold the same invoice.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."), require = createRequire(import.meta.url);
const server = (file) => require(path.join(root, "apps/server/dist", file)), sample = (name) => path.join(root, "tools/fixtures/scanned-pdf", `${name}.pdf`);
const { openPdf, drawPdfPage } = server("core/pdf-pages.js"), { cleanFile } = server("core/file-cleaning.js"), { readScannedPages } = server("domains/library/library-picture-search.js");
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "scanned-pdf-")), at = (name) => path.join(folder, name);
let passed = 0;
const check = async (label, run) => { await run(); passed += 1; console.log("PASS", label); };
const ink = async (file) => {
  const source = await openPdf(fs.readFileSync(file)), { canvas } = await drawPdfPage(await source.document.getPage(1), 1100), { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
  await source.close();
  let dark = 0; for (let index = 0; index < data.length; index += 4) if (data[index] < 128) dark += 1;
  return dark;
};
const words = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, "");

for (const name of ["jbig2", "fax", "jpeg2000"]) await check(`a ${name} scan is still readable after cleaning`, async () => {
  await cleanFile(sample(name), at(`${name}.pdf`), "application/pdf");
  const before = await ink(sample(name)), after = await ink(at(`${name}.pdf`));
  assert.ok(before > 2000, `the sample itself draws (${before})`);
  assert.ok(Math.abs(after - before) < before / 3, `${before} dark pixels before, ${after} after`);
});
await check("the words on a scanned page are read", async () => {
  const text = words(await readScannedPages(sample("jbig2")));
  assert.match(text, /lighthouselensrepair/); assert.match(text, /20447/);
});
await check("typed pages aren't read a second time, and scanned ones beside them are", async () => {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const mixed = await PDFDocument.create(), font = await mixed.embedFont(StandardFonts.Helvetica);
  mixed.addPage([612, 792]).drawText("This page was typed: harbor budget for the spring build.", { x: 72, y: 700, size: 14, font });
  const [scan] = await mixed.copyPages(await PDFDocument.load(fs.readFileSync(sample("fax"))), [0]); mixed.addPage(scan);
  fs.writeFileSync(at("mixed.pdf"), await mixed.save());
  const text = words(await readScannedPages(at("mixed.pdf")));
  assert.match(text, /lighthouselensrepair/); assert.doesNotMatch(text, /harborbudget/);
});
await check("a file that isn't really a PDF has no words, and isn't an error", async () => {
  fs.writeFileSync(at("broken.pdf"), "%PDF-1.7\nnot a pdf"); assert.equal(await readScannedPages(at("broken.pdf")), "");
});
await check("the web app's PDF viewers ask for the same decoders, and the build ships them", () => {
  const parts = fs.readFileSync(path.join(root, "packages/renderer/src/features/viewer/pdf-parts.ts"), "utf8");
  const folders = [...parts.matchAll(/\/assets\/pdfjs\/(\w+)\//g)].map((match) => match[1]);
  assert.deepEqual(folders, ["wasm", "iccs"]);
  for (const name of folders) assert.ok(fs.existsSync(path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), name)), name);
  for (const file of ["viewer/UnifiedPdfViewer.tsx", "sharing/SharePdf.tsx"]) { const source = fs.readFileSync(path.join(root, "packages/renderer/src/features", file), "utf8"); assert.equal(source.match(/getDocument\(\{/g).length, source.match(/getDocument\(\{ \.\.\.PDF_PARTS/g).length, file); }
});
fs.rmSync(folder, { recursive: true, force: true });
console.log(`${passed} scanned PDF checks passed`);
process.exit(0);
