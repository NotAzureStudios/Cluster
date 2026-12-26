import { z } from "zod";
import type { createBackupCopyRuntime } from "../../core/backup-copy.js";
import { saveAlertWebhook, sendTestAlert, serverAlertStatus } from "../../core/server-alerts.js";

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
}) {
  const { app, dataRoot, authorization, copy } = deps;
  const answer = async () => ({ ok: true, copy: await copy.status(), alerts: await serverAlertStatus(dataRoot) });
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

  // Without this key nobody can open the backups on another PC, or here if
  // Cluster's own folder is lost. It opens everything, so only an owner gets it.
  route("post", "/api/admin/server-safety/recovery-key", async (request, admin, reply) => {
    if (!await deps.isOwner(request)) return reply.code(403).send({ ok: false, error: "Only an owner can save the recovery key." });
    const { securityPin } = z.object({ securityPin: z.string().min(1).max(32) }).strict().parse(request.body);
    await deps.verifyUserPin(admin, securityPin, "apply_server_configuration", request);
    const key = deps.secretKey();
    if (!key) throw new Error("This server has no secret key, so its backups open anywhere.");
    await copy.recoveryKeySaved();
    await deps.logSecurityEvent({ event: "server.recovery_key.saved", actorUserId: admin.id, result: "SUCCESS", reasonCode: "RECOVERY_KEY_DOWNLOADED", request });
    return { ok: true, fileName: `Cluster recovery key ${key.id.slice(0, 6)}.txt`, text: [
      `Recovery key for ${await deps.serverName()}`, "", key.value, "",
      "Cluster's backups only open with this key. Keep it somewhere that isn't this server.",
      "To use it on another server, add this line to apps\\server\\.env and restart Cluster:", "",
      `CLUSTER_SECRET_KEY_PREVIOUS=${key.value}`, "",
    ].join("\r\n") };
  });
}
