// Sharing Library items with people outside the studio, suggested edits, and comments that follow the text.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.AUTH_SECRET ||= "outside-sharing-tests-secret-outside-sharing-tests";
const { tsImport } = await import("tsx/esm/api");
const load = (file) => tsImport(`../../${file}`, import.meta.url);
const { registerShareRoutes } = await load("apps/server/src/domains/sharing/share-routes.ts");
const access = await load("apps/server/src/domains/sharing/share-access.ts");
const { hashCredential } = await load("apps/server/src/core/credential-security.ts");
const notes = await load("packages/shared/src/note-suggestions.ts");
const ot = await load("packages/shared/src/text-ot.ts");
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
let passed = 0;
const check = async (name, fn) => { await fn(); passed += 1; console.log(`PASS ${name}`); };

/** Just enough of a database for these routes. */
function database(seed) {
  let next = 0;
  const hit = (row, where = {}) => Object.entries(where).every(([key, want]) => {
    if (want && typeof want === "object" && !(want instanceof Date)) {
      if (key === "shareId_email") return row.shareId === want.shareId && row.email === want.email;
      if ("in" in want) return want.in.includes(row[key]);
      if ("notIn" in want) return !want.notIn.includes(row[key]);
      if ("lt" in want) return row[key] < want.lt;
      if ("not" in want) return row[key] !== want.not;
    }
    return row[key] === want;
  });
  const apply = (row, data) => { for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === "object" && "increment" in value ? (row[key] || 0) + value.increment : value; return row; };
  const tables = {};
  const table = (name) => tables[name] ||= seed[name] || [];
  const expand = (name, row) => !row ? null : name === "resourceShare" ? { ...row, item: table("libraryItem").find((item) => item.id === row.libraryItemId), guests: table("resourceShareGuest").filter((guest) => guest.shareId === row.id) }
    : name === "resourceShareVisitor" ? { ...row, guest: table("resourceShareGuest").find((guest) => guest.id === row.guestId) || null } : row;
  return new Proxy({}, { get: (_target, name) => typeof name !== "string" || name === "then" ? undefined : ({
    findUnique: async ({ where }) => expand(name, table(name).find((row) => hit(row, where))), findFirst: async ({ where }) => expand(name, table(name).find((row) => hit(row, where))),
    findMany: async ({ where } = {}) => table(name).filter((row) => hit(row, where)).map((row) => expand(name, row)),
    create: async ({ data }) => { const row = { id: `${name}${next += 1}`, createdAt: new Date(), ...data }; table(name).push(row); return row; },
    update: async ({ where, data }) => apply(table(name).find((row) => hit(row, where)), data),
    updateMany: async ({ where, data }) => { const rows = table(name).filter((row) => hit(row, where)); rows.forEach((row) => apply(row, data)); return { count: rows.length }; },
    deleteMany: async ({ where }) => { const gone = table(name).filter((row) => hit(row, where)); tables[name] = table(name).filter((row) => !gone.includes(row)); return { count: gone.length }; },
  }) });
}

const TOKEN = "a".repeat(32);
async function studio(share = {}, guests = []) {
  const routes = {};
  const app = new Proxy({}, { get: (_target, verb) => (path, ...rest) => { routes[`${verb} ${path}`] = rest.at(-1); } });
  const item = (id, fields) => ({ id, title: id, type: "file", status: "active", classification: "internal", parentId: null, source: "manual", mimeType: "text/plain", updatedAt: new Date(), ...fields });
  const prisma = database({
    resourceShare: [{ id: "s1", tokenHash: access.hashToken(TOKEN), libraryItemId: "folder", linkRole: "view", passwordHash: null, expiresAt: null, allowDownload: true, allowUpload: false, createdById: "u1", ...share }],
    resourceShareGuest: guests.map((guest) => ({ shareId: "s1", codeAttempts: 0, codeHash: null, ...guest })),
    libraryItem: [item("folder", { type: "folder" }), item("inside", { parentId: "folder", type: "note" }), item("deep", { parentId: "hidden" }), item("hidden", { parentId: "folder", type: "folder", status: "trashed" }), item("secret", { parentId: "folder", classification: "confidential" }), item("elsewhere", {})],
  });
  let text = "Tune the drag.";
  registerShareRoutes({ app, prisma, authorization: { requireAdmin: async () => ({ id: "u1" }) }, getCurrentUser: async () => null, enforceCollaborationResourceAccess: async () => true, readSettings: async () => ({ studioName: "Raft" }), logActivity: async () => {}, jobQueue: {}, rateLimitKey: async () => false,
    collaborationRuntime: { observeRoom: () => () => {}, scheduleBroadcast() {} }, dataLayout: { uploadsRoot: "/tmp" }, libraryFiles: {},
    noteLive: { open: async () => ({ text, title: "inside", style: {}, seq: 0 }), anchors: async () => ({ seq: 0, anchors: {} }), apply: async () => ({ ok: true }) } });
  const cookies = {};
  const call = async (route, params = {}, body) => {
    const out = { status: 200, body: undefined };
    const reply = { header: () => reply, code: (status) => { out.status = status; return reply; }, send: (value) => { out.body = value; return reply; }, setCookie: (name, value) => { cookies[name] = value; return reply; } };
    const result = await routes[route]({ params: { token: TOKEN, ...params }, body, query: {}, cookies, headers: {}, ip: "1.1.1.1", protocol: "https", log: {} }, reply);
    if (result !== undefined && result !== reply) out.body = result;
    return out;
  };
  return { call, prisma, cookies };
}
const S = "/api/public/shares/:token";

await check("a wrong password never opens a link, and the right one does", async () => {
  const { call } = await studio({ passwordHash: await hashCredential("raft1234") });
  const locked = await call(`get ${S}`);
  assert.equal(locked.body.state, "locked");
  assert.equal(locked.body.item, undefined, "a locked link says nothing about what's behind it");
  assert.equal((await call(`post ${S}/unlock`, {}, { password: "nope" })).status, 403);
  assert.equal((await call(`get ${S}`)).body.state, "locked");
  assert.equal((await call(`post ${S}/unlock`, {}, { password: "raft1234" })).body.ok, true);
  assert.equal((await call(`get ${S}`)).body.state, "open");
});
await check("an emailed code works once, only for its address, and stops after five tries", async () => {
  const guest = { id: "g1", email: "robin@example.com", role: "comment" };
  const armed = async () => { const it = await studio({ linkRole: null }, [guest]); await it.prisma.resourceShareGuest.update({ where: { id: "g1" }, data: { codeHash: access.hashToken("g1:123456"), codeExpiresAt: new Date(Date.now() + 60_000), codeAttempts: 0 } }); return it; };
  const verify = (it, email, code) => it.call(`post ${S}/verify`, {}, { email, code });
  let it = await armed();
  assert.equal((await verify(it, "other@example.com", "123456")).status, 403);
  assert.equal((await verify(it, "robin@example.com", "123456")).body.ok, true);
  assert.equal((await it.call(`get ${S}`)).body.role, "comment");
  assert.equal((await verify(it, "robin@example.com", "123456")).status, 403, "a used code is spent");
  it = await armed();
  for (let guess = 0; guess < 5; guess += 1) assert.equal((await verify(it, "robin@example.com", "000000")).status, 403);
  assert.equal((await verify(it, "robin@example.com", "123456")).status, 403, "out of tries");
  it = await armed();
  await it.prisma.resourceShareGuest.update({ where: { id: "g1" }, data: { codeExpiresAt: new Date(0) } });
  assert.equal((await verify(it, "robin@example.com", "123456")).status, 403, "ran out");
});
await check("asking for a code gives nothing away about who was invited", async () => {
  const it = await studio({ linkRole: null }, [{ id: "g1", email: "robin@example.com", role: "view" }]);
  assert.deepEqual(await it.call(`post ${S}/email`, {}, { email: "robin@example.com" }), await it.call(`post ${S}/email`, {}, { email: "stranger@example.com" }));
});
await check("a share opens its folder's contents and nothing else", async () => {
  const { call } = await studio();
  const open = (itemId) => call(`get ${S}/items/:itemId`, { itemId });
  assert.equal((await open("inside")).status, 200);
  for (const id of ["elsewhere", "deep", "secret", "hidden"]) assert.equal((await open(id)).status, 404, id);
});
await check("what someone may do follows their role, and writing needs a name", async () => {
  const comment = (it) => it.call(`post ${S}/items/:itemId/comments`, { itemId: "inside" }, { body: "Hi" });
  assert.equal((await comment(await studio())).status, 403, "viewers can't comment");
  assert.equal((await (await studio()).call(`get ${S}/items/:itemId/comments`, { itemId: "inside" })).status, 403, "or read comments");
  const it = await studio({ linkRole: "comment" });
  assert.equal((await comment(it)).status, 428);
  await it.call(`put ${S}/visitor`, {}, { name: "Robin" });
  const made = await comment(it);
  assert.equal(made.status, 201);
  assert.equal(made.body.author, "Robin");
  assert.equal(made.body.mine, true);
  assert.equal((await it.call(`post ${S}/items/:itemId/uploads`, { itemId: "folder" }, { name: "a.png", size: 5 })).status, 403, "uploads are off until they're turned on");
});
await check("ended, turned-off and unshared links are all just gone", async () => {
  assert.equal((await (await studio({ expiresAt: new Date(0) })).call(`get ${S}`)).status, 404);
  assert.equal((await (await studio({ linkRole: null })).call(`get ${S}`)).status, 404);
  const it = await studio();
  await it.prisma.appSetting.create({ data: { key: access.SHARING_SETTING, value: '"off"' } });
  assert.equal((await it.call(`get ${S}`)).status, 404);
});
await check("share links work on the portal's own address, whoever it's for", async () => {
  const { portalApiAllowed } = await load("apps/server/src/domains/portal/portal-boundary.ts");
  for (const audience of ["client", "contractor", "player"]) assert.equal(portalApiAllowed(`/api/public/shares/${TOKEN}`, "GET", { contractor: { features: [] } }, [audience]), true, audience);
});
await check("someone signed in to Cluster can use a share link too", async () => {
  const { csrfProtectionRequired } = await load("apps/server/src/core/session-security.ts");
  assert.equal(csrfProtectionRequired(`/api/public/shares/${TOKEN}/visitor`, "PUT"), false);
  assert.equal(csrfProtectionRequired("/api/library/x/sharing", "PUT"), true);
});
await check("links are kept sealed, and out of the logs", () => {
  const schema = read("apps/server/prisma/schema.prisma");
  const model = schema.slice(schema.indexOf("model ResourceShare {"), schema.indexOf("}", schema.indexOf("model ResourceShare {")));
  assert.match(model, /tokenHash/); assert.doesNotMatch(model, /\n\s*token\s/);
  assert.match(read("apps/server/src/core/security-observability.ts"), /shares/);
});
await check("a commenter's edit has to be only suggestions", () => {
  const before = "Waves above three meters.";
  const suggested = "Waves above {-sabcd1234:three-}{+sabcd1234:four+} meters.";
  assert.equal(notes.onlySuggestionsChanged(before, suggested), true);
  assert.equal(notes.onlySuggestionsChanged(before, "Waves above four meters."), false);
  assert.equal(notes.onlySuggestionsChanged(before, suggested.replace("Waves", "Wave")), false);
  assert.equal(notes.acceptNoteSuggestions(suggested), "Waves above four meters.");
  assert.equal(notes.rejectNoteSuggestions(suggested), before);
});
await check("a comment's place moves with the text around it", () => {
  const grown = ot.diffTextOp("The raft floats", "The big raft floats");
  assert.deepEqual([ot.mapTextOffset(grown, 9, true), ot.mapTextOffset(grown, 15)], [13, 19]);
});
await check("Library items open by themselves, and menus open over full-window notes", async () => {
  const page = read("packages/renderer/src/features/library/LibraryWorkspacePage.tsx");
  assert.match(page, /if \(openItemInNewTab\(\{ \.\.\.item, matchSeconds: momentIn\(item\) \}\)\) return;/);
  // A menu belongs to the window it came from by that window's id; without one it's hidden behind it.
  for (const file of ["notes/NoteWindow.tsx", "palettes/PaletteWindow.tsx"]) assert.match(read(`packages/renderer/src/features/${file}`), /<div id=\{`\w+-window-\$\{id\}`\} className="library-note-window/);
});
console.log(`${passed} outside sharing checks passed`);
