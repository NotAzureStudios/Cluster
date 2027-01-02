import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { z } from "zod";

/**
 * Face ID in place of the security PIN on a phone. The phone keeps a P-256 key
 * in its Secure Enclave that only signs after Face ID; enrolling it takes the
 * PIN or password once. For each action the server issues a single-use
 * challenge bound to that action, and the signed challenge is accepted where a
 * PIN would be. The same key can sign its owner in, with a challenge that says
 * so: a proof for an action never opens a session, or the other way round.
 *
 * A passkey stands in for the PIN too (Touch ID, Windows Hello, a security
 * key): once it checks out, the server hands back a single-use token for that
 * one action.
 */
export const BIOMETRIC_PROOF_PREFIX = "bk1.";
export const PASSKEY_PROOF_PREFIX = "pk1.";
const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const MAX_KEYS_PER_USER = 10;

/** Turning Face ID on needs something the person knows, and leaving a kiosk happens on someone else's screen. */
const TYPED_ONLY = new Set(["enroll_biometric_key", "exit_kiosk", "exit_signed_out_kiosk"]);
export const biometricPurposeAllowed = (purpose: string) => /^[a-z_]{1,80}(:[a-z_]{1,80})?$/.test(purpose) && !TYPED_ONLY.has(purpose);

// DER prefix that turns a raw uncompressed P-256 point (65 bytes) into SPKI.
const P256_SPKI_PREFIX = Buffer.from("3059301306072a8648ce3d020106082a8648ce3d030107034200", "hex");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export function biometricProofMessage(input: { userId: string; keyId: string; purpose: string; challenge: string }) {
  return `cluster-biometric-unlock:v1\n${input.userId}\n${input.keyId}\n${input.purpose}\n${input.challenge}`;
}

export function spkiFromRawP256(base64: string) {
  const raw = Buffer.from(base64, "base64");
  if (raw.length !== 65 || raw[0] !== 0x04) throw Object.assign(new Error("That isn't a Face ID key."), { statusCode: 400, code: "BIOMETRIC_KEY_INVALID" });
  const spki = Buffer.concat([P256_SPKI_PREFIX, raw]);
  createPublicKey({ key: spki, format: "der", type: "spki" }); // throws if the point isn't on the curve
  return spki.toString("base64");
}

function failure(message: string, code = "BIOMETRIC_PROOF_INVALID") {
  return Object.assign(new Error(message), { statusCode: 401, code });
}

/** Checks a `bk1.<challenge>.<signature>` proof for this person and action. */
export async function verifyBiometricProof(input: { prisma: any; userId: string; proof: string; purpose: string; request?: any; logSecurityEvent: (event: any) => Promise<unknown> }) {
  const { prisma, userId, purpose } = input;
  const [, challenge = "", signature = ""] = String(input.proof).split(".");
  const fail = async (reasonCode: string, message: string) => {
    await input.logSecurityEvent({ event: "account.biometric_unlock_failed", actorUserId: userId, targetUserId: userId, result: "FAILURE", reasonCode, request: input.request, metadata: { purpose } });
    throw failure(message);
  };
  if (!biometricPurposeAllowed(purpose)) await fail("BIOMETRIC_PROOF_PURPOSE_NOT_ALLOWED", "Enter your PIN for this action.");
  if (!challenge || !signature) await fail("BIOMETRIC_PROOF_MALFORMED", "Face ID didn't go through. Try again or use your PIN.");
  // Consume first so a proof can never be used twice, even if checking fails.
  const row = await prisma.authenticatorChallenge.findUnique({ where: { challengeHash: sha256(challenge) } });
  const claimed = row && !row.consumedAt
    ? await prisma.authenticatorChallenge.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } })
    : { count: 0 };
  if (!row || claimed.count !== 1 || row.flow !== "biometric_unlock" || row.userId !== userId || new Date(row.expiresAt).getTime() < Date.now())
    await fail("BIOMETRIC_PROOF_CHALLENGE_INVALID", "Face ID took too long. Try again.");
  let context: any = {};
  try { context = JSON.parse(row.context || "{}"); } catch {}
  if (context.purpose !== purpose) await fail("BIOMETRIC_PROOF_PURPOSE_MISMATCH", "Face ID was for a different action. Try again.");
  const key = await prisma.biometricKey.findFirst({ where: { id: String(context.keyId || ""), userId, revokedAt: null } });
  if (!key) await fail("BIOMETRIC_KEY_REVOKED", "Face ID was turned off for this phone. Use your PIN.");
  const valid = (() => {
    try {
      const publicKey = createPublicKey({ key: Buffer.from(key.publicKeySpki, "base64"), format: "der", type: "spki" });
      return verify("sha256", Buffer.from(biometricProofMessage({ userId, keyId: key.id, purpose, challenge })), publicKey, Buffer.from(signature, "base64url"));
    } catch { return false; }
  })();
  if (!valid) await fail("BIOMETRIC_PROOF_SIGNATURE_INVALID", "Face ID didn't go through. Try again or use your PIN.");
  await prisma.biometricKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  await input.logSecurityEvent({ event: "account.biometric_unlock_verified", actorUserId: userId, targetUserId: userId, result: "SUCCESS", reasonCode: "BIOMETRIC_PROOF_VERIFIED", request: input.request, metadata: { purpose, biometricKeyId: key.id } });
  return true;
}

/** A single-use token for one action, given once a passkey has checked out. */
export async function issuePasskeyProof(input: { prisma: any; userId: string; purpose: string }) {
  const token = randomBytes(32).toString("base64url");
  await input.prisma.authenticatorChallenge.create({ data: { userId: input.userId, flow: "passkey_proof", kind: "webauthn", challengeHash: sha256(token), context: JSON.stringify({ purpose: input.purpose }), expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) } });
  return `${PASSKEY_PROOF_PREFIX}${token}`;
}

export async function verifyPasskeyProof(input: { prisma: any; userId: string; proof: string; purpose: string; request?: any; logSecurityEvent: (event: any) => Promise<unknown> }) {
  const { prisma, userId, purpose } = input, challengeHash = sha256(String(input.proof).slice(PASSKEY_PROOF_PREFIX.length));
  const row = await prisma.authenticatorChallenge.findUnique({ where: { challengeHash } });
  const claimed = row && !row.consumedAt ? await prisma.authenticatorChallenge.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } }) : { count: 0 };
  let context: any = {};
  try { context = JSON.parse(row?.context || "{}"); } catch {}
  const valid = claimed.count === 1 && row.flow === "passkey_proof" && row.userId === userId && new Date(row.expiresAt).getTime() > Date.now() && context.purpose === purpose && biometricPurposeAllowed(purpose);
  await input.logSecurityEvent({ event: valid ? "account.passkey_proof_verified" : "account.passkey_proof_failed", actorUserId: userId, targetUserId: userId, result: valid ? "SUCCESS" : "FAILURE", reasonCode: valid ? "PASSKEY_PROOF_VERIFIED" : "PASSKEY_PROOF_INVALID", request: input.request, metadata: { purpose } });
  if (!valid) throw failure("That confirmation ran out. Try again.", "PASSKEY_PROOF_INVALID");
  return true;
}

const loginMessage = (keyId: string, challenge: string) => `cluster-biometric-login:v1\n${keyId}\n${challenge}`;

/** Something to sign for a phone that wants in. An unknown key gets one too, so keys can't be looked up this way. */
export async function startBiometricLogin(prisma: any, keyId: string) {
  const key = await prisma.biometricKey.findFirst({ where: { id: keyId, revokedAt: null } }), challenge = randomBytes(32).toString("base64url"), expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
  await prisma.authenticatorChallenge.deleteMany({ where: { flow: "biometric_login", expiresAt: { lt: new Date() } } });
  if (key) await prisma.authenticatorChallenge.create({ data: { userId: key.userId, flow: "biometric_login", kind: "biometric_key", challengeHash: sha256(challenge), context: JSON.stringify({ keyId }), expiresAt } });
  return { challenge, message: loginMessage(keyId, challenge), expiresAt };
}

/** The key that signed it, with its owner, or nothing. A key from before the last password change no longer signs in. */
export async function finishBiometricLogin(prisma: any, input: { challenge: string; signature: string }) {
  const row = await prisma.authenticatorChallenge.findUnique({ where: { challengeHash: sha256(input.challenge) } });
  if (!row || row.consumedAt || row.flow !== "biometric_login" || new Date(row.expiresAt).getTime() < Date.now()) return null;
  if ((await prisma.authenticatorChallenge.updateMany({ where: { id: row.id, consumedAt: null }, data: { consumedAt: new Date() } })).count !== 1) return null;
  let keyId = "";
  try { keyId = String(JSON.parse(row.context || "{}").keyId || ""); } catch {}
  const key = await prisma.biometricKey.findFirst({ where: { id: keyId, userId: row.userId, revokedAt: null }, include: { user: true } });
  if (!key?.user || key.user.passwordChangedAt && new Date(key.user.passwordChangedAt) > new Date(key.createdAt)) return null;
  try {
    const publicKey = createPublicKey({ key: Buffer.from(key.publicKeySpki, "base64"), format: "der", type: "spki" });
    if (!verify("sha256", Buffer.from(loginMessage(key.id, input.challenge)), publicKey, Buffer.from(input.signature, "base64url"))) return null;
  } catch { return null; }
  await prisma.biometricKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } });
  return key;
}

export function registerBiometricKeyRoutes(deps: {
  app: any; prisma: any; getCurrentUser: (request: any) => Promise<any>;
  verifyUserPin: (user: any, pin: string, purpose: string, request?: any) => Promise<unknown>;
  verifyUserPassword: (user: any, password: string, request: any, reply: any) => Promise<boolean>;
  logSecurityEvent: (event: any) => Promise<unknown>;
}) {
  const { app, prisma, getCurrentUser, verifyUserPin, verifyUserPassword, logSecurityEvent } = deps;
  const requireUser = async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    return user;
  };
  const serialize = (key: any) => ({ id: key.id, name: key.name, createdAt: key.createdAt, lastUsedAt: key.lastUsedAt });

  app.get("/api/me/biometric-keys", async (request: any, reply: any) => {
    const user = await requireUser(request, reply); if (!user) return;
    const keys = await prisma.biometricKey.findMany({ where: { userId: user.id, revokedAt: null }, orderBy: { createdAt: "asc" } });
    return { ok: true, keys: keys.map(serialize) };
  });

  app.post("/api/me/biometric-keys", async (request: any, reply: any) => {
    const user = await requireUser(request, reply); if (!user) return;
    const body = z.object({ publicKey: z.string().max(200), name: z.string().trim().min(1).max(80), pin: z.string().max(400).optional(), password: z.string().min(1).max(1024).optional() }).strict().refine((value) => Boolean(value.pin || value.password)).parse(request.body || {});
    // The PIN or password itself, never a Face ID or passkey proof, turns Face ID on.
    if (body.pin && !/^\d{4,8}$/.test(body.pin.trim())) return reply.code(400).send({ ok: false, code: "BIOMETRIC_KEY_PIN_REQUIRED", error: "Enter your PIN to turn on Face ID." });
    let spki: string;
    try { spki = spkiFromRawP256(body.publicKey); }
    catch { return reply.code(400).send({ ok: false, code: "BIOMETRIC_KEY_INVALID", error: "That isn't a Face ID key." }); }
    if (!body.pin) {
      if (!(await verifyUserPassword(user, body.password!, request, reply))) return reply.sent ? undefined : reply.code(401).send({ ok: false, code: "PASSWORD_INVALID", error: "Incorrect password." });
    } else try { await verifyUserPin(user, body.pin, "enroll_biometric_key", request); }
    catch (error: any) { return reply.code(401).send({ ok: false, code: "PIN_INVALID", error: error?.message || "Incorrect PIN." }); }
    const key = await prisma.biometricKey.create({ data: { userId: user.id, name: body.name, publicKeySpki: spki } });
    const extra = await prisma.biometricKey.findMany({ where: { userId: user.id, revokedAt: null }, orderBy: { createdAt: "desc" }, skip: MAX_KEYS_PER_USER, select: { id: true } });
    if (extra.length) await prisma.biometricKey.updateMany({ where: { id: { in: extra.map((row: any) => row.id) } }, data: { revokedAt: new Date() } });
    await logSecurityEvent({ event: "account.biometric_key_enrolled", actorUserId: user.id, targetUserId: user.id, result: "SUCCESS", reasonCode: "BIOMETRIC_KEY_ENROLLED", request, metadata: { biometricKeyId: key.id, name: body.name } });
    return { ok: true, key: serialize(key) };
  });

  app.delete("/api/me/biometric-keys/:id", async (request: any, reply: any) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const result = await prisma.biometricKey.updateMany({ where: { id, userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
    if (result.count) await logSecurityEvent({ event: "account.biometric_key_revoked", actorUserId: user.id, targetUserId: user.id, result: "SUCCESS", reasonCode: "BIOMETRIC_KEY_REVOKED", request, metadata: { biometricKeyId: id } });
    return { ok: true };
  });

  app.post("/api/me/biometric-keys/:id/challenge", async (request: any, reply: any) => {
    const user = await requireUser(request, reply); if (!user) return;
    const { id } = z.object({ id: z.string().min(1).max(64) }).parse(request.params);
    const { purpose } = z.object({ purpose: z.string().trim().min(1).max(120) }).strict().parse(request.body || {});
    if (!biometricPurposeAllowed(purpose)) return reply.code(403).send({ ok: false, code: "BIOMETRIC_PROOF_PURPOSE_NOT_ALLOWED", error: "Enter your PIN for this action." });
    const key = await prisma.biometricKey.findFirst({ where: { id, userId: user.id, revokedAt: null } });
    if (!key) return reply.code(404).send({ ok: false, code: "BIOMETRIC_KEY_NOT_FOUND", error: "Face ID was turned off for this phone." });
    const challenge = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS);
    await prisma.authenticatorChallenge.deleteMany({ where: { userId: user.id, flow: "biometric_unlock", expiresAt: { lt: new Date() } } });
    await prisma.authenticatorChallenge.create({ data: { userId: user.id, flow: "biometric_unlock", kind: "biometric_key", challengeHash: sha256(challenge), context: JSON.stringify({ keyId: key.id, purpose }), expiresAt } });
    reply.header("Cache-Control", "no-store");
    return { ok: true, challenge, message: biometricProofMessage({ userId: user.id, keyId: key.id, purpose, challenge }), expiresAt };
  });
}
