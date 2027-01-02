// The player portal and its tickets: numbers and keys, what shows, what waits, and what keeps bots out.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

process.env.CLUSTER_SECRET_KEY ||= "a-test-key-for-messages-that-is-long-enough";
const require = createRequire(import.meta.url), server = (file) => require(`../../apps/server/dist/${file}`);
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log(`PASS ${name}`); };

const shared = await import("../../packages/shared/src/ticket-contracts.ts"), portal = await import("../../packages/shared/src/external-portal-contracts.ts");
const { heldReason, plainText, ticketKeyMatches, applicationStage, createTicketService } = server("domains/portal/ticket-service.js");
const { createPortalGuard } = server("domains/portal/portal-guard.js");
const { outsideStatusLabel } = server("domains/portal/outside-view.js");
const { linkTokenHash } = server("domains/portal/player-routes.js");
const { encryptClusterValue } = server("core/crypto-service.js");
const { cleanFile, FileRefused } = server("core/file-cleaning.js");
const { formTakesAnswers } = server("domains/studio-systems/studio-form-runtime.js");
const policy = server("domains/access/request-policy.js");

await check("tickets are numbered in short", () => {
  assert.equal(shared.clusterTicketCode(1), "#0001");
  assert.equal(shared.clusterTicketCode(142), "#0142");
  assert.equal(shared.clusterTicketCode(12345), "#12345");
});
await check("a number is read however it's typed, with or without its key", () => {
  for (const [typed, number, key] of [["#0142", 142, ""], ["142", 142, ""], [" 0142 ", 142, ""], ["142-k7qf2p", 142, "K7QF2P"], ["#0142 - K7QF2P", 142, "K7QF2P"], ["#142 K7QF2P", 142, "K7QF2P"]]) assert.deepEqual(shared.parseClusterTicketCode(typed), { number, key }, typed);
  for (const typed of ["", "#", "0", "#0000", "abc", "142-", "142-k7", "1e5"]) assert.equal(shared.parseClusterTicketCode(typed), null, typed);
});
await check("a key opens its own ticket only, in any case", () => {
  const row = { accessKey: encryptClusterValue("ticket-key", "K7QF2P") };
  assert.ok(ticketKeyMatches(row, "K7QF2P") && ticketKeyMatches(row, " k7qf2p "));
  for (const key of ["", "K7QF2Q", "K7QF2", undefined]) assert.ok(!ticketKeyMatches(row, key));
  assert.ok(!ticketKeyMatches({ accessKey: null }, "") && !ticketKeyMatches({ accessKey: "broken" }, "K7QF2P"));
});
await check("each kind has its own steps, and every step is either open or done", () => {
  for (const kind of shared.CLUSTER_TICKET_KINDS) { const steps = shared.clusterTicketStatuses(kind); assert.ok(!steps[0].done && steps.some((step) => step.done)); assert.equal(shared.clusterTicketFirstStatus(kind), steps[0].id); }
  assert.equal(shared.CLUSTER_TICKET_ACTIVE.filter((id) => shared.CLUSTER_TICKET_DONE.includes(id)).length, 0);
  assert.equal(shared.clusterTicketStatusLabel("bug", "fixed", "0.6"), "Fixed in 0.6");
  assert.equal(shared.clusterTicketStatusLabel("idea", "declined"), "Not planned");
});
await check("only bugs and ideas can show on the portal", () => assert.deepEqual(shared.CLUSTER_TICKET_KINDS.filter((kind) => shared.CLUSTER_TICKET_KIND_INFO[kind].listed), ["bug", "idea"]));
await check("someone outside reads who it's waiting on from their side", () => {
  assert.equal(outsideStatusLabel({ kind: "support", status: "waiting" }), "Waiting on you");
  assert.equal(outsideStatusLabel({ kind: "bug", status: "fixed", fixedIn: "1.2" }), "Fixed in 1.2");
});
await check("applicants see a stage, never the studio's own status", () => {
  assert.equal(applicationStage("shortlisted"), "In review");
  assert.equal(applicationStage("rejected"), "Closed");
  assert.equal(applicationStage("something new"), "Received");
});

await check("links, emails, phone numbers and blocked words wait for the studio", () => {
  for (const text of ["see https://spam.example", "visit cheap-gold.shop now", "mail me robin@example.com", "call +1 (555) 010-2233 44"]) assert.ok(heldReason(text, []), text);
  assert.match(heldReason("This is Sp4m, honestly", ["spam"]), /blocked list/);
  assert.match(heldReason("buy g0ld here", ["gold"]), /blocked list/);
});
await check("ordinary reports show right away", () => {
  for (const text of ["The raft sinks at 10:32 on 0.5.2", "Crashes after 3 minutes. Build 1024, map 4.", "Add spammy fishing? classic goldfish"]) assert.equal(heldReason(text, ["spam", "gold"]), "", text);
});
await check("hidden and direction-changing characters are taken out", () => assert.equal(plainText("a\u202Eb\u200Bc\u0007\r\nd\n\n\n\n\n\ne"), "abc\nd\n\n\ne"));

const source = readFileSync(new URL("../../packages/renderer/src/features/portal/player/player-api.ts", import.meta.url), "utf8"), sum = source.slice(source.indexOf("const K = "), source.indexOf("export async function proof"));
const { sha256Head } = await import(`data:text/javascript,${encodeURIComponent(ts.transpileModule(sum, { compilerOptions: { target: "ES2022", module: "ES2022" } }).outputText)}`);
await check("the browser's own SHA-256 matches the server's", () => { for (const length of [0, 1, 54, 55, 56, 63, 64, 65, 200]) { const text = "abc123.-_".repeat(30).slice(0, length); assert.equal(sha256Head(text), createHash("sha256").update(text).digest().readUInt32BE(0), String(length)); } });

const blocks = [{ kind: "email", value: "@spam.example" }, { kind: "sender", value: "s1" }];
const guard = createPortalGuard({ portalBlock: { findFirst: async ({ where }) => blocks.find((row) => where.OR.some((wanted) => wanted.kind === row.kind && wanted.value === row.value)) || null } }), from = (ip) => ({ ip });
const solve = ({ challenge, bits }) => { for (let answer = 0; ; answer += 1) if (sha256Head(`${challenge}:${answer}`) >>> (32 - bits) === 0) return String(answer); };
await check("a sum works once, and only for the challenge it was given", () => {
  const first = guard.challenge(), answer = solve(first);
  assert.ok(guard.solved(first.challenge, answer));
  assert.ok(!guard.solved(first.challenge, answer));
  const second = guard.challenge(), [at, random] = second.challenge.split(".");
  assert.ok(!guard.solved(`${at}.${random}x.${second.challenge.split(".")[2]}`, solve(second)));
  assert.ok(!guard.solved("", "") && !guard.solved("a.b.c", "1"));
});
await check("five things in a quarter of an hour, for one connection", () => {
  assert.deepEqual(Array.from({ length: 6 }, () => guard.tooMany(from("1.1.1.1"))), [false, false, false, false, false, true]);
  assert.ok(!guard.tooMany(from("2.2.2.2")));
});
await check("guessing a key locks that ticket for the one guessing", () => {
  for (let i = 0; i < 6; i += 1) { assert.ok(!guard.keyLocked(from("3.3.3.3"), 9)); guard.wrongKey(from("3.3.3.3"), 9); }
  assert.ok(guard.keyLocked(from("3.3.3.3"), 9) && !guard.keyLocked(from("4.4.4.4"), 9) && !guard.keyLocked(from("3.3.3.3"), 10));
});
await check("blocks stop a connection, an email or a whole domain", async () => {
  assert.ok(await guard.blocked("s1") && await guard.blocked("s2", "Someone@Spam.example"));
  assert.ok(!(await guard.blocked("s2", "robin@example.com")) && !(await guard.blocked("s2")));
});
await check("a connection is kept as a mark that can't be read back", () => { const mark = guard.senderHash(from("9.9.9.9")); assert.ok(!mark.includes("9.9.9.9")); assert.equal(mark, guard.senderHash(from("9.9.9.9"))); assert.notEqual(linkTokenHash("a"), linkTokenHash("b")); });

await check("a saved reply fills in what's known and says what isn't", () => {
  assert.equal(shared.unfilledTicketReply("fixed in {version}"), "{version}"); assert.equal(shared.unfilledTicketReply("fixed in {it}"), null);
  const facts = { name: "Robin", ticket: "#0142", project: "Archipelago", version: "", me: "Alex" };
  assert.equal(shared.fillTicketReply("Hi {name}, {ticket} is fixed in {version}. {me}", facts), "Hi Robin, #0142 is fixed in {version}. Alex");
  assert.equal(shared.fillTicketReply("{name}, thanks!\nHi {name},", { ...facts, name: "" }), "thanks!\nHi,");
  assert.equal(shared.fillTicketReply("Use {curly} braces", facts), "Use {curly} braces");
});
await check("only a confirmed address hears about a public ticket, and one link stops it", async () => {
  const follows = [], mail = [], row = { id: "t1", number: 142, kind: "bug", status: "new", visibility: "public", title: "Private title", publicTitle: "Raft sinks", contactEmail: "robin@example.com", audience: "player", accessKey: null, fixedIn: null, duplicateOfId: null };
  const withRequest = (entry) => entry && { ...entry, request: { number: 142 } };
  const prisma = {
    portalRequestFollow: {
      upsert: async ({ create }) => follows.find((entry) => entry.email === create.email) || (follows.push({ id: `f${follows.length}`, confirmedAt: null, ...create }), follows.at(-1)),
      findUnique: async ({ where }) => withRequest(follows.find((entry) => entry.id === where.id)) || null,
      update: async ({ where, data }) => Object.assign(follows.find((entry) => entry.id === where.id), data),
      deleteMany: async ({ where }) => follows.splice(follows.findIndex((entry) => entry.id === where.id), 1),
      findMany: async ({ where }) => follows.filter((entry) => entry.requestId === where.requestId && entry.confirmedAt && entry.email !== where.email.not),
    },
    portalRequest: { update: async ({ data }) => Object.assign(row, data) }, portalRequestEvent: { create: async () => ({}) }, user: { findUnique: async () => null },
  };
  const settings = { studioName: "Studio", publicWebUrl: "https://play.example", externalPortal: { player: { enabled: true } }, mailEnabled: true, mailHost: "smtp.example", mailPort: 587, mailUsername: "studio", mailPassword: "secret", mailFromAddress: "studio@example.com" };
  const service = createTicketService({ prisma, authorization: {}, chat: { setTicketAccess() {} }, readSettings: async () => settings, logActivity: async () => {}, jobQueue: { enqueue: async ({ payload }) => mail.push(payload) }, decorateUserForClient: async (user) => user });
  const link = (text, name) => new RegExp(`#${name}=(\\S+)`).exec(text)[1];
  for (const email of ["mara@example.com", "sam@example.com", "robin@example.com"]) await service.follow(row, email);
  assert.deepEqual(mail.map((entry) => entry.to), ["mara@example.com", "sam@example.com", "robin@example.com"]);
  assert.ok(mail.every((entry) => entry.text.includes("Raft sinks") && !entry.text.includes("Private title")));
  const tokens = mail.map((entry) => link(entry.text, "follow"));
  assert.equal(await service.confirmFollow(`${tokens[0]}x`), null);
  assert.equal(await service.confirmFollow(tokens[0]), 142); assert.equal(await service.confirmFollow(tokens[2]), 142);
  mail.length = 0;
  await service.setStatus({ ...row }, { status: "fixed", fixedIn: "0.6" }, null);
  // Sam never confirmed; Robin reported it and hears once, as the reporter.
  assert.deepEqual(mail.map((entry) => entry.to), ["robin@example.com", "mara@example.com"]);
  assert.match(mail[1].text, /Fixed in 0\.6/);
  assert.equal(await service.unfollow(tokens[0]), false);
  assert.equal(await service.unfollow(link(mail[1].text, "unfollow")), true);
  mail.length = 0; await service.setStatus({ ...row }, { status: "confirmed" }, null);
  assert.deepEqual(mail.map((entry) => entry.to), ["robin@example.com"]);
});

await check("players reach the portal without signing in, and nothing else", () => {
  assert.ok(policy.isPublicRequest("/api/portal/public/home") && policy.isPublicRequest("/api/portal/public/tickets/142/files/abc123", "PUT"));
  assert.ok(!policy.isPublicRequest("/api/portal/public/tickets/142", "PUT") && !policy.isPublicRequest("/api/portal/public/tickets/142/files/abc/extra", "PUT") && !policy.isPublicRequest("/api/portal/public/tickets/142/files/abc123", "DELETE"));
  assert.ok(!policy.isPublicRequest("/api/admin/portal") && !policy.isPublicRequest("/api/projects/p1/public-page"));
});

await check("a new studio's portal is off, and takes bugs, ideas and support once on", () => {
  const { player } = portal.normalizeExternalPortalSettings({});
  assert.ok(!player.enabled && !player.join.enabled && !player.contact.enabled && player.requireSupportEmail);
  assert.deepEqual(player.types, { bug: true, idea: true, support: true });
  assert.equal(player.contact.reasons.length, portal.CLUSTER_CONTACT_REASONS.length);
});
await check("the buttons at the top go to a page, a form, a project or a link, and a form behind one is open to everyone", () => {
  const read = (player) => portal.normalizeExternalPortalSettings({ player }).player;
  assert.deepEqual(read({}).buttons.map(({ to, look }) => [to, look]), [["join", "filled"], ["contact", "plain"]]);
  assert.deepEqual(read({ buttons: [] }).buttons, []);
  const { buttons } = read({ buttons: [
    { to: "link", target: "discord.gg/raft", label: " Discord ", icon: "icon:simple-icons:discord", look: "icon", color: "red" }, { to: "link", target: "javascript:alert(1)" }, { to: "link", target: "" },
    { to: "form", target: "f2", look: "icon", color: "#16A34A" }, { to: "project" }, { to: "toString" }, { to: "bug", target: "ignored", icon: "<svg>" } ] });
  assert.deepEqual(buttons, [
    { label: "Discord", icon: "icon:simple-icons:discord", look: "icon", color: null, to: "link", target: "https://discord.gg/raft" },
    { label: "", icon: null, look: "filled", color: "#16a34a", to: "form", target: "f2" }, { label: "", icon: null, look: "filled", color: null, to: "bug", target: "" } ]);
  assert.equal(read({ buttons: Array(20).fill({ to: "bug" }) }).buttons.length, portal.CLUSTER_PORTAL_BUTTON_LIMIT);
  const join = { enabled: true, formId: "f3" };
  assert.deepEqual(portal.playerPortalForms({ forms: ["f1", "f2"], buttons, join }), ["f1", "f2", "f3"]);
  assert.deepEqual(portal.playerPortalForms({ forms: [], buttons, join: { ...join, enabled: false } }), ["f2"]);
});
await check("portal settings keep only what makes sense", () => {
  const { player } = portal.normalizeExternalPortalSettings(JSON.stringify({ player: { enabled: true, faq: [{ question: "Why?", answer: "" }, { question: " Who? ", answer: "Us" }], blockedWords: ["Spam", "spam", ""], forms: ["f1", "f1", 3], contact: { enabled: true, reasons: [{ key: "press", enabled: false }, { key: "nope" }, { key: "legal", route: { kind: "planet", id: "x" } }, { key: "business", route: { kind: "department", id: "d1" } }] } } }));
  assert.deepEqual(player.faq, [{ question: "Who?", answer: "Us" }]);
  assert.deepEqual(player.blockedWords, ["spam"]);
  assert.deepEqual(player.forms, ["f1"]);
  const reason = (key) => player.contact.reasons.find((entry) => entry.key === key);
  assert.ok(!reason("press").enabled && reason("legal").route === null && reason("business").route.id === "d1");
});
await check("a project page's addresses are web addresses", () => {
  const page = portal.normalizeProjectPublicPage({ videoUrl: "youtu.be/abc", buyUrl: "javascript:alert(1)", links: [{ url: "https://discord.gg/x", label: "Discord" }, { url: "ftp://files.example" }, {}], screenshots: ["a", "a", "b"], versions: ["0.5", "0.5"], types: { idea: false } });
  assert.equal(page.videoUrl, "https://youtu.be/abc");
  assert.equal(page.buyUrl, "");
  assert.deepEqual(page.links, [{ label: "Discord", url: "https://discord.gg/x" }]);
  assert.deepEqual([page.screenshots, page.versions, page.types], [["a", "b"], ["0.5"], { bug: true, idea: false, support: true }]);
});
await check("the portal is a page the window scrolls, unlike Cluster's own screens", () => {
  const file = (name) => readFileSync(new URL(`../../packages/renderer/src/${name}`, import.meta.url), "utf8");
  assert.match(file("App.tsx"), /page = shell\.kind === "portal";\s+useEffect\(\(\) => \{ document\.documentElement\.toggleAttribute\("data-scrolls", page\)/);
  assert.match(file("features/portal/portal.css"), /html\[data-scrolls\], html\[data-scrolls\] :is\(body, #root\) \{ height: auto; overflow: visible; \}/);
});
await check("people in the studio can't apply, unless the studio says so", async () => {
  const { isStudioAccount } = server("domains/portal/portal-boundary.js");
  assert.equal(portal.normalizeExternalPortalSettings({}).player.join.outsideOnly, true);
  assert.equal(portal.normalizeExternalPortalSettings({ player: { join: { outsideOnly: false } } }).player.join.outsideOnly, false);
  assert.deepEqual([{ accountType: "employee" }, { accountType: "contractor" }, { accountType: "client" }, { accountType: "guest" }, null].map(isStudioAccount), [true, false, false, false, false]);
  const { createApplicantCheck } = server("domains/portal/player-routes.js"), people = { "sam@example.com": "employee", "casey@example.com": "contractor" };
  const applies = (user, email, outsideOnly = true) => createApplicantCheck({ getCurrentUser: async () => user, readSettings: async () => ({ externalPortal: { player: { join: { outsideOnly } } } }), prisma: { user: { findMany: async ({ where }) => people[where.email.equals] ? [{ accountType: people[where.email.equals] }] : [] } } })({}, email);
  assert.match(await applies({ accountType: "employee" }, null), /already in the studio/);
  assert.match(await applies(null, "sam@example.com"), /can't be used/);
  for (const [user, email, only] of [[null, "robin@example.com", true], [null, "casey@example.com", true], [{ accountType: "contractor" }, null, true], [{ accountType: "employee" }, "sam@example.com", false]]) assert.equal(await applies(user, email, only), null);
});
await check("a time zone is picked from the list, in older forms too", () => {
  const { serializeStudioFormVersion, validateStudioFormAnswers } = server("domains/studio-systems/studio-form-runtime.js");
  const types = (...fields) => serializeStudioFormVersion({ schemaJson: JSON.stringify({ fields }) }, { publicView: true }).schema.fields.map((field) => field.type);
  assert.deepEqual(types({ id: "a", label: "Where are you?", type: "short_text", profileMappingKey: "timezone" }, { id: "b", label: "Time zone", type: "short_text" }, { id: "c", label: "City", type: "short_text" }), ["timezone", "timezone", "short_text"]);
  const ask = { fields: [{ id: "tz", label: "Time zone", type: "timezone", required: true }] };
  assert.ok(validateStudioFormAnswers(ask, { tz: "Europe/Berlin" }).ok && validateStudioFormAnswers(ask, { tz: "UTC" }).ok);
  assert.ok(!validateStudioFormAnswers(ask, { tz: "my city" }).ok && !validateStudioFormAnswers(ask, {}).ok);
});
await check("a form closes on its day", () => {
  assert.ok(formTakesAnswers({}) && formTakesAnswers({ closesAt: new Date(Date.now() + 60_000).toISOString() }));
  assert.ok(!formTakesAnswers({ acceptingResponses: false }) && !formTakesAnswers({ closesAt: new Date(Date.now() - 60_000).toISOString() }));
});

await check("a message through Contact waits until its email is confirmed", async () => {
  const mails = [], told = [], base = { id: "t1", number: 7, conversationId: "c1" };
  let row = null;
  const nothing = async () => null, prisma = new Proxy({
    portalRequest: { create: async ({ data }) => (row = { ...base, ...data, accessKey: data.accessKey }), update: async ({ data }) => (row = { ...row, ...data }), findUnique: async () => row },
    workspaceMember: { findMany: async () => [{ userId: "u1" }] }, user: { findMany: async () => [], findUnique: nothing },
  }, { get: (tables, name) => tables[name] || new Proxy({}, { get: (_, method) => method === "findMany" ? async () => [] : nothing }) });
  const settings = { publicWebUrl: "https://studio.example/", studioName: "Raft Studio", mailEnabled: true, mailHost: "mail.example", mailPort: 587, mailUsername: "hi@studio.example", mailPassword: "abcd", mailFromAddress: "hi@studio.example", externalPortal: JSON.stringify({ player: { enabled: true, contact: { enabled: true } } }) };
  const service = createTicketService({ prisma, authorization: { hasToolPermission: () => true }, chat: { setTicketAccess() {}, post: async () => ({ id: "m1", uploads: [] }), spaceMembers: async () => [] }, readSettings: async () => settings, logActivity: async (entry) => { told.push(entry); }, jobQueue: { enqueue: async (job) => { mails.push(job.payload); } }, decorateUserForClient: async (user) => user });
  assert.ok(await service.canConfirm());
  const { key } = await service.open({ audience: "player", kind: "contact", title: "Press question", body: "Hello", contactName: "Robin", contactEmail: "robin@example.com", pending: true });
  assert.equal(told.length, 0);
  assert.equal(mails.length, 1);
  const link = /https:\S+/.exec(mails[0].text)[0], token = /confirm=([^&\s]+)/.exec(link)[1];
  assert.ok(link.startsWith(`https://studio.example/portal/t/7#k=${key}&confirm=`), link);
  assert.equal(await service.confirm(row, "nope"), null);
  assert.ok(row.pending);
  assert.ok(await service.confirm(row, token));
  assert.ok(!row.pending && told.length === 1);
});

const folder = mkdtempSync(path.join(os.tmpdir(), "cluster-clean-")), at = (name) => path.join(folder, name), sharp = createRequire(new URL("../../apps/server/package.json", import.meta.url))("sharp");
await check("a picture from outside is drawn again without where it was taken", async () => {
  await sharp({ create: { width: 40, height: 20, channels: 3, background: "#57c1ff" } }).withExif({ IFD0: { ImageDescription: "secret-place" } }).jpeg().toFile(at("in.jpg"));
  writeFileSync(at("in.jpg"), Buffer.concat([readFileSync(at("in.jpg")), Buffer.from("PK\u0003\u0004 hidden zip")]));
  assert.ok(readFileSync(at("in.jpg")).includes("secret-place"));
  await cleanFile(at("in.jpg"), at("out.jpg"), "image/jpeg");
  const clean = readFileSync(at("out.jpg")), info = await sharp(clean).metadata();
  assert.ok(!clean.includes("secret-place") && !clean.includes("hidden zip"));
  assert.deepEqual([info.width, info.height, info.exif], [40, 20, undefined]);
});
await check("a cover is drawn small, and one that can't be says why", async () => {
  const { createPublicPictures } = server("core/public-pictures.js"), library = at("library");
  mkdirSync(path.join(library, "derivatives/library-derivatives/bmp"), { recursive: true });
  await sharp({ create: { width: 3000, height: 1500, channels: 3, background: "#57c1ff" } }).png().toFile(path.join(library, "cover.png"));
  await sharp({ create: { width: 300, height: 150, channels: 3, background: "#57c1ff" } }).jpeg().toFile(path.join(library, "derivatives/library-derivatives/bmp/thumbnail.jpg"));
  writeFileSync(path.join(library, "cover.bmp"), "BM not one sharp can open");
  const items = { ok: { mimeType: "image/png", fileName: "cover.png" }, bmp: { mimeType: "image/bmp", fileName: "cover.bmp" }, odd: { mimeType: "image/bmp", fileName: "cover.bmp" }, gone: { mimeType: "image/png", fileName: "nothing.png" }, out: { mimeType: "image/png", fileName: "../secret.png" }, doc: { mimeType: "application/pdf", fileName: "cover.png" } };
  const prisma = { libraryItem: { findFirst: async ({ where }) => items[where.id] ? { ...items[where.id], checksumSha256: where.id, updatedAt: new Date() } : null }, libraryDerivative: { findFirst: async ({ where }) => where.itemId === "bmp" ? { storagePath: path.join(library, "derivatives/library-derivatives/bmp/thumbnail.jpg") } : null } };
  const pictures = createPublicPictures({ prisma, layout: { libraryFilesRoot: library, libraryArchiveRoot: library, runtimeRoot: path.join(library, "derivatives") } });
  assert.equal((await sharp((await pictures.read("ok", 900)).body).metadata()).width, 960);
  assert.equal((await sharp((await pictures.read("bmp", 1920)).body).metadata()).width, 300, "drawn from the Library's own preview");
  for (const [id, why] of [["odd", /PNG, JPG or WebP/], ["gone", /missing/], ["out", /missing/], ["doc", /isn't a picture/], ["nobody", /isn't in the Library/]]) assert.match((await pictures.read(id)).problem, why, id);
});
await check("phone pictures aren't taken for videos", () => {
  const { detectedMimeType } = server("core/uploads.js"), box = (...brands) => { const body = Buffer.concat([Buffer.alloc(4), Buffer.from("ftyp"), Buffer.from(brands[0]), Buffer.alloc(4), ...brands.slice(1).map((name) => Buffer.from(name)), Buffer.alloc(40)]); body.writeUInt32BE(16 + (brands.length - 1) * 4); return body; };
  for (const [brands, mime] of [[["avif", "mif1"], "image/avif"], [["mif1", "avif"], "image/avif"], [["heic", "mif1"], "image/heic"], [["isom", "mp42"], "video/mp4"], [["qt  "], "video/quicktime"]]) assert.equal(detectedMimeType(box(...brands)), mime, brands[0]);
});
await check("something that only says it's a picture is refused", async () => {
  writeFileSync(at("fake.png"), Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("<script>alert(1)</script>")]));
  await assert.rejects(cleanFile(at("fake.png"), at("fake-out.png"), "image/png"), FileRefused);
  writeFileSync(at("fake.pdf"), "%PDF-1.7 nothing here");
  await assert.rejects(cleanFile(at("fake.pdf"), at("fake-out.pdf"), "application/pdf"), FileRefused);
});
rmSync(folder, { recursive: true, force: true });

console.log(`\n${passed} portal checks passed.`);
