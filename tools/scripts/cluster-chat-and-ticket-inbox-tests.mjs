// Messages: what's encrypted, who's in a chat, polls, check-ins, and what may be sent.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(os.tmpdir(), "cluster-chat-"));
process.env.CLUSTER_SECRET_KEY ||= "a-test-key-for-messages-that-is-long-enough";
const require = createRequire(import.meta.url), server = (file) => require(`../../apps/server/dist/${file}`);
const read = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log(`PASS ${name}`); };

const { sealText, openText, isSealedText } = server("core/sealed-text.js");
const { sealFile, openSealedFile } = server("core/sealed-files.js");
const { nextCheckIn, checkInSchema, readCheckIn, isMuted } = server("domains/chat/chat-send.js");
const { readSpaceKey } = server("domains/chat/chat-core.js");
const { chatObjectsSchema, parseChatObjects, CHAT_OBJECT_KINDS } = server("domains/chat/chat-objects.js");
const { attachmentsSchema } = server("core/chunked-attachments.js");
const policy = server("domains/access/request-policy.js");
const { liveEvents } = server("core/live-events.js");
const { looksLikeSecret } = await import("../../packages/renderer/src/core/secret-catcher.ts");

await check("messages are encrypted, and two alike don't look alike", () => {
  const one = sealText("Meet at ten"), two = sealText("Meet at ten");
  assert.ok(isSealedText(one) && one !== two && !one.includes("Meet"));
  assert.equal(openText(one), "Meet at ten");
  assert.equal(openText(two), "Meet at ten");
});
await check("messages from before still read, and an empty one stays empty", () => {
  assert.equal(openText("From last year"), "From last year");
  assert.equal(sealText(""), "");
  assert.equal(openText(null), "");
});
await check("a message that pastes encrypted text stays that text", () => {
  const pasted = sealText("inner");
  assert.equal(openText(sealText(pasted)), pasted);
});
await check("a message with a broken seal says why instead of failing", () => {
  const value = sealText("hello");
  assert.match(openText(`${value.slice(0, -6)}AAAAAA`), /recovery key/);
});

const collect = async (stream) => { const parts = []; for await (const part of stream) parts.push(part); return Buffer.concat(parts); };
await check("files are encrypted on disk and can be read from any point", async () => {
  const plain = randomBytes(300_007), input = path.join(folder, "in"), output = path.join(folder, "out");
  writeFileSync(input, plain);
  await sealFile("file-1", input, output);
  const sealed = readFileSync(output);
  assert.ok(!sealed.includes(plain.subarray(0, 32)));
  for (const [start, end] of [[0, plain.length - 1], [0, 0], [15, 16], [17, 4096], [200_001, 300_006]]) assert.deepEqual(await collect(await openSealedFile("file-1", output, { start, end })), plain.subarray(start, end + 1));
  assert.notDeepEqual(await collect(await openSealedFile("file-2", output, { start: 0, end: 63 })), plain.subarray(0, 64));
});

await check("a check-in asks at that time where it was set up, on its days", () => {
  const weekdays = { question: "What's next?", days: [1, 2, 3, 4, 5], time: "09:30", tz: "America/New_York" };
  assert.equal(nextCheckIn(weekdays, new Date("2027-01-01T15:00:00Z")).toISOString(), "2027-01-04T14:30:00.000Z");
  assert.equal(nextCheckIn(weekdays, new Date("2027-01-04T14:30:00Z")).toISOString(), "2027-01-05T14:30:00.000Z");
});
await check("a check-in keeps its hour when the clocks change", () => {
  const sunday = { question: "Weekly look back", days: [0], time: "09:00", tz: "America/New_York" };
  assert.equal(nextCheckIn(sunday, new Date("2027-03-08T00:00:00Z")).toISOString(), "2027-03-14T13:00:00.000Z");
  assert.equal(nextCheckIn(sunday, new Date("2027-03-01T00:00:00Z")).toISOString(), "2027-03-07T14:00:00.000Z");
});
await check("a check-in far ahead of UTC lands on the right day", () => {
  assert.equal(nextCheckIn({ question: "Standup", days: [1], time: "08:00", tz: "Pacific/Auckland" }, new Date("2027-01-02T00:00:00Z")).toISOString(), "2027-01-03T19:00:00.000Z");
});
await check("a check-in needs a real time zone and at least a day", () => {
  assert.ok(!checkInSchema.safeParse({ question: "Hello?", days: [1], time: "09:00", tz: "Moon/Base" }).success);
  assert.ok(!checkInSchema.safeParse({ question: "Hello?", days: [], time: "09:00", tz: "UTC" }).success);
  assert.equal(readCheckIn("not json"), null);
});

await check("a chat belongs to a project, a team or a department", () => {
  assert.deepEqual(readSpaceKey("project:p1"), { kind: "project", id: "p1" });
  assert.deepEqual(readSpaceKey("department:d:1"), { kind: "department", id: "d:1" });
  assert.equal(readSpaceKey("user:u1"), null);
  assert.equal(readSpaceKey(null), null);
});
await check("mute ends by itself", () => {
  assert.ok(isMuted({ mutedUntil: new Date(Date.now() + 60_000) }));
  assert.ok(!isMuted({ mutedUntil: new Date(Date.now() - 60_000) }) && !isMuted(null));
});
await check("up to ten things from Cluster go with a message", () => {
  assert.ok(CHAT_OBJECT_KINDS.includes("ticket") && CHAT_OBJECT_KINDS.includes("build"));
  assert.ok(chatObjectsSchema.safeParse(Array.from({ length: 10 }, (_, id) => ({ kind: "card", id: `c${id}` }))).success);
  assert.ok(!chatObjectsSchema.safeParse(Array.from({ length: 11 }, (_, id) => ({ kind: "card", id: `c${id}` }))).success);
  assert.ok(!chatObjectsSchema.safeParse([{ kind: "vault", id: "v" }]).success);
  assert.deepEqual(parseChatObjects({ objects: "broken" }), []);
});
await check("pictures, videos and PDFs can be sent; people outside have smaller limits", () => {
  const ok = (type, size, outside) => attachmentsSchema(6, { outside }).safeParse([{ name: "file", type, size }]).success;
  assert.ok(ok("image/png", 1e6) && ok("application/pdf", 1e6) && ok("video/mp4", 200e6));
  assert.ok(!ok("application/zip", 10) && !ok("image/svg+xml", 10) && !ok("text/html", 10));
  assert.ok(!ok("video/mp4", 299e6, true) && ok("video/mp4", 5e6, true));
});
await check("chat and tickets need a session", () => {
  for (const url of ["/api/chat/summary", "/api/studio/tickets/summary", "/api/chat/attachments/a", "/api/chat/oversight"]) assert.ok(!policy.isPublicRequest(url));
});
await check("live events reach only their people, and broadcasts reach everyone", () => {
  const seen = [], stop = liveEvents.subscribe("user-a", (type) => seen.push(type));
  liveEvents.publish(["user-a", "user-b"], "chat", { kind: "message" });
  liveEvents.publish(["user-b"], "chat", { kind: "message" });
  liveEvents.broadcast("tickets", { id: "t1" });
  stop();
  liveEvents.publish(["user-a"], "chat", { kind: "late" });
  assert.deepEqual(seen, ["chat", "tickets"]);
});
await check("passwords and keys are caught before they're sent", () => {
  for (const text of ["password: Hunter2!", "the pin is 4821", "api key = a8f9-22bb", `ghp_${"a1".repeat(18)}`, "AKIAABCDEFGHIJKLMNOP", "-----BEGIN RSA PRIVATE KEY-----"]) assert.ok(looksLikeSecret(text), text);
});
await check("talking about passwords isn't one", () => {
  for (const text of ["the password is wrong", "Did you reset the login?", "pin: https://example.com/board", "Can you pass me the scissors", "Token economy looks good"]) assert.ok(!looksLikeSecret(text), text);
});

const routes = read("apps/server/src/domains/chat/chat-routes.ts"), emoji = new RegExp(/const EMOJI = \/(.+)\/u;/.exec(routes)[1], "u");
await check("reactions are emoji, not digits or #", () => {
  for (const sign of ["👍", "🇺🇸", "1️⃣", "👍🏽"]) assert.ok(emoji.test(sign));
  for (const sign of ["123", "#", "ok"]) assert.ok(!emoji.test(sign));
});

rmSync(folder, { recursive: true, force: true });
console.log(`\n${passed} chat checks passed.`);
