import { z } from "zod";
import { readPortalSettings } from "../portal/portal-boundary.js";

type Deps = {
  app: any; prisma: any; authorization: any;
  getCurrentUser: (request: any) => Promise<any>;
  readSettings: () => Promise<Record<string, unknown>>;
  /** Everyone who manages Channels; told when a sponsor answers a draft. */
  managers: () => Promise<string[]>;
};

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ytId = z.string().regex(/^[A-Za-z0-9_-]{6,20}$/);
const when = z.string().datetime({ offset: true }).nullable().optional();
const date = (value: string | null | undefined) => value === undefined ? undefined : value ? new Date(value) : null;
const httpsUrl = z.string().trim().url().max(1000).refine((value) => /^https:\/\//.test(value), "Use an https link.");
const DEAL_STATUS = ["negotiating", "signed", "live", "complete", "cancelled"] as const;
const DELIVERABLE_KIND = ["integration", "dedicated", "short", "post", "other"] as const;
const DELIVERABLE_STATUS = ["planned", "drafting", "review", "changes", "approved", "published"] as const;
/** Sponsors see a draft only once it's been sent to them. */
const DRAFT_VISIBLE = new Set(["review", "changes", "approved", "published"]);

/** How the sponsor's videos are doing: what a sponsor sees, and what the studio sees on the deliverable. */
function results(video: any) {
  if (!video) return null;
  return { videoId: video.videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, publishedAt: video.publishedAt, views: Number(video.views), views7d: video.views7d,
    likes: video.likes, comments: video.comments, ctr28d: video.ctr28d, avgViewPercent28d: video.avgViewPercent28d };
}

function invoiceState(invoice: any, now = Date.now()) {
  return invoice.paidAt ? "paid" : invoice.dueAt && new Date(invoice.dueAt).getTime() < now ? "overdue" : invoice.sentAt ? "sent" : "draft";
}

export function registerSponsorRoutes(deps: Deps) {
  const { app, prisma, authorization, getCurrentUser, readSettings, managers } = deps;
  const tool = (request: any, reply: any, level: "view" | "edit" | "manage") => authorization.requireTool(request, reply, "youtube", level);
  const manages = (user: any) => Boolean(user.isAdmin || authorization.hasToolPermission(user, user.workspaceRole, "youtube", "manage"));
  const edits = (user: any) => Boolean(user.isAdmin || authorization.hasToolPermission(user, user.workspaceRole, "youtube", "edit"));

  async function videosById(ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return new Map<string, any>();
    return new Map<string, any>((await prisma.youTubeVideo.findMany({ where: { videoId: { in: unique } } })).map((video: any) => [video.videoId, video]));
  }

  // Every sponsor with their deals. Money (deal value, invoices) only for people who manage Channels.
  app.get("/api/youtube/sponsors", async (request: any, reply: any) => {
    const user = await tool(request, reply, "view"); if (!user) return;
    const money = manages(user);
    const sponsors = await prisma.sponsor.findMany({ where: { archived: false }, orderBy: { name: "asc" }, include: {
      contacts: { include: { user: { select: { id: true, username: true, displayName: true, preferredName: true, avatarUrl: true } } } },
      deals: { orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }], include: { deliverables: { orderBy: [{ position: "asc" }] }, invoices: { orderBy: { createdAt: "asc" } } } },
    } });
    const deliverables = sponsors.flatMap((sponsor: any) => sponsor.deals.flatMap((deal: any) => deal.deliverables));
    const videos = await videosById(deliverables.map((row: any) => row.videoId));
    const projectIds = [...new Set<string>(deliverables.map((row: any) => row.projectId).filter(Boolean))];
    const projects = new Map<string, string>(projectIds.length ? (await prisma.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } })).map((row: any) => [row.id, row.name]) : []);
    reply.header("Cache-Control", "no-store");
    return { ok: true, canEdit: edits(user), canManage: money, sponsors: sponsors.map((sponsor: any) => ({
      id: sponsor.id, name: sponsor.name, website: sponsor.website, notes: sponsor.notes,
      contacts: sponsor.contacts.map((row: any) => ({ id: row.user.id, name: row.user.preferredName || row.user.displayName || row.user.username, username: row.user.username, avatarUrl: row.user.avatarUrl })),
      deals: sponsor.deals.map((deal: any) => ({
        id: deal.id, title: deal.title, status: deal.status, startsAt: deal.startsAt, endsAt: deal.endsAt, notes: deal.notes,
        ...(money ? { valueCents: deal.valueCents, currency: deal.currency } : {}),
        deliverables: deal.deliverables.map((row: any) => ({
          id: row.id, kind: row.kind, title: row.title, dueAt: row.dueAt, status: row.status, projectId: row.projectId, projectName: row.projectId ? projects.get(row.projectId) || null : null,
          videoId: row.videoId, draftUrl: row.draftUrl, draftNote: row.draftNote, reviewNote: row.reviewNote, reviewedAt: row.reviewedAt, results: results(row.videoId ? videos.get(row.videoId) : null),
        })),
        ...(money ? { invoices: deal.invoices.map((invoice: any) => ({ id: invoice.id, number: invoice.number, amountCents: invoice.amountCents, dueAt: invoice.dueAt, sentAt: invoice.sentAt, paidAt: invoice.paidAt, state: invoiceState(invoice) })) } : {}),
      })),
    })) };
  });

  // Client accounts that can be a sponsor's contact in the client portal.
  app.get("/api/youtube/sponsors/client-accounts", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const users = await prisma.user.findMany({ where: { accountType: "client", archived: false }, select: { id: true, username: true, displayName: true, preferredName: true }, orderBy: { username: "asc" }, take: 500 });
    return { ok: true, accounts: users.map((row: any) => ({ id: row.id, name: row.preferredName || row.displayName || row.username, username: row.username })) };
  });

  const sponsorBody = z.object({ name: z.string().trim().min(1).max(120), website: httpsUrl.nullable().optional(), notes: z.string().trim().max(4000).nullable().optional() }).strict();
  app.post("/api/youtube/sponsors", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const body = sponsorBody.parse(request.body || {});
    const sponsor = await prisma.sponsor.create({ data: { name: body.name, website: body.website || null, notes: body.notes || null } });
    return { ok: true, id: sponsor.id };
  });

  app.patch("/api/youtube/sponsors/:sponsorId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { sponsorId } = z.object({ sponsorId: id }).parse(request.params);
    const body = sponsorBody.partial().extend({ archived: z.boolean().optional() }).strict().parse(request.body || {});
    const changed = await prisma.sponsor.updateMany({ where: { id: sponsorId }, data: body });
    if (!changed.count) return reply.code(404).send({ ok: false, code: "SPONSOR_NOT_FOUND" });
    return { ok: true };
  });

  // Who sees this sponsor's deals in the client portal. Client accounts only.
  app.put("/api/youtube/sponsors/:sponsorId/contacts", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { sponsorId } = z.object({ sponsorId: id }).parse(request.params);
    const { userIds } = z.object({ userIds: z.array(id).max(20) }).strict().parse(request.body || {});
    if (!(await prisma.sponsor.findUnique({ where: { id: sponsorId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "SPONSOR_NOT_FOUND" });
    const clients = await prisma.user.findMany({ where: { id: { in: userIds }, accountType: "client", archived: false }, select: { id: true } });
    if (clients.length !== new Set(userIds).size) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "Sponsor contacts have to be client accounts." });
    await prisma.$transaction([
      prisma.sponsorContact.deleteMany({ where: { sponsorId, userId: { notIn: userIds } } }),
      ...userIds.map((userId) => prisma.sponsorContact.upsert({ where: { sponsorId_userId: { sponsorId, userId } }, create: { sponsorId, userId }, update: {} })),
    ]);
    return { ok: true };
  });

  // Deals. The value is money, so only people who manage Channels set it.
  const dealBody = z.object({
    title: z.string().trim().min(1).max(160), status: z.enum(DEAL_STATUS).optional(), startsAt: when, endsAt: when, notes: z.string().trim().max(4000).nullable().optional(),
    valueCents: z.number().int().min(0).max(1_000_000_000).optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  }).strict();
  app.post("/api/youtube/sponsors/:sponsorId/deals", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const { sponsorId } = z.object({ sponsorId: id }).parse(request.params);
    const body = dealBody.parse(request.body || {});
    if ((body.valueCents !== undefined || body.currency) && !manages(user)) return reply.code(403).send({ ok: false, code: "YOUTUBE_MANAGE_REQUIRED", error: "Only people who manage Channels can set a deal's value." });
    if (!(await prisma.sponsor.findUnique({ where: { id: sponsorId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "SPONSOR_NOT_FOUND" });
    const deal = await prisma.sponsorDeal.create({ data: { sponsorId, title: body.title, status: body.status || "negotiating", startsAt: date(body.startsAt) ?? null, endsAt: date(body.endsAt) ?? null, notes: body.notes || null, valueCents: body.valueCents ?? 0, currency: body.currency || "USD" } });
    return { ok: true, id: deal.id };
  });

  app.patch("/api/youtube/sponsor-deals/:dealId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const { dealId } = z.object({ dealId: id }).parse(request.params);
    const body = dealBody.partial().strict().parse(request.body || {});
    if ((body.valueCents !== undefined || body.currency) && !manages(user)) return reply.code(403).send({ ok: false, code: "YOUTUBE_MANAGE_REQUIRED", error: "Only people who manage Channels can set a deal's value." });
    const changed = await prisma.sponsorDeal.updateMany({ where: { id: dealId }, data: { ...body, startsAt: date(body.startsAt), endsAt: date(body.endsAt) } });
    if (!changed.count) return reply.code(404).send({ ok: false, code: "SPONSOR_DEAL_NOT_FOUND" });
    return { ok: true };
  });

  app.delete("/api/youtube/sponsor-deals/:dealId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { dealId } = z.object({ dealId: id }).parse(request.params);
    const removed = await prisma.sponsorDeal.deleteMany({ where: { id: dealId } });
    if (!removed.count) return reply.code(404).send({ ok: false, code: "SPONSOR_DEAL_NOT_FOUND" });
    return { ok: true };
  });

  // Deliverables: what's owed, when, which project makes it and which video it went out in.
  const deliverableBody = z.object({
    kind: z.enum(DELIVERABLE_KIND).optional(), title: z.string().trim().min(1).max(160), dueAt: when, status: z.enum(DELIVERABLE_STATUS).optional(),
    projectId: id.nullable().optional(), videoId: ytId.nullable().optional(), draftUrl: httpsUrl.nullable().optional(), draftNote: z.string().trim().max(2000).nullable().optional(),
  }).strict();
  async function checkLinks(reply: any, body: { projectId?: string | null; videoId?: string | null }) {
    if (body.projectId && !(await prisma.project.findUnique({ where: { id: body.projectId }, select: { id: true } }))) { reply.code(404).send({ ok: false, code: "PROJECT_NOT_FOUND" }); return false; }
    if (body.videoId && !(await prisma.youTubeVideo.findUnique({ where: { videoId: body.videoId }, select: { id: true } }))) { reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" }); return false; }
    return true;
  }
  app.post("/api/youtube/sponsor-deals/:dealId/deliverables", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { dealId } = z.object({ dealId: id }).parse(request.params);
    const body = deliverableBody.parse(request.body || {});
    if (!(await prisma.sponsorDeal.findUnique({ where: { id: dealId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "SPONSOR_DEAL_NOT_FOUND" });
    if (!(await checkLinks(reply, body))) return;
    const last = await prisma.sponsorDeliverable.findFirst({ where: { dealId }, orderBy: { position: "desc" }, select: { position: true } });
    const row = await prisma.sponsorDeliverable.create({ data: { dealId, kind: body.kind || "integration", title: body.title, dueAt: date(body.dueAt) ?? null, status: body.status || "planned",
      projectId: body.projectId || null, videoId: body.videoId || null, draftUrl: body.draftUrl || null, draftNote: body.draftNote || null, position: (last?.position ?? -1) + 1 } });
    return { ok: true, id: row.id };
  });

  app.patch("/api/youtube/sponsor-deliverables/:deliverableId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { deliverableId } = z.object({ deliverableId: id }).parse(request.params);
    const body = deliverableBody.partial().strict().parse(request.body || {});
    if (!(await checkLinks(reply, body))) return;
    const current = await prisma.sponsorDeliverable.findUnique({ where: { id: deliverableId }, select: { status: true } });
    if (!current) return reply.code(404).send({ ok: false, code: "SPONSOR_DELIVERABLE_NOT_FOUND" });
    // Sending a new draft for review clears the sponsor's last answer.
    const resent = body.status === "review" && current.status !== "review";
    await prisma.sponsorDeliverable.update({ where: { id: deliverableId }, data: { ...body, dueAt: date(body.dueAt), ...(resent ? { reviewNote: null, reviewedAt: null, reviewedById: null } : {}) } });
    return { ok: true };
  });

  app.delete("/api/youtube/sponsor-deliverables/:deliverableId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { deliverableId } = z.object({ deliverableId: id }).parse(request.params);
    const removed = await prisma.sponsorDeliverable.deleteMany({ where: { id: deliverableId } });
    if (!removed.count) return reply.code(404).send({ ok: false, code: "SPONSOR_DELIVERABLE_NOT_FOUND" });
    return { ok: true };
  });

  // Invoices: money, so managers only.
  const invoiceBody = z.object({ number: z.string().trim().max(60).nullable().optional(), amountCents: z.number().int().min(0).max(1_000_000_000), dueAt: when, sentAt: when, paidAt: when }).strict();
  app.post("/api/youtube/sponsor-deals/:dealId/invoices", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { dealId } = z.object({ dealId: id }).parse(request.params);
    const body = invoiceBody.parse(request.body || {});
    if (!(await prisma.sponsorDeal.findUnique({ where: { id: dealId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "SPONSOR_DEAL_NOT_FOUND" });
    const invoice = await prisma.sponsorInvoice.create({ data: { dealId, number: body.number || null, amountCents: body.amountCents, dueAt: date(body.dueAt) ?? null, sentAt: date(body.sentAt) ?? null, paidAt: date(body.paidAt) ?? null } });
    return { ok: true, id: invoice.id };
  });

  app.patch("/api/youtube/sponsor-invoices/:invoiceId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { invoiceId } = z.object({ invoiceId: id }).parse(request.params);
    const body = invoiceBody.partial().strict().parse(request.body || {});
    const changed = await prisma.sponsorInvoice.updateMany({ where: { id: invoiceId }, data: { ...body, dueAt: date(body.dueAt), sentAt: date(body.sentAt), paidAt: date(body.paidAt) } });
    if (!changed.count) return reply.code(404).send({ ok: false, code: "SPONSOR_INVOICE_NOT_FOUND" });
    return { ok: true };
  });

  app.delete("/api/youtube/sponsor-invoices/:invoiceId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { invoiceId } = z.object({ invoiceId: id }).parse(request.params);
    const removed = await prisma.sponsorInvoice.deleteMany({ where: { id: invoiceId } });
    if (!removed.count) return reply.code(404).send({ ok: false, code: "SPONSOR_INVOICE_NOT_FOUND" });
    return { ok: true };
  });

  // ---- Client portal: a sponsor's contacts ---------------------------------

  async function sponsorContact(request: any, reply: any) {
    const user = await getCurrentUser(request);
    if (!user) { reply.code(401).send({ ok: false, code: "AUTH_REQUIRED", error: "Sign in first." }); return null; }
    if (String(user.accountType) !== "client" || !readPortalSettings(await readSettings()).client.enabled) { reply.code(404).send({ ok: false, code: "NOT_FOUND" }); return null; }
    return user;
  }

  // Everything a sponsor's contact sees: their deals, what's due, drafts sent to them, how the videos did and what's been paid.
  app.get("/api/portal/client/sponsorships", async (request: any, reply: any) => {
    const user = await sponsorContact(request, reply); if (!user) return;
    const sponsors = await prisma.sponsor.findMany({ where: { archived: false, contacts: { some: { userId: user.id } } }, orderBy: { name: "asc" }, include: {
      deals: { where: { status: { not: "cancelled" } }, orderBy: [{ startsAt: "desc" }, { createdAt: "desc" }], include: { deliverables: { orderBy: [{ position: "asc" }] }, invoices: { orderBy: { createdAt: "asc" } } } },
    } });
    const videos = await videosById(sponsors.flatMap((sponsor: any) => sponsor.deals.flatMap((deal: any) => deal.deliverables.map((row: any) => row.videoId))));
    reply.header("Cache-Control", "no-store");
    return { ok: true, sponsors: sponsors.map((sponsor: any) => ({ id: sponsor.id, name: sponsor.name, deals: sponsor.deals.map((deal: any) => ({
      id: deal.id, title: deal.title, status: deal.status, startsAt: deal.startsAt, endsAt: deal.endsAt, valueCents: deal.valueCents, currency: deal.currency,
      deliverables: deal.deliverables.map((row: any) => ({
        id: row.id, kind: row.kind, title: row.title, dueAt: row.dueAt, status: row.status,
        draftUrl: DRAFT_VISIBLE.has(row.status) ? row.draftUrl : null, draftNote: DRAFT_VISIBLE.has(row.status) ? row.draftNote : null,
        reviewNote: row.reviewNote, reviewedAt: row.reviewedAt,
        results: row.status === "published" && row.videoId ? results(videos.get(row.videoId)) : null,
      })),
      invoices: deal.invoices.filter((invoice: any) => invoice.sentAt || invoice.paidAt).map((invoice: any) => ({ id: invoice.id, number: invoice.number, amountCents: invoice.amountCents, dueAt: invoice.dueAt, paidAt: invoice.paidAt, state: invoiceState(invoice) })),
    })) })) };
  });

  // A sponsor approves a draft or asks for changes. The studio's Channels managers hear about it.
  app.post("/api/portal/client/sponsor-deliverables/:deliverableId/review", async (request: any, reply: any) => {
    const user = await sponsorContact(request, reply); if (!user) return;
    const { deliverableId } = z.object({ deliverableId: id }).parse(request.params);
    const body = z.object({ decision: z.enum(["approve", "changes"]), note: z.string().trim().max(2000).optional() }).strict()
      .refine((value) => value.decision === "approve" || Boolean(value.note), "Say what should change.").parse(request.body || {});
    const row = await prisma.sponsorDeliverable.findFirst({ where: { id: deliverableId, deal: { sponsor: { archived: false, contacts: { some: { userId: user.id } } } } }, include: { deal: { select: { title: true, sponsor: { select: { name: true } } } } } });
    if (!row) return reply.code(404).send({ ok: false, code: "NOT_FOUND" });
    if (row.status !== "review") return reply.code(409).send({ ok: false, code: "SPONSOR_REVIEW_CLOSED", error: "This draft isn't waiting on you." });
    const approved = body.decision === "approve";
    await prisma.sponsorDeliverable.update({ where: { id: row.id }, data: { status: approved ? "approved" : "changes", reviewNote: body.note || null, reviewedAt: new Date(), reviewedById: user.id } });
    const recipients = await managers().catch(() => [] as string[]);
    if (recipients.length) await prisma.notificationInboxItem.createMany({ data: recipients.map((userId) => ({
      userId, category: "activity", priority: approved ? "normal" : "high",
      title: `${row.deal.sponsor.name} ${approved ? "approved" : "asked for changes to"} ${row.title}`.slice(0, 200),
      message: (body.note || row.deal.title).slice(0, 1000),
      entityType: "sponsor_deliverable", entityId: row.id, tool: "youtube", signal: "sponsor_review", requiresAction: !approved, groupKey: `sponsor-review:${row.id}:${Date.now()}`,
    })) }).catch(() => undefined);
    return { ok: true, status: approved ? "approved" : "changes" };
  });
}
