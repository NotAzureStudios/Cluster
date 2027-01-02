import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  CLUSTER_PROJECT_MODULE_IDS, CLUSTER_PROJECT_TYPE_TEMPLATES, clusterProjectReviewsSchema, clusterProjectStepsSchema, clusterProjectTypeDefinitionSchema,
  normalizeClusterProjectTypeId, parseClusterProjectSetup, resolveClusterProjectTypes, type ClusterProjectSetup,
} from "@cluster/shared";
import { createHttpError } from "../../core/http-errors.js";
import type { ActivityRecordInput } from "../activity/activity-service.js";
import { latestReviews, modulesInUse, moveChanges, parseDone, parseIds, projectShape, reviewApprovers, stepProgress, tickSteps, type ProjectShape } from "./project-shape.js";
import { nextEpisode } from "./project-series.js";

type Deps = {
  app: FastifyInstance;
  prisma: any;
  getCurrentUser: (request: FastifyRequest) => Promise<any>;
  requireAdminUserForRequest: (request: FastifyRequest, reply: FastifyReply) => Promise<any>;
  enforceTargetAccess: (...args: any[]) => Promise<any>;
  /** Whether the person asking has this level on the project. */
  canProject: (request: FastifyRequest, project: any, level: "view" | "contribute" | "manage") => Promise<boolean>;
  /** Of these projects, the ones this person can open. */
  visibleProjects: (request: FastifyRequest, projects: any[]) => Promise<any[]>;
  readSettings: () => Promise<Record<string, any>>;
  readSettingPreconditions: (keys: string[]) => Promise<any>;
  patchSettings: (patch: any, expected?: any) => Promise<unknown>;
  logActivity: (input: ActivityRecordInput) => Promise<unknown>;
  /** Whether this person can open Channels. */
  seesChannels: (user: any) => boolean;
  /** A script or scene under review, approved or sent back. */
  onScriptReview: (input: { scriptId: string; status: "review" | "draft" | "locked"; userId: string }) => Promise<void>;
};

const id = z.string().trim().min(1).max(160);
const MEMBERS = { memberships: { where: { status: "active" }, select: { userId: true, roleKey: true, roleLabel: true, accessLevel: true, isLead: true, status: true, startsAt: true, endsAt: true } } } as const;

export function registerProjectSetupRoutes(deps: Deps) {
  const { app, prisma, getCurrentUser, enforceTargetAccess, canProject, visibleProjects, readSettings, readSettingPreconditions, patchSettings, logActivity, seesChannels, onScriptReview } = deps;

  async function projectFor(request: FastifyRequest, reply: FastifyReply, projectId: string, level: "view" | "contribute" | "manage") {
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: MEMBERS });
    if (!project) { reply.code(404).send({ ok: false, code: "PROJECT_NOT_FOUND", error: "Project not found." }); return null; }
    if (!(await enforceTargetAccess(request, reply, "project", project.id, project, level))) return null;
    return { project, shape: projectShape(project, (await readSettings()).projectTypePresets) };
  }

  const reviewView = (row: any) => row ? {
    id: row.id, round: row.round, status: row.status, subjectType: row.subjectType, subjectId: row.subjectId, subjectTitle: row.subjectTitle, note: row.note,
    approverIds: parseIds(row.approverIds), requestedById: row.requestedById, createdAt: row.createdAt, decidedAt: row.decidedAt,
    decisions: row.decisions.map((entry: any) => ({ userId: entry.userId, decision: entry.decision, note: entry.note, at: entry.createdAt })),
  } : null;

  async function setupView(request: FastifyRequest, projectId: string) {
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { ...MEMBERS, series: { select: { id: true, name: true } }, aboutProject: { include: MEMBERS } } });
    const [about] = project?.aboutProject ? await visibleProjects(request, [project.aboutProject]) : [];
    const shape = projectShape(project, (await readSettings()).projectTypePresets);
    const [reviews, inUse, manage, contribute] = await Promise.all([latestReviews(prisma, [projectId]), modulesInUse(prisma, projectId), canProject(request, project, "manage"), canProject(request, project, "contribute")]);
    const latest = reviews.get(projectId);
    return {
      ok: true as const, projectId, type: { id: shape.type.id, label: shape.type.label }, canManage: manage, canContribute: contribute,
      typeModules: shape.type.modules, modules: CLUSTER_PROJECT_MODULE_IDS.filter((key) => shape.modules.includes(key) || inUse.includes(key)), inUse,
      own: parseClusterProjectSetup(project.setup), reviewsBlock: shape.reviewsBlock,
      ...stepProgress(shape, parseDone(project.stepsDone)),
      reviews: await Promise.all(shape.reviews.map(async (rule) => ({ ...rule, approverIds: await reviewApprovers(prisma, projectId, rule), latest: reviewView(latest?.get(rule.key)) }))),
      series: project.series, episode: project.episode, channelId: project.channelId, about: about ? { id: about.id, name: about.name } : null, coverItemId: project.coverItemId,
    };
  }

  app.get("/api/projects/:projectId/setup", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    if (!(await projectFor(request, reply, projectId, "view"))) return;
    reply.header("Cache-Control", "no-store");
    return setupView(request, projectId);
  });

  // Null puts a part back to what the type says.
  app.patch("/api/projects/:projectId/setup", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const found = await projectFor(request, reply, projectId, "manage"); if (!found) return;
    const user = await getCurrentUser(request);
    const body = z.object({
      modules: z.partialRecord(z.enum(CLUSTER_PROJECT_MODULE_IDS), z.boolean()).nullable().optional(),
      steps: clusterProjectStepsSchema.nullable().optional(), reviews: clusterProjectReviewsSchema.nullable().optional(), reviewsBlock: z.boolean().optional(),
      seriesId: id.nullable().optional(), episode: z.number().int().min(0).max(99_999).nullable().optional(), channelId: id.nullable().optional(), aboutProjectId: id.nullable().optional(), coverItemId: id.nullable().optional(), typeId: z.string().trim().min(1).max(64).optional(),
    }).strict().parse(request.body || {});
    const setup: ClusterProjectSetup = parseClusterProjectSetup(found.project.setup);
    const type = body.typeId ? resolveClusterProjectTypes((await readSettings()).projectTypePresets).find((item) => item.id === body.typeId) : found.shape.type;
    if (!type) throw createHttpError("PROJECT_TYPE_NOT_FOUND", "That type isn't in the list any more.", 404);
    if (body.modules === null) delete setup.modules;
    else if (body.modules) {
      const next = { ...setup.modules, ...body.modules };
      // Only what differs from the type is kept, so the rest keeps following it.
      for (const key of CLUSTER_PROJECT_MODULE_IDS) if (next[key] === type.modules.includes(key)) delete next[key];
      setup.modules = next;
    }
    if (body.steps === null) delete setup.steps; else if (body.steps) setup.steps = body.steps;
    if (body.reviews === null) delete setup.reviews; else if (body.reviews) setup.reviews = body.reviews;
    if (body.reviewsBlock !== undefined) setup.reviewsBlock = body.reviewsBlock;
    const series = body.seriesId ? await prisma.projectSeries.findFirst({ where: { id: body.seriesId, workspaceId: found.project.workspaceId }, select: { id: true, channelId: true, aboutProjectId: true } }) : null;
    if (body.seriesId && !series) throw createHttpError("PROJECT_SERIES_NOT_FOUND", "That series doesn't exist any more.", 404);
    if (body.channelId && !(await prisma.youTubeChannel.findUnique({ where: { id: body.channelId }, select: { id: true } }))) throw createHttpError("YOUTUBE_CHANNEL_NOT_FOUND", "That channel isn't connected any more.", 404);
    if (body.aboutProjectId === projectId) throw createHttpError("PROJECT_ABOUT_ITSELF", "A project can't be about itself.", 400);
    if (body.aboutProjectId) { const about = await projectFor(request, reply, body.aboutProjectId, "view"); if (!about) return; }
    // Joining a series takes what it's missing from it, and leaves what's already set.
    const channelId = body.channelId !== undefined ? body.channelId : series && !found.project.channelId ? series.channelId : undefined;
    const aboutProjectId = body.aboutProjectId !== undefined ? body.aboutProjectId : series?.aboutProjectId && !found.project.aboutProjectId && series.aboutProjectId !== projectId ? series.aboutProjectId : undefined;
    const episode = body.episode !== undefined ? body.episode : body.seriesId === null ? null : series && series.id !== found.project.seriesId ? await nextEpisode(prisma, series.id) : undefined;
    if (body.coverItemId && !(await prisma.libraryItem.findFirst({ where: { id: body.coverItemId, mimeType: { startsWith: "image/" }, deletedAt: null }, select: { id: true } }))) throw createHttpError("PROJECT_COVER_INVALID", "Pick a picture for the cover.", 400);
    await prisma.project.update({ where: { id: projectId }, data: {
      setup: JSON.stringify(setup), ...(body.typeId ? { projectType: type.id, productionTracks: JSON.stringify(type.tracks) } : {}), revision: { increment: 1 },
      ...(body.seriesId !== undefined ? { seriesId: body.seriesId } : {}), ...(episode !== undefined ? { episode } : {}), ...(channelId !== undefined ? { channelId } : {}), ...(aboutProjectId !== undefined ? { aboutProjectId } : {}), ...(body.coverItemId !== undefined ? { coverItemId: body.coverItemId } : {}),
    } });
    await logActivity({ userId: user?.id, projectId, type: "updated", entityType: "project", entityId: projectId, title: "Project setup changed", message: found.project.name, metadata: { notifyInbox: false } });
    return setupView(request, projectId);
  });

  // ----- Steps -----
  app.post("/api/projects/:projectId/step", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const found = await projectFor(request, reply, projectId, "contribute"); if (!found) return;
    const user = await getCurrentUser(request);
    const body = z.union([z.object({ to: z.string().max(64).nullable() }).strict(), z.object({ tick: z.record(z.string().max(64), z.boolean()) }).strict()]).parse(request.body);
    const before = stepProgress(found.shape, parseDone(found.project.stepsDone)).current;
    const after = stepProgress(found.shape, await tickSteps(prisma, found.project, found.shape, "to" in body ? moveChanges(found.shape, body.to) : body.tick)).current;
    if (after !== before) {
      const label = found.shape.steps.find((step) => step.key === after)?.label;
      await logActivity({ userId: user?.id, projectId, type: "updated", entityType: "project", entityId: projectId, title: label ? `Moved to ${label}` : "All steps done", message: found.project.name, metadata: { notifyInbox: false, step: after } });
    }
    return setupView(request, projectId);
  });

  // ----- Reviews -----
  const SUBJECTS: Record<string, { model: string; title: string; own: boolean }> = {
    video: { model: "reviewAsset", title: "title", own: true }, build: { model: "deliveryBuild", title: "title", own: true }, file: { model: "libraryItem", title: "title", own: false },
  };
  async function subjectFor(projectId: string, type: string, subjectId: string | null | undefined): Promise<{ id: string; title: string } | null> {
    if (type === "none") return null;
    if (type === "script" || type === "scene") {
      const kind = type === "scene" ? "scene" : "video";
      const row = await prisma.projectScript.findFirst({ where: { projectId, kind, ...(subjectId ? { id: subjectId } : {}), note: { deletedAt: null } }, orderBy: { updatedAt: "desc" }, include: { note: { select: { title: true } } } });
      if (!row) throw createHttpError("PROJECT_REVIEW_SUBJECT", type === "scene" ? "Write a scene first." : "Write the script first.", 409);
      return { id: row.id, title: row.note.title };
    }
    const place = SUBJECTS[type];
    if (!subjectId && !place.own) throw createHttpError("PROJECT_REVIEW_SUBJECT", "Pick the file to review.", 400);
    const row = await prisma[place.model].findFirst({ where: { ...(subjectId ? { id: subjectId } : {}), ...(place.own ? { projectId } : {}) }, orderBy: { createdAt: "desc" } });
    if (!row) throw createHttpError("PROJECT_REVIEW_SUBJECT", type === "video" ? "Upload a cut first." : type === "build" ? "Add a build first." : "That file isn't there any more.", 409);
    return { id: row.id, title: String(row[place.title] || row.name || "Untitled") };
  }

  app.post("/api/projects/:projectId/reviews", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const found = await projectFor(request, reply, projectId, "contribute"); if (!found) return;
    const user = await getCurrentUser(request);
    const body = z.object({ key: z.string().max(64), subjectId: id.nullable().optional(), note: z.string().trim().max(1000).nullable().optional() }).strict().parse(request.body);
    const rule = found.shape.reviews.find((item) => item.key === body.key);
    if (!rule) throw createHttpError("PROJECT_REVIEW_NOT_FOUND", "That review isn't in this project any more.", 404);
    const last = (await latestReviews(prisma, [projectId])).get(projectId)?.get(rule.key);
    if (last?.status === "waiting") throw createHttpError("PROJECT_REVIEW_WAITING", `${rule.label} is already waiting for an answer.`, 409);
    const subject = await subjectFor(projectId, rule.subject, body.subjectId);
    const approverIds = await reviewApprovers(prisma, projectId, rule, user.id);
    if (!approverIds.length) throw createHttpError("PROJECT_REVIEW_NOBODY", "Give the project a lead first, so someone can answer.", 409);
    const review = await prisma.projectReview.create({ data: {
      projectId, key: rule.key, label: rule.label, round: (last?.round || 0) + 1, subjectType: rule.subject, subjectId: subject?.id || null, subjectTitle: subject?.title || null,
      note: body.note || null, approverIds: JSON.stringify(approverIds), everyone: rule.everyone, requestedById: user.id,
    } });
    if (subject && (rule.subject === "script" || rule.subject === "scene")) await onScriptReview({ scriptId: subject.id, status: "review", userId: user.id });
    await logActivity({ userId: user.id, projectId, type: "project_review_requested", entityType: "project_review", entityId: review.id, title: "Review requested", message: `${rule.label}: ${found.project.name}`,
      metadata: { projectReviewId: review.id, userIds: approverIds.filter((approver) => approver !== user.id), notificationSignal: "review", notificationCategory: "approvals", notificationTool: "project", requiresAction: true, notificationGroupKey: `project-review:${review.id}`, source: { kind: "project_review", id: review.id, projectId, label: `${rule.label} · ${found.project.name}` } } });
    return setupView(request, projectId);
  });

  async function reviewFor(request: FastifyRequest, reply: FastifyReply, reviewId: string) {
    const review = await prisma.projectReview.findUnique({ where: { id: reviewId } });
    if (!review) { reply.code(404).send({ ok: false, code: "PROJECT_REVIEW_NOT_FOUND", error: "Review not found." }); return null; }
    const found = await projectFor(request, reply, review.projectId, "view");
    return found ? { review, ...found } : null;
  }
  const isScript = (review: any) => Boolean(review.subjectId) && ["script", "scene"].includes(review.subjectType);
  const settleNotifications = (reviewId: string, data: Record<string, unknown> = { requiresAction: false, acknowledgedAt: new Date() }) =>
    prisma.notificationInboxItem.updateMany({ where: { groupKey: `project-review:${reviewId}`, requiresAction: true }, data }).catch(() => undefined);

  app.post("/api/project-reviews/:reviewId/decision", async (request, reply) => {
    const { reviewId } = z.object({ reviewId: id }).parse(request.params);
    const found = await reviewFor(request, reply, reviewId); if (!found) return;
    const user = await getCurrentUser(request);
    const body = z.object({ decision: z.enum(["approved", "changes"]), note: z.string().trim().max(2000).nullable().optional() }).strict().parse(request.body);
    const { review, project } = found, approvers = parseIds(review.approverIds);
    if (!approvers.includes(user.id) && !(await canProject(request, project, "manage"))) return reply.code(403).send({ ok: false, code: "PROJECT_REVIEW_FORBIDDEN", error: "This review is waiting on someone else." });
    const status = await prisma.$transaction(async (tx: any) => {
      // Two people answering at once take turns.
      await tx.$queryRaw`SELECT "id" FROM "ProjectReview" WHERE "id" = ${review.id} FOR UPDATE`;
      if ((await tx.projectReview.findUnique({ where: { id: review.id }, select: { status: true } }))?.status !== "waiting") return null;
      await tx.projectReviewDecision.upsert({ where: { reviewId_userId: { reviewId: review.id, userId: user.id } }, create: { reviewId: review.id, userId: user.id, decision: body.decision, note: body.note || null }, update: { decision: body.decision, note: body.note || null, createdAt: new Date() } });
      const decisions = await tx.projectReviewDecision.findMany({ where: { reviewId: review.id } });
      const approved = new Set(decisions.filter((entry: any) => entry.decision === "approved").map((entry: any) => entry.userId));
      // A manager who isn't one of the approvers answers for all of them.
      const next = body.decision === "changes" ? "changes" : review.everyone && approvers.includes(user.id) && !approvers.every((approver) => approved.has(approver)) ? "waiting" : "approved";
      if (next !== "waiting") await tx.projectReview.update({ where: { id: review.id }, data: { status: next, decidedAt: new Date() } });
      return next;
    });
    if (!status) return reply.code(409).send({ ok: false, code: "PROJECT_REVIEW_ANSWERED", error: "Someone already answered this review." });
    if (status !== "waiting") {
      if (isScript(review)) await onScriptReview({ scriptId: review.subjectId, status: status === "approved" ? "locked" : "draft", userId: user.id });
      await settleNotifications(review.id);
      const asked = String(review.requestedById || "");
      await logActivity({ userId: user.id, projectId: project.id, type: status === "approved" ? "project_review_approved" : "project_review_changes", entityType: "project_review", entityId: review.id, title: status === "approved" ? "Review approved" : "Changes requested", message: body.note || `${review.label}: ${project.name}`,
        metadata: { projectReviewId: review.id, userIds: asked && asked !== user.id ? [asked] : [], ...(asked && asked !== user.id ? {} : { notifyInbox: false }), notificationSignal: "approval", notificationCategory: "approvals", notificationTool: "project", requiresAction: false, notificationGroupKey: `project-review:${review.id}:answer`, source: { kind: "project_review", id: review.id, projectId: project.id, label: `${review.label} · ${project.name}` } } });
    } else await prisma.notificationInboxItem.updateMany({ where: { groupKey: `project-review:${review.id}`, userId: user.id, requiresAction: true }, data: { requiresAction: false, acknowledgedAt: new Date() } });
    return setupView(request, project.id);
  });

  app.delete("/api/project-reviews/:reviewId", async (request, reply) => {
    const { reviewId } = z.object({ reviewId: id }).parse(request.params);
    const found = await reviewFor(request, reply, reviewId); if (!found) return;
    const user = await getCurrentUser(request);
    if (found.review.requestedById !== user.id && !(await canProject(request, found.project, "manage"))) return reply.code(403).send({ ok: false, code: "PROJECT_REVIEW_FORBIDDEN", error: "Only whoever asked can take it back." });
    const cancelled = await prisma.projectReview.updateMany({ where: { id: reviewId, status: "waiting" }, data: { status: "cancelled", decidedAt: new Date() } });
    if (cancelled.count) {
      if (isScript(found.review)) await onScriptReview({ scriptId: found.review.subjectId, status: "draft", userId: user.id });
      await settleNotifications(reviewId);
    }
    return setupView(request, found.project.id);
  });

  // ----- Everything the Projects page shows -----
  app.get("/api/projects/board", async (request, reply) => {
    const user = await getCurrentUser(request);
    const rows = await prisma.project.findMany({
      orderBy: { updatedAt: "desc" }, take: 1000,
      select: { id: true, name: true, externalName: true, source: true, description: true, projectType: true, productionProfile: true, channelId: true, episode: true, aboutProjectId: true, setup: true, stepsDone: true, iconId: true, color: true, status: true, archived: true, startDate: true, targetDate: true, updatedAt: true, revision: true, coverItemId: true,
        series: { select: { id: true, name: true } }, department: { select: { id: true, name: true } }, channelPlan: { select: { plannedAt: true } }, boards: { where: { archived: false }, orderBy: { createdAt: "asc" }, take: 1, select: { id: true } }, ...MEMBERS },
    });
    const projects = await visibleProjects(request, rows), ids = projects.map((project: any) => project.id), open = projects.filter((project: any) => !project.archived && !["completed", "cancelled"].includes(project.status)).map((project: any) => project.id);
    const presets = (await readSettings()).projectTypePresets, now = new Date();
    const [reviews, videos, pictures, milestones, late, cuts, scripts] = await Promise.all([
      latestReviews(prisma, open),
      prisma.youTubeVideo.findMany({ where: { projectId: { in: ids } }, orderBy: { publishedAt: "desc" }, select: { projectId: true, thumbnailUrl: true, privacyStatus: true, publishedAt: true } }),
      ids.length ? prisma.$queryRaw`SELECT DISTINCT ON ("projectId") "projectId", "id" FROM "LibraryItem" WHERE "projectId" = ANY(${ids}::text[]) AND "type" = 'file' AND "mimeType" LIKE 'image/%' AND "deletedAt" IS NULL AND "status" NOT IN ('archived', 'trashed') ORDER BY "projectId", "createdAt" DESC` : [],
      prisma.projectControlRecord.findMany({ where: { projectId: { in: open }, kind: "milestone", archived: false, completedAt: null, dueDate: { not: null } }, orderBy: { dueDate: "asc" }, select: { projectId: true, title: true, dueDate: true } }),
      prisma.card.findMany({ where: { archived: false, assigneeId: user?.id, dueDate: { lt: now }, list: { isDone: false, archived: false, board: { archived: false, projectId: { in: open } } } }, select: { list: { select: { board: { select: { projectId: true } } } } } }),
      prisma.reviewAsset.findMany({ where: { projectId: { in: open } }, orderBy: { createdAt: "desc" }, distinct: ["projectId"], select: { projectId: true, id: true } }),
      prisma.projectScript.findMany({ where: { projectId: { in: open }, note: { deletedAt: null } }, orderBy: { updatedAt: "desc" }, distinct: ["projectId"], select: { projectId: true, id: true, kind: true } }),
    ]);
    const first = (list: any[]) => { const map = new Map<string, any>(); for (const row of list) if (!map.has(row.projectId)) map.set(row.projectId, row); return map; };
    const video = first(videos), picture = first(pictures), milestone = first(milestones), cut = first(cuts), script = first(scripts);
    const types = new Map<string, ProjectShape["type"]>();
    reply.header("Cache-Control", "no-store");
    return {
      ok: true,
      projects: projects.map((project: any) => {
        const shape = projectShape(project, presets), progress = stepProgress(shape, parseDone(project.stepsDone)), upload = video.get(project.id);
        types.set(shape.type.id, shape.type);
        const live = upload?.privacyStatus === "public" && upload.publishedAt && new Date(upload.publishedAt) <= now;
        const dates = [
          project.channelPlan?.plannedAt && !live ? { label: "Goes out", at: project.channelPlan.plannedAt } : null,
          milestone.has(project.id) ? { label: milestone.get(project.id).title, at: milestone.get(project.id).dueDate } : null,
          project.targetDate ? { label: "Due", at: project.targetDate } : null,
        ].filter((entry): entry is { label: string; at: Date } => Boolean(entry)).sort((a, b) => a.at.getTime() - b.at.getTime());
        const waiting = shape.reviews.map((rule) => reviews.get(project.id)?.get(rule.key)).filter((row) => row?.status === "waiting" && parseIds(row.approverIds).includes(user?.id) && !row.decisions.some((entry: any) => entry.userId === user?.id)).map((row) => row.label);
        const overdue = late.filter((card: any) => card.list.board.projectId === project.id).length;
        return {
          id: project.id, name: project.name, description: project.description, typeId: shape.type.id, typeLabel: shape.type.label, category: shape.type.category, iconId: project.iconId || shape.type.iconId || null, color: project.color,
          status: project.status, archived: project.archived, startDate: project.startDate, targetDate: project.targetDate, updatedAt: project.updatedAt, revision: project.revision,
          series: project.series, episode: project.episode, channelId: project.channelId, aboutProjectId: project.aboutProjectId, department: project.department, crewIds: project.memberships.map((member: any) => member.userId), leadId: project.memberships.find((member: any) => member.isLead)?.userId || null,
          coverItemId: project.coverItemId || (upload?.thumbnailUrl ? null : picture.get(project.id)?.id || null), coverUrl: project.coverItemId ? null : upload?.thumbnailUrl || null,
          steps: live ? progress.steps.map((step) => ({ ...step, doneAt: step.doneAt || upload.publishedAt })) : progress.steps, current: live ? null : progress.current,
          next: dates[0] || null, waiting, overdue,
          open: { boardId: project.boards[0]?.id || null, cutId: shape.modules.includes("viewer") ? cut.get(project.id)?.id || null : null, script: script.has(project.id) ? { id: script.get(project.id).id, kind: script.get(project.id).kind } : null },
        };
      }),
      types: [...types.values()].map((type) => ({ id: type.id, label: type.label, category: type.category, iconId: type.iconId || null, steps: type.steps })),
      series: (await prisma.projectSeries.findMany({ where: projects.length ? {} : { id: "" }, select: { id: true, name: true, channelId: true, _count: { select: { projects: true } }, projects: { where: { id: { in: ids } }, take: 1, select: { id: true } } }, orderBy: { name: "asc" } }))
        .filter((series: any) => series.projects.length || !series._count.projects).map(({ id, name, channelId }: any) => ({ id, name, channelId })),
      // Names and pictures to sort projects by; the channels themselves need access to Channels.
      channels: (await prisma.youTubeChannel.findMany({ orderBy: [{ isMain: "desc" }, { createdAt: "asc" }], select: { id: true, title: true, internalName: true, isMain: true, thumbnailUrl: true } }))
        .filter((channel: any) => seesChannels(user) || projects.some((project: any) => project.channelId === channel.id)).map((channel: any) => ({ id: channel.id, name: channel.internalName || channel.title, title: channel.title, isMain: channel.isMain, thumbnailUrl: channel.thumbnailUrl })),
    };
  });

  // ----- Series -----
  const seriesName = z.object({ name: z.string().trim().min(1).max(80) }).strict();
  app.get("/api/project-series", async (request, reply) => {
    if (!(await getCurrentUser(request))) return reply.code(401).send({ ok: false, code: "AUTH_REQUIRED" });
    const [series, channels] = await Promise.all([prisma.projectSeries.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, channelId: true } }), prisma.youTubeChannel.findMany({ orderBy: [{ isMain: "desc" }, { createdAt: "asc" }], select: { id: true, title: true, internalName: true, isMain: true } })]);
    return { ok: true, series, channels: channels.map((channel: any) => ({ id: channel.id, name: channel.internalName || channel.title, isMain: channel.isMain })) };
  });
  /** A project's lead can put it in a series, so they can name a new one too. */
  app.post("/api/project-series", async (request, reply) => {
    const body = seriesName.extend({ projectId: id }).parse(request.body);
    const found = await projectFor(request, reply, body.projectId, "manage"); if (!found) return;
    const series = await prisma.projectSeries.upsert({ where: { workspaceId_name: { workspaceId: found.project.workspaceId, name: body.name } }, create: { workspaceId: found.project.workspaceId, name: body.name }, update: {} });
    if (!series.channelId && found.project.channelId) await prisma.projectSeries.update({ where: { id: series.id }, data: { channelId: found.project.channelId } });
    await prisma.project.update({ where: { id: body.projectId }, data: { seriesId: series.id, ...(found.project.seriesId === series.id ? {} : { episode: await nextEpisode(prisma, series.id) }), ...(series.channelId && !found.project.channelId ? { channelId: series.channelId } : {}), revision: { increment: 1 } } });
    return setupView(request, body.projectId);
  });
  app.patch("/api/project-series/:seriesId", async (request, reply) => {
    if (!(await deps.requireAdminUserForRequest(request, reply))) return;
    const { seriesId } = z.object({ seriesId: id }).parse(request.params), body = seriesName.parse(request.body);
    const taken = await prisma.projectSeries.findFirst({ where: { name: body.name, id: { not: seriesId } }, select: { id: true } });
    if (taken) throw createHttpError("PROJECT_SERIES_EXISTS", "There's already a series with that name.", 409);
    return { ok: true, series: await prisma.projectSeries.update({ where: { id: seriesId }, data: { name: body.name }, select: { id: true, name: true } }) };
  });
  app.delete("/api/project-series/:seriesId", async (request, reply) => {
    if (!(await deps.requireAdminUserForRequest(request, reply))) return;
    const { seriesId } = z.object({ seriesId: id }).parse(request.params);
    await prisma.projectSeries.deleteMany({ where: { id: seriesId } });
    return { ok: true };
  });

  // ----- The studio's types -----
  const typesView = async () => {
    const settings = await readSettings(), types = resolveClusterProjectTypes(settings.projectTypePresets);
    const counts = await prisma.project.groupBy({ by: ["projectType"], where: { archived: false }, _count: true });
    return { ok: true, types, defaultTypeId: types.some((type) => type.id === settings.defaultProjectTypeId) ? settings.defaultProjectTypeId : types[0].id, inUse: Object.fromEntries(counts.map((row: any) => [row.projectType, row._count])), templates: CLUSTER_PROJECT_TYPE_TEMPLATES };
  };
  /** Changes the list as it is right now, so two people editing types never undo each other. */
  async function changeTypes(change: (types: any[]) => { types: any[]; defaultTypeId?: string }) {
    const expected = await readSettingPreconditions(["projectTypePresets", "defaultProjectTypeId"]), next = change((await typesView()).types);
    try {
      await patchSettings({ projectTypePresets: next.types.map((type) => ({ ...type, source: "studio" })), ...(next.defaultTypeId ? { defaultProjectTypeId: next.defaultTypeId } : {}) }, { projectTypePresets: expected.projectTypePresets, ...(next.defaultTypeId ? { defaultProjectTypeId: expected.defaultProjectTypeId } : {}) });
    } catch (error) {
      if ((error as any)?.code === "STUDIO_SETTINGS_CONFLICT") throw createHttpError("PROJECT_TYPES_CHANGED", "Someone else just changed the types. Try again.", 409);
      throw error;
    }
  }
  app.get("/api/admin/project-types", async (request, reply) => (await deps.requireAdminUserForRequest(request, reply)) ? typesView() : undefined);
  app.put("/api/admin/project-types/:typeId", async (request, reply) => {
    const user = await deps.requireAdminUserForRequest(request, reply); if (!user) return;
    const { typeId } = z.object({ typeId: id }).parse(request.params);
    const body = clusterProjectTypeDefinitionSchema.parse({ ...(request.body as object), id: typeId });
    let added = false;
    await changeTypes((types) => { added = !types.some((type) => type.id === typeId); return { types: added ? [...types, body] : types.map((type) => type.id === typeId ? body : type) }; });
    await logActivity({ userId: user.id, type: "updated", entityType: "project_type", entityId: typeId, title: added ? "Project type added" : "Project type changed", message: body.label, metadata: { notifyInbox: false } });
    return typesView();
  });
  app.delete("/api/admin/project-types/:typeId", async (request, reply) => {
    if (!(await deps.requireAdminUserForRequest(request, reply))) return;
    const { typeId } = z.object({ typeId: id }).parse(request.params);
    await changeTypes((types) => { if (types.length < 2) throw createHttpError("PROJECT_TYPE_LAST", "Keep at least one type.", 409); return { types: types.filter((type) => type.id !== typeId) }; });
    return typesView();
  });
  app.post("/api/admin/project-types/default", async (request, reply) => {
    if (!(await deps.requireAdminUserForRequest(request, reply))) return;
    const { typeId } = z.object({ typeId: id }).strict().parse(request.body);
    await changeTypes((types) => { if (!types.some((type) => type.id === typeId)) throw createHttpError("PROJECT_TYPE_NOT_FOUND", "That type isn't in the list.", 404); return { types, defaultTypeId: typeId }; });
    return typesView();
  });

  /** A new type from how this project is set up: its modules, steps, reviews, first board and folders. */
  app.post("/api/projects/:projectId/save-as-type", async (request, reply) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    if (!(await deps.requireAdminUserForRequest(request, reply))) return;
    const found = await projectFor(request, reply, projectId, "manage"); if (!found) return;
    const { label } = z.object({ label: z.string().trim().min(1).max(80) }).strict().parse(request.body);
    const { types } = await typesView(), typeId = normalizeClusterProjectTypeId(label);
    if (types.some((type) => type.id === typeId)) throw createHttpError("PROJECT_TYPE_EXISTS", "There's already a type with that name.", 409);
    const [board, folders, whiteboards] = await Promise.all([
      prisma.board.findFirst({ where: { projectId, archived: false }, orderBy: { createdAt: "asc" }, select: { name: true, lists: { where: { archived: false }, orderBy: { position: "asc" }, select: { title: true } } } }),
      found.project.libraryFolderId ? prisma.libraryItem.findMany({ where: { parentId: found.project.libraryFolderId, type: "folder", deletedAt: null, status: { notIn: ["archived", "trashed"] } }, orderBy: [{ manualOrder: "asc" }, { title: "asc" }], take: 24, select: { title: true } }) : [],
      prisma.whiteboard.count({ where: { projectId } }),
    ]);
    const { type, modules, steps, reviews } = found.shape;
    const columns = [...new Set<string>((board?.lists || []).map((list: any) => String(list.title).trim().slice(0, 80)).filter(Boolean))].slice(0, 12);
    // Folders the modules make themselves come with the modules.
    const made = new Set(["media", "story", "scripts"]);
    const fresh = { ...type, id: typeId, label, modules, steps, reviews, starterBoardName: board?.name || type.starterBoardName, boardColumns: columns.length ? columns : type.boardColumns, starterFolders: folders.map((folder: any) => String(folder.title)).filter((title: string) => !made.has(title.toLowerCase())), starterWhiteboard: whiteboards > 0 };
    await changeTypes((current) => { if (current.some((entry) => entry.id === typeId)) throw createHttpError("PROJECT_TYPE_EXISTS", "There's already a type with that name.", 409); return { types: [...current, fresh] }; });
    return { ...(await typesView()), typeId };
  });
}
