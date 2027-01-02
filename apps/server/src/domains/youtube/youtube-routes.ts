import { randomBytes } from "node:crypto";
import { z } from "zod";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import { authorizeUrl, exchangeCode, googleProjectNumber, isoDay, median, myChannel, periodTotals, revokeToken, YouTubeApiError, YouTubeReauthError, type DailyRow, type Fetcher } from "./youtube-api.js";
import { channelInsights, channelTokenPurpose, INSIGHT_RANGES, clearReconnectNotices, describeYouTubeConfig, googleFetch, readYouTubeConfig, syncYouTubeChannel, videoInsights, writeYouTubeConfig } from "./youtube-sync.js";
import { prePublishChecklist, repeatedPhrases } from "./youtube-rules.js";

type Deps = {
  app: any; prisma: any; authorization: any;
  /** Loads a user with their workspace role, as a signed-in request would see them. */
  loadUser: (userId: string) => Promise<any>;
  webOrigin: string; fetcher?: Fetcher;
};

const STATE_PREFIX = "_internal.youtube.oauthState.";
const STATE_TTL_MS = 10 * 60 * 1000;
const idParam = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) });
const videoParam = z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/) });
const commentQuery = z.object({
  view: z.enum(["new", "questions", "requests", "done", "all", "hidden"]).default("new"), video: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/).optional(), q: z.string().trim().max(100).default(""), author: z.string().trim().max(128).optional(),
  sort: z.enum(["newest", "oldest", "liked", "replies"]).default("newest"), replied: z.enum(["any", "no"]).default("any"), days: z.coerce.number().int().min(0).max(3650).default(0), skip: z.coerce.number().int().min(0).max(5000).default(0),
});
const COMMENT_ORDER = { newest: [{ publishedAt: "desc" }], oldest: [{ publishedAt: "asc" }], liked: [{ likeCount: "desc" }, { publishedAt: "desc" }], replies: [{ replyCount: "desc" }, { publishedAt: "desc" }] } as const;
const parseTags = (value: unknown): string[] => { try { const tags = JSON.parse(String(value || "[]")); return Array.isArray(tags) ? tags.map(String) : []; } catch { return []; } };
const rangeQuery = z.object({ days: z.coerce.number().int().refine((value) => (INSIGHT_RANGES as readonly number[]).includes(value)).default(28) });

type SeriesRow = { day: string; views: number; watchMinutes: number; subscribers: number };
/** Daily up to 90 days, weekly up to two years, monthly beyond. Each bucket is labelled by its first day. */
export function bucketSeries(rows: SeriesRow[], span: number): Array<SeriesRow & { unit: "day" | "week" | "month" }> {
  const unit = span <= 90 ? "day" : span <= 730 ? "week" : "month";
  if (unit === "day") return rows.map((row) => ({ ...row, unit }));
  const buckets = new Map<string, SeriesRow & { unit: "week" | "month" }>();
  for (const row of rows) {
    const date = new Date(`${row.day}T00:00:00Z`);
    if (unit === "week") date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    const key = unit === "week" ? isoDay(date) : `${row.day.slice(0, 7)}-01`;
    const bucket = buckets.get(key) || { day: key, views: 0, watchMinutes: 0, subscribers: 0, unit };
    bucket.views += row.views; bucket.watchMinutes += row.watchMinutes; bucket.subscribers += row.subscribers;
    buckets.set(key, bucket);
  }
  return [...buckets.values()];
}

function serializeChannel(channel: any) {
  return {
    id: channel.id, channelId: channel.channelId, title: channel.title, name: channel.internalName || channel.title, internalName: channel.internalName, isMain: channel.isMain, handle: channel.handle, thumbnailUrl: channel.thumbnailUrl,
    subscriberCount: channel.subscriberCount, videoCount: channel.videoCount, viewCount: channel.viewCount == null ? null : Number(channel.viewCount),
    status: channel.status, lastError: channel.lastError, lastSyncedAt: channel.lastSyncedAt, canWrite: Boolean(channel.canWrite),
  };
}

function serializeVideo(video: any) {
  return {
    videoId: video.videoId, channelId: video.channelId, title: video.title, publishedAt: video.publishedAt, thumbnailUrl: video.thumbnailUrl,
    durationSeconds: video.durationSeconds, privacyStatus: video.privacyStatus, views: Number(video.views), likes: video.likes, comments: video.comments,
    views28d: video.views28d, watchMinutes28d: video.watchMinutes28d, avgViewSeconds28d: video.avgViewSeconds28d, avgViewPercent28d: video.avgViewPercent28d,
    subscribersGained28d: video.subscribersGained28d, impressions28d: video.impressions28d, ctr28d: video.ctr28d,
    views2d: video.views2d, views7d: video.views7d, earlyFinal: video.earlyFinal, publishAt: video.publishAt || null, projectId: video.projectId,
  };
}

/**
 * How each video's first week compares with the channel's typical first week
 * (the median of the 30 videos before it whose week is complete). 2 means
 * twice as many views as usual.
 */
export function withOutliers(videos: any[]) {
  const ordered = [...videos].sort((a, b) => new Date(a.publishedAt || 0).getTime() - new Date(b.publishedAt || 0).getTime());
  const scores = new Map<string, number | null>();
  ordered.forEach((video, index) => {
    const earlier = ordered.slice(0, index).filter((other) => other.earlyFinal && other.views7d != null).slice(-30).map((other) => other.views7d);
    const typical = median(earlier);
    scores.set(video.videoId, video.views7d != null && earlier.length >= 3 && typical > 0 ? Math.round((video.views7d / typical) * 10) / 10 : null);
  });
  return videos.map((video) => ({ ...video, outlier: scores.get(video.videoId) ?? null }));
}

export function registerYouTubeRoutes(deps: Deps) {
  const { app, prisma, authorization, loadUser, webOrigin } = deps;
  const fetcher = deps.fetcher || googleFetch;
  const tool = (request: any, reply: any, level: "view" | "edit" | "manage") => authorization.requireTool(request, reply, "youtube", level);
  const canManage = (user: any) => Boolean(user.isAdmin) || Boolean(authorization.hasToolPermission(user, user.workspaceRole, "youtube", "manage"));

  /** A channel in a few numbers, from what's already here. */
  async function atAGlance(channelId: string) {
    const [days, questions, latest, next, working] = await Promise.all([
      prisma.youTubeChannelDay.findMany({ where: { channelId }, orderBy: { day: "desc" }, take: 56, select: { day: true, views: true, subscribersGained: true, subscribersLost: true } }),
      prisma.youTubeComment.count({ where: { channelId, hiddenAt: null, status: "new", flags: { contains: "question" } } }),
      prisma.youTubeVideo.findFirst({ where: { channelId, privacyStatus: "public", publishedAt: { lte: new Date() } }, orderBy: { publishedAt: "desc" }, select: { videoId: true, title: true, thumbnailUrl: true, publishedAt: true, views: true } }),
      prisma.youTubeVideo.findFirst({ where: { channelId, publishAt: { gt: new Date() } }, orderBy: { publishAt: "asc" }, select: { title: true, publishAt: true } }),
      prisma.project.count({ where: { channelId, archived: false, status: { notIn: ["completed", "cancelled", "paused"] } } }),
    ]);
    const last = days.slice(0, 28), sum = (rows: any[]) => rows.reduce((total, row) => total + row.views, 0);
    return { views: sum(last), before: days.length === 56 ? sum(days.slice(28)) : null, subscribers: last.reduce((total: number, row: any) => total + row.subscribersGained - row.subscribersLost, 0), daily: last.map((row: any) => row.views).reverse(), questions, working, latest: latest ? { ...latest, views: Number(latest.views) } : null, next };
  }

  app.get("/api/youtube/overview", async (request: any, reply: any) => {
    const user = await tool(request, reply, "view"); if (!user) return;
    reply.header("Cache-Control", "no-store");
    const manager = canManage(user);
    const config = await describeYouTubeConfig(prisma);
    const channels = await prisma.youTubeChannel.findMany({ orderBy: [{ isMain: "desc" }, { createdAt: "asc" }] });
    const editor = manager || Boolean(authorization.hasToolPermission(user, user.workspaceRole, "youtube", "edit"));
    return { ok: true, configured: config.configured, canManage: manager, canEdit: editor, canDisconnect: Boolean(user.isAdmin),
      setup: manager ? { clientId: config.clientId, redirectUri: config.redirectUri, googleProject: googleProjectNumber(config.clientId) } : null, channels: await Promise.all(channels.map(async (channel: any) => ({ ...serializeChannel(channel), numbers: await atAGlance(channel.id) }))) };
  });

  app.put("/api/youtube/config", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const body = z.object({
      clientId: z.string().trim().min(10).max(300).regex(/^[\w.-]+$/),
      clientSecret: z.string().trim().min(8).max(300).optional().nullable(),
      redirectUri: z.string().trim().url().max(500).refine((value) => /^https?:\/\//.test(value) && value.endsWith("/api/youtube/oauth/callback"), "The redirect URI must end with /api/youtube/oauth/callback."),
    }).strict().parse(request.body || {});
    await writeYouTubeConfig(prisma, body);
    return { ok: true };
  });

  // Starts Google's consent screen. The state is single-use and expires in ten minutes.
  app.post("/api/youtube/connect", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const config = await readYouTubeConfig(prisma);
    if (!config) return reply.code(409).send({ ok: false, code: "YOUTUBE_NOT_CONFIGURED", error: "Set up the YouTube connection first." });
    const state = randomBytes(24).toString("base64url");
    await prisma.appSetting.deleteMany({ where: { key: { startsWith: STATE_PREFIX }, updatedAt: { lt: new Date(Date.now() - STATE_TTL_MS) } } });
    await prisma.appSetting.create({ data: { key: `${STATE_PREFIX}${state}`, value: JSON.stringify({ userId: user.id, expiresAt: Date.now() + STATE_TTL_MS }) } });
    return { ok: true, url: authorizeUrl({ clientId: config.clientId, redirectUri: config.redirectUri, state }) };
  });

  app.get("/api/youtube/oauth/callback", async (request: any, reply: any) => {
    const done = (result: string) => reply.redirect(`${webOrigin}/?${result}#projects`);
    const query = z.object({ code: z.string().max(2000).optional(), state: z.string().max(200).optional(), error: z.string().max(200).optional() }).parse(request.query || {});
    if (query.error) return done(`youtube_error=${encodeURIComponent(query.error === "access_denied" ? "Access was not granted." : query.error)}`);
    if (!query.code || !query.state || !/^[A-Za-z0-9_-]{20,64}$/.test(query.state)) return done("youtube_error=Missing+sign-in+details.");
    const stored = await prisma.appSetting.findUnique({ where: { key: `${STATE_PREFIX}${query.state}` } });
    await prisma.appSetting.deleteMany({ where: { key: `${STATE_PREFIX}${query.state}` } });
    let state: any = null;
    try { state = stored ? JSON.parse(stored.value) : null; } catch {}
    if (!state || state.expiresAt < Date.now()) return done("youtube_error=This+sign-in+link+expired.+Try+again.");
    const user = await loadUser(String(state.userId || ""));
    if (!user || !authorization.hasToolPermission(user, user.workspaceRole, "youtube", "manage")) return done("youtube_error=You+can+no+longer+manage+YouTube+channels.");
    const config = await readYouTubeConfig(prisma);
    if (!config) return done("youtube_error=YouTube+isn't+set+up.");
    try {
      const grant = await exchangeCode(fetcher, { clientId: config.clientId, clientSecret: config.clientSecret, redirectUri: config.redirectUri, code: query.code });
      const info = await myChannel(fetcher, grant.accessToken);
      const encryptedRefreshToken = encryptSecuritySecret(channelTokenPurpose(info.channelId), grant.refreshToken);
      const data = { title: info.title, handle: info.handle, thumbnailUrl: info.thumbnailUrl, subscriberCount: info.subscriberCount, videoCount: info.videoCount, viewCount: BigInt(info.viewCount), uploadsPlaylistId: info.uploadsPlaylistId, encryptedRefreshToken, canWrite: grant.canWrite, status: "active", lastError: null, connectedById: user.id };
      const channel = await prisma.youTubeChannel.upsert({ where: { channelId: info.channelId }, create: { channelId: info.channelId, ...data, isMain: !(await prisma.youTubeChannel.count({ where: { isMain: true } })) }, update: data });
      await clearReconnectNotices(prisma, channel.id).catch(() => undefined);
      // First sync in the background so the redirect is immediate.
      void syncYouTubeChannel(prisma, channel, { fetcher, config }).catch(() => undefined);
      return done(`youtube_connected=${encodeURIComponent(info.title)}`);
    } catch (error) {
      const message = error instanceof YouTubeApiError || error instanceof YouTubeReauthError ? error.message : "Google sign-in failed.";
      return done(`youtube_error=${encodeURIComponent(message)}`);
    }
  });

  // Disconnecting the studio's channel is an admin action.
  app.delete("/api/youtube/channels/:id", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    if (!user.isAdmin) return reply.code(403).send({ ok: false, code: "ADMIN_REQUIRED", error: "Only admins can disconnect a channel." });
    const { id } = idParam.parse(request.params);
    const channel = await prisma.youTubeChannel.findUnique({ where: { id } });
    if (!channel) return reply.code(404).send({ ok: false, code: "YOUTUBE_CHANNEL_NOT_FOUND" });
    try { await revokeToken(fetcher, decryptSecuritySecret(channelTokenPurpose(channel.channelId), channel.encryptedRefreshToken)); } catch {}
    await prisma.youTubeChannel.delete({ where: { id } });
    // There's always a main one while any is connected.
    const next = channel.isMain ? await prisma.youTubeChannel.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } }) : null;
    if (next) await prisma.youTubeChannel.update({ where: { id: next.id }, data: { isMain: true } });
    return { ok: true };
  });

  app.post("/api/youtube/channels/:id/sync", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { id } = idParam.parse(request.params);
    const channel = await prisma.youTubeChannel.findUnique({ where: { id } });
    if (!channel) return reply.code(404).send({ ok: false, code: "YOUTUBE_CHANNEL_NOT_FOUND" });
    try { return { ok: true, ...(await syncYouTubeChannel(prisma, channel, { fetcher })) }; }
    catch (error) {
      const status = error instanceof YouTubeReauthError ? 409 : Number((error as any)?.statusCode) || 502;
      return reply.code(status).send({ ok: false, code: error instanceof YouTubeReauthError ? "YOUTUBE_REAUTH" : "YOUTUBE_SYNC_FAILED", error: error instanceof Error ? error.message : "Sync failed." });
    }
  });

  // Series plus totals for the range and the range before it (0 = lifetime).
  app.get("/api/youtube/channels/:id/analytics", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { id } = idParam.parse(request.params);
    const { days } = rangeQuery.parse(request.query || {});
    const channel = await prisma.youTubeChannel.findUnique({ where: { id } });
    if (!channel) return reply.code(404).send({ ok: false, code: "YOUTUBE_CHANNEL_NOT_FOUND" });
    const rows: DailyRow[] = await prisma.youTubeChannelDay.findMany({ where: { channelId: id }, orderBy: { day: "asc" } });
    const lastDay = rows.length ? rows[rows.length - 1].day : isoDay(new Date());
    const span = days || (rows.length ? Math.round((Date.parse(`${lastDay}T00:00:00Z`) - Date.parse(`${rows[0].day}T00:00:00Z`)) / 86_400_000) + 1 : 1);
    const daily = rows.filter((row) => Date.parse(`${row.day}T00:00:00Z`) > Date.parse(`${lastDay}T00:00:00Z`) - span * 86_400_000)
      .map((row) => ({ day: row.day, views: row.views, watchMinutes: row.watchMinutes, subscribers: row.subscribersGained - row.subscribersLost }));
    const videos = await prisma.youTubeVideo.findMany({ where: { channelId: id }, orderBy: { publishedAt: "desc" }, take: 500 });
    reply.header("Cache-Control", "no-store");
    const serialized = withOutliers(videos.map(serializeVideo));
    const settled = serialized.filter((video) => video.earlyFinal && video.views7d != null).slice(0, 30);
    const totals = periodTotals(rows, lastDay, span);
    const questions = await prisma.youTubeComment.count({ where: { channelId: id, hiddenAt: null, status: "new", flags: { contains: "question" } } });
    return { ok: true, channel: serializeChannel(channel), days, lastDay, totals: days ? totals : { current: totals.current, previous: null },
      series: bucketSeries(daily, span), videos: serialized, questions,
      typicalFirstWeek: settled.length >= 3 ? Math.round(median(settled.map((video) => video.views7d))) : null };
  });

  // Everything YouTube reports for the channel over a range. Revenue only for managers.
  app.get("/api/youtube/channels/:id/insights", async (request: any, reply: any) => {
    const user = await tool(request, reply, "view"); if (!user) return;
    const { id } = idParam.parse(request.params);
    const { days } = rangeQuery.parse(request.query || {});
    try {
      const insights = await channelInsights(prisma, id, { fetcher, days });
      if (!insights) return reply.code(404).send({ ok: false, code: "YOUTUBE_CHANNEL_NOT_FOUND" });
      reply.header("Cache-Control", "no-store");
      return { ok: true, ...insights, revenue: canManage(user) ? insights.revenue : null };
    } catch (error) { return insightsFailure(reply, error); }
  });

  // One video: its retention curve, traffic sources and search terms.
  // Rules, not AI: what YouTube would cut off, ignore or reject before a video goes out.
  app.get("/api/youtube/videos/:videoId/checklist", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { videoId } = videoParam.parse(request.params);
    const video = await prisma.youTubeVideo.findUnique({ where: { videoId } });
    if (!video) return reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
    reply.header("Cache-Control", "no-store");
    return { ok: true, publishAt: video.publishAt || null, checks: prePublishChecklist({ ...video, tags: parseTags(video.tags) }) };
  });

  // The comments inbox: newest first, flagged by rule, triaged in Cluster.
  app.get("/api/youtube/channels/:id/comments", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { id } = idParam.parse(request.params);
    const { view, video, q, author, sort, replied, days, skip } = commentQuery.parse(request.query || {});
    // Every word has to be in the comment or the name, in any order.
    const scope = { channelId: id, hiddenAt: view === "hidden" ? { not: null } : null, ...(video ? { videoId: video } : {}), ...(author ? { authorChannelId: author } : {}), ...(replied === "no" ? { replyCount: 0 } : {}), ...(days ? { publishedAt: { gte: new Date(Date.now() - days * 86_400_000) } } : {}),
      ...(q ? { AND: q.split(/\s+/).map((word) => ({ OR: [{ text: { contains: word, mode: "insensitive" } }, { authorName: { contains: word, mode: "insensitive" } }] })) } : {}) };
    const open = { ...scope, status: "new" };
    const where = view === "done" ? { ...scope, status: "done" } : view === "questions" ? { ...open, flags: { contains: "question" } } : view === "requests" ? { ...open, flags: { contains: "request" } } : view === "all" || view === "hidden" ? scope : open;
    const [comments, fresh, questions, requests, done, recent] = await Promise.all([
      prisma.youTubeComment.findMany({ where, orderBy: COMMENT_ORDER[sort], skip, take: 101 }),
      prisma.youTubeComment.count({ where: open }),
      prisma.youTubeComment.count({ where: { ...open, flags: { contains: "question" } } }),
      prisma.youTubeComment.count({ where: { ...open, flags: { contains: "request" } } }),
      prisma.youTubeComment.count({ where: { ...scope, status: "done" } }),
      prisma.youTubeComment.findMany({ where: { ...scope, publishedAt: { gte: new Date(Date.now() - 28 * 86_400_000) } }, select: { text: true, authorChannelId: true, authorName: true }, take: 1000 }),
    ]);
    const more = comments.length > 100; comments.splice(100);
    const titles = new Map<string, string>((await prisma.youTubeVideo.findMany({ where: { videoId: { in: [...new Set(comments.map((comment: any) => comment.videoId))] } }, select: { videoId: true, title: true } })).map((row: any) => [row.videoId, row.title]));
    const cardIds = comments.map((comment: any) => comment.cardId).filter(Boolean);
    const cards = new Map<string, any>(cardIds.length ? (await prisma.card.findMany({ where: { id: { in: cardIds } }, select: { id: true, title: true, list: { select: { board: { select: { id: true, projectId: true } } } } } })).map((card: any) => [card.id, card]) : []);
    reply.header("Cache-Control", "no-store");
    return { ok: true, counts: { new: fresh, questions, requests, done }, more, phrases: repeatedPhrases(recent),
      comments: comments.map((comment: any) => {
        const card = comment.cardId ? cards.get(comment.cardId) : null;
        return { ...comment, flags: comment.flags ? comment.flags.split(",") : [], videoTitle: titles.get(comment.videoId) || null,
          card: card ? { id: card.id, title: card.title, boardId: card.list.board.id, projectId: card.list.board.projectId } : null };
      }) };
  });

  app.patch("/api/youtube/comments/:commentId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const { commentId } = z.object({ commentId: z.string().regex(/^[A-Za-z0-9_.-]{6,128}$/) }).parse(request.params);
    const { status } = z.object({ status: z.enum(["new", "done"]) }).strict().parse(request.body || {});
    const updated = await prisma.youTubeComment.updateMany({ where: { id: commentId }, data: status === "done" ? { status, doneById: user.id, doneAt: new Date() } : { status, doneById: null, doneAt: null } });
    if (!updated.count) return reply.code(404).send({ ok: false, code: "YOUTUBE_COMMENT_NOT_FOUND" });
    return { ok: true, status };
  });

  app.get("/api/youtube/videos/:videoId/insights", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { videoId } = z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/) }).parse(request.params);
    try {
      const insights = await videoInsights(prisma, videoId, { fetcher });
      if (!insights) return reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
      reply.header("Cache-Control", "no-store");
      return { ok: true, ...insights };
    } catch (error) { return insightsFailure(reply, error); }
  });

  function insightsFailure(reply: any, error: unknown) {
    if (error instanceof YouTubeReauthError) return reply.code(409).send({ ok: false, code: "YOUTUBE_REAUTH_REQUIRED", error: error.message });
    if (error instanceof YouTubeApiError) return reply.code(502).send({ ok: false, code: "YOUTUBE_API_ERROR", error: error.message });
    // Errors with a status are Cluster's own (not set up, not found); anything else is the network.
    if ((error as any)?.statusCode) throw error;
    return reply.code(502).send({ ok: false, code: "YOUTUBE_UNREACHABLE", error: "Couldn't reach YouTube. Try again shortly." });
  }

  app.patch("/api/youtube/videos/:videoId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { videoId } = z.object({ videoId: z.string().regex(/^[A-Za-z0-9_-]{6,20}$/) }).parse(request.params);
    const body = z.object({ projectId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).nullable() }).strict().parse(request.body || {});
    if (body.projectId && !(await prisma.project.findUnique({ where: { id: body.projectId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "PROJECT_NOT_FOUND" });
    const changed = await prisma.youTubeVideo.updateMany({ where: { videoId }, data: { projectId: body.projectId } });
    if (!changed.count) return reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
    return { ok: true };
  });
}
