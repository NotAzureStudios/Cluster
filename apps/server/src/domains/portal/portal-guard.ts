import { createHash, randomBytes } from "node:crypto";
import { constantTimeTextEqual, signClusterPayload } from "../../core/crypto-service.js";

/** Keeps the player portal usable by people and dull for bots: limits per
 *  connection, a small sum every browser solves unseen, and blocks. */
const BITS = 14, CHALLENGE_LIFE = 10 * 60_000, QUARTER = 15 * 60_000, DAY = 86_400_000;

export function createPortalGuard(prisma: any) {
  const seen = new Map<string, number[]>(), used = new Map<string, number>();
  /** Behind a proxy or tunnel at the studio, Cluster Host says who's really there; it never passes on what a visitor claims. */
  const ip = (request: any) => String(request.headers?.["x-cluster-visitor"] || request.ip || "local").slice(0, 60);
  /** Counts this try; true once there were more than `max` in the window. */
  function over(key: string, max: number, windowMs = QUARTER) {
    const now = Date.now(), recent = (seen.get(key) || []).filter((at) => now - at < windowMs);
    recent.push(now); seen.set(key, recent);
    if (seen.size > 20_000) for (const [entry, at] of seen) if (now - at[at.length - 1]! > DAY) seen.delete(entry);
    return recent.length > max;
  }
  const count = (key: string, windowMs = QUARTER) => (seen.get(key) || []).filter((at) => Date.now() - at < windowMs).length;
  const sign = (text: string) => signClusterPayload("portal-challenge", text).digest.slice(0, 22);

  return {
    over, ip,
    /** A connection as it's kept: enough to block it, not to read it back. */
    senderHash: (request: any) => signClusterPayload("portal-sender", ip(request)).digest,
    voter: (value: string) => createHash("sha256").update(`portal-voter:${value}`).digest("hex").slice(0, 40),
    tooMany: (request: any) => over(`send:${ip(request)}`, 5) || over(`day:${ip(request)}`, 25, DAY),
    challenge() { const text = `${Date.now().toString(36)}.${randomBytes(9).toString("base64url")}`; return { challenge: `${text}.${sign(text)}`, bits: BITS }; },
    /** Each challenge works once, and only with its sum done. */
    solved(challenge: string, answer: string) {
      const [at, random, signature] = String(challenge || "").split("."), started = parseInt(at || "", 36), now = Date.now();
      if (!at || !random || !signature || !constantTimeTextEqual(sign(`${at}.${random}`), signature) || !(now - started < CHALLENGE_LIFE) || used.has(challenge)) return false;
      const digest = createHash("sha256").update(`${challenge}:${answer}`).digest();
      if (digest.readUInt32BE(0) >>> (32 - BITS) !== 0) return false;
      for (const [entry, time] of used) if (now - time > CHALLENGE_LIFE) used.delete(entry);
      used.set(challenge, now);
      return true;
    },
    /** Guessing a private ticket's key locks that ticket for the connection, and in the end for everyone but its own browser's first try. */
    keyLocked: (request: any, number: number) => count(`key:${ip(request)}:${number}`) >= 6 || count(`key:${ip(request)}`) >= 25 || count(`key-all:${number}`, 60 * 60_000) >= 60,
    wrongKey(request: any, number: number) { over(`key:${ip(request)}:${number}`, 0); over(`key:${ip(request)}`, 0); over(`key-all:${number}`, 0, 60 * 60_000); },
    async blocked(sender: string, email?: string | null) {
      const address = String(email || "").trim().toLowerCase();
      return Boolean(await prisma.portalBlock.findFirst({ where: { OR: [{ kind: "sender", value: sender }, ...(address ? [{ kind: "email", value: address }, { kind: "email", value: `@${address.split("@")[1]}` }] : [])] }, select: { id: true } }));
    },
  };
}
export type PortalGuard = ReturnType<typeof createPortalGuard>;
