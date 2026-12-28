// Push notifications to the iOS app: APNs token signing, who gets a push, what it
// says, device registration and clean-up, against a stand-in for Apple. No network.
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { readFileSync } from "node:fs";

process.env.CLUSTER_SETTINGS_ENCRYPTION_KEY ||= "push-test-key-0123456789abcdef0123456789abcdef";
const { tsImport } = await import("tsx/esm/api");
const { apnsToken, apnsTokenGone, assertApnsKey, createApnsSender } = await tsImport("../../apps/server/src/domains/push/apns.ts", import.meta.url);
const { pushPayload, readPushConfig, registerPushRoutes, wantsPush } = await tsImport("../../apps/server/src/domains/push/push-routes.ts", import.meta.url);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" });
const credentials = { teamId: "TEAM123456", keyId: "KEY1234567", privateKey: pem, bundleId: "dev.azurestudios.cluster" };

// Token: ES256 over header.claims, verifiable with the key's public half.
const token = apnsToken(credentials, Date.UTC(2026, 11, 10));
const [header, claims, signature] = token.split(".");
check("token names the key and team", JSON.parse(Buffer.from(header, "base64url")).kid === "KEY1234567" && JSON.parse(Buffer.from(claims, "base64url")).iss === "TEAM123456");
check("token is a valid ES256 signature", verify("sha256", Buffer.from(`${header}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
assert.doesNotThrow(() => assertApnsKey(pem));
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" });
check("only P-256 keys are accepted", (() => { try { assertApnsKey(rsa); return false; } catch (error) { return error.code === "PUSH_KEY_INVALID"; } })());

// Sender: right host, topic and headers; the signed token is reused.
const sent = [];
const sender = createApnsSender(async (request) => { sent.push(request); return { status: 200, reason: null }; });
await sender.send(credentials, "sandbox", "ab".repeat(32), { aps: {} }, { collapseId: "n1" });
await sender.send(credentials, "production", "cd".repeat(32), { aps: {} });
check("sandbox and production go to their own hosts", sent[0].host === "https://api.sandbox.push.apple.com" && sent[1].host === "https://api.push.apple.com");
check("requests carry topic, alert type and collapse id", sent[0].headers["apns-topic"] === "dev.azurestudios.cluster" && sent[0].headers["apns-push-type"] === "alert" && sent[0].headers["apns-collapse-id"] === "n1" && sent[0].path === `/3/device/${"ab".repeat(32)}`);
check("the provider token is cached between pushes", sent[0].headers.authorization === sent[1].headers.authorization);
check("dead tokens are recognised", apnsTokenGone({ status: 410, reason: "Unregistered" }) && apnsTokenGone({ status: 400, reason: "BadDeviceToken" }) && !apnsTokenGone({ status: 429, reason: "TooManyRequests" }));

// Who gets a push.
const record = (extra = {}) => ({ id: "n1", userId: "u1", title: "Card commented", message: "Island day/night cycle", projectLabel: "Azure Archipelago",
  actorLabel: "Alex", entityType: "card", entityId: "c1", cardId: "c1", projectId: "p1", priority: "medium", category: "work",
  groupKey: "card:c1", metadata: { notificationPolicy: { popup: true, phone: true } }, ...extra });
check("pushes what the person sends to their phone", wantsPush(record()));
check("everything else stays off it", !wantsPush(record({ metadata: { notificationPolicy: { popup: true, phone: false } } })) && !wantsPush(record({ metadata: {} })));

// What it says.
const full = pushPayload(record(), { previews: "full" }, 4);
check("a push has the title, project, message, badge and where to open", full.aps.alert.title === "Card commented" && full.aps.alert.subtitle === "Azure Archipelago"
  && full.aps.alert.body === "Island day/night cycle" && full.aps.badge === 4 && full.aps["thread-id"] === "card:c1" && full.cluster.cardId === "c1" && full.cluster.entityType === "card");
const hidden = pushPayload(record(), { previews: "hidden" }, 4);
const answer = { id: "reply", label: "Reply", method: "POST", path: "/api/chat/conversations/c/messages", body: {}, input: { field: "body", placeholder: "Reply" } };
const approve = { id: "approve", label: "Approve", method: "POST", path: "/api/x", body: { decision: "approved" } }, menu = { id: "quieter", label: "Quieter", menu: true, method: "PATCH", path: "/api/me/preferences" };
const asked = pushPayload(record({ quote: "Can we swap it?", actions: [answer, menu] }), { previews: "full" }, 1);
check("the lock screen gets what they wrote and the buttons that fit", full.aps.category === "CLUSTER_NOTIFICATION" && asked.aps.category === "CLUSTER_CHAT" && asked.aps.alert.body === "Can we swap it?"
  && asked.cluster.actions.length === 1 && asked.cluster.actions[0].field === "body" && pushPayload(record({ actions: [approve, { ...answer, id: "changes" }] }), { previews: "full" }, 1).aps.category === "CLUSTER_REVIEW");
check("a push never outgrows what Apple accepts", Buffer.byteLength(JSON.stringify(pushPayload(record({ message: "é".repeat(400), actions: [{ ...approve, body: { reason: "x".repeat(4000) } }] }), { previews: "full" }, 1))) < 4096);
check("hidden previews keep everything off the lock screen", !JSON.stringify(hidden.aps).includes("Island") && hidden.cluster.projectName === null && hidden.cluster.actor === null && hidden.cluster.entityId === "c1");

// Routes and delivery against a stand-in database.
const routes = new Map();
const app = new Proxy({}, { get: (_, method) => (path, handler) => routes.set(`${String(method).toUpperCase()} ${path}`, handler) });
const settings = new Map();
const devices = [];
const sessions = new Map([["s1", { revokedAt: null, expiresAt: new Date(Date.now() + 3600_000) }], ["s-old", { revokedAt: new Date(), expiresAt: new Date(Date.now() + 3600_000) }]]);
let nextId = 1;
const matches = (row, where = {}) => Object.entries(where).every(([key, value]) => key === "id" && value?.in ? value.in.includes(row.id) : row[key] === value);
const prisma = {
  appSetting: {
    findUnique: async ({ where }) => settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null,
    upsert: async ({ where, create, update }) => { settings.set(where.key, (settings.has(where.key) ? update : create).value); },
    deleteMany: async ({ where }) => { settings.delete(where.key); },
  },
  session: { findUnique: async ({ where }) => sessions.get(where.id) || null },
  user: { findUnique: async () => ({ preferences: "{}", archived: false, accountState: "ACTIVE" }) },
  pushDevice: {
    findMany: async ({ where, skip = 0 }) => devices.filter((row) => matches(row, where)).slice(skip),
    count: async ({ where }) => devices.filter((row) => matches(row, where)).length,
    upsert: async ({ where, create, update }) => {
      const existing = devices.find((row) => row.token === where.token);
      if (existing) Object.assign(existing, update, { updatedAt: new Date() });
      else devices.push({ id: `d${nextId++}`, disabledAt: null, ...create, updatedAt: new Date() });
    },
    update: async ({ where, data }) => Object.assign(devices.find((row) => row.id === where.id), data),
    updateMany: async ({ where, data }) => devices.filter((row) => matches(row, where)).forEach((row) => Object.assign(row, data)),
    deleteMany: async ({ where }) => { for (let i = devices.length - 1; i >= 0; i -= 1) if (matches(devices[i], where)) devices.splice(i, 1); },
  },
};
const reply = () => { const state = { code: 200, body: null, headers: {} }; return Object.assign(state, { code(value) { state.status = value; return state; }, send(body) { state.body = body; return state; }, header(name, value) { state.headers[name] = value; return state; } }); };
const apnsCalls = [];
let apnsAnswer = { status: 200, reason: null };
let currentUser = "u1";
const push = registerPushRoutes({
  app, prisma,
  authorization: { requireAdmin: async () => ({ id: "u1", isAdmin: true }) },
  getCurrentUser: async () => ({ id: currentUser, isAdmin: currentUser === "u1" }),
  getCurrentSession: async () => ({ id: "s1" }),
  notifications: { summary: async () => ({ unread: 3 }) },
  sender: createApnsSender(async (request) => { apnsCalls.push(request); return apnsAnswer; }),
  liveActivityIntervalMs: 0,
});
check("config, test and device routes are registered", ["GET /api/admin/push", "PUT /api/admin/push", "DELETE /api/admin/push", "POST /api/admin/push/test", "POST /api/me/push-devices", "DELETE /api/me/push-devices/:token"].every((key) => routes.has(key)));

const badKey = reply();
await routes.get("PUT /api/admin/push")({ body: { teamId: "TEAM123456", keyId: "KEY1234567", bundleId: "dev.azurestudios.cluster", privateKey: rsa } }, badKey);
check("a wrong key is refused before saving", badKey.status === 400 && !settings.size);
await routes.get("PUT /api/admin/push")({ body: { teamId: "TEAM123456", keyId: "KEY1234567", bundleId: "dev.azurestudios.cluster", previews: "full", privateKey: pem } }, reply());
check("the key is stored encrypted", !settings.get("push.apns").includes("PRIVATE KEY") && (await readPushConfig(prisma)).privateKey.trim() === pem.trim());
const status = await routes.get("GET /api/admin/push")({}, reply());
check("status never returns the key", status.configured && !JSON.stringify(status).includes("PRIVATE"));

await routes.get("POST /api/me/push-devices")({ body: { token: "AB".repeat(32), environment: "sandbox", bundleId: "dev.azurestudios.cluster", deviceName: "iPhone" } }, reply());
check("a device registers against its session", devices.length === 1 && devices[0].token === "ab".repeat(32) && devices[0].sessionId === "s1");

const delivered = await push.deliver(record());
check("a notification reaches the device with the unread badge", delivered.sent === 1 && JSON.parse(apnsCalls[0].body).aps.badge === 3 && apnsCalls[0].path.endsWith("ab".repeat(32)));

devices[0].sessionId = "s-old";
await push.deliver(record());
check("a signed-out session stops its pushes", devices[0].disabledAt instanceof Date && apnsCalls.length === 1);

devices[0].sessionId = "s1"; devices[0].disabledAt = null;
apnsAnswer = { status: 410, reason: "Unregistered" };
await push.deliver(record());
check("an uninstalled app's token is retired", devices[0].disabledAt instanceof Date && devices[0].failureReason === "Unregistered");

await routes.get("DELETE /api/me/push-devices/:token")({ params: { token: "ab".repeat(32) } }, reply());
check("signing out removes the device", devices.length === 0);

const panel = read("../../packages/renderer/src/features/admin/PushNotificationsPanel.tsx");
// Setup needs only the .p8: the admin's own iPhone app reports team and bundle.
await routes.get("DELETE /api/admin/push")({}, reply());
currentUser = "u2";
await routes.get("POST /api/me/push-devices")({ body: { token: "CD".repeat(32), environment: "production", bundleId: "evil.example", deviceName: "iPhone", teamId: "ZZZZZZZZZZ" } }, reply());
check("someone else's phone doesn't fill in the admin's setup", (await routes.get("GET /api/admin/push")({}, reply())).teamId === "");
currentUser = "u1";
await routes.get("POST /api/me/push-devices")({ body: { token: "EF".repeat(32), environment: "production", bundleId: "dev.azurestudios.cluster", deviceName: "iPhone", teamId: "TEAM123456" } }, reply());
const detected = await routes.get("GET /api/admin/push")({}, reply());
check("the admin's phone fills in the Team ID", detected.teamId === "TEAM123456" && detected.bundleId === "dev.azurestudios.cluster" && detected.fromPhone === true && !detected.configured);
const badTeam = await routes.get("POST /api/me/push-devices")({ body: { token: "EF".repeat(32), environment: "production", teamId: "not a team" } }, reply()).catch((error) => error);
check("a malformed team ID is refused", badTeam instanceof Error);
check("choosing the .p8 saves when the rest is known", /AuthKey_\(\[A-Z0-9\]\{10\}\)/.test(panel) && /await save\(\{ keyId: nextKeyId, privateKey: text \}\)/.test(panel));
check("the iPhone app reports its signing team", /ClusterTeamID/.test(read("../../apps/ios/Info.plist")) && /body\["teamId"\] = team/.test(read("../../apps/ios/Cluster/Core/AppModel.swift")));

// Apple's association file names the app so it can use this server's passkeys.
const association = await routes.get("GET /.well-known/apple-app-site-association")({}, reply());
check("the association file names the iPhone app from what an admin's phone reported", JSON.stringify(association) === JSON.stringify({ webcredentials: { apps: ["TEAM123456.dev.azurestudios.cluster"] } }));
check("the host passes the association file to the server", /pathValue == "\/\.well-known\/apple-app-site-association"/.test(read("../../apps/host-go/gateway.go")));

// Wiring.
const server = read("../../apps/server/src/app/cluster-server.ts");
const service = read("../../apps/server/src/domains/notifications/notification-service.ts");
const discord = read("../../apps/server/src/app/server-discord-runtime.ts");
const migration = read("../../apps/server/prisma/migrations/20261210230000_push_devices/migration.sql");
const schema = read("../../apps/server/prisma/schema.prisma");
const rewrap = read("../../apps/server/src/domains/auth/security-secret-rewrap.ts");
const preferences = read("../../apps/server/src/domains/users/user-preference-routes.ts");
check("Discord and pushes both run after a notification lands", /addExternalDeliveryHandler/.test(service) && /addExternalDeliveryHandler\(\(record: any\) => discord/.test(discord) && /notificationService\.addExternalDeliveryHandler\(\(record: any\) => \{ void push\.deliver\(record\); \}\)/.test(server));
check("devices are a table tied to their owner", /CREATE TABLE "PushDevice"/.test(migration) && /"PushDevice_token_key"/.test(migration) && /ON DELETE CASCADE/.test(migration) && /model PushDevice \{/.test(schema));
check("the APNs key is re-encrypted with the other server secrets", /rewrapPushSecrets\(prisma\)/.test(rewrap));
check("people choose what reaches their phone", /phone: z\.boolean\(\)\.optional\(\)/.test(preferences));
check("admins add the key from Integrations", /\/api\/admin\/push/.test(panel) && /\.p8/.test(panel));

console.log(`\n${passed} push checks passed`);
