import { z } from "zod";
import type { createBackupCopyRuntime } from "../../core/backup-copy.js";
import { readWebhook, saveAlertWebhook, sendTestAlert, serverAlertStatus } from "../../core/server-alerts.js";
import { certificateStatus, setAutomaticCertificate } from "../../core/server-certificate.js";
import type { createServerHistory } from "../../core/server-history.js";
import { watcherCompose, type createServerWatch } from "../../core/server-watch.js";
import type { createServerWork } from "../../core/server-work.js";

/** The second copy of the backups, the key that opens them, and who hears it
 *  when Cluster goes down. */
export function registerServerSafetyRoutes(deps: {
  app: any;
  dataRoot: string;
  authorization: { requireAdmin: (request: any, reply: any) => Promise<any> };
  isOwner: (request: any) => Promise<boolean>;
  verifyUserPin: (user: any, pin: string, action: any, request: any) => Promise<unknown>;
  logSecurityEvent: (event: any) => Promise<unknown>;
  copy: ReturnType<typeof createBackupCopyRuntime>;
  serverName: () => Promise<string>;
  secretKey: () => { id: string; value: string } | null;
  changed: () => void;
  history: ReturnType<typeof createServerHistory>;
  watch: ReturnType<typeof createServerWatch>;
  work: ReturnType<typeof createServerWork>;
  readSettings: () => Promise<any>;
}) {
  const { app, dataRoot, authorization, copy } = deps;
  const answer = async () => ({ ok: true, copy: await copy.status(), alerts: await serverAlertStatus(dataRoot), watch: await deps.watch.status(), certificate: await certificateStatus(dataRoot, await deps.readSettings()) });
  const route = (method: "get" | "post" | "put", url: string, act: (request: any, admin: any, reply: any) => Promise<unknown>) => app[method](url, async (request: any, reply: any) => {
    const admin = await authorization.requireAdmin(request, reply);
    if (!admin) return;
    reply.header("Cache-Control", "private, no-store");
    try {
      const value = await act(request, admin, reply);
      if (method !== "get") deps.changed();
      return value ?? await answer();
    } catch (error) {
      if (error instanceof z.ZodError || (error as any)?.statusCode) throw error;
      return reply.code(400).send({ ok: false, error: error instanceof Error ? error.message : "That didn't work." });
    }
  });

  route("get", "/api/admin/server-safety", async () => undefined);

  route("put", "/api/admin/server-safety/copy", async (request, admin) => {
    const body = z.object({ path: z.string().max(1000), username: z.string().max(200).optional(), password: z.string().max(500).optional() }).strict().parse(request.body);
    await copy.configure(body);
    await deps.logSecurityEvent({ event: "server.backup_copy.changed", actorUserId: admin.id, result: "SUCCESS", reasonCode: body.path.trim() ? "BACKUP_COPY_SET" : "BACKUP_COPY_REMOVED", request });
    return undefined;
  });

  route("post", "/api/admin/server-safety/copy/run", async () => { void copy.run().catch(() => undefined); return undefined; });

  route("put", "/api/admin/server-safety/alerts", async (request, admin) => {
    const { webhook } = z.object({ webhook: z.string().max(500) }).strict().parse(request.body);
    await saveAlertWebhook(dataRoot, webhook);
    await deps.logSecurityEvent({ event: "server.alerts.changed", actorUserId: admin.id, result: "SUCCESS", reasonCode: webhook.trim() ? "ALERTS_SET" : "ALERTS_REMOVED", request });
    return undefined;
  });

  route("post", "/api/admin/server-safety/alerts/test", async () => { await sendTestAlert(dataRoot, await deps.serverName()); return undefined; });

  route("put", "/api/admin/server-safety/watch", async (request, admin) => {
    const { url } = z.object({ url: z.string().max(1000) }).strict().parse(request.body);
    await deps.watch.configure(url);
    await deps.logSecurityEvent({ event: "server.watch.changed", actorUserId: admin.id, result: "SUCCESS", reasonCode: url.trim() ? "WATCH_SET" : "WATCH_REMOVED", request });
    return undefined;
  });

  // For a NAS: a small program that asks Cluster and tells Discord itself.
  route("post", "/api/admin/server-safety/watch/file", async (request, admin) => {
    const webhook = await readWebhook(dataRoot);
    if (!webhook) throw new Error("Set up the Discord alerts first.");
    const address = String((await deps.readSettings()).publicWebUrl || "").trim().replace(/\/+$/, "");
    if (!address || /^https?:\/\/(localhost|127\.|\[::1\])/i.test(address)) throw new Error("Set Cluster's web address first.");
    await deps.logSecurityEvent({ event: "server.watch.file", actorUserId: admin.id, result: "SUCCESS", reasonCode: "WATCH_FILE_DOWNLOADED", request });
    return { ok: true, fileName: "watch-cluster.yaml", text: watcherCompose({ address, webhook, name: await deps.serverName() }) };
  });

  route("put", "/api/admin/server-safety/certificate", async (request, admin) => {
    const body = z.object({ automatic: z.boolean(), email: z.string().trim().max(200).email().or(z.literal("")).optional() }).strict().parse(request.body);
    await setAutomaticCertificate(dataRoot, body);
    await deps.logSecurityEvent({ event: "server.certificate.changed", actorUserId: admin.id, result: "SUCCESS", reasonCode: body.automatic ? "CERTIFICATE_AUTOMATIC" : "CERTIFICATE_MANUAL", request });
    return undefined;
  });

  route("get", "/api/admin/server-history", async (request) => {
    const { range } = z.object({ range: z.enum(["day", "week", "month"]).default("day") }).parse(request.query ?? {});
    return { ok: true, range, points: await deps.history.read(range) };
  });

  route("get", "/api/admin/server-work", async () => ({ ok: true, work: await deps.work.read() }));
  route("post", "/api/admin/server-work/pause", async (request, admin) => {
    const { minutes } = z.object({ minutes: z.number().int().min(5).max(8 * 60) }).strict().parse(request.body);
    await deps.work.hold(minutes);
    await deps.logSecurityEvent({ event: "server.work.paused", actorUserId: admin.id, result: "SUCCESS", reasonCode: "BACKGROUND_WORK_PAUSED", request, metadata: { minutes } });
    return { ok: true, work: await deps.work.read() };
  });
  route("post", "/api/admin/server-work/resume", async (request, admin) => {
    await deps.work.resume();
    await deps.logSecurityEvent({ event: "server.work.resumed", actorUserId: admin.id, result: "SUCCESS", reasonCode: "BACKGROUND_WORK_RESUMED", request });
    return { ok: true, work: await deps.work.read() };
  });

  // Without this key nobody can open the backups on another PC, or here if
  // Cluster's own folder is lost. It opens everything, so only an owner gets it.
  route("post", "/api/admin/server-safety/recovery-key", async (request, admin, reply) => {
    if (!await deps.isOwner(request)) return reply.code(403).send({ ok: false, error: "Only an owner can save the recovery key." });
    const { securityPin } = z.object({ securityPin: z.string().min(1).max(400) }).strict().parse(request.body);
    await deps.verifyUserPin(admin, securityPin, "apply_server_configuration", request);
    const key = deps.secretKey();
    if (!key) throw new Error("This server has no secret key, so its backups open anywhere.");
    await copy.recoveryKeySaved();
    await deps.logSecurityEvent({ event: "server.recovery_key.saved", actorUserId: admin.id, result: "SUCCESS", reasonCode: "RECOVERY_KEY_DOWNLOADED", request });
    return { ok: true, fileName: `Cluster recovery key ${key.id.slice(0, 6)}.txt`, text: [
      `Recovery key for ${await deps.serverName()}`, "", key.value, "",
      "Cluster's backups only open with this key. Keep it somewhere that isn't this server.",
      "To move to a new PC: install Cluster there and start it once. Then, in its Server Manager,",
      "choose More, Move here from another PC, and pick your backups and this file.", "",
      `CLUSTER_SECRET_KEY_PREVIOUS=${key.value}`, "",
    ].join("\r\n") };
  });
}
