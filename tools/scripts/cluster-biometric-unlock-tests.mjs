// Face ID and passkeys in place of the PIN, and Face ID sign-in: enrolling a
// phone key with the PIN or password, single-use challenges bound to one
// action, and everything that must fail.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const { tsImport } = await import("tsx/esm/api");
const { biometricPurposeAllowed, finishBiometricLogin, issuePasskeyProof, registerBiometricKeyRoutes, spkiFromRawP256, startBiometricLogin } = await tsImport("../../apps/server/src/domains/auth/biometric-keys.ts", import.meta.url);
const { verifySecurityPinCredential } = await tsImport("../../apps/server/src/core/security-pin-credential.ts", import.meta.url);
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };
const rejects = async (promise) => { try { await promise; return false; } catch { return true; } };

// A phone key as iOS exports it: the raw uncompressed point, base64.
const phone = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const raw = phone.publicKey.export({ format: "jwk" });
const point = Buffer.concat([Buffer.from([4]), Buffer.from(raw.x, "base64url"), Buffer.from(raw.y, "base64url")]).toString("base64");
check("raw P-256 points become SPKI", spkiFromRawP256(point).length > 80);
check("anything else is refused", (() => { try { spkiFromRawP256(Buffer.alloc(65, 1).toString("base64")); return false; } catch { return true; } })());

// Stand-in database.
const challenges = [];
const keys = [];
const events = [];
const owner = { id: "u1", pinHash: null, passwordChangedAt: null };
let nextId = 1;
const match = (row, where = {}) => Object.entries(where).every(([key, value]) => {
  if (value && typeof value === "object" && "lt" in value) return row[key] < value.lt;
  if (value && typeof value === "object" && "in" in value) return value.in.includes(row[key]);
  return row[key] === value;
});
const prisma = {
  user: { findUnique: async () => owner },
  authenticatorChallenge: {
    findUnique: async ({ where }) => challenges.find((row) => row.challengeHash === where.challengeHash) || null,
    updateMany: async ({ where, data }) => { const rows = challenges.filter((row) => match(row, where)); rows.forEach((row) => Object.assign(row, data)); return { count: rows.length }; },
    deleteMany: async ({ where }) => { for (let i = challenges.length - 1; i >= 0; i -= 1) if (match(challenges[i], where)) challenges.splice(i, 1); },
    create: async ({ data }) => { const row = { id: `c${nextId++}`, consumedAt: null, ...data }; challenges.push(row); return row; },
  },
  biometricKey: {
    findMany: async ({ where, skip = 0 }) => keys.filter((row) => match(row, where)).slice(skip),
    findFirst: async ({ where, include }) => { const row = keys.find((entry) => match(entry, where)); return row ? include?.user ? { ...row, user: owner } : row : null; },
    create: async ({ data }) => { const row = { id: `k${nextId++}`, revokedAt: null, lastUsedAt: null, createdAt: new Date(), ...data }; keys.push(row); return row; },
    update: async ({ where, data }) => Object.assign(keys.find((row) => row.id === where.id), data),
    updateMany: async ({ where, data }) => { const rows = keys.filter((row) => match(row, where)); rows.forEach((row) => Object.assign(row, data)); return { count: rows.length }; },
  },
};
const logSecurityEvent = async (event) => { events.push(event); };
const routes = new Map();
const app = new Proxy({}, { get: (_, method) => (path, handler) => routes.set(`${String(method).toUpperCase()} ${path}`, handler) });
const reply = () => { const state = { headers: {} }; return Object.assign(state, { code(value) { state.status = value; return state; }, send(body) { state.body = body; return state; }, header(name, value) { state.headers[name] = value; return state; } }); };
const pinChecks = [];
registerBiometricKeyRoutes({
  app, prisma, logSecurityEvent,
  getCurrentUser: async () => ({ id: "u1" }),
  verifyUserPin: async (user, pin, purpose) => { pinChecks.push({ pin, purpose }); if (pin !== "2468") throw new Error("Incorrect PIN."); },
  verifyUserPassword: async (user, password) => password === "right horse",
});
const verify = (proof, purpose) => verifySecurityPinCredential({ prisma, userId: "u1", pin: proof, purpose, logSecurityEvent });
const challengeFor = async (keyId, purpose) => routes.get("POST /api/me/biometric-keys/:id/challenge")({ params: { id: keyId }, body: { purpose } }, reply());
const proofFor = (issued) => `bk1.${issued.challenge}.${sign("sha256", Buffer.from(issued.message), phone.privateKey).toString("base64url")}`;

// Enrolling.
const wrongPin = reply();
await routes.get("POST /api/me/biometric-keys")({ body: { publicKey: point, name: "iPhone", pin: "1111" } }, wrongPin);
check("enrolling needs the right PIN", wrongPin.status === 401 && keys.length === 0);
const loop = reply();
await routes.get("POST /api/me/biometric-keys")({ body: { publicKey: point, name: "iPhone", pin: "bk1.x.y" } }, loop);
check("a Face ID proof can't enroll another key", loop.status === 400 && keys.length === 0);
const enrolled = await routes.get("POST /api/me/biometric-keys")({ body: { publicKey: point, name: "iPhone", pin: "2468" } }, reply());
const keyId = enrolled.key.id;
check("the right PIN enrolls the phone", enrolled.ok && keys.length === 1 && pinChecks.at(-1).purpose === "enroll_biometric_key");

const wrongPassword = reply();
await routes.get("POST /api/me/biometric-keys")({ body: { publicKey: point, name: "iPhone", password: "wrong" } }, wrongPassword);
check("the wrong password enrolls nothing", wrongPassword.status === 401 && keys.length === 1);
await assert.rejects(async () => routes.get("POST /api/me/biometric-keys")({ body: { publicKey: point, name: "iPhone" } }, reply()));
check("neither does leaving both out", keys.length === 1);
const byPassword = await routes.get("POST /api/me/biometric-keys")({ body: { publicKey: point, name: "iPhone", password: "right horse" } }, reply());
check("the password enrolls a phone without a PIN", byPassword.ok && keys.length === 2);

// Using it.
const issued = await challengeFor(keyId, "clock_in");
check("a challenge is single-use data, not cached", issued.ok && issued.challenge.length >= 40 && issued.message.includes("\nclock_in\n"));
const proof = proofFor(issued);
check("a signed challenge passes for its action", await verify(proof, "clock_in"));
check("and works only once", await rejects(verify(proof, "clock_in")));
check("success is audited", events.some((event) => event.event === "account.biometric_unlock_verified" && event.metadata.purpose === "clock_in"));

const other = await challengeFor(keyId, "clock_out");
check("a proof made for one action can't do another", await rejects(verify(proofFor(other), "clock_in")));

for (const purpose of ["apply_server_configuration", "reauth:server_configuration", "switch_clock"]) check(`Face ID confirms ${purpose}`, await verify(proofFor(await challengeFor(keyId, purpose)), purpose));
const typed = reply();
await routes.get("POST /api/me/biometric-keys/:id/challenge")({ params: { id: keyId }, body: { purpose: "enroll_biometric_key" } }, typed);
check("turning Face ID on and leaving a kiosk stay typed", typed.status === 403 && ["enroll_biometric_key", "exit_kiosk", "exit_signed_out_kiosk", "", "Reauth:x", "reauth:a:b"].every((purpose) => !biometricPurposeAllowed(purpose)));

const forged = await challengeFor(keyId, "clock_in");
const stranger = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
check("a different key's signature fails", await rejects(verify(`bk1.${forged.challenge}.${sign("sha256", Buffer.from(forged.message), stranger.privateKey).toString("base64url")}`, "clock_in")));

const late = await challengeFor(keyId, "clock_in");
challenges.find((row) => row.consumedAt === null && row.expiresAt > new Date()).expiresAt = new Date(Date.now() - 1000);
check("an expired challenge fails", await rejects(verify(proofFor(late), "clock_in")));

const beforeRevoke = await challengeFor(keyId, "start_break");
await routes.get("DELETE /api/me/biometric-keys/:id")({ params: { id: keyId } }, reply());
check("turning Face ID off stops its proofs", await rejects(verify(proofFor(beforeRevoke), "start_break")));
check("failures are audited", events.filter((event) => event.event === "account.biometric_unlock_failed").length >= 4);
check("a plain PIN still goes the PIN way", (await rejects(verify("2468", "clock_in"))) && !events.some((event) => event.reasonCode === "BIOMETRIC_PROOF_MALFORMED" && event.metadata?.purpose === "plain"));

// A passkey in place of the PIN.
const token = await issuePasskeyProof({ prisma, userId: "u1", purpose: "clock_in" });
check("a passkey's token is refused for another action", await rejects(verify(token, "clock_out")));
check("and is used up by trying", await rejects(verify(token, "clock_in")));
check("for its own action it passes once", await verify(await issuePasskeyProof({ prisma, userId: "u1", purpose: "clock_in" }), "clock_in"));
check("someone else's token is refused", await rejects(verify(await issuePasskeyProof({ prisma, userId: "u2", purpose: "clock_in" }), "clock_in")));
check("a made-up token is refused", await rejects(verify("pk1.nothing", "clock_in")));

// Signing in.
const phoneId = byPassword.key.id, signed = (issued, key = phone) => ({ challenge: issued.challenge, signature: sign("sha256", Buffer.from(issued.message), key.privateKey).toString("base64url") });
const login = signed(await startBiometricLogin(prisma, phoneId));
check("the phone's key signs its owner in", (await finishBiometricLogin(prisma, login))?.user.id === "u1");
check("a sign-in can't be replayed", (await finishBiometricLogin(prisma, login)) === null);
check("another key can't sign for it", (await finishBiometricLogin(prisma, signed(await startBiometricLogin(prisma, phoneId), stranger))) === null);
const unknown = await startBiometricLogin(prisma, "nope");
check("an unknown key looks like any other, and gets nowhere", unknown.challenge.length >= 40 && (await finishBiometricLogin(prisma, signed(unknown))) === null);
check("a key that was turned off can't sign in", (await finishBiometricLogin(prisma, signed(await startBiometricLogin(prisma, keyId)))) === null);
const action = await challengeFor(phoneId, "clock_in");
check("a proof for an action doesn't open a session", (await finishBiometricLogin(prisma, signed(action))) === null);
const session = await startBiometricLogin(prisma, phoneId);
check("and a sign-in doesn't confirm an action", await rejects(verify(`bk1.${session.challenge}.${signed(session).signature}`, "clock_in")));
owner.passwordChangedAt = new Date(Date.now() + 1000);
check("changing the password stops older keys signing in", (await finishBiometricLogin(prisma, signed(await startBiometricLogin(prisma, phoneId)))) === null);

// Wiring.
for (const [file, label] of [["domains/access/request-policy.ts", "without a session"], ["core/session-security.ts", "without a CSRF token"], ["core/request-workload.ts", "behind the sign-in rate limit"], ["core/runtime-access-state.ts", "while the server is held"]]) {
  const source = read(`../../apps/server/src/${file}`);
  check(`Face ID sign-in works ${label}`, source.includes('"/api/auth/biometric/login/start"') && source.includes('"/api/auth/biometric/login/verify"'));
}
const admin = read("../../apps/server/src/domains/auth/auth-admin-routes.ts");
const offboarding = read("../../apps/server/src/domains/studio-systems/studio-offboarding-routes.ts");
const migration = read("../../apps/server/prisma/migrations/20261211000000_biometric_keys/migration.sql");
check("admin resets and offboarding turn Face ID off too", (admin.match(/biometricKey\.updateMany/g) || []).length === 2 && (offboarding.match(/biometricKey\.updateMany/g) || []).length === 2);
check("keys are a table tied to their owner", /CREATE TABLE "BiometricKey"/.test(migration) && /ON DELETE CASCADE/.test(migration));

console.log(`\n${passed} Face ID checks passed`);
