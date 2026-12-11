import { createHash, createPublicKey, randomBytes, verify } from "node:crypto";
import { z } from "zod";

/**
 * Face ID in place of the security PIN on a phone. The phone keeps a P-256 key
 * in its Secure Enclave that only signs after Face ID; enrolling it takes the
 * PIN once. For each action the server issues a single-use challenge bound to
 * that action, and the signed challenge is accepted where a PIN would be.
 * A proof is only ever checked inside a signed-in request, so a key alone
 * can't act without a live session.
 */
export const BIOMETRIC_PROOF_PREFIX = "bk1.";
const CHALLENGE_TTL_MS = 2 * 60 * 1000;
const MAX_KEYS_PER_USER = 10;

/** Everyday actions only; server and studio configuration keep the PIN. */
export const BIOMETRIC_PROOF_PURPOSES = new Set([
  "clock_in", "switch_clock", "clock_out", "start_break", "end_break",
  "reveal_assigned_inventory_key", "archive_project", "restore_project", "submit_project_completion",
]);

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
  if (!BIOMETRIC_PROOF_PURPOSES.has(purpose)) await fail("BIOMETRIC_PROOF_PURPOSE_NOT_ALLOWED", "Enter your PIN for this action.");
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

export function registerBiometricKeyRoutes(deps: {
  app: any; prisma: any; getCurrentUser: (request: any) => Promise<any>;
  verifyUserPin: (user: any, pin: string, purpose: string, request?: any) => Promise<unknown>;
  logSecurityEvent: (event: any) => Promise<unknown>;
}) {
  const { app, prisma, getCurrentUser, verifyUserPin, logSecurityEvent } = deps;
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
    const body = z.object({ publicKey: z.string().max(200), name: z.string().trim().min(1).max(80), pin: z.string() }).strict().parse(request.body || {});
    // The PIN itself, never a Face ID proof, turns Face ID on.
    if (body.pin.startsWith(BIOMETRIC_PROOF_PREFIX)) return reply.code(400).send({ ok: false, code: "BIOMETRIC_KEY_PIN_REQUIRED", error: "Enter your PIN to turn on Face ID." });
    let spki: string;
    try { spki = spkiFromRawP256(body.publicKey); }
    catch { return reply.code(400).send({ ok: false, code: "BIOMETRIC_KEY_INVALID", error: "That isn't a Face ID key." }); }
    try { await verifyUserPin(user, body.pin, "enroll_biometric_key", request); }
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
    if (!BIOMETRIC_PROOF_PURPOSES.has(purpose)) return reply.code(403).send({ ok: false, code: "BIOMETRIC_PROOF_PURPOSE_NOT_ALLOWED", error: "Enter your PIN for this action." });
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
