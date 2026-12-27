// Picking things from Cluster: one picker everywhere, and contacts as a tab in People and a pop-up in chat.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerPickRoutes } from "../../apps/server/dist/domains/search/pick-routes.js";

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const R = "packages/renderer/src/";

// The server lists only what the person can open.
const project = { id: "p1", name: "Raft", iconId: null, projectType: "game", color: null, memberships: [] };
const rows = [{ id: "b1", name: "Art", project }, { id: "b2", name: "Hidden", project }];
let where, handler;
const make = (user) => {
  registerPickRoutes({
    app: { get: (path, run) => { assert.equal(path, "/api/pick"); handler = run; } },
    prisma: { board: { findMany: async (query) => { where = query.where; return rows; } } },
    authorization: { requestCanTarget: async (_request, kind, id, target, level) => { assert.equal(kind, "board"); assert.equal(target, project); assert.equal(level, "view"); return id !== "b2"; } },
    getCurrentUser: async () => user,
  });
  const reply = { status: 200, code(value) { this.status = value; return this; }, send: (body) => body, header() {} };
  return async (query) => ({ body: await handler({ query }, reply), status: reply.status });
};
const listed = await make({ id: "u1" })({ kind: "board", q: "raft" });
assert.deepEqual(listed.body.items.map((item) => item.id), ["b1"], "a board they can't open isn't listed");
assert.equal(listed.body.items[0].project.name, "Raft");
assert.deepEqual(where.OR, [{ name: { contains: "raft", mode: "insensitive" } }, { project: { name: { contains: "raft", mode: "insensitive" } } }], "searching finds boards by project too");
assert.equal((await make(null)({ kind: "board" })).status, 401);
assert.equal((await make({ id: "u2", accountType: "client" })({ kind: "board" })).status, 403, "people outside the studio get nothing");

// Library search ignores case.
assert.match(read("apps/server/src/domains/library/library-routes.ts"), /contains: query\.q\.trim\(\), mode: "insensitive"/);

// Everywhere that picks something uses the same picker.
for (const file of ["components/UploadSourceChooser.tsx", "features/chat/ChatConversation.tsx", "features/notes/NoteDocument.tsx", "features/youtube/YouTubeStudio.tsx", "features/inventory/InventoryAssetExtras.tsx"]) assert.match(read(R + file), /<ItemPicker /, `${file} uses the item picker`);
assert.match(read(`${R}features/picker/index.tsx`), /lazy\(\(\) => import\("\.\/ItemPicker"\)\)/, "it loads when it's first opened");
assert.match(read(`${R}features/picker/pick-data.ts`), /item\.boardId \? \{ \.\.\.target, boardId: item\.boardId \}/, "a card's link names its board");

// Contacts: a tab in People, a pop-up in chat, not a sidebar tool of its own.
const frame = read(`${R}features/people/PeopleFrame.tsx`);
assert.match(frame, /label: "Contacts", icon: "book", needs: "contacts"/);
const sidebar = read(`${R}features/application/modules/ApplicationSidebar.tsx`);
assert.ok(!sidebar.includes('screenLabel("contacts")'));
assert.match(sidebar, /\["people", "contacts"\] as const\)\.find\(\(entry\) => canOpenScreen\(user, entry\)\)/, "someone with only Contacts still gets there");
assert.match(read(`${R}features/chat/ChatConversation.tsx`), /item\.kind === "contact" \? setContacts\(\{ open: true, id: item\.id \}\)/, "a contact in a message opens in the pop-up");
assert.match(read(`${R}features/contacts/ContactsPopup.tsx`), /useToolAccess\("contacts"\)\) return null/);
assert.match(read("apps/desktop/Features/Shell/ShellViewModel.cs"), /new\("people", "People", "users", "people"\)/);

// Navigation that marks its own current page keeps the mark.
const manager = read(`${R}components/AccessibilityManager.tsx`);
assert.ok(!/getAttribute\("aria-current"\) === "page"\) button\.removeAttribute/.test(manager));

console.log("Item picker tests: PASS");
