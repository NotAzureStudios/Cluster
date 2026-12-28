import { liveEvents } from "../../core/live-events.js";
import { z } from "zod";
import { CLUSTER_NOTIFICATION_GROUPS, notificationAcknowledgeMutationSchema, notificationQuerySchema, notificationStateMutationSchema, notificationSnoozeMutationSchema } from "@cluster/shared";
import { apiError } from "../../core/api-response.js";
import { decodeCursor } from "../../core/cursor-pagination.js";
import { sendPrivateRevalidated } from "../../core/http-cache.js";

const feedQuerySchema = z.object({
  filter: z.enum(["all", "unread", "snoozed", ...CLUSTER_NOTIFICATION_GROUPS]).default("all"),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
  cursor: z.string().max(1_000).optional(),
  tz: z.string().max(80).optional(),
});

export function registerNotificationRoutes(deps: any) {
  const { app, prisma, getCurrentUser, logActivity, authorization, notificationService, notificationStreamAccess } = deps;

  app.get("/api/notifications", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const query = notificationQuerySchema.parse(request.query || {});
    const identity = await authorization.identityForRequest(request);
    const visibilityBypass = Boolean(identity.decorated?.isAdmin || ["owner", "admin"].includes(String(identity.role || "")));
    reply.header("Cache-Control", "no-store");
    return notificationService.list(user.id, { ...query, cursor: decodeCursor(query.cursor), visibilityBypass });
  });

  app.get("/api/notifications/stream", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;

    reply.raw.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    reply.raw.setHeader("Cache-Control", "no-cache, no-transform");
    reply.raw.setHeader("Connection", "keep-alive");
    reply.raw.setHeader("X-Accel-Buffering", "no");
    reply.hijack();
    reply.raw.flushHeaders?.();
    const endLongLived = deps.runtimeTelemetry?.beginLongLived() || (() => undefined);

    const maxBufferedBytes = Math.max(64 * 1024, Math.min(8 * 1024 * 1024, Number(process.env.CLUSTER_SSE_MAX_BUFFER_BYTES || 512 * 1024)));
    const send = (event: string, payload: unknown) => {
      if (reply.raw.destroyed || reply.raw.writableEnded) return false;
      if (Number(reply.raw.writableLength || 0) > maxBufferedBytes) {
        reply.raw.end();
        return false;
      }
      const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
      const writable = reply.raw.write(frame);
      if (!writable && Number(reply.raw.writableLength || 0) > maxBufferedBytes) {
        reply.raw.end();
        return false;
      }
      return true;
    };
    send("ready", { ok: true, serverTime: Date.now(), streamVersion: 2 });
    const unsubscribeNotifications = notificationService.subscribe(user.id, (item: any) => send("notification", item));
    // Chat messages and ticket changes ride the same stream.
    const unsubscribeLive = liveEvents.subscribe(user.id, (type, payload) => { if (/^(chat|tickets)$/.test(type)) send(type, payload); });
    const unsubscribe = () => { unsubscribeNotifications(); unsubscribeLive(); };
    const heartbeat = setInterval(() => send("ping", { serverTime: Date.now() }), 25_000);
    heartbeat.unref?.();
    let checkingAccess = false;
    const accessCheck = setInterval(() => {
      if (checkingAccess || reply.raw.destroyed || reply.raw.writableEnded) return;
      checkingAccess = true;
      void Promise.resolve(notificationStreamAccess ? notificationStreamAccess(user.id) : true)
        .catch(() => false)
        .then((allowed) => {
          if (allowed || reply.raw.destroyed || reply.raw.writableEnded) return;
          send("access", { state: "revoked", reason: "notification_access_revoked" });
          reply.raw.end();
        })
        .finally(() => { checkingAccess = false; });
    }, 60_000);
    accessCheck.unref?.();
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearInterval(accessCheck);
      unsubscribe();
      endLongLived();
    };
    request.raw.once("close", cleanup);
    request.raw.once("error", cleanup);
    // The server ends this stream itself on a full buffer or revoked access;
    // request.raw does not always close then, so watch the response too.
    reply.raw.once("close", cleanup);
    reply.raw.once("finish", cleanup);
  });

  app.get("/api/notifications/summary", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const identity = await authorization.identityForRequest(request);
    const visibilityBypass = Boolean(identity.decorated?.isAdmin || ["owner", "admin"].includes(String(identity.role || "")));
    const payload = { ok: true, summary: await notificationService.summary(user.id, { visibilityBypass }) };
    return sendPrivateRevalidated(request, reply, payload);
  });

  app.get("/api/notifications/feed", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const query = feedQuerySchema.parse(request.query || {});
    const identity = await authorization.identityForRequest(request);
    reply.header("Cache-Control", "no-store");
    // The session's copy of someone can trail a setting they just changed.
    const fresh = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true, preferences: true, workingPattern: { select: { timezone: true } } } });
    return notificationService.feed(fresh || user, { filter: query.filter, query: query.q, limit: query.limit, cursor: decodeCursor(query.cursor), timeZone: query.tz,
      visibilityBypass: Boolean(identity.decorated?.isAdmin || ["owner", "admin"].includes(String(identity.role || ""))) });
  });

  app.get("/api/notifications/digest", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const query = z.object({ hours: z.coerce.number().int().min(1).max(24 * 30).default(24) }).parse(request.query || {});
    reply.header("Cache-Control", "no-store");
    return { ok: true, ...(await notificationService.digest(user.id, query.hours)) };
  });

  app.get("/api/notifications/digest/status", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    reply.header("Cache-Control", "no-store");
    return { ok: true, latest: await notificationService.digestStatus(user.id) };
  });

  app.post("/api/notifications/read", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const body = notificationStateMutationSchema.parse(request.body);
    const result = await notificationService.markRead(user.id, body.ids, body.read !== false);
    return { ok: true, updated: result.count, requestId: String(request.id) };
  });

  app.post("/api/notifications/acknowledge", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const body = notificationAcknowledgeMutationSchema.parse(request.body);
    const result = await notificationService.acknowledge(user.id, body.ids, body.acknowledged !== false);
    return { ok: true, updated: result.count, requestId: String(request.id) };
  });

  app.post("/api/notifications/dismiss", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const body = notificationStateMutationSchema.parse(request.body);
    const result = await notificationService.dismiss(user.id, body.ids);
    return { ok: true, updated: result.count, requestId: String(request.id) };
  });

  app.post("/api/notifications/restore", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const ids = request.body ? notificationStateMutationSchema.parse(request.body).ids : undefined;
    const result = await notificationService.restoreDismissed(user.id, ids);
    return { ok: true, updated: result.count, requestId: String(request.id) };
  });

  app.post("/api/notifications/snooze", async (request: any, reply: any) => {
    const user = await getCurrentUser(request);
    if (!user) return apiError(request, reply, 401, "AUTH_REQUIRED", "Authentication required.");
    if (!(await authorization.requireTool(request, reply, "inbox", "view"))) return;
    const body = notificationSnoozeMutationSchema.parse(request.body);
    const until = body.until ? new Date(body.until) : null;
    const result = await notificationService.snooze(user.id, body.ids, until);
    return { ok: true, updated: result.count, requestId: String(request.id) };
  });


}
