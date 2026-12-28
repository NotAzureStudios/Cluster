import { z } from "zod";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import { apnsTokenGone, assertApnsKey, createApnsSender, type ApnsCredentials, type ApnsEnvironment } from "./apns.js";
import { createLiveActivityRunner } from "./live-activities.js";

/**
 * Push notifications to the iOS app. Each Cluster server uses its own APNs key,
 * entered by an admin; nothing goes through a shared relay. A device belongs to
 * the session that registered it, so signing out or revoking that session stops
 * its pushes.
 */
const CONFIG_KEY = "push.apns";
/** Team and bundle IDs each person's iPhone app reported, so setup needs only the .p8. */
const DETECTED_KEY = "push.apns.detected";
const KEY_PURPOSE = "push:apns-key";
const MAX_DEVICES_PER_USER = 10;

type Deps = {
  app: any;
  prisma: any;
  authorization: any;
  getCurrentUser: (request: any) => Promise<any>;
  getCurrentSession: (request: any) => Promise<any>;
  notifications: { summary: (userId: string) => Promise<{ unread?: number }> };
  logger?: { warn: (data: unknown, message: string) => void };
  sender?: ReturnType<typeof createApnsSender>;
  /** 0 turns the minute-by-minute meeting sweep off (tests). */
  liveActivityIntervalMs?: number;
};

export type PushConfig = ApnsCredentials & { previews: "full" | "hidden" };

export async function readPushConfig(prisma: any): Promise<PushConfig | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
  if (!row) return null;
  try {
    const value = JSON.parse(row.value);
    if (!value.teamId || !value.keyId || !value.bundleId || !value.encryptedKey) return null;
    return { teamId: value.teamId, keyId: value.keyId, bundleId: value.bundleId, previews: value.previews === "hidden" ? "hidden" : "full",
      privateKey: decryptSecuritySecret(KEY_PURPOSE, value.encryptedKey) };
  } catch { return null; }
}

async function writePushConfig(prisma: any, input: { teamId: string; keyId: string; bundleId: string; previews: "full" | "hidden"; privateKey?: string | null }) {
  const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
  let previous: any = {};
  try { previous = row ? JSON.parse(row.value) : {}; } catch {}
  const encryptedKey = input.privateKey ? encryptSecuritySecret(KEY_PURPOSE, input.privateKey) : previous.encryptedKey;
  if (!encryptedKey) throw Object.assign(new Error("Add the APNs key (.p8)."), { statusCode: 400, code: "PUSH_KEY_REQUIRED" });
  const value = JSON.stringify({ teamId: input.teamId, keyId: input.keyId, bundleId: input.bundleId, previews: input.previews, encryptedKey });
  await prisma.appSetting.upsert({ where: { key: CONFIG_KEY }, create: { key: CONFIG_KEY, value }, update: { value } });
}

/** Re-encrypt the APNs key under the current server key. */
export async function rewrapPushSecrets(prisma: any) {
  const config = await readPushConfig(prisma);
  if (!config) return 0;
  await writePushConfig(prisma, config);
  return 1;
}

/** The policy that kept this notification already decided whether it goes to the phone. */
export const wantsPush = (record: any) => record?.metadata?.notificationPolicy?.phone === true;

/** Which buttons the lock screen shows; the iPhone app defines each set. */
function pushCategory(actions: Array<{ id: string }>) {
  const has = (id: string) => actions.some((action) => action.id === id);
  return has("changes") ? "CLUSTER_REVIEW" : has("approve") ? "CLUSTER_APPROVAL" : has("going") ? "CLUSTER_INVITE" : has("reply") ? "CLUSTER_CHAT" : "CLUSTER_NOTIFICATION";
}

/** The APNs payload. Hidden previews keep titles off the lock screen. */
export function pushPayload(record: any, config: Pick<PushConfig, "previews">, badge: number | null) {
  const hidden = config.previews === "hidden";
  const alert = hidden
    ? { title: "Cluster", body: "You have a new notification" }
    : { title: String(record.title || "Cluster").slice(0, 120), ...(record.projectLabel ? { subtitle: String(record.projectLabel).slice(0, 80) } : {}),
      body: String(record.quote || record.message || record.actorLabel || "").slice(0, 400) };
  // What the buttons send. The menu's quieter choices are for the app itself.
  const actions = (Array.isArray(record.actions) ? record.actions : []).filter((action: any) => !action.menu).map(({ id, method, path, body, input }: any) => ({ id, method, path, body, ...(input ? { field: input.field } : {}) }));
  const payload = {
    aps: {
      alert, sound: "default",
      ...(badge != null ? { badge } : {}),
      "thread-id": String(record.groupKey || record.entityType || "cluster").slice(0, 64),
      category: pushCategory(actions),
    },
    cluster: {
      id: String(record.id),
      entityType: record.entityType ?? null,
      entityId: record.entityId ?? null,
      cardId: record.cardId ?? null,
      projectId: record.projectId ?? null,
      projectName: hidden ? null : record.projectLabel ?? null,
      actor: hidden ? null : record.actorLabel ?? null,
      ...(actions.length ? { actions } : {}),
    },
  };
  // Apple refuses anything over 4 KB. The buttons can go; the words can't.
  return Buffer.byteLength(JSON.stringify(payload)) > 3_900 ? { ...payload, aps: { ...payload.aps, category: "CLUSTER_NOTIFICATION" }, cluster: { ...payload.cluster, actions: [] } } : payload;
}

const configSchema = z.object({
  teamId: z.string().trim().regex(/^[A-Z0-9]{10}$/, "The Team ID is 10 letters and digits."),
  keyId: z.string().trim().regex(/^[A-Z0-9]{10}$/, "The Key ID is 10 letters and digits."),
  bundleId: z.string().trim().regex(/^[A-Za-z0-9.-]{3,155}$/),
  previews: z.enum(["full", "hidden"]).default("full"),
  privateKey: z.string().trim().max(4000).optional().nullable(),
}).strict();

const deviceSchema = z.object({
  token: z.string().trim().regex(/^[a-fA-F0-9]{64,200}$/),
  environment: z.enum(["production", "sandbox"]),
  bundleId: z.string().trim().max(155).optional(),
  deviceName: z.string().trim().max(120).optional(),
  // ActivityKit push-to-start token: lets the server start meeting countdowns.
  liveActivityToken: z.string().trim().regex(/^[a-fA-F0-9]{64,400}$/).optional().nullable(),
  // The signing team, read from the app itself.
  teamId: z.string().trim().regex(/^[A-Z0-9]{10}$/).optional(),
}).strict();

async function readDetected(prisma: any): Promise<Record<string, { teamId: string; bundleId: string; at: string }>> {
  const row = await prisma.appSetting.findUnique({ where: { key: DETECTED_KEY } });
  try { return row ? JSON.parse(row.value) || {} : {}; } catch { return {}; }
}

/** Remembers what this person's app reported. Only their own entry is ever shown back to them. */
async function rememberDetected(prisma: any, userId: string, teamId: string, bundleId: string) {
  const detected = await readDetected(prisma);
  if (detected[userId]?.teamId === teamId && detected[userId]?.bundleId === bundleId) return;
  detected[userId] = { teamId, bundleId, at: new Date().toISOString() };
  const kept = Object.entries(detected).sort((a, b) => b[1].at.localeCompare(a[1].at)).slice(0, 50);
  const value = JSON.stringify(Object.fromEntries(kept));
  await prisma.appSetting.upsert({ where: { key: DETECTED_KEY }, create: { key: DETECTED_KEY, value }, update: { value } });
}

export function registerPushRoutes(deps: Deps) {
  const { app, prisma, authorization, getCurrentUser, getCurrentSession, notifications } = deps;
  const sender = deps.sender || createApnsSender();

  async function sessionActive(sessionId: string | null) {
    if (!sessionId) return false;
    const session = await prisma.session.findUnique({ where: { id: sessionId }, select: { revokedAt: true, expiresAt: true } });
    return Boolean(session && !session.revokedAt && session.expiresAt > new Date());
  }

  /** Sends one notification to every active device of its recipient. */
  async function deliver(record: any) {
    const userId = String(record?.userId || "");
    if (!userId || !wantsPush(record)) return { sent: 0 };
    const devices = await prisma.pushDevice.findMany({ where: { userId, disabledAt: null } });
    if (!devices.length) return { sent: 0 };
    const config = await readPushConfig(prisma);
    if (!config) return { sent: 0 };
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { archived: true, accountState: true } });
    if (!user || user.archived || user.accountState !== "ACTIVE") return { sent: 0 };
    const badge = await notifications.summary(userId).then((summary) => Number(summary?.unread ?? 0)).catch(() => null);
    const payload = pushPayload(record, config, badge);
    let sent = 0;
    for (const device of devices) {
      if (device.bundleId && device.bundleId !== config.bundleId) continue;
      if (!(await sessionActive(device.sessionId))) {
        await prisma.pushDevice.update({ where: { id: device.id }, data: { disabledAt: new Date(), failureReason: "SessionEnded" } });
        continue;
      }
      try {
        const result = await sender.send(config, device.environment as ApnsEnvironment, device.token, payload, { collapseId: String(record.id) });
        if (result.status === 200) {
          sent += 1;
          await prisma.pushDevice.update({ where: { id: device.id }, data: { lastSentAt: new Date(), failureReason: null } });
        } else if (apnsTokenGone(result)) {
          await prisma.pushDevice.update({ where: { id: device.id }, data: { disabledAt: new Date(), failureReason: result.reason || String(result.status) } });
        } else {
          await prisma.pushDevice.update({ where: { id: device.id }, data: { failureReason: result.reason || String(result.status) } });
          deps.logger?.warn({ status: result.status, reason: result.reason }, "APNs rejected a push");
        }
      } catch (error) {
        deps.logger?.warn(error, "APNs push failed");
      }
    }
    return { sent };
  }

  // Apple's association file: lets the iPhone app use this server's passkeys.
  // Team and bundle come from the push setup, or from an admin's iPhone app.
  app.get("/.well-known/apple-app-site-association", async (_request: any, reply: any) => {
    const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
    let saved: any = {};
    try { saved = row ? JSON.parse(row.value) : {}; } catch {}
    const reported = Object.values(await readDetected(prisma)).sort((a, b) => b.at.localeCompare(a.at))[0]; // admins only, see registration
    const teamId = saved.teamId || reported?.teamId, bundleId = saved.bundleId || reported?.bundleId || "dev.azurestudios.cluster";
    reply.header("Content-Type", "application/json").header("Cache-Control", "public, max-age=3600");
    return { webcredentials: { apps: teamId ? [`${teamId}.${bundleId}`] : [] } };
  });

  app.get("/api/admin/push", async (request: any, reply: any) => {
    const admin = await authorization.requireAdmin(request, reply); if (!admin) return;
    const row = await prisma.appSetting.findUnique({ where: { key: CONFIG_KEY } });
    let value: any = {};
    try { value = row ? JSON.parse(row.value) : {}; } catch {}
    const devices = await prisma.pushDevice.count({ where: { disabledAt: null } });
    // Until it's saved, fill in what this admin's own iPhone app reported.
    const mine = (await readDetected(prisma))[admin.id];
    reply.header("Cache-Control", "no-store");
    return { ok: true, configured: Boolean(value.encryptedKey && value.teamId && value.keyId && value.bundleId),
      teamId: value.teamId || mine?.teamId || "", keyId: value.keyId || "",
      bundleId: value.bundleId || mine?.bundleId || "dev.azurestudios.cluster", fromPhone: !value.teamId && Boolean(mine?.teamId),
      previews: value.previews === "hidden" ? "hidden" : "full", hasKey: Boolean(value.encryptedKey), devices };
  });

  app.put("/api/admin/push", async (request: any, reply: any) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    const body = configSchema.parse(request.body || {});
    if (body.privateKey) {
      try { assertApnsKey(body.privateKey); }
      catch (error: any) { return reply.code(400).send({ ok: false, code: "PUSH_KEY_INVALID", error: error?.code === "PUSH_KEY_INVALID" ? error.message : "That isn't a valid .p8 key." }); }
    }
    try { await writePushConfig(prisma, body); }
    catch (error: any) { return reply.code(error?.statusCode || 500).send({ ok: false, code: error?.code || "PUSH_CONFIG_FAILED", error: error?.message || "Couldn't save." }); }
    return { ok: true };
  });

  app.delete("/api/admin/push", async (request: any, reply: any) => {
    if (!(await authorization.requireAdmin(request, reply))) return;
    await prisma.appSetting.deleteMany({ where: { key: CONFIG_KEY } });
    return { ok: true };
  });

  // Sends a test to the admin's own devices, reporting what APNs said.
  app.post("/api/admin/push/test", async (request: any, reply: any) => {
    const admin = await authorization.requireAdmin(request, reply); if (!admin) return;
    const config = await readPushConfig(prisma);
    if (!config) return reply.code(409).send({ ok: false, code: "PUSH_NOT_CONFIGURED", error: "Set up push notifications first." });
    const devices = await prisma.pushDevice.findMany({ where: { userId: admin.id, disabledAt: null } });
    if (!devices.length) return reply.code(409).send({ ok: false, code: "PUSH_NO_DEVICES", error: "Sign in to the Cluster iOS app and allow notifications first." });
    const results = [];
    for (const device of devices) {
      try {
        const result = await sender.send(config, device.environment as ApnsEnvironment, device.token,
          { aps: { alert: { title: "Cluster", body: "Push notifications are working." }, sound: "default" } });
        results.push({ device: device.deviceName || "iPhone", status: result.status, reason: result.reason });
        if (apnsTokenGone(result)) await prisma.pushDevice.update({ where: { id: device.id }, data: { disabledAt: new Date(), failureReason: result.reason } });
      } catch (error: any) {
        results.push({ device: device.deviceName || "iPhone", status: 0, reason: error?.code || "UNREACHABLE" });
      }
    }
    return { ok: results.some((entry) => entry.status === 200), results };
  });

  app.post("/api/me/push-devices", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    const session = await getCurrentSession(request);
    const body = deviceSchema.parse(request.body || {});
    const token = body.token.toLowerCase();
    // A token moves with whoever signs in on that phone now.
    await prisma.pushDevice.upsert({
      where: { token },
      create: { token, userId: user.id, sessionId: session?.id || null, environment: body.environment, bundleId: body.bundleId || "", deviceName: body.deviceName || "", liveActivityToken: body.liveActivityToken?.toLowerCase() || null },
      update: { userId: user.id, sessionId: session?.id || null, environment: body.environment, bundleId: body.bundleId || "", deviceName: body.deviceName || "", disabledAt: null, failureReason: null,
        ...(body.liveActivityToken !== undefined ? { liveActivityToken: body.liveActivityToken?.toLowerCase() || null } : {}) },
    });
    // Only an admin's phone may fill in the push setup and the association file.
    if (body.teamId && body.bundleId && (user as any).isAdmin) await rememberDetected(prisma, user.id, body.teamId, body.bundleId);
    const extra = await prisma.pushDevice.findMany({ where: { userId: user.id, disabledAt: null }, orderBy: { updatedAt: "desc" }, skip: MAX_DEVICES_PER_USER, select: { id: true } });
    if (extra.length) await prisma.pushDevice.updateMany({ where: { id: { in: extra.map((row: any) => row.id) } }, data: { disabledAt: new Date(), failureReason: "Replaced" } });
    return { ok: true, configured: Boolean(await readPushConfig(prisma)) };
  });

  app.delete("/api/me/push-devices/:token", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    const { token } = z.object({ token: z.string().regex(/^[a-fA-F0-9]{64,200}$/) }).parse(request.params);
    await prisma.pushDevice.deleteMany({ where: { token: token.toLowerCase(), userId: user.id } });
    return { ok: true };
  });

  // The phone reports each started activity's own token so the server can
  // switch it to "now" and end it.
  app.post("/api/me/live-activities/:key/token", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    const { key } = z.object({ key: z.string().min(1).max(64) }).parse(request.params);
    const { token } = z.object({ token: z.string().trim().regex(/^[a-fA-F0-9]{64,400}$/) }).strict().parse(request.body || {});
    const result = await prisma.liveActivity.updateMany({ where: { id: key, userId: user.id }, data: { updateToken: token.toLowerCase() } });
    if (!result.count) return reply.code(404).send({ ok: false, code: "LIVE_ACTIVITY_NOT_FOUND", error: "That activity has ended." });
    return { ok: true };
  });

  const liveActivities = createLiveActivityRunner({
    prisma, sender, sessionActive, readConfig: () => readPushConfig(prisma),
    wantsMeetings: (preferences) => preferences.liveActivityMeetings !== false,
    logger: deps.logger,
  });
  if (deps.liveActivityIntervalMs !== 0) {
    const timer = setInterval(() => { void liveActivities.run().catch((error) => deps.logger?.warn(error, "Live Activity sweep failed")); }, deps.liveActivityIntervalMs ?? 60_000);
    timer.unref?.();
  }

  return { deliver, liveActivities };
}
