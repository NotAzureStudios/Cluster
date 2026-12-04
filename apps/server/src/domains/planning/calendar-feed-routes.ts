import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AuthorizationService } from "../access/authorization.js";
import { constantTimeTextEqual, randomClusterSecret, signClusterPayload } from "../../core/crypto-service.js";
import { canAccessCalendarEventAsActor } from "./calendar-access.js";
import { serializeIcs } from "./calendar-ics.js";

type Deps = {
  app: FastifyInstance;
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any>;
  readSettings: () => Promise<Record<string, any>>;
  decorateUserForClient: (user: any) => Promise<any>;
  authorization: AuthorizationService;
};

const DAY = 86_400_000;

/** A personal, secret calendar link that phone and desktop calendars can
 * subscribe to. It carries only what that person may see in Cluster, plus
 * due dates of work assigned to them. Turning it off or making a new link
 * replaces the salt, so old links stop working. */
export function registerCalendarFeedRoutes({ app, prisma, getCurrentUser, readSettings, decorateUserForClient, authorization }: Deps) {
  const digest = (userId: string, key: string) => signClusterPayload("calendar-feed", `${userId}:${key}`).digest;
  const tokenFor = (user: { id: string; calendarFeedKey: string }) => `${user.id}.${digest(user.id, user.calendarFeedKey)}`;

  async function origin(request: FastifyRequest) {
    const settings = await readSettings().catch(() => ({} as Record<string, any>));
    const configured = String(settings.publicWebUrl || settings.publicApiUrl || "").trim().replace(/\/+$/, "");
    if (/^https?:\/\//i.test(configured)) return configured;
    const host = String(request.headers["x-forwarded-host"] || "").split(",")[0].trim() || request.host;
    const proto = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim() || request.protocol;
    return `${proto}://${host}`;
  }

  async function describe(request: FastifyRequest, user: { id: string; calendarFeedKey: string | null }) {
    if (!user.calendarFeedKey) return { ok: true, enabled: false, url: null };
    const url = `${await origin(request)}/api/public/calendar/${tokenFor(user as { id: string; calendarFeedKey: string })}.ics`;
    return { ok: true, enabled: true, url, webcal: url.replace(/^https?:/, "webcal:") };
  }

  app.get("/api/me/calendar-feed", async (request, reply) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    const row = await prisma.user.findUnique({ where: { id: user.id }, select: { id: true, calendarFeedKey: true } });
    reply.header("Cache-Control", "no-store");
    return describe(request, row);
  });

  // Turn on, or replace the link (old copies stop working).
  app.post("/api/me/calendar-feed", async (request, reply) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    const row = await prisma.user.update({ where: { id: user.id }, data: { calendarFeedKey: randomClusterSecret(18) }, select: { id: true, calendarFeedKey: true } });
    reply.header("Cache-Control", "no-store");
    return describe(request, row);
  });

  app.delete("/api/me/calendar-feed", async (request, reply) => {
    const user = await getCurrentUser(request);
    if (!user) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Login required." });
    await prisma.user.update({ where: { id: user.id }, data: { calendarFeedKey: null } });
    return { ok: true, enabled: false, url: null };
  });

  app.get("/api/public/calendar/:token", async (request, reply) => {
    const raw = String((request.params as { token?: string }).token || "").replace(/\.ics$/i, "");
    const [userId, supplied] = raw.split(".");
    const notFound = () => reply.code(404).send({ ok: false, code: "RESOURCE_NOT_FOUND", error: "Calendar not found." });
    if (!userId || !supplied || userId.length > 64) return notFound();
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user?.calendarFeedKey || user.archived || !constantTimeTextEqual(supplied, digest(user.id, user.calendarFeedKey))) return notFound();

    const decorated = await decorateUserForClient(user);
    const actor = { user, decorated, role: decorated?.workspaceRole || null };
    const from = new Date(Date.now() - 30 * DAY);
    const to = new Date(Date.now() + 365 * DAY);
    const candidates = await prisma.calendarEvent.findMany({
      where: { OR: [{ startsAt: { gte: from, lte: to } }, { recurrenceRule: { not: null }, startsAt: { lt: to } }] },
      include: { project: true },
      orderBy: { startsAt: "asc" },
      take: 2000,
    });
    const events: any[] = [];
    for (const event of candidates) if (await canAccessCalendarEventAsActor(authorization, actor, event, "view")) events.push(event);

    const due = await prisma.card.findMany({
      where: { assigneeId: user.id, archived: false, completedAt: null, dueDate: { gte: from, lte: to } },
      select: { id: true, title: true, dueDate: true, updatedAt: true, list: { select: { board: { select: { project: { select: { name: true } } } } } } },
      take: 1000,
    });
    for (const card of due) {
      const start = new Date(card.dueDate);
      events.push({
        id: `card-${card.id}`, title: `Due: ${card.title}`, allDay: true, startsAt: start, endsAt: new Date(start.getTime() + DAY), updatedAt: card.updatedAt,
        description: card.list?.board?.project?.name || null,
      });
    }

    reply.header("Content-Type", "text/calendar; charset=utf-8");
    reply.header("Cache-Control", "private, max-age=900");
    reply.header("Content-Disposition", 'inline; filename="cluster.ics"');
    return reply.send(serializeIcs(events, `Cluster · ${user.preferredName || user.displayName || user.username}`));
  });
}
