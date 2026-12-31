// Packets: what gets published, who it reaches, and what counts as finished.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

process.env.AUTH_SECRET ||= "packets-tests-secret-packets-tests-secret";
const { tsImport } = await import("tsx/esm/api");
const load = (file) => tsImport(`../../apps/server/src/${file}`, import.meta.url);
const content = await load("domains/packets/packet-content.ts"), progress = await load("domains/packets/packet-progress.ts"), audience = await load("domains/packets/packet-audience.ts");
const { zipNames, zipStream } = await load("core/zip-stream.ts");
const { PACKET_STARTERS } = await load("domains/packets/packet-starters.ts");
const { packetSettingsSchema, PACKET_KINDS } = await tsImport("../../packages/shared/src/studio-systems-contracts.ts", import.meta.url);
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const sha = (value) => createHash("sha256").update(value).digest("hex");
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log(`PASS ${name}`); };

// ---- What's published ----------------------------------------------------------
const personnel = new Set();
const deps = (text = "Hello", style = {}) => ({
  prisma: { studioFormVersion: { findFirst: async ({ where }) => where.formId === "open" ? { id: "v" } : null }, personnelRecordAttachment: { findFirst: async ({ where }) => personnel.has(where.libraryItemId) ? { id: "x" } : null }, studioPolicy: { findUnique: async ({ where }) => where.id === "live" ? { id: "live", title: "Safety", status: "active", versions: [{ id: "v" }] } : { id: where.id, title: "Draft", status: "active", versions: [] } } },
  noteLive: { open: async () => ({ text, title: "Welcome", style, seq: 0 }) }, gridLive: { read: async () => null },
});
const item = (extra) => ({ id: "item0001", type: "note", title: "Welcome", status: "active", body: "Hello", classification: "internal", source: "manual", ...extra });
const part = (extra) => ({ id: "p1", position: 0, kind: "item", title: "", note: "", libraryItemId: "item0001", ...extra });

await check("a note is published as its text, and only a change to the text counts as a change", async () => {
  const first = await content.freezePart(deps(), part({ item: item() }));
  assert.equal(first.content, "Hello"); assert.equal(first.title, "Welcome");
  assert.equal(first.hash, (await content.freezePart(deps("Hello", { font: "serif" }), part({ item: item(), title: "Renamed", note: "Read me" }))).hash);
  assert.notEqual(first.hash, (await content.freezePart(deps("Hello again"), part({ item: item() }))).hash);
  assert.equal(first.hash, sha(["note", "", "", "item0001", "Hello"].join("\n")), "the update writes the same hash in SQL");
});
await check("private, deleted and personnel items can't be in a packet", async () => {
  for (const extra of [{ classification: "confidential" }, { classification: "restricted" }, { status: "trashed" }, { type: "file", fileName: null }, { type: "folder", source: "packet" }]) assert.ok(content.isProblem(await content.freezePart(deps(), part({ item: item(extra) }))), JSON.stringify(extra));
  assert.ok(content.isProblem(await content.freezePart(deps(), part({ item: item({ type: "form", originRef: "closed" }) }))));
  assert.ok(!content.isProblem(await content.freezePart(deps(), part({ item: item({ type: "form", originRef: "open" }) }))));
  personnel.add("item0001");
  assert.ok(content.isProblem(await content.freezePart(deps(), part({ item: item({ type: "file", fileName: "a.pdf" }) }))));
  personnel.clear();
});
await check("uploads read with spaces, links without the clutter, and only published policies go in", async () => {
  const file = await content.freezePart(deps(), part({ item: item({ type: "file", title: "Brand_guide_v2", fileName: "a.pdf", checksumSha256: "abc" }) }));
  assert.equal(file.title, "Brand guide v2"); assert.equal(file.checksum, "abc");
  assert.equal((await content.freezePart(deps(), part({ kind: "link", url: "https://www.example.com/start/" }))).title, "example.com/start");
  assert.equal((await content.freezePart(deps(), part({ kind: "policy", policyId: "live" }))).title, "Safety");
  assert.ok(content.isProblem(await content.freezePart(deps(), part({ kind: "policy", policyId: "draft" }))));
});
await check("only pictures placed in the note can be fetched through it", async () => {
  const note = await content.freezePart(deps("![a](library:abcdefgh1234) and library:zzzzzzzz9999"), part({ item: item() }));
  assert.deepEqual(content.partMediaIds(note), ["abcdefgh1234"]);
});
await check("a folder's files never show where they're stored", async () => {
  const shown = await content.partContent(deps(), { type: "folder", content: JSON.stringify([{ id: "f", title: "A", path: "", fileName: "/disk/secret.bin", fileStore: "library", checksum: "x", originalName: "a.bin", mimeType: null, extension: "bin", sizeBytes: 3 }]) });
  assert.deepEqual(Object.keys(shown.files[0]).sort(), ["extension", "id", "mimeType", "originalName", "path", "sizeBytes", "title"]);
});

// ---- Finishing -----------------------------------------------------------------
const parts = [{ partId: "s", kind: "section", hash: "" }, { partId: "a", kind: "item", hash: "h1" }, { partId: "b", kind: "item", hash: "h2" }];
const store = (seed = {}) => {
  const rows = { packetTick: seed.ticks || [], packetCompletion: seed.completions || [], packetReader: [] };
  const table = (name) => ({ findMany: async ({ where }) => rows[name].filter((row) => !where.userId || where.userId.in.includes(row.userId)), create: async ({ data }) => { const row = { id: `${name}${rows[name].length}`, current: true, ...data }; rows[name].push(row); return row; },
    deleteMany: async ({ where }) => { rows[name] = rows[name].filter((row) => !(row.userId === where.userId && row.partId === where.partId)); },
    upsert: async ({ where, create, update }) => { const key = where.packetDefinitionId_userId_partId, row = rows[name].find((entry) => entry.userId === key.userId && entry.partId === key.partId); if (row) Object.assign(row, update); else rows[name].push({ tickedAt: new Date(), ...create }); } });
  const quiet = new Proxy({}, { get: (_t, verb) => async () => verb === "findMany" || verb === "groupBy" ? [] : null });
  return { rows, prisma: new Proxy({}, { get: (_t, name) => typeof name !== "string" || name === "then" ? undefined : name in rows ? table(name) : quiet }) };
};
const tick = (db, partId, done = true, definition = {}) => progress.tickPart({ prisma: db.prisma, logActivity: async () => {} }, { definition: { id: "d", recertifyDays: null, recordCompletion: false, ...definition }, title: "Welcome", packetId: "f", release: { number: 3 }, parts, part: parts.find((entry) => entry.partId === partId), userId: "u", done });

await check("the last tick finishes a packet; chapters don't need one", async () => {
  const db = store();
  assert.equal((await tick(db, "a")).completedAt, null);
  assert.equal(db.rows.packetCompletion.length, 0);
  assert.equal((await tick(db, "a", false)).done.size, 0);
  await tick(db, "a");
  assert.ok((await tick(db, "b")).completedAt);
  assert.equal(db.rows.packetCompletion.length, 1); assert.equal(db.rows.packetCompletion[0].releaseNumber, 3);
  await tick(db, "b", false);
  assert.equal(db.rows.packetTick.length, 2, "a finished packet stays finished");
});
await check("a changed part has to be read again; the rest stays ticked", async () => {
  const db = store({ ticks: [{ userId: "u", partId: "a", hash: "old", tickedAt: new Date() }, { userId: "u", partId: "b", hash: "h2", tickedAt: new Date() }], completions: [{ userId: "u", completedAt: new Date(), current: false }] });
  const mine = (await progress.packetProgress(db.prisma, "d", parts)).get("u");
  assert.deepEqual([...mine.done], ["b"]); assert.equal(mine.completedAt, null);
});
await check("a packet that repeats starts over when it runs out", async () => {
  const past = new Date(Date.now() - 86_400_000);
  assert.equal(progress.packetCompletionState([{ completedAt: past, current: true, validUntil: past }]).state, "expired");
  assert.equal(progress.packetCompletionState([{ completedAt: past, current: true, validUntil: null }]).state, "complete");
  const db = store({ ticks: [{ userId: "u", partId: "a", hash: "h1", tickedAt: past }], completions: [{ userId: "u", completedAt: past, current: true, validUntil: past }] });
  assert.equal((await progress.packetProgress(db.prisma, "d", parts)).get("u").done.size, 0);
});

// ---- Who it's for ----------------------------------------------------------------
const people = { projectMembership: { findFirst: async ({ where }) => where.userId === "onproject" && where.projectId.in.includes("game") ? { id: "m" } : null } };
const everyone = JSON.stringify({ mode: "all", targets: [] });
await check("clients and contractors only get what was opened to them", async () => {
  const client = { id: "client", accountType: "client" }, reaches = (outside, user = client) => audience.packetReaches(people, { audienceJson: everyone, outsideJson: outside && JSON.stringify(outside) }, user);
  assert.equal(await reaches(null), false, "\"everyone\" means the studio");
  assert.equal(await reaches({ mode: "none", targets: [] }), false);
  assert.equal(await reaches({ mode: "all", targets: [] }), true);
  assert.equal(await reaches({ mode: "include", targets: [{ kind: "user", id: "client" }] }), true);
  assert.equal(await reaches({ mode: "include", targets: [{ kind: "project", id: "game" }] }), false);
  assert.equal(await reaches({ mode: "include", targets: [{ kind: "project", id: "game" }] }, { id: "onproject", accountType: "contractor" }), true);
  assert.deepEqual(audience.readOutside("not json"), { mode: "none", targets: [] });
});

await check("reading access is enough to tick, sign and answer, not to change a packet", async () => {
  const { describeClusterRequest } = await load("domains/access/request-policy.ts");
  const level = (url, method) => describeClusterRequest(url, method).access.level;
  for (const [url, method] of [["/api/packets/p1/read/parts/a/tick", "POST"], ["/api/packets/p1/read/parts/a/accept", "POST"], ["/api/packets/p1/read/parts/a/form", "POST"], ["/api/packets/p1/read/place", "PUT"]]) assert.equal(level(url, method), "view", url);
  for (const [url, method] of [["/api/packets/p1", "PATCH"], ["/api/packets/p1/publish", "POST"], ["/api/packets/p1/parts/a", "DELETE"], ["/api/packets", "POST"]]) assert.equal(level(url, method), "edit", url);
});

// ---- Download --------------------------------------------------------------------
await check("zip names can't climb out or collide", () => {
  const name = zipNames();
  assert.equal(name("../../etc/passwd"), "etc/passwd"); assert.equal(name("a.txt"), "a.txt"); assert.equal(name("A.txt"), "A (2).txt"); assert.equal(name("what?.txt"), "what-.txt");
});
await check("the zip opens and holds the same bytes", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "packet-zip-"));
  try {
    const source = path.join(folder, "source.bin"), bytes = Buffer.alloc(700_000, "cluster"), chunks = [];
    await writeFile(source, bytes);
    for await (const chunk of zipStream([{ name: "1 Start/Welcome.md", text: "Héllo" }, { name: "Film.bin", filePath: source }])) chunks.push(chunk);
    const file = path.join(folder, "out.zip");
    await writeFile(file, Buffer.concat(chunks));
    try { execFileSync("python3", ["-I", "-c", "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;z.extractall(sys.argv[2])", file, path.join(folder, "out")]); }
    catch (reason) { if (reason.code === "ENOENT") return; throw reason; }
    assert.equal(await readFile(path.join(folder, "out/1 Start/Welcome.md"), "utf8"), "Héllo");
    assert.ok(bytes.equals(await readFile(path.join(folder, "out/Film.bin"))));
  } finally { await rm(folder, { recursive: true, force: true }); }
});

// ---- The rest --------------------------------------------------------------------
await check("starters are complete and settings reject what they don't know", () => {
  assert.ok(PACKET_STARTERS.length >= 4);
  for (const starter of PACKET_STARTERS) { assert.ok(PACKET_KINDS.includes(starter.kind)); assert.ok(starter.parts.some((entry) => "note" in entry && entry.text.trim())); }
  assert.ok(packetSettingsSchema.safeParse({ required: true, startsFor: "new", dueDays: 7 }).success);
  assert.ok(!packetSettingsSchema.safeParse({ versionLabel: "1.0" }).success);
});
await check("share links read a packet but never tick, sign or answer in it", () => {
  const routes = read("apps/server/src/domains/packets/packet-routes.ts");
  const stop = routes.indexOf("if (admit === shareReading) continue;");
  assert.ok(stop > 0);
  for (const path of ["/parts/:partId/tick", "/parts/:partId/form", "/parts/:partId/accept", "/place"]) assert.ok(routes.indexOf(`\`${'${base}'}${path}\``) > stop, path);
});
console.log(`${passed} packet checks passed`);
