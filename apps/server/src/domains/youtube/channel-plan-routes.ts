import { z } from "zod";
import { YouTubeApiError, YouTubeReauthError, type Fetcher } from "./youtube-api.js";
import { parseDone, projectShape, tickSteps } from "../projects/project-shape.js";
import { variantPeriods } from "./youtube-variants.js";

type Deps = { app: any; prisma: any; authorization: any; readSettings: () => Promise<Record<string, any>>; logActivity: (input: any) => Promise<unknown>; fetcher?: Fetcher };

/** What has to be done before a video goes up. Ticked on the project, shown on the channel's Planner. */
export const UPLOAD_CHECKLIST = [
  { key: "title", label: "Title" },
  { key: "thumbnail", label: "Thumbnail" },
  { key: "description", label: "Description and links" },
  { key: "tags", label: "Tags" },
  { key: "chapters", label: "Chapters" },
  { key: "captions", label: "Captions" },
  { key: "endscreen", label: "End screen" },
  { key: "cards", label: "Cards" },
  { key: "disclosure", label: "Paid promotion disclosed", sponsored: true },
  { key: "pinned", label: "Pinned comment" },
  { key: "schedule", label: "Scheduled or published" },
] as const;
const CHECK_KEYS = UPLOAD_CHECKLIST.map((item) => item.key) as [string, ...string[]];

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ytId = z.string().regex(/^[A-Za-z0-9_-]{6,20}$/);
const parseChecklist = (value: unknown): Record<string, boolean> => {
  try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" ? Object.fromEntries(Object.entries(parsed).filter(([key, done]) => CHECK_KEYS.includes(key) && done === true)) as Record<string, boolean> : {}; }
  catch { return {}; }
};

/** A video's timeline: the project's steps ticked by hand, then uploaded and live, which the linked upload answers. */
export function videoTimeline(steps: Array<{ key: string; label: string }>, done: Record<string, string>, plannedAt: Date | null, videos: Array<{ publishedAt: Date | null; publishAt?: Date | null; privacyStatus: string | null }>, now = Date.now()) {
  const live = videos.filter((video) => video.privacyStatus === "public" && video.publishedAt && new Date(video.publishedAt).getTime() <= now).map((video) => new Date(video.publishedAt!)).sort((a, b) => a.getTime() - b.getTime())[0];
  const scheduled = videos.map((video) => video.publishAt).filter((at): at is Date => Boolean(at)).map((at) => new Date(at)).sort((a, b) => a.getTime() - b.getTime())[0];
  const list = [
    ...steps.map((step) => ({ ...step, done: Boolean(done[step.key]) || Boolean(live), at: done[step.key] || null, auto: false })),
    { key: "uploaded", label: scheduled && !live ? "Scheduled" : "Uploaded", done: videos.length > 0, at: null as string | null, auto: true },
    { key: "live", label: "Live", done: Boolean(live), at: (live || scheduled || plannedAt)?.toISOString() || null, auto: true },
  ];
  return { steps: list, current: list.find((step) => !step.done)?.key || null };
}

/** The checklist items that apply: the disclosure only matters when a sponsor is in the video. */
function checklistFor(ticks: Record<string, boolean>, sponsored: boolean) {
  const items = UPLOAD_CHECKLIST.filter((item) => !("sponsored" in item) || sponsored);
  return { items: items.map((item) => ({ key: item.key, label: item.label, done: Boolean(ticks[item.key]) })), done: items.filter((item) => ticks[item.key]).length, total: items.length };
}

function serializeClip(clip: any) {
  return { id: clip.id, title: clip.title, startSeconds: clip.startSeconds, endSeconds: clip.endSeconds, status: clip.status, videoId: clip.videoId, position: clip.position };
}

function videoSummary(video: any) {
  return { videoId: video.videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, publishedAt: video.publishedAt, privacyStatus: video.privacyStatus, durationSeconds: video.durationSeconds,
    views: Number(video.views), likes: video.likes, comments: video.comments, views28d: video.views28d, views7d: video.views7d, ctr28d: video.ctr28d, avgViewPercent28d: video.avgViewPercent28d };
}

export function registerChannelPlanRoutes(deps: Deps) {
  const { app, prisma, authorization, readSettings, logActivity } = deps;
  const presets = async () => (await readSettings()).projectTypePresets;
  const tool = (request: any, reply: any, level: "view" | "edit" | "manage") => authorization.requireTool(request, reply, "youtube", level);

  async function projectFor(request: any, reply: any, projectId: string, level: "view" | "edit") {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) { reply.code(404).send({ ok: false, code: "PROJECT_NOT_FOUND" }); return null; }
    if (!(await authorization.requireTarget(request, reply, "project", project.id, project, level))) return null;
    return project;
  }

  async function planView(projectId: string) {
    const project = await prisma.project.findUnique({ where: { id: projectId }, select: { projectType: true, setup: true, stepsDone: true, channelId: true } }), shape = projectShape(project, await presets());
    const [plan, videos, deliverables, channels] = await Promise.all([
      !project.channelId ? null : shape.modules.includes("channel") ? prisma.channelVideoPlan.upsert({ where: { projectId }, create: { projectId }, update: {}, include: { clips: { orderBy: { position: "asc" } } } }) : prisma.channelVideoPlan.findUnique({ where: { projectId }, include: { clips: { orderBy: { position: "asc" } } } }),
      prisma.youTubeVideo.findMany({ where: { projectId }, orderBy: { publishedAt: "desc" }, take: 20 }),
      prisma.sponsorDeliverable.findMany({ where: { projectId }, include: { deal: { select: { id: true, title: true, sponsor: { select: { id: true, name: true } } } } }, orderBy: { dueAt: "asc" } }),
      prisma.youTubeChannel.findMany({ select: { id: true, title: true, internalName: true, isMain: true, thumbnailUrl: true }, orderBy: [{ isMain: "desc" }, { createdAt: "asc" }] }),
    ]);
    // Videos on the plan's channel that no project claims yet, newest first, to link the upload.
    const unlinked = plan ? await prisma.youTubeVideo.findMany({ where: { channelId: project.channelId, projectId: null }, orderBy: [{ publishedAt: "desc" }], take: 60, select: { videoId: true, title: true, publishedAt: true, privacyStatus: true, durationSeconds: true } }) : [];
    const about = await prisma.youTubeVideo.findMany({ where: { privacyStatus: "public", projectId: { in: (await prisma.project.findMany({ where: { aboutProjectId: projectId }, select: { id: true } })).map((row: any) => row.id) } }, orderBy: { publishedAt: "desc" }, take: 8 });
    return {
      about: about.map(videoSummary),
      channels: channels.map(({ internalName, ...channel }: any) => ({ ...channel, title: internalName || channel.title })),
      channelId: project.channelId,
      plan: plan ? { channelId: project.channelId, plannedAt: plan.plannedAt, timeline: videoTimeline(shape.steps, parseDone(project.stepsDone), plan.plannedAt, videos), checklist: checklistFor(parseChecklist(plan.checklist), deliverables.length > 0), clips: plan.clips.map(serializeClip) } : null,
      videos: videos.map(videoSummary),
      unlinked: unlinked.map((video: any) => ({ videoId: video.videoId, title: video.title, publishedAt: video.publishedAt, privacyStatus: video.privacyStatus, short: Boolean(video.durationSeconds && video.durationSeconds <= 180) })),
      sponsors: deliverables.map((row: any) => ({ id: row.id, title: row.title, kind: row.kind, status: row.status, dueAt: row.dueAt, sponsor: row.deal.sponsor.name, deal: row.deal.title })),
    };
  }

  // A project's place on a channel: planned date, upload checklist, the upload, its Shorts and sponsor reads.
  app.get("/api/projects/:projectId/channel", async (request: any, reply: any) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "view"); if (!project) return;
    const user = await tool(request, reply, "view"); if (!user) return;
    const may = (level: string) => Boolean(user.isAdmin || authorization.hasToolPermission(user, user.workspaceRole, "youtube", level)), canEdit = may("edit");
    reply.header("Cache-Control", "no-store");
    return { ok: true, canEdit, canPublish: may("manage"), ...(await planView(projectId)) };
  });

  app.put("/api/projects/:projectId/channel", async (request: any, reply: any) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    const project = await projectFor(request, reply, projectId, "edit"); if (!project) return;
    const user = await tool(request, reply, "edit"); if (!user) return;
    const body = z.object({
      channelId: id.nullable(),
      plannedAt: z.string().datetime({ offset: true }).nullable().optional(),
      checklist: z.partialRecord(z.enum(CHECK_KEYS), z.boolean()).optional(),
      steps: z.record(z.string().regex(/^[a-z0-9_-]{1,64}$/), z.boolean()).optional(),
    }).strict().parse(request.body || {});
    if (body.channelId === null) {
      await prisma.$transaction([prisma.channelVideoPlan.deleteMany({ where: { projectId } }), prisma.project.update({ where: { id: projectId }, data: { channelId: null, revision: { increment: 1 } } })]);
      return { ok: true, ...(await planView(projectId)) };
    }
    if (!(await prisma.youTubeChannel.findUnique({ where: { id: body.channelId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "YOUTUBE_CHANNEL_NOT_FOUND" });
    const existing = await prisma.channelVideoPlan.findUnique({ where: { projectId } });
    const ticks = { ...parseChecklist(existing?.checklist), ...(body.checklist || {}) };
    if (body.steps) await tickSteps(prisma, project, projectShape(project, await presets()), body.steps);
    const data = { ...(body.plannedAt !== undefined ? { plannedAt: body.plannedAt ? new Date(body.plannedAt) : null } : {}), checklist: JSON.stringify(Object.fromEntries(Object.entries(ticks).filter(([, done]) => done))) };
    await prisma.channelVideoPlan.upsert({ where: { projectId }, create: { projectId, ...data }, update: data });
    if (project.channelId !== body.channelId) await prisma.project.update({ where: { id: projectId }, data: { channelId: body.channelId, revision: { increment: 1 } } });
    if (project.channelId !== body.channelId) await logActivity({ userId: user.id, projectId, type: "updated", entityType: "project", entityId: projectId, title: project.name, message: "Planned for the channel" }).catch(() => undefined);
    return { ok: true, ...(await planView(projectId)) };
  });

  // Shorts cut from the project's video.
  app.post("/api/projects/:projectId/channel/clips", async (request: any, reply: any) => {
    const { projectId } = z.object({ projectId: id }).parse(request.params);
    if (!(await projectFor(request, reply, projectId, "edit"))) return;
    if (!(await tool(request, reply, "edit"))) return;
    const body = z.object({ title: z.string().trim().min(1).max(120), startSeconds: z.number().int().min(0).max(86_400), endSeconds: z.number().int().min(0).max(86_400) }).strict()
      .refine((value) => value.endSeconds > value.startSeconds, "The end has to come after the start.").parse(request.body || {});
    const plan = await prisma.channelVideoPlan.findUnique({ where: { projectId }, select: { id: true } });
    if (!plan) return reply.code(409).send({ ok: false, code: "CHANNEL_PLAN_REQUIRED", error: "Put the project on a channel first." });
    const last = await prisma.channelClip.findFirst({ where: { planId: plan.id }, orderBy: { position: "desc" }, select: { position: true } });
    await prisma.channelClip.create({ data: { planId: plan.id, ...body, position: (last?.position ?? -1) + 1 } });
    return { ok: true, ...(await planView(projectId)) };
  });

  async function clipFor(request: any, reply: any, clipId: string) {
    const clip = await prisma.channelClip.findUnique({ where: { id: clipId }, include: { plan: { select: { projectId: true } } } });
    if (!clip) { reply.code(404).send({ ok: false, code: "CHANNEL_CLIP_NOT_FOUND" }); return null; }
    if (!(await projectFor(request, reply, clip.plan.projectId, "edit"))) return null;
    if (!(await tool(request, reply, "edit"))) return null;
    return clip;
  }

  app.patch("/api/channel-clips/:clipId", async (request: any, reply: any) => {
    const { clipId } = z.object({ clipId: id }).parse(request.params);
    const clip = await clipFor(request, reply, clipId); if (!clip) return;
    const body = z.object({
      title: z.string().trim().min(1).max(120).optional(),
      startSeconds: z.number().int().min(0).max(86_400).optional(),
      endSeconds: z.number().int().min(0).max(86_400).optional(),
      status: z.enum(["planned", "cut", "published"]).optional(),
      videoId: ytId.nullable().optional(),
    }).strict().parse(request.body || {});
    const start = body.startSeconds ?? clip.startSeconds, end = body.endSeconds ?? clip.endSeconds;
    if (end <= start) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "The end has to come after the start." });
    // Linking the Short's upload means it's out.
    await prisma.channelClip.update({ where: { id: clipId }, data: { ...body, ...(body.videoId ? { status: "published" } : {}) } });
    return { ok: true, ...(await planView(clip.plan.projectId)) };
  });

  app.delete("/api/channel-clips/:clipId", async (request: any, reply: any) => {
    const { clipId } = z.object({ clipId: id }).parse(request.params);
    const clip = await clipFor(request, reply, clipId); if (!clip) return;
    await prisma.channelClip.delete({ where: { id: clipId } });
    return { ok: true, ...(await planView(clip.plan.projectId)) };
  });

  // The channel's Planner: every video project on it, soonest first, with how ready each one is.
  app.get("/api/youtube/channels/:channelId/plans", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const plans = await prisma.channelVideoPlan.findMany({ where: { project: { archived: false, channelId } }, include: { project: { select: { id: true, name: true, status: true, episode: true, series: { select: { id: true, name: true } }, color: true, projectType: true, setup: true, stepsDone: true } }, clips: { select: { status: true } } }, orderBy: [{ plannedAt: "asc" }, { createdAt: "asc" }], take: 200 });
    const projectIds = plans.map((plan: any) => plan.projectId);
    const [videos, deliverables] = await Promise.all([
      projectIds.length ? prisma.youTubeVideo.findMany({ where: { projectId: { in: projectIds } }, select: { projectId: true, videoId: true, title: true, publishedAt: true, publishAt: true, privacyStatus: true, thumbnailUrl: true, views: true } }) : [],
      projectIds.length ? prisma.sponsorDeliverable.findMany({ where: { projectId: { in: projectIds } }, select: { projectId: true, deal: { select: { sponsor: { select: { name: true } } } } } }) : [],
    ]);
    const now = Date.now();
    const types = await presets();
    reply.header("Cache-Control", "no-store");
    return { ok: true, plans: plans.map((plan: any) => {
      const own = videos.filter((video: any) => video.projectId === plan.projectId);
      const sponsors = [...new Set<string>(deliverables.filter((row: any) => row.projectId === plan.projectId).map((row: any) => row.deal.sponsor.name))];
      const published = own.some((video: any) => video.publishedAt && video.privacyStatus === "public" && new Date(video.publishedAt).getTime() <= now);
      return {
        projectId: plan.projectId, name: plan.project.name, series: plan.project.series, episode: plan.project.episode, color: plan.project.color, status: plan.project.status, plannedAt: plan.plannedAt, published,
        timeline: videoTimeline(projectShape(plan.project, types).steps, parseDone(plan.project.stepsDone), plan.plannedAt, own, now),
        checklist: checklistFor(parseChecklist(plan.checklist), sponsors.length > 0),
        clips: { total: plan.clips.length, published: plan.clips.filter((clip: any) => clip.status === "published").length },
        videos: own.map((video: any) => ({ videoId: video.videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, views: Number(video.views) })), sponsors,
      };
    }) };
  });

  // Title and thumbnail tests: what was live when, and how each stretch did.
  app.get("/api/youtube/videos/:videoId/variants", async (request: any, reply: any) => {
    const user = await tool(request, reply, "view"); if (!user) return;
    const { videoId } = z.object({ videoId: ytId }).parse(request.params);
    try {
      const periods = await variantPeriods(prisma, videoId, { fetcher: deps.fetcher });
      if (!periods) return reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
      reply.header("Cache-Control", "no-store");
      return { ok: true, periods, canEdit: Boolean(user.isAdmin || authorization.hasToolPermission(user, user.workspaceRole, "youtube", "edit")) };
    } catch (error) {
      if (error instanceof YouTubeReauthError) return reply.code(409).send({ ok: false, code: "YOUTUBE_REAUTH_REQUIRED", error: error.message });
      if (error instanceof YouTubeApiError) return reply.code(502).send({ ok: false, code: "YOUTUBE_API_ERROR", error: error.message });
      throw error;
    }
  });

  app.post("/api/youtube/videos/:videoId/variants", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const { videoId } = z.object({ videoId: ytId }).parse(request.params);
    const body = z.object({
      kind: z.enum(["title", "thumbnail"]), value: z.string().trim().min(1).max(200),
      imageUrl: z.string().trim().url().max(1000).refine((value) => value.startsWith("https://"), "Use an https link.").nullable().optional(),
      startedAt: z.string().datetime({ offset: true }).optional(),
    }).strict().parse(request.body || {});
    const video = await prisma.youTubeVideo.findUnique({ where: { videoId }, select: { publishedAt: true } });
    if (!video) return reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
    const startedAt = body.startedAt ? new Date(body.startedAt) : new Date();
    if (startedAt.getTime() > Date.now() + 60_000) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "That date hasn't happened yet." });
    if (video.publishedAt && startedAt < new Date(video.publishedAt)) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "That's before the video went up." });
    await prisma.youTubeVariant.create({ data: { videoId, kind: body.kind, value: body.value, imageUrl: body.imageUrl || null, startedAt, createdById: user.id } });
    // The stretch before this one ends here, so its cached numbers are stale.
    await prisma.youTubeVariant.updateMany({ where: { videoId, kind: body.kind, startedAt: { lt: startedAt } }, data: { statsJson: null } });
    return { ok: true };
  });

  app.delete("/api/youtube/variants/:variantId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { variantId } = z.object({ variantId: id }).parse(request.params);
    const variant = await prisma.youTubeVariant.findUnique({ where: { id: variantId } });
    if (!variant) return reply.code(404).send({ ok: false, code: "YOUTUBE_VARIANT_NOT_FOUND" });
    await prisma.youTubeVariant.delete({ where: { id: variantId } });
    await prisma.youTubeVariant.updateMany({ where: { videoId: variant.videoId, kind: variant.kind }, data: { statsJson: null } });
    return { ok: true };
  });

  // A comment worth acting on becomes a card on a project's board, linked both ways.
  app.post("/api/youtube/comments/:commentId/card", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const { commentId } = z.object({ commentId: z.string().regex(/^[A-Za-z0-9_.-]{6,128}$/) }).parse(request.params);
    const { projectId } = z.object({ projectId: id }).strict().parse(request.body || {});
    if (!(await projectFor(request, reply, projectId, "edit"))) return;
    const comment = await prisma.youTubeComment.findUnique({ where: { id: commentId } });
    if (!comment) return reply.code(404).send({ ok: false, code: "YOUTUBE_COMMENT_NOT_FOUND" });
    if (comment.cardId && await prisma.card.findUnique({ where: { id: comment.cardId }, select: { id: true } })) return reply.code(409).send({ ok: false, code: "YOUTUBE_COMMENT_HAS_CARD", error: "This comment already has a card." });
    const board = await prisma.board.findFirst({ where: { projectId, archived: false }, orderBy: { createdAt: "asc" }, include: { lists: { where: { archived: false, isDone: false }, orderBy: { position: "asc" }, take: 1 } } });
    const list = board?.lists?.[0];
    if (!board || !list) return reply.code(409).send({ ok: false, code: "PROJECT_HAS_NO_OPEN_LIST", error: "That project has no board with an open list." });
    const video = await prisma.youTubeVideo.findUnique({ where: { videoId: comment.videoId }, select: { title: true } });
    const firstLine = comment.text.split(/\r?\n/).find((line: string) => line.trim())?.trim() || "YouTube comment";
    const last = await prisma.card.findFirst({ where: { listId: list.id }, orderBy: { position: "desc" }, select: { position: true } });
    const card = await prisma.card.create({ data: {
      listId: list.id, title: firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine, position: (last?.position ?? -1) + 1,
      description: `> ${comment.text.slice(0, 4000).replace(/\n/g, "\n> ")}\n\n— ${comment.authorName} on ${video?.title ? `“${video.title}”` : "YouTube"}\nhttps://www.youtube.com/watch?v=${comment.videoId}&lc=${comment.id}`,
    } });
    await prisma.youTubeComment.update({ where: { id: commentId }, data: { cardId: card.id, status: "done", doneById: user.id, doneAt: new Date() } });
    await logActivity({ userId: user.id, projectId, boardId: board.id, type: "created", entityType: "card", entityId: card.id, title: card.title, message: "Card from a YouTube comment" }).catch(() => undefined);
    return { ok: true, cardId: card.id, boardId: board.id, projectId };
  });
}
