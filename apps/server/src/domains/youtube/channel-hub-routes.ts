import { z } from "zod";
import { fillPublishTemplate, nextPublishSlot, normalizePublishTemplate, normalizeVideoOptions, resolvePublishTemplate } from "@cluster/shared";
import { projectShape } from "../projects/project-shape.js";
import { nextEpisode } from "../projects/project-series.js";
import { channelComments, googleJson, bearer, count, type Fetcher } from "./youtube-api.js";
import { createBulkEdits } from "./youtube-bulk.js";
import { createYouTubeCaller } from "./youtube-caller.js";
import { commentFlags } from "./youtube-rules.js";
import { matchScript, scriptChapters } from "./youtube-script-match.js";
import { videoInsights } from "./youtube-sync.js";
import { captionLines, captionTracks, moderateComment } from "./youtube-write.js";

type Deps = {
  app: any; prisma: any; authorization: any; logActivity: (input: any) => Promise<unknown>; fetcher?: Fetcher;
  enqueueEdit: (editId: string, userId: string) => Promise<unknown>;
  /** Of these projects, the ones this person can open. */
  visibleProjects: (request: any, projects: any[]) => Promise<any[]>;
  readSettings: () => Promise<Record<string, any>>;
};
const id = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/), ytId = z.string().regex(/^[A-Za-z0-9_-]{6,20}$/), remoteId = z.string().regex(/^[A-Za-z0-9_.=-]{2,200}$/), commentId = z.string().regex(/^[A-Za-z0-9_.-]{6,128}$/);
const noAngles = (value: string) => !/[<>]/.test(value);
const message = (code: string, error: string) => ({ ok: false, code, error });

/** A channel's own side in Cluster: its name here, its series, link blocks, ideas and what a new upload starts with. */
export function registerChannelHubRoutes(deps: Deps) {
  const { app, prisma, authorization, logActivity } = deps, { fetcher, tool, onYouTube, channelFor, videoFor } = createYouTubeCaller(deps), edits = createBulkEdits({ prisma, enqueue: deps.enqueueEdit });
  const params = (request: any, key: string) => z.object({ [key]: id }).parse(request.params)[key] as string;

  /* ---- The channel ---- */
  app.patch("/api/youtube/channels/:channelId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const body = z.object({ internalName: z.string().trim().max(60).nullable().optional(), isMain: z.literal(true).optional(), template: z.record(z.string(), z.unknown()).optional() }).strict().parse(request.body || {});
    await prisma.$transaction([
      ...(body.isMain ? [prisma.youTubeChannel.updateMany({ where: { isMain: true }, data: { isMain: false } })] : []),
      prisma.youTubeChannel.update({ where: { id: channel.id }, data: { ...(body.internalName !== undefined ? { internalName: body.internalName || null } : {}), ...(body.isMain ? { isMain: true } : {}), ...(body.template ? { template: JSON.stringify(normalizePublishTemplate(body.template)) } : {}) } }),
    ]);
    return { ok: true };
  });

  const SERIES = { id: true, name: true, channelId: true, playlistId: true, template: true, aboutProject: { select: { id: true, name: true } }, projects: { orderBy: [{ episode: "asc" }, { createdAt: "asc" }], select: { id: true, name: true, episode: true, status: true, archived: true, channelPlan: { select: { plannedAt: true } } } } } as const;
  const serializeSeries = async (request: any, series: any) => {
    const seen = new Set((await deps.visibleProjects(request, await prisma.project.findMany({ where: { id: { in: series.projects.map((project: any) => project.id) } } }))).map((project: any) => project.id));
    return { id: series.id, name: series.name, channelId: series.channelId, playlistId: series.playlistId, template: normalizePublishTemplate(series.template), about: series.aboutProject, total: series.projects.length,
      episodes: series.projects.filter((project: any) => seen.has(project.id)).map((project: any) => ({ id: project.id, name: project.name, episode: project.episode, closed: project.archived || ["completed", "cancelled"].includes(project.status), plannedAt: project.channelPlan?.plannedAt || null })) };
  };

  app.get("/api/youtube/channels/:channelId/hub", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const [series, blocks, videos, ideas] = await Promise.all([
      prisma.projectSeries.findMany({ where: { channelId: channel.id }, orderBy: { name: "asc" }, select: SERIES }), prisma.channelLinkBlock.findMany({ where: { channelId: channel.id }, orderBy: { name: "asc" } }),
      prisma.youTubeVideo.findMany({ where: { channelId: channel.id }, select: { description: true } }), prisma.channelIdea.findMany({ where: { channelId: channel.id, archivedAt: null }, orderBy: { createdAt: "desc" }, take: 300 }),
    ]);
    reply.header("Cache-Control", "no-store");
    return { ok: true, template: normalizePublishTemplate(channel.template), series: await Promise.all(series.map((entry: any) => serializeSeries(request, entry))),
      blocks: blocks.map((block: any) => ({ id: block.id, name: block.name, text: block.text, used: videos.filter((video: any) => video.description?.includes(block.text)).length })), ideas };
  });

  /* ---- Series ---- */
  const seriesBody = z.object({ name: z.string().trim().min(1).max(80).optional(), channelId: id.nullable().optional(), playlistId: remoteId.nullable().optional(), aboutProjectId: id.nullable().optional(), template: z.record(z.string(), z.unknown()).optional() }).strict();
  /** A series' videos go on its channel; a game in the same series stays studio work. */
  async function putVideosOn(seriesId: string, channelId: string) {
    const presets = (await deps.readSettings()).projectTypePresets, rows = await prisma.project.findMany({ where: { seriesId, channelId: null } });
    const ids = rows.filter((project: any) => projectShape(project, presets).modules.includes("channel")).map((project: any) => project.id);
    if (ids.length) await prisma.project.updateMany({ where: { id: { in: ids } }, data: { channelId } });
  }
  app.post("/api/youtube/channels/:channelId/series", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).strict().parse(request.body || {}), workspace = await prisma.workspace.findFirst({ select: { id: true } });
    const existing = await prisma.projectSeries.findUnique({ where: { workspaceId_name: { workspaceId: workspace.id, name } } });
    if (existing?.channelId && existing.channelId !== channel.id) return reply.code(409).send(message("PROJECT_SERIES_EXISTS", "Another channel has a series with that name."));
    const series = await prisma.projectSeries.upsert({ where: { workspaceId_name: { workspaceId: workspace.id, name } }, create: { workspaceId: workspace.id, name, channelId: channel.id }, update: { channelId: channel.id }, select: SERIES });
    await putVideosOn(series.id, channel.id);
    return { ok: true, series: await serializeSeries(request, series) };
  });
  app.patch("/api/youtube/series/:seriesId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const seriesId = params(request, "seriesId"), body = seriesBody.parse(request.body || {}), series = await prisma.projectSeries.findUnique({ where: { id: seriesId } });
    if (!series) return reply.code(404).send(message("PROJECT_SERIES_NOT_FOUND", "That series isn't there any more."));
    if (body.name && await prisma.projectSeries.findFirst({ where: { name: body.name, id: { not: seriesId } }, select: { id: true } })) return reply.code(409).send(message("PROJECT_SERIES_EXISTS", "There's already a series with that name."));
    if (body.channelId && !(await channelFor(reply, body.channelId))) return;
    if (body.playlistId && !(await prisma.youTubePlaylist.findFirst({ where: { id: body.playlistId, channelId: body.channelId || series.channelId || "" }, select: { id: true } }))) return reply.code(404).send(message("YOUTUBE_PLAYLIST_NOT_FOUND", "That playlist isn't on this channel."));
    if (body.aboutProjectId && !(await deps.visibleProjects(request, await prisma.project.findMany({ where: { id: body.aboutProjectId } }))).length) return reply.code(404).send(message("PROJECT_NOT_FOUND", "That project isn't there any more."));
    const { template, ...data } = body;
    const saved = await prisma.projectSeries.update({ where: { id: seriesId }, data: { ...data, ...(body.channelId !== undefined && body.channelId !== series.channelId && body.playlistId === undefined ? { playlistId: null } : {}), ...(template ? { template: JSON.stringify(normalizePublishTemplate(template)) } : {}) }, select: SERIES });
    // Episodes that had nothing set follow the series.
    if (body.aboutProjectId) await prisma.project.updateMany({ where: { seriesId, aboutProjectId: null, id: { not: body.aboutProjectId } }, data: { aboutProjectId: body.aboutProjectId } });
    if (body.channelId) await putVideosOn(seriesId, body.channelId);
    return { ok: true, series: await serializeSeries(request, saved) };
  });
  // Its projects stay; they're just not in a series anymore.
  app.delete("/api/youtube/series/:seriesId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    await prisma.$transaction([prisma.project.updateMany({ where: { seriesId: params(request, "seriesId") }, data: { episode: null } }), prisma.projectSeries.deleteMany({ where: { id: params(request, "seriesId") } })]);
    return { ok: true };
  });

  /** When the next video in line goes out: on an upload day nothing else has. A new one comes after the last planned in its series, and not within days. */
  async function nextDate(channelId: string | null, seriesId: string | null, template: ReturnType<typeof resolvePublishTemplate>, except?: string) {
    if (!channelId || !template.days.length) return null;
    const now = new Date(), [plans, scheduled] = await Promise.all([
      prisma.channelVideoPlan.findMany({ where: { plannedAt: { gt: now }, project: { channelId, archived: false, ...(except ? { id: { not: except } } : {}) } }, select: { plannedAt: true, project: { select: { seriesId: true } } } }),
      prisma.youTubeVideo.findMany({ where: { channelId, publishAt: { gt: now } }, select: { publishAt: true } }),
    ]);
    const own = seriesId ? plans.filter((plan: any) => plan.project.seriesId === seriesId).map((plan: any) => plan.plannedAt as Date).sort((a: Date, b: Date) => b.getTime() - a.getTime())[0] : null;
    return nextPublishSlot(template, except ? now : new Date(Math.max(own?.getTime() || 0, now.getTime() + 5 * 86_400_000)), [...plans.map((plan: any) => plan.plannedAt), ...scheduled.map((video: any) => video.publishAt)]);
  }

  // What the next one starts with. The project itself is made the usual way.
  app.get("/api/youtube/series/:seriesId/next", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const series = await prisma.projectSeries.findUnique({ where: { id: params(request, "seriesId") }, include: { channel: true, aboutProject: { select: { id: true, name: true } } } });
    if (!series) return reply.code(404).send(message("PROJECT_SERIES_NOT_FOUND", "That series isn't there any more."));
    const last = await prisma.project.findFirst({ where: { seriesId: series.id }, orderBy: [{ episode: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], select: { id: true, projectType: true, color: true, departmentId: true, memberships: { where: { status: "active" }, select: { userId: true, isLead: true } } } });
    const mine = last ? (await deps.visibleProjects(request, await prisma.project.findMany({ where: { id: last.id } }))).length > 0 : false, template = resolvePublishTemplate(series.channel?.template, series.template), episode = await nextEpisode(prisma, series.id);
    reply.header("Cache-Control", "no-store");
    return { ok: true, next: { seriesId: series.id, series: series.name, episode, name: `${series.name} ${episode}`, channelId: series.channelId, about: series.aboutProject, plannedAt: await nextDate(series.channelId, series.id, template), projectType: last?.projectType || null, color: last?.color || null, departmentId: last?.departmentId || null, copyFromProjectId: mine ? last.id : null, leadId: mine ? last.memberships.find((member: any) => member.isLead)?.userId || null : null } };
  });

  /* ---- Filling in an upload ---- */
  async function projectFor(request: any, reply: any, projectId: string, level: "view" | "edit") {
    const project = await prisma.project.findUnique({ where: { id: projectId }, include: { series: true, channel: true, channelPlan: true, aboutProject: { select: { name: true, externalName: true } } } });
    if (!project) { reply.code(404).send(message("PROJECT_NOT_FOUND", "Project not found.")); return null; }
    return await authorization.requireTarget(request, reply, "project", project.id, project, level) ? project : null;
  }
  app.get("/api/projects/:projectId/publish", async (request: any, reply: any) => {
    const project = await projectFor(request, reply, params(request, "projectId"), "view"); if (!project) return;
    if (!(await tool(request, reply, "view"))) return;
    const channel = project.channel;
    if (!channel) return reply.code(409).send(message("PROJECT_HAS_NO_CHANNEL", "Put the project on a channel first."));
    const template = resolvePublishTemplate(channel.template, project.series?.template), options = normalizeVideoOptions(project.channelPlan?.options), now = new Date();
    const [blocks, files, cut] = await Promise.all([
      prisma.channelLinkBlock.findMany({ where: { channelId: channel.id }, orderBy: { name: "asc" }, select: { name: true, text: true } }),
      prisma.libraryItem.findMany({ where: { projectId: project.id, type: "file", mimeType: { startsWith: "video/" }, deletedAt: null, status: { notIn: ["archived", "trashed"] } }, orderBy: { createdAt: "desc" }, take: 12, select: { id: true, title: true, originalName: true, sizeBytes: true, createdAt: true } }),
      prisma.reviewAsset.findFirst({ where: { projectId: project.id, status: "approved" }, orderBy: [{ versionNumber: "desc" }, { createdAt: "desc" }], select: { id: true, title: true, originalName: true } }),
    ]);
    const planned = project.channelPlan?.plannedAt && project.channelPlan.plannedAt > now ? project.channelPlan.plannedAt as Date : null, slot = await nextDate(channel.id, project.seriesId, template, project.id);
    // A day picked on the project goes out at the template's time.
    const publishAt = planned && template.days.length ? nextPublishSlot({ ...template, days: [0, 1, 2, 3, 4, 5, 6] }, new Date(Math.max(now.getTime(), planned.getTime() - 43_200_000))) : planned || slot, day = publishAt || now;
    const title = options.title || project.name, words = { title, series: project.series?.name, episode: project.episode, project: project.name, game: project.aboutProject?.externalName || project.aboutProject?.name, channel: channel.title, date: day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: template.timeZone }), year: day.getUTCFullYear() };
    const fill = (text: string) => fillPublishTemplate(text, words, blocks);
    reply.header("Cache-Control", "no-store");
    return { ok: true, channel: { id: channel.id, name: channel.internalName || channel.title, title: channel.title, canWrite: channel.canWrite }, series: project.series ? { id: project.series.id, name: project.series.name } : null, episode: project.episode,
      files: files.map((file: any) => ({ ...file, sizeBytes: file.sizeBytes == null ? null : Number(file.sizeBytes), approved: Boolean(cut && file.originalName && file.originalName === cut.originalName) })).sort((a: any, b: any) => Number(b.approved) - Number(a.approved)),
      draft: { title: fill(template.title).slice(0, 100), description: fill(template.description), tags: template.tags.map(fill).filter(Boolean), categoryId: template.categoryId, visibility: template.visibility === "scheduled" && !publishAt ? "private" : template.visibility, publishAt: publishAt?.toISOString() || null, madeForKids: template.madeForKids, paidPromotion: template.paidPromotion, notifySubscribers: template.notifySubscribers, firstComment: fill(template.firstComment), playlistIds: project.series?.playlistId ? [project.series.playlistId] : [], thumbnailItemId: options.thumbnail || null } };
  });

  /* ---- Titles and thumbnails being tried ---- */
  app.get("/api/projects/:projectId/video-options", async (request: any, reply: any) => {
    const project = await projectFor(request, reply, params(request, "projectId"), "view"); if (!project) return;
    reply.header("Cache-Control", "no-store");
    return { ok: true, options: normalizeVideoOptions(project.channelPlan?.options), name: project.name };
  });
  app.put("/api/projects/:projectId/video-options", async (request: any, reply: any) => {
    const project = await projectFor(request, reply, params(request, "projectId"), "edit"); if (!project) return;
    const options = normalizeVideoOptions(request.body);
    await prisma.channelVideoPlan.upsert({ where: { projectId: project.id }, create: { projectId: project.id, options: JSON.stringify(options) }, update: { options: JSON.stringify(options) } });
    return { ok: true, options };
  });

  /* ---- Link blocks ---- */
  const blockBody = z.object({ name: z.string().trim().min(1, "Give it a name.").max(40).regex(/^[^{}\n]+$/, "Names can't have braces."), text: z.string().trim().min(1, "Write something.").max(3000).refine(noAngles, "YouTube doesn't allow < or > in descriptions.") });
  app.post("/api/youtube/channels/:channelId/blocks", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const body = blockBody.strict().parse(request.body || {});
    if (await prisma.channelLinkBlock.findFirst({ where: { channelId: channel.id, name: { equals: body.name, mode: "insensitive" } }, select: { id: true } })) return reply.code(409).send(message("CHANNEL_BLOCK_EXISTS", "There's already one with that name."));
    return { ok: true, block: await prisma.channelLinkBlock.create({ data: { channelId: channel.id, ...body } }) };
  });
  // Every video that has the old text gets the new one, when asked.
  app.patch("/api/youtube/blocks/:blockId", async (request: any, reply: any) => {
    const body = blockBody.partial().extend({ updateVideos: z.boolean().default(false) }).strict().parse(request.body || {});
    const user = await tool(request, reply, body.updateVideos ? "manage" : "edit"); if (!user) return;
    const block = await prisma.channelLinkBlock.findUnique({ where: { id: params(request, "blockId") }, include: { channel: true } });
    if (!block) return reply.code(404).send(message("CHANNEL_BLOCK_NOT_FOUND", "That one's gone."));
    const { updateVideos, ...data } = body, videos = updateVideos && data.text && data.text !== block.text ? (await prisma.youTubeVideo.findMany({ where: { channelId: block.channelId, description: { contains: block.text } }, select: { videoId: true, title: true }, orderBy: { publishedAt: "desc" }, take: 200 })) : [];
    if (videos.length && !block.channel.canWrite) return reply.code(409).send(message("YOUTUBE_WRITE_ACCESS", "Reconnect the channel to let Cluster make changes on YouTube."));
    if (videos.length && await prisma.youTubeBulkEdit.count({ where: { channelId: block.channelId, status: { in: ["queued", "running"] } } })) return reply.code(409).send(message("YOUTUBE_EDIT_RUNNING", "Another change is still going through. Wait for it to finish."));
    await prisma.channelLinkBlock.update({ where: { id: block.id }, data });
    return { ok: true, edit: videos.length ? await edits.start(block.channelId, `Changed ${block.name}`, videos, { replace: { find: block.text, with: data.text! } }, user.id) : null };
  });
  app.delete("/api/youtube/blocks/:blockId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    await prisma.channelLinkBlock.deleteMany({ where: { id: params(request, "blockId") } });
    return { ok: true };
  });

  /* ---- Ideas ---- */
  app.post("/api/youtube/channels/:channelId/ideas", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const body = z.object({ title: z.string().trim().min(1).max(200), note: z.string().trim().max(4000).default(""), source: z.enum(["manual", "comment", "keyword"]).default("manual"), sourceId: z.string().max(128).nullable().default(null), sourceText: z.string().max(2000).nullable().default(null), sourceBy: z.string().max(200).nullable().default(null) }).strict().parse(request.body || {});
    if (body.sourceId) { const known = await prisma.channelIdea.findFirst({ where: { channelId: channel.id, sourceId: body.sourceId, archivedAt: null } }); if (known) return { ok: true, idea: known }; }
    return { ok: true, idea: await prisma.channelIdea.create({ data: { channelId: channel.id, ...body, createdById: user.id } }) };
  });
  app.patch("/api/youtube/ideas/:ideaId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const body = z.object({ title: z.string().trim().min(1).max(200).optional(), note: z.string().trim().max(4000).optional(), projectId: id.nullable().optional(), archived: z.boolean().optional() }).strict().parse(request.body || {}), { archived, ...data } = body;
    const changed = await prisma.channelIdea.updateMany({ where: { id: params(request, "ideaId") }, data: { ...data, ...(archived !== undefined ? { archivedAt: archived ? new Date() : null } : {}) } });
    return changed.count ? { ok: true } : reply.code(404).send(message("CHANNEL_IDEA_NOT_FOUND", "That idea's gone."));
  });
  app.delete("/api/youtube/ideas/:ideaId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    await prisma.channelIdea.deleteMany({ where: { id: params(request, "ideaId") } });
    return { ok: true };
  });

  /* ---- Comments across all of YouTube, and many at once ---- */
  // Cluster has the newest ones; YouTube can search every one ever left. Anything found joins the inbox.
  app.post("/api/youtube/channels/:channelId/comments/search", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const body = z.object({ q: z.string().trim().max(100).default(""), held: z.boolean().default(false) }).strict().refine((value) => value.q.length > 1 || value.held, "Type something to look for.").parse(request.body || {});
    return onYouTube(reply, channel, async (token) => {
      if (body.held) {
        const found = await googleJson(fetcher, `https://www.googleapis.com/youtube/v3/commentThreads?${new URLSearchParams({ part: "snippet", allThreadsRelatedToChannelId: channel.channelId, moderationStatus: "heldForReview", maxResults: "100", textFormat: "plainText" })}`, bearer(token));
        const rows = (found.items || []).map((thread: any) => { const top = thread.snippet?.topLevelComment, snippet = top?.snippet || {}; return { id: String(top?.id || ""), videoId: String(thread.snippet?.videoId || ""), authorName: String(snippet.authorDisplayName || "Someone"), authorAvatarUrl: snippet.authorProfileImageUrl || null, text: String(snippet.textOriginal || snippet.textDisplay || ""), likeCount: count(snippet.likeCount), publishedAt: snippet.publishedAt || null }; }).filter((row: any) => row.id);
        const titles = new Map((await prisma.youTubeVideo.findMany({ where: { videoId: { in: rows.map((row: any) => row.videoId) } }, select: { videoId: true, title: true } })).map((row: any) => [row.videoId, row.title]));
        return { held: rows.map((row: any) => ({ ...row, videoTitle: titles.get(row.videoId) || null })) };
      }
      const found = (await channelComments(fetcher, token, channel.channelId, 3, body.q)).filter((comment) => comment.authorChannelId !== channel.channelId);
      for (const { id: key, ...comment } of found) {
        const data = { ...comment, flags: commentFlags(comment.text).join(",") };
        // Old ones come in as done, so a search doesn't fill the inbox.
        await prisma.youTubeComment.upsert({ where: { id: key }, create: { id: key, channelId: channel.id, ...data, ...(Date.now() - comment.publishedAt.getTime() > 90 * 86_400_000 ? { status: "done" } : {}) }, update: data });
      }
      return { found: found.length };
    }, body.held);
  });
  app.post("/api/youtube/channels/:channelId/comments/many", async (request: any, reply: any) => {
    const body = z.object({ ids: z.array(commentId).min(1).max(100), action: z.enum(["done", "open", "hide", "approve"]) }).strict().parse(request.body || {}), remote = body.action === "hide" || body.action === "approve";
    const user = await tool(request, reply, remote ? "manage" : "edit"); if (!user) return;
    const channel = await channelFor(reply, params(request, "channelId")); if (!channel) return;
    const where = { channelId: channel.id, id: { in: body.ids } };
    if (!remote) { const { count: changed } = await prisma.youTubeComment.updateMany({ where, data: body.action === "done" ? { status: "done", doneById: user.id, doneAt: new Date() } : { status: "new", doneById: null, doneAt: null } }); return { ok: true, changed }; }
    return onYouTube(reply, channel, async (token) => {
      // YouTube takes them together.
      await moderateComment(fetcher, token, body.ids.join(","), body.action === "hide" ? "rejected" : "published");
      await prisma.youTubeComment.updateMany({ where, data: { hiddenAt: body.action === "hide" ? new Date() : null } });
      await logActivity({ userId: user.id, type: "updated", entityType: "youtube_channel", entityId: channel.id, title: channel.internalName || channel.title, message: `${body.action === "hide" ? "Hid" : "Let through"} ${body.ids.length} comment${body.ids.length === 1 ? "" : "s"}`, metadata: { notifyInbox: false } }).catch(() => undefined);
      return { changed: body.ids.length };
    });
  });

  app.get("/api/youtube/videos/:videoId/where", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const video = await videoFor(reply, z.object({ videoId: ytId }).parse(request.params).videoId);
    return video ? { ok: true, channelId: video.channelId } : undefined;
  });

  /* ---- Where people left, next to the script ---- */
  app.get("/api/youtube/videos/:videoId/script", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { videoId } = z.object({ videoId: ytId }).parse(request.params), { captions: wanted } = z.object({ captions: z.enum(["0", "1"]).default("0") }).parse(request.query || {});
    const video = await videoFor(reply, videoId); if (!video) return;
    const project = video.projectId ? await prisma.project.findUnique({ where: { id: video.projectId } }) : null;
    if (!project || !(await deps.visibleProjects(request, [project])).length) return { ok: true, script: null, project: null };
    const script = await prisma.projectScript.findFirst({ where: { projectId: project.id, kind: "video", note: { deletedAt: null } }, orderBy: { position: "asc" }, include: { note: { select: { id: true, title: true, body: true } } } });
    if (!script) return { ok: true, script: null, project: { id: project.id, name: project.name } };
    const answer = async (captions: Array<{ at: number; text: string }> | null, retention: any[]) => {
      const match = matchScript(script.note.body || "", video.durationSeconds || 0, captions, retention);
      return { project: { id: project.id, name: project.name }, script: { id: script.id, noteId: script.note.id, title: script.note.title }, captions: captions !== null, matched: match.matched, lines: match.lines, chapters: match.matched ? scriptChapters(match.lines) : "" };
    };
    const stored = (() => { try { return video.captionsJson ? JSON.parse(video.captionsJson) : null; } catch { return null; } })();
    return onYouTube(reply, video.channel, async (token) => {
      const retention = (await videoInsights(prisma, videoId, { fetcher }))?.retention || [];
      let captions = stored;
      // Fetching captions costs 250 of the day's 10,000 units, so once, and only when asked.
      if (!captions && wanted === "1") {
        const tracks = await captionTracks(fetcher, token, videoId), track = tracks.find((entry) => !entry.automatic && !entry.draft) || tracks[0];
        captions = track ? await captionLines(fetcher, token, track.id) : [];
        await prisma.youTubeVideo.update({ where: { videoId }, data: { captionsJson: JSON.stringify(captions) } });
      }
      return answer(captions, retention);
    }, wanted === "1" && !stored);
  });
}
