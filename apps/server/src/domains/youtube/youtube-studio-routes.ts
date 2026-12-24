import { z } from "zod";
import { YouTubeApiError, YouTubeReauthError, YouTubeScopeError, type Fetcher } from "./youtube-api.js";
import { channelLive, compareVideos, hourlyViews } from "./youtube-live.js";
import { channelAccessToken, googleFetch, readYouTubeConfig } from "./youtube-sync.js";
import { recordTitleChange } from "./youtube-variants.js";
import {
  addCaptions, addToPlaylist, captionTracks, commentReplies, createPlaylist, deleteComment, moderateComment, myPlaylists, parseDetails, playlistEntries,
  removeCaptions, removePlaylistEntry, replyToComment, setThumbnail, updateVideo, videoCategories, videoResource,
} from "./youtube-write.js";

type Deps = {
  app: any; prisma: any; authorization: any; logActivity: (input: any) => Promise<unknown>; fetcher?: Fetcher;
  /** Whether this request may use a Library item. */
  canUseLibraryItem: (request: any, itemId: string) => Promise<boolean>;
  enqueueUpload: (uploadId: string, userId: string) => Promise<unknown>;
};

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ytId = z.string().regex(/^[A-Za-z0-9_-]{6,20}$/);
const commentId = z.string().regex(/^[A-Za-z0-9_.-]{6,128}$/);
const remoteId = z.string().regex(/^[A-Za-z0-9_.=-]{2,200}$/);
const videoParam = z.object({ videoId: ytId });
const noAngles = (value: string) => !/[<>]/.test(value);
/** YouTube counts the quotes it puts around tags with spaces, and the commas between. */
const tagLength = (tags: string[]) => tags.reduce((total, tag) => total + tag.length + (tag.includes(" ") ? 2 : 0), 0) + Math.max(0, tags.length - 1);

const detailFields = {
  title: z.string().trim().min(1, "Give the video a title.").max(100, "Titles are 100 characters at most.").refine(noAngles, "YouTube doesn't allow < or > in titles."),
  description: z.string().refine((value) => Buffer.byteLength(value, "utf8") <= 5000, "Descriptions are 5,000 characters at most.").refine(noAngles, "YouTube doesn't allow < or > in descriptions."),
  tags: z.array(z.string().trim().min(1).max(100).refine(noAngles, "YouTube doesn't allow < or > in tags.")).max(200).refine((tags) => tagLength(tags) <= 500, "Tags are 500 characters at most, all together."),
  categoryId: z.string().regex(/^\d{1,4}$/),
  privacyStatus: z.enum(["public", "unlisted", "private"]),
  publishAt: z.string().datetime({ offset: true }).nullable(),
  madeForKids: z.boolean(), embeddable: z.boolean(), license: z.enum(["youtube", "creativeCommon"]), syntheticMedia: z.boolean(), paidPromotion: z.boolean(),
};
const future = (value: { publishAt?: string | null }) => !value.publishAt || new Date(value.publishAt).getTime() > Date.now() + 60_000;
const detailPatch = z.object(detailFields).partial().strict().refine(future, "Pick a time that hasn't passed.");
const uploadBody = z.object({ ...detailFields, description: detailFields.description.default(""), tags: detailFields.tags.default([]), publishAt: detailFields.publishAt.default(null) })
  .partial({ categoryId: true, embeddable: true, license: true, syntheticMedia: true, paidPromotion: true })
  .extend({ libraryItemId: id, projectId: id.nullable().default(null), notifySubscribers: z.boolean().default(true) }).strict().refine(future, "Pick a time that hasn't passed.");

const isImage = (bytes: Buffer, mime: string) => mime === "image/png" ? bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) : bytes[0] === 0xff && bytes[1] === 0xd8;

const serializeUpload = (row: any) => ({ id: row.id, title: row.title, status: row.status, error: row.error, videoId: row.videoId, percent: Number(row.totalBytes) ? Math.floor((Number(row.sentBytes) / Number(row.totalBytes)) * 100) : 0, totalBytes: Number(row.totalBytes), createdAt: row.createdAt, finishedAt: row.finishedAt });

/** What YouTube Studio does, from Cluster: details, thumbnails, comments, playlists, captions, uploads, and near-live numbers. */
export function registerYouTubeStudioRoutes(deps: Deps) {
  const { app, prisma, authorization, logActivity } = deps;
  const fetcher = deps.fetcher || googleFetch;
  const tool = (request: any, reply: any, level: "view" | "manage") => authorization.requireTool(request, reply, "youtube", level);
  let categories: { at: number; rows: Array<{ id: string; title: string }> } | null = null;

  /** Run something against the channel on YouTube, and answer plainly when Google refuses. */
  async function onYouTube(reply: any, channel: any, work: (token: string) => Promise<unknown>, writes = true) {
    if (writes && !channel.canWrite) return reply.code(409).send({ ok: false, code: "YOUTUBE_WRITE_ACCESS", error: "Reconnect the channel to let Cluster make changes on YouTube." });
    try {
      const config = await readYouTubeConfig(prisma);
      if (!config) return reply.code(409).send({ ok: false, code: "YOUTUBE_NOT_CONFIGURED", error: "Set up the YouTube connection first." });
      const result = await work(await channelAccessToken(channel, config, fetcher));
      reply.header("Cache-Control", "no-store");
      return reply.sent ? undefined : { ok: true, ...(result as object || {}) };
    } catch (error) {
      if (error instanceof YouTubeScopeError) {
        if (writes) await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { canWrite: false } });
        return reply.code(409).send({ ok: false, code: "YOUTUBE_WRITE_ACCESS", error: "Reconnect the channel to let Cluster make changes on YouTube." });
      }
      if (error instanceof YouTubeReauthError) return reply.code(409).send({ ok: false, code: "YOUTUBE_REAUTH_REQUIRED", error: error.message });
      if (error instanceof YouTubeApiError) return reply.code(422).send({ ok: false, code: "YOUTUBE_API_ERROR", error: error.message });
      if ((error as any)?.statusCode) throw error;
      // Not a 5xx: Cluster is fine, and those replies lose their message on the way out.
      return reply.code(424).send({ ok: false, code: "YOUTUBE_UNREACHABLE", error: "Couldn't reach YouTube. Try again shortly." });
    }
  }
  async function videoFor(reply: any, videoId: string) {
    const video = await prisma.youTubeVideo.findUnique({ where: { videoId }, include: { channel: true } });
    if (!video) reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
    return video;
  }
  async function channelFor(reply: any, channelId: string) {
    const channel = await prisma.youTubeChannel.findUnique({ where: { id: channelId } });
    if (!channel) reply.code(404).send({ ok: false, code: "YOUTUBE_CHANNEL_NOT_FOUND" });
    return channel;
  }
  async function commentFor(reply: any, id: string) {
    const comment = await prisma.youTubeComment.findUnique({ where: { id }, include: { channel: true } });
    if (!comment) reply.code(404).send({ ok: false, code: "YOUTUBE_COMMENT_NOT_FOUND" });
    return comment;
  }
  /** What changed on YouTube, and by whom. */
  const log = (user: any, video: { videoId: string; title: string; projectId?: string | null }, message: string) =>
    logActivity({ userId: user.id, projectId: video.projectId || null, type: "updated", entityType: "youtube_video", entityId: video.videoId, title: video.title, message }).catch(() => undefined);

  /* Near-live views, the latest video against the ones before it, and comparing videos. */
  app.get("/api/youtube/channels/:channelId/live", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    reply.header("Cache-Control", "no-store");
    return { ok: true, ...(await channelLive(prisma, channelId)) };
  });

  app.get("/api/youtube/videos/:videoId/live", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { videoId } = videoParam.parse(request.params);
    const video = await videoFor(reply, videoId); if (!video) return;
    const now = new Date(), start = new Date(now.getTime() - 48 * 3_600_000);
    const [recent, before] = await Promise.all([
      prisma.youTubeViewSample.findMany({ where: { videoId, at: { gt: start } }, orderBy: { at: "asc" } }),
      prisma.youTubeViewSample.findFirst({ where: { videoId, at: { lte: start } }, orderBy: { at: "desc" } }),
    ]);
    const samples = [...(before ? [before] : []), ...recent].map((row: any) => ({ videoId, at: new Date(row.at), views: Number(row.views) }));
    reply.header("Cache-Control", "no-store");
    return { ok: true, since: samples[0]?.at || null, hours: hourlyViews(samples, now, 48, new Map([[videoId, video.publishedAt]])) };
  });

  app.get("/api/youtube/compare", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { ids, days } = z.object({ ids: z.string().transform((value) => [...new Set(value.split(","))]).pipe(z.array(ytId).min(2).max(5)), days: z.coerce.number().int().refine((value) => [7, 28, 90].includes(value)).default(28) }).parse(request.query || {});
    const channel = (await prisma.youTubeVideo.findUnique({ where: { videoId: ids[0] }, include: { channel: true } }))?.channel;
    if (!channel) return reply.code(404).send({ ok: false, code: "YOUTUBE_VIDEO_NOT_FOUND" });
    return onYouTube(reply, channel, async () => ({ videos: await compareVideos(prisma, ids, days, { fetcher }) }), false);
  });

  /* Details. The form shows what YouTube has now, and saving sends only what was changed. */
  app.get("/api/youtube/videos/:videoId/details", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { videoId } = videoParam.parse(request.params);
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      if (!categories || Date.now() - categories.at > 24 * 3_600_000) categories = { at: Date.now(), rows: await videoCategories(fetcher, token) };
      const item = await videoResource(fetcher, token, videoId);
      // A schedule only works before a video has ever been public.
      return { details: parseDetails(item), categories: categories.rows, canSchedule: item.status?.privacyStatus === "private" };
    }, false);
  });

  app.patch("/api/youtube/videos/:videoId/details", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { videoId } = videoParam.parse(request.params);
    const patch = detailPatch.parse(request.body || {});
    if (!Object.keys(patch).length) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "Nothing to change." });
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      const details = await updateVideo(fetcher, token, videoId, patch);
      if (patch.title && details.title !== video.title) await recordTitleChange(prisma, video, video.title, details.title);
      await prisma.youTubeVideo.update({ where: { videoId }, data: { title: details.title, description: details.description, tags: JSON.stringify(details.tags), privacyStatus: details.privacyStatus, publishAt: details.publishAt ? new Date(details.publishAt) : null, madeForKids: details.madeForKids } });
      await log(user, { ...video, title: details.title }, patch.privacyStatus ? `Made it ${details.privacyStatus} on YouTube` : patch.publishAt ? "Scheduled it on YouTube" : `Changed ${Object.keys(patch).map((key) => key === "categoryId" ? "category" : key.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)).join(", ")} on YouTube`);
      return { details };
    });
  });

  app.post("/api/youtube/videos/:videoId/thumbnail", { bodyLimit: 3 * 1024 * 1024 }, async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { videoId } = videoParam.parse(request.params);
    const body = z.object({ mimeType: z.enum(["image/jpeg", "image/png"]), data: z.string().max(2_900_000).regex(/^[A-Za-z0-9+/]+=*$/), note: z.string().trim().max(200).optional() }).strict().parse(request.body || {});
    const image = Buffer.from(body.data, "base64");
    if (image.length > 2 * 1024 * 1024) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "Thumbnails are 2 MB at most." });
    if (!isImage(image, body.mimeType)) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "That file isn't a JPEG or PNG." });
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      const url = await setThumbnail(fetcher, token, videoId, image, body.mimeType);
      const now = new Date();
      // YouTube keeps the same address for a new image, so the stamp is what makes browsers fetch it.
      const thumbnailUrl = url ? `${url.split("?")[0]}?v=${now.getTime()}` : video.thumbnailUrl;
      await prisma.youTubeVideo.update({ where: { videoId }, data: { thumbnailUrl } });
      await prisma.youTubeVariant.updateMany({ where: { videoId, kind: "thumbnail" }, data: { statsJson: null } });
      await prisma.youTubeVariant.create({ data: { videoId, kind: "thumbnail", value: body.note || "New thumbnail", startedAt: now, createdById: user.id } });
      await log(user, video, "Changed the thumbnail on YouTube");
      return { thumbnailUrl };
    });
  });

  /* Comments: replies, hiding, and the channel's own replies. */
  app.get("/api/youtube/comments/:commentId/replies", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const comment = await commentFor(reply, z.object({ commentId }).parse(request.params).commentId); if (!comment) return;
    return onYouTube(reply, comment.channel, async (token) => ({ replies: await commentReplies(fetcher, token, comment.id, comment.channel.channelId) }), false);
  });

  app.post("/api/youtube/comments/:commentId/reply", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const params = z.object({ commentId }).parse(request.params);
    const { text } = z.object({ text: z.string().trim().min(1).max(10_000) }).strict().parse(request.body || {});
    const comment = await commentFor(reply, params.commentId); if (!comment) return;
    return onYouTube(reply, comment.channel, async (token) => {
      const sent = await replyToComment(fetcher, token, comment.id, text, comment.channel.channelId);
      // Answered is dealt with.
      await prisma.youTubeComment.update({ where: { id: comment.id }, data: { replyCount: { increment: 1 }, status: "done", doneById: user.id, doneAt: new Date() } });
      return { reply: sent };
    });
  });

  app.delete("/api/youtube/comments/:commentId/replies/:replyId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const params = z.object({ commentId, replyId: commentId }).parse(request.params);
    const comment = await commentFor(reply, params.commentId); if (!comment) return;
    return onYouTube(reply, comment.channel, async (token) => {
      const own = (await commentReplies(fetcher, token, comment.id, comment.channel.channelId)).some((entry) => entry.id === params.replyId && entry.own);
      if (!own) throw new YouTubeApiError("Only the channel's own replies can be deleted.", 403, "not_own");
      await deleteComment(fetcher, token, params.replyId);
      await prisma.youTubeComment.updateMany({ where: { id: comment.id, replyCount: { gt: 0 } }, data: { replyCount: { decrement: 1 } } });
    });
  });

  app.post("/api/youtube/comments/:commentId/visibility", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const params = z.object({ commentId }).parse(request.params);
    const body = z.object({ hidden: z.boolean(), ban: z.boolean().default(false) }).strict().parse(request.body || {});
    const comment = await commentFor(reply, params.commentId); if (!comment) return;
    return onYouTube(reply, comment.channel, async (token) => {
      await moderateComment(fetcher, token, comment.id, body.hidden ? "rejected" : "published", body.ban);
      await prisma.youTubeComment.update({ where: { id: comment.id }, data: { hiddenAt: body.hidden ? new Date() : null } });
      const video = await prisma.youTubeVideo.findUnique({ where: { videoId: comment.videoId }, select: { videoId: true, title: true, projectId: true } });
      if (video) await log(user, video, body.hidden ? `Hid a comment by ${comment.authorName}${body.ban ? " and blocked them" : ""}` : `Showed a comment by ${comment.authorName} again`);
    });
  });

  /* Playlists and captions. */
  app.get("/api/youtube/videos/:videoId/playlists", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { videoId } = videoParam.parse(request.params);
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      const playlists = await myPlaylists(fetcher, token);
      return { playlists: await Promise.all(playlists.map(async (playlist) => ({ ...playlist, included: (await playlistEntries(fetcher, token, playlist.id, videoId)).length > 0 }))) };
    }, false);
  });

  app.put("/api/youtube/videos/:videoId/playlists/:playlistId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { videoId, playlistId } = z.object({ videoId: ytId, playlistId: remoteId }).parse(request.params);
    const { included } = z.object({ included: z.boolean() }).strict().parse(request.body || {});
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      const entries = await playlistEntries(fetcher, token, playlistId, videoId);
      if (included && !entries.length) await addToPlaylist(fetcher, token, playlistId, videoId);
      if (!included) for (const entry of entries) await removePlaylistEntry(fetcher, token, entry);
      await log(user, video, included ? "Added it to a playlist" : "Took it out of a playlist");
    });
  });

  app.post("/api/youtube/channels/:channelId/playlists", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const body = z.object({ title: z.string().trim().min(1).max(150).refine(noAngles, "YouTube doesn't allow < or > in names."), privacyStatus: z.enum(["public", "unlisted", "private"]).default("public") }).strict().parse(request.body || {});
    const channel = await channelFor(reply, channelId); if (!channel) return;
    return onYouTube(reply, channel, async (token) => ({ playlist: await createPlaylist(fetcher, token, body.title, body.privacyStatus) }));
  });

  app.get("/api/youtube/videos/:videoId/captions", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { videoId } = videoParam.parse(request.params);
    const video = await videoFor(reply, videoId); if (!video) return;
    // YouTube only lists caption tracks to grants that can edit them.
    return onYouTube(reply, video.channel, async (token) => ({ captions: await captionTracks(fetcher, token, videoId) }));
  });

  app.post("/api/youtube/videos/:videoId/captions", { bodyLimit: 3 * 1024 * 1024 }, async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { videoId } = videoParam.parse(request.params);
    const body = z.object({ language: z.string().regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "Pick a language."), name: z.string().trim().max(150).default(""), text: z.string().min(1).max(2_500_000).refine((value) => /\d{1,2}:\d{2}[.,]\d{3}\s*-->/.test(value), "That isn't an SRT or VTT caption file.") }).strict().parse(request.body || {});
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      await addCaptions(fetcher, token, { videoId, ...body });
      await prisma.youTubeVideo.update({ where: { videoId }, data: { hasCaptions: true } });
      await log(user, video, "Added captions on YouTube");
      return { captions: await captionTracks(fetcher, token, videoId) };
    });
  });

  app.delete("/api/youtube/videos/:videoId/captions/:captionId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { videoId, captionId } = z.object({ videoId: ytId, captionId: remoteId }).parse(request.params);
    const video = await videoFor(reply, videoId); if (!video) return;
    return onYouTube(reply, video.channel, async (token) => {
      if (!(await captionTracks(fetcher, token, videoId)).some((track) => track.id === captionId)) throw new YouTubeApiError("Those captions are already gone.", 404, "captionNotFound");
      await removeCaptions(fetcher, token, captionId);
      const captions = await captionTracks(fetcher, token, videoId);
      await prisma.youTubeVideo.update({ where: { videoId }, data: { hasCaptions: captions.some((track) => !track.automatic) } });
      await log(user, video, "Removed captions on YouTube");
      return { captions };
    });
  });

  /* Uploads from the Library. */
  app.get("/api/youtube/channels/:channelId/uploads", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const rows = await prisma.youTubeUpload.findMany({ where: { channelId, OR: [{ status: { in: ["queued", "uploading"] } }, { finishedAt: { gt: new Date(Date.now() - 24 * 3_600_000) } }] }, orderBy: { createdAt: "desc" }, take: 20 });
    reply.header("Cache-Control", "no-store");
    return { ok: true, uploads: rows.map(serializeUpload) };
  });

  app.post("/api/youtube/channels/:channelId/uploads", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const { libraryItemId, projectId, title, ...details } = uploadBody.parse(request.body || {});
    const channel = await channelFor(reply, channelId); if (!channel) return;
    if (!channel.canWrite) return reply.code(409).send({ ok: false, code: "YOUTUBE_WRITE_ACCESS", error: "Reconnect the channel to let Cluster make changes on YouTube." });
    if (!(await deps.canUseLibraryItem(request, libraryItemId))) return reply.code(403).send({ ok: false, code: "LIBRARY_ACCESS_REQUIRED", error: "You can't use that Library file." });
    const item = await prisma.libraryItem.findUnique({ where: { id: libraryItemId }, select: { fileName: true, mimeType: true, status: true } });
    if (!item?.fileName || ["trashed", "archived"].includes(item.status) || !String(item.mimeType).startsWith("video/")) return reply.code(400).send({ ok: false, code: "VALIDATION_FAILED", error: "Pick a video from the Library." });
    if (projectId && !(await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } }))) return reply.code(404).send({ ok: false, code: "PROJECT_NOT_FOUND" });
    if (await prisma.youTubeUpload.count({ where: { channelId, libraryItemId, status: { in: ["queued", "uploading"] } } })) return reply.code(409).send({ ok: false, code: "YOUTUBE_UPLOAD_RUNNING", error: "That video is already uploading." });
    const upload = await prisma.youTubeUpload.create({ data: { channelId, libraryItemId, projectId, title, detailsJson: JSON.stringify(details.publishAt ? details : { ...details, publishAt: undefined }), createdById: user.id } });
    await deps.enqueueUpload(upload.id, user.id);
    return { ok: true, upload: serializeUpload(upload) };
  });

  app.post("/api/youtube/uploads/:uploadId/cancel", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { uploadId } = z.object({ uploadId: id }).parse(request.params);
    const changed = await prisma.youTubeUpload.updateMany({ where: { id: uploadId, status: { in: ["queued", "uploading"] } }, data: { status: "cancelled", encryptedSession: null, finishedAt: new Date() } });
    if (!changed.count) return reply.code(409).send({ ok: false, code: "YOUTUBE_UPLOAD_FINISHED", error: "That upload has already finished." });
    return { ok: true };
  });
}
