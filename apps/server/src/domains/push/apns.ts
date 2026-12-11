import { createPrivateKey, sign } from "node:crypto";
import http2 from "node:http2";

/**
 * Apple Push Notification service over HTTP/2 with a token (.p8) key. One
 * connection per APNs host, reused, with the signed token refreshed every 50
 * minutes (Apple rejects tokens older than an hour).
 */
export type ApnsCredentials = { teamId: string; keyId: string; privateKey: string; bundleId: string };
export type ApnsEnvironment = "production" | "sandbox";
export type ApnsResult = { status: number; reason: string | null };
export type ApnsTransport = (input: { host: string; path: string; headers: Record<string, string>; body: string }) => Promise<ApnsResult>;

const HOSTS: Record<ApnsEnvironment, string> = { production: "https://api.push.apple.com", sandbox: "https://api.sandbox.push.apple.com" };
const TOKEN_TTL_MS = 50 * 60 * 1000;

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

/** Throws unless the key is a PKCS#8 P-256 key, which is what Apple issues. */
export function assertApnsKey(privateKey: string) {
  const key = createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1")
    throw Object.assign(new Error("That isn't an APNs key. Use the .p8 file from your Apple developer account."), { statusCode: 400, code: "PUSH_KEY_INVALID" });
}

export function apnsToken(credentials: Pick<ApnsCredentials, "teamId" | "keyId" | "privateKey">, now = Date.now()) {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: credentials.keyId }));
  const claims = base64url(JSON.stringify({ iss: credentials.teamId, iat: Math.floor(now / 1000) }));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: credentials.privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${base64url(signature)}`;
}

/** The default transport: one shared HTTP/2 session per host. */
export function http2Transport(): ApnsTransport {
  const sessions = new Map<string, http2.ClientHttp2Session>();
  const session = (host: string) => {
    const existing = sessions.get(host);
    if (existing && !existing.closed && !existing.destroyed) return existing;
    const created = http2.connect(host);
    created.on("error", () => sessions.delete(host));
    created.on("goaway", () => sessions.delete(host));
    created.on("close", () => sessions.delete(host));
    created.setTimeout(10 * 60 * 1000, () => created.close());
    created.unref();
    sessions.set(host, created);
    return created;
  };
  return ({ host, path, headers, body }) => new Promise<ApnsResult>((resolve, reject) => {
    const request = session(host).request({ ":method": "POST", ":path": path, ...headers });
    let status = 0;
    let data = "";
    request.setEncoding("utf8");
    request.setTimeout(15_000, () => request.close(http2.constants.NGHTTP2_CANCEL));
    request.on("response", (response) => { status = Number(response[":status"] || 0); });
    request.on("data", (chunk) => { data += chunk; });
    request.on("end", () => {
      let reason: string | null = null;
      try { reason = data ? String(JSON.parse(data).reason || "") || null : null; } catch {}
      resolve({ status, reason });
    });
    request.on("error", reject);
    request.end(body);
  });
}

export function createApnsSender(transport: ApnsTransport = http2Transport()) {
  let cached: { keyId: string; teamId: string; token: string; at: number } | null = null;
  const token = (credentials: ApnsCredentials) => {
    const now = Date.now();
    if (!cached || cached.keyId !== credentials.keyId || cached.teamId !== credentials.teamId || now - cached.at > TOKEN_TTL_MS)
      cached = { keyId: credentials.keyId, teamId: credentials.teamId, token: apnsToken(credentials, now), at: now };
    return cached.token;
  };
  return {
    /** `liveactivity` pushes start, update or end a Live Activity instead of showing an alert. */
    async send(credentials: ApnsCredentials, environment: ApnsEnvironment, deviceToken: string, payload: unknown,
      options: { collapseId?: string | null; pushType?: "alert" | "liveactivity"; priority?: 5 | 10; expiresInSeconds?: number } = {}) {
      const live = options.pushType === "liveactivity";
      const headers: Record<string, string> = {
        authorization: `bearer ${token(credentials)}`,
        "apns-topic": live ? `${credentials.bundleId}.push-type.liveactivity` : credentials.bundleId,
        "apns-push-type": live ? "liveactivity" : "alert",
        "apns-priority": String(options.priority ?? 10),
        "apns-expiration": String(Math.floor(Date.now() / 1000) + (options.expiresInSeconds ?? 24 * 60 * 60)),
      };
      if (options.collapseId) headers["apns-collapse-id"] = options.collapseId.slice(0, 64);
      const result = await transport({ host: HOSTS[environment], path: `/3/device/${deviceToken}`, headers, body: JSON.stringify(payload) });
      if (result.status === 403 && result.reason === "ExpiredProviderToken") cached = null;
      return result;
    },
  };
}

/** Responses that mean this device will never accept pushes again. */
export function apnsTokenGone(result: ApnsResult) {
  return result.status === 410 || (result.status === 400 && ["BadDeviceToken", "DeviceTokenNotForTopic"].includes(String(result.reason)));
}
