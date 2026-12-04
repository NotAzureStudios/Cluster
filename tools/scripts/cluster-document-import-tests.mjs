// Document import: .docx/.md/.txt to Note markdown, zip caps, Google Docs links,
// and the routes that use them. The docx is built here; no fixtures, no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { documentToNote, docxToNote, googleDocId, NOTE_IMPORT_EXTENSIONS, readZipEntries } from "../../apps/server/src/domains/library/document-import.ts";

function crc32(buffer) {
  let crc = ~0;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return ~crc >>> 0;
}

function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflateRawSync(raw);
    const nameBytes = Buffer.from(name);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
    head.writeUInt32LE(crc32(raw), 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(nameBytes.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(crc32(raw), 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(raw.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(head, nameBytes, data);
    central.push(entry, nameBytes);
    offset += head.length + nameBytes.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(central.length / 2, 8); end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const para = (style, runs, extra = "") => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${extra}</w:pPr>${runs}</w:p>`;
const run = (text, props = "") => `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const list = (numId) => `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>`;

const docx = zip({
  "[Content_Types].xml": "<Types/>",
  "word/styles.xml": `<w:styles ${W}>
    <w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>
    <w:style w:styleId="Title"><w:name w:val="Title"/></w:style>
    <w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
    <w:style w:styleId="Heading4"><w:name w:val="heading 4"/></w:style>
    <w:style w:styleId="Quote"><w:name w:val="Quote"/></w:style>
  </w:styles>`,
  "word/numbering.xml": `<w:numbering ${W}>
    <w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
    <w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>
    <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
    <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
  </w:numbering>`,
  "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId9" Type="hyperlink" Target="https://example.com/brief" TargetMode="External"/>
    <Relationship Id="rId10" Type="hyperlink" Target="javascript:alert(1)" TargetMode="External"/>
  </Relationships>`,
  "docProps/core.xml": '<cp:coreProperties xmlns:cp="c" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Pitch Brief</dc:title></cp:coreProperties>',
  "word/document.xml": `<w:document ${W}><w:body>
    ${para("Title", run("Launch Plan"))}
    ${para("Heading1", run("Goals"))}
    ${para("Heading4", run("Deep heading"))}
    ${para("", run("Bold", "<w:b/>") + run(" and ") + run("italic", "<w:i/>") + run(" &amp; ") + run("red", '<w:color w:val="FF0000"/>') + run(" big", '<w:sz w:val="40"/>') + run(" marked", '<w:highlight w:val="yellow"/>') + run(" gone", "<w:strike/>"))}
    ${para("", run("line one") + "<w:r><w:br/></w:r>" + run("line two"))}
    ${para("", run("Bullet A"), list(1))}
    ${para("", run("Bullet B"), list(1))}
    ${para("", run("First"), list(2))}
    ${para("", run("Second"), list(2))}
    ${para("Quote", run("Ship it."))}
    ${para("", `<w:hyperlink r:id="rId9">${run("the brief")}</w:hyperlink>` + `<w:hyperlink r:id="rId10">${run("unsafe")}</w:hyperlink>`)}
    <w:tbl><w:tr><w:tc>${para("", run("Name"))}</w:tc><w:tc>${para("", run("Role"))}</w:tc></w:tr><w:tr><w:tc>${para("", run("Ava"))}</w:tc><w:tc>${para("", run("Lead"))}</w:tc></w:tr></w:tbl>
    ${para("", '<w:r><w:drawing/></w:r>')}
  </w:body></w:document>`,
});

const note = docxToNote(docx);
const lines = note.body.split("\n");
assert.equal(note.title, "Pitch Brief");
assert.ok(lines.includes("# Launch Plan"), "a title that differs from the file title stays");
assert.ok(lines.includes("# Goals"));
assert.ok(lines.includes("### Deep heading"), "deeper headings clamp to ###");
assert.match(note.body, /\*\*Bold\*\* and \*italic\* & \[red\]\{#ff0000\} \[big\]\{27px\} \[marked\]\{hl-yellow\} ~~gone~~/);
assert.match(note.body, /line one\nline two/);
assert.ok(lines.includes("- Bullet A") && lines.includes("- Bullet B"));
assert.ok(lines.includes("1. First") && lines.includes("2. Second"), "ordered list counts on its own");
assert.ok(lines.includes("> Ship it."));
assert.match(note.body, /\[the brief\]\(https:\/\/example\.com\/brief\)/);
assert.doesNotMatch(note.body, /javascript:/, "only http and mailto links survive");
assert.match(note.body, /Name · Role/);
assert.match(note.body, /Ava · Lead/);
assert.equal(note.images, 1);

// Pictures come along as media to store, placed after their paragraph.
const pictured = docxToNote(zip({
  "word/_rels/document.xml.rels": '<Relationships xmlns="r"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/><Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.emf"/></Relationships>',
  "word/media/image1.png": "PNGDATA",
  "word/media/image2.emf": "EMF",
  "word/document.xml": `<w:document ${W} xmlns:a="a"><w:body>${para("", run("Before") + '<w:r><w:drawing><a:blip r:embed="rId5"/></w:drawing></w:r>')}${para("", '<w:r><w:drawing><a:blip r:embed="rId6"/></w:drawing></w:r>')}${para("", run("After"))}</w:body></w:document>`,
}));
assert.equal(pictured.body, "Before\n\n![](library:docximage0001)\n\nAfter\n");
assert.equal(pictured.media.length, 1);
assert.equal(pictured.media[0].mime, "image/png");
assert.equal(pictured.media[0].data.toString(), "PNGDATA");
assert.equal(pictured.images, 1, "an EMF stays behind and is counted");
assert.match(routes0(), /async function importNote/);
function routes0() { return readFileSync(new URL("../../apps/server/src/domains/library/library-routes.ts", import.meta.url), "utf8"); }

// A leading heading that matches the title isn't repeated in the body.
const titled = docxToNote(zip({ "word/document.xml": `<w:document ${W}><w:body>${para("", run("Plan"))}</w:body></w:document>`.replace(para("", run("Plan")), `<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr>${run("Plan")}</w:p>${para("", run("Body"))}`) }));
assert.equal(titled.title, "Plan");
assert.equal(titled.body, "Body\n");

// Markdown and text pass through; unknown types are refused.
assert.deepEqual(NOTE_IMPORT_EXTENSIONS, ["docx", "md", "markdown", "txt"]);
assert.equal(documentToNote(Buffer.from("# Hi\n\nThere"), "md").body.trim(), "# Hi\n\nThere");
assert.equal(documentToNote(Buffer.from("plain"), "txt").body.trim(), "plain");
assert.throws(() => documentToNote(Buffer.from("x"), "pdf"));
assert.throws(() => docxToNote(Buffer.from("not a zip")));

// Zip caps: a bomb is refused before it inflates.
const bomb = zip({ "word/document.xml": "a".repeat(5_000_000) });
assert.throws(() => readZipEntries(bomb, (name) => name === "word/document.xml"), /ratio|large|too/i);

// Google Docs links only.
const docId = "1AbC_d-9xYz0123456789qRsTuVwXyZ";
assert.equal(googleDocId(`https://docs.google.com/document/d/${docId}/edit?usp=sharing`), docId);
assert.equal(googleDocId(`https://docs.google.com/document/u/1/d/${docId}/view`), docId);
assert.equal(googleDocId("https://docs.google.com/document/d/short/edit"), null);
assert.equal(googleDocId(`https://docs.google.com.evil.test/document/d/${docId}/edit`), null);
assert.equal(googleDocId(`http://docs.google.com/document/d/${docId}/edit`), null);
assert.equal(googleDocId(`https://docs.google.com/spreadsheets/d/${docId}/edit`), null);

// Routes: conversion stays inside the file root, Google redirects are walked by hand.
const routes = readFileSync(new URL("../../apps/server/src/domains/library/library-routes.ts", import.meta.url), "utf8");
assert.match(routes, /\/api\/library\/:itemId\/convert-to-note/);
assert.match(routes, /\/api\/library\/import\/google-doc/);
assert.match(routes, /returnRedirects: true/);
assert.match(routes, /googleusercontent\.com/);
assert.match(routes, /facetProjectId/);
const outbound = readFileSync(new URL("../../apps/server/src/core/outbound-http.ts", import.meta.url), "utf8");
assert.match(outbound, /returnRedirects/);

// Inside a project the Library can't leave the project folder.
const page = readFileSync(new URL("../../packages/renderer/src/features/library/LibraryWorkspacePage.tsx", import.meta.url), "utf8");
assert.match(page, /const scopeRootId = embedded \? initialFolderId : null/);
assert.match(page, /item\.type === "folder" \? "folder" : item\.mimeGroup/);
assert.match(page, /Convert to Note/);
assert.match(page, /LIBRARY_CONVERSIONS/);
assert.match(page, /Import Google Doc/);

console.log("document import tests passed");
