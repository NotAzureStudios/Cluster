import { z } from "zod";
import { bearer, count, googleJson, isoDay, report, YouTubeApiError, YouTubeReauthError, type Fetcher } from "./youtube-api.js";
import { createYouTubeCaller } from "./youtube-caller.js";
import { addToPlaylist, createPlaylist, deletePlaylist, movePlaylistEntry, removePlaylistEntry, updatePlaylist } from "./youtube-write.js";

const DATA = "https://www.googleapis.com/youtube/v3";
const picture = (item: any) => { const thumbs = item?.snippet?.thumbnails || {}; return (thumbs.medium || thumbs.high || thumbs.default)?.url || null; };

async function pages(fetcher: Fetcher, token: string, path: string, params: Record<string, string>, limit: number) {
  const items: any[] = [];
  let pageToken = "";
  while (items.length < limit) {
    const body = await googleJson(fetcher, `${DATA}/${path}?${new URLSearchParams({ maxResults: "50", ...params, ...(pageToken ? { pageToken } : {}) })}`, bearer(token));
    items.push(...(body.items || []));
    if (!body.nextPageToken) break;
    pageToken = String(body.nextPageToken);
  }
  return items.slice(0, limit);
}

/** One playlist's entries, as YouTube has them now. */
export async function syncPlaylistItems(prisma: any, fetcher: Fetcher, token: string, playlistId: string) {
  const items = (await pages(fetcher, token, "playlistItems", { part: "snippet", playlistId }, 1000))
    .map((item, index) => ({ id: String(item.id), playlistId, videoId: String(item.snippet?.resourceId?.videoId || ""), position: Number(item.snippet?.position ?? index), title: String(item.snippet?.title || "").slice(0, 300), thumbnailUrl: picture(item) })).filter((item) => item.videoId);
  await prisma.$transaction([
    prisma.youTubePlaylistItem.deleteMany({ where: { playlistId } }), prisma.youTubePlaylistItem.createMany({ data: items, skipDuplicates: true }),
    prisma.youTubePlaylist.update({ where: { id: playlistId }, data: { itemCount: items.length, syncedAt: new Date() } }),
  ]);
}

/** Every playlist and what's in it. One unit for each fifty. */
export async function syncPlaylists(prisma: any, channelId: string, fetcher: Fetcher, token: string) {
  const rows = (await pages(fetcher, token, "playlists", { part: "snippet,status,contentDetails", mine: "true" }, 200)).map((item) => ({
    id: String(item.id), channelId, title: String(item.snippet?.title || "").slice(0, 200), description: String(item.snippet?.description || "").slice(0, 5000), privacyStatus: String(item.status?.privacyStatus || "public"),
    thumbnailUrl: picture(item), itemCount: count(item.contentDetails?.itemCount), publishedAt: item.snippet?.publishedAt ? new Date(item.snippet.publishedAt) : null, syncedAt: new Date(),
  }));
  await prisma.youTubePlaylist.deleteMany({ where: { channelId, id: { notIn: rows.map((row) => row.id) } } });
  for (const row of rows) {
    await prisma.youTubePlaylist.upsert({ where: { id: row.id }, create: row, update: row });
    await syncPlaylistItems(prisma, fetcher, token, row.id);
  }
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), ytId = z.string().regex(/^[A-Za-z0-9_-]{6,20}$/), remoteId = z.string().regex(/^[A-Za-z0-9_.=-]{2,200}$/);
const noAngles = (value: string) => !/[<>]/.test(value);
const details = z.object({
  title: z.string().trim().min(1, "Give the playlist a name.").max(150).refine(noAngles, "YouTube doesn't allow < or > in names."),
  description: z.string().max(5000).refine(noAngles, "YouTube doesn't allow < or > in descriptions."), privacyStatus: z.enum(["public", "unlisted", "private"]),
});

export function registerPlaylistRoutes(deps: { app: any; prisma: any; authorization: any; logActivity: (input: any) => Promise<unknown>; fetcher?: Fetcher }) {
  const { app, prisma } = deps, { fetcher, tool, onYouTube, channelFor } = createYouTubeCaller(deps);
  async function playlistFor(reply: any, playlistId: string) {
    const playlist = await prisma.youTubePlaylist.findUnique({ where: { id: playlistId }, include: { channel: true } });
    if (!playlist) reply.code(404).send({ ok: false, code: "YOUTUBE_PLAYLIST_NOT_FOUND", error: "That playlist isn't on the channel anymore." });
    return playlist;
  }
  const log = (user: any, playlist: { id: string; title: string }, message: string) => deps.logActivity({ userId: user.id, type: "updated", entityType: "youtube_playlist", entityId: playlist.id, title: playlist.title, message, metadata: { notifyInbox: false } }).catch(() => undefined);
  const withItems = async (playlistId: string) => {
    const playlist = await prisma.youTubePlaylist.findUnique({ where: { id: playlistId }, include: { items: { orderBy: { position: "asc" } } } });
    const own = new Map<string, any>((await prisma.youTubeVideo.findMany({ where: { videoId: { in: playlist.items.map((item: any) => item.videoId) } }, select: { videoId: true, title: true, thumbnailUrl: true, views: true, durationSeconds: true, privacyStatus: true, publishedAt: true } })).map((video: any) => [video.videoId, { ...video, views: Number(video.views) }]));
    return { ...playlist, channel: undefined, items: playlist.items.map((item: any) => ({ ...item, ...(own.get(item.videoId) || {}), own: own.has(item.videoId) })) };
  };

  app.get("/api/youtube/channels/:channelId/playlists", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const [playlists, series] = await Promise.all([
      prisma.youTubePlaylist.findMany({ where: { channelId }, orderBy: [{ publishedAt: "desc" }, { title: "asc" }], include: { items: { orderBy: { position: "asc" }, select: { videoId: true, thumbnailUrl: true } } } }),
      prisma.projectSeries.findMany({ where: { channelId, playlistId: { not: null } }, select: { id: true, name: true, playlistId: true } }),
    ]);
    reply.header("Cache-Control", "no-store");
    return { ok: true, playlists: playlists.map(({ items, ...playlist }: any) => ({ ...playlist, thumbnailUrl: items[0]?.thumbnailUrl || playlist.thumbnailUrl, videoIds: items.map((item: any) => item.videoId), series: series.find((entry: any) => entry.playlistId === playlist.id) || null })) };
  });

  // How playlists did over a range. YouTube counts only views inside the playlist.
  app.get("/api/youtube/channels/:channelId/playlists/numbers", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params), { days } = z.object({ days: z.coerce.number().int().min(0).max(365).default(28) }).parse(request.query || {});
    const channel = await channelFor(reply, channelId); if (!channel) return;
    const now = new Date();
    return onYouTube(reply, channel, async (token) => ({
      numbers: await report(fetcher, token, { startDate: days ? isoDay(new Date(now.getTime() - (days - 1) * 86_400_000)) : "2013-01-01", endDate: isoDay(now), dimensions: "playlist", sort: "-playlistViews", max: 200,
        metrics: ["playlistViews", "playlistEstimatedMinutesWatched", "playlistStarts", "viewsPerPlaylistStart", "averageTimeInPlaylist", "playlistSaves"] })
        .catch((error) => { if (error instanceof YouTubeReauthError) throw error; return []; }),
    }), false);
  });

  app.get("/api/youtube/playlists/:playlistId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const playlist = await playlistFor(reply, z.object({ playlistId: remoteId }).parse(request.params).playlistId); if (!playlist) return;
    reply.header("Cache-Control", "no-store");
    return { ok: true, playlist: await withItems(playlist.id) };
  });

  app.post("/api/youtube/channels/:channelId/playlists", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const body = details.partial({ description: true, privacyStatus: true }).extend({ videoIds: z.array(ytId).max(50).default([]) }).strict().parse(request.body || {});
    const channel = await channelFor(reply, channelId); if (!channel) return;
    return onYouTube(reply, channel, async (token) => {
      const made = await createPlaylist(fetcher, token, body.title, body.privacyStatus || "public", body.description);
      await prisma.youTubePlaylist.create({ data: { id: made.id, channelId, title: body.title, description: body.description || "", privacyStatus: body.privacyStatus || "public", publishedAt: new Date() } });
      for (const videoId of body.videoIds) await addToPlaylist(fetcher, token, made.id, videoId);
      if (body.videoIds.length) await syncPlaylistItems(prisma, fetcher, token, made.id);
      await log(user, made, "Made a playlist on YouTube");
      return { playlist: await withItems(made.id) };
    });
  });

  app.patch("/api/youtube/playlists/:playlistId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const playlist = await playlistFor(reply, z.object({ playlistId: remoteId }).parse(request.params).playlistId); if (!playlist) return;
    const body = details.partial().strict().parse(request.body || {});
    return onYouTube(reply, playlist.channel, async (token) => {
      await updatePlaylist(fetcher, token, playlist, body);
      await prisma.youTubePlaylist.update({ where: { id: playlist.id }, data: body });
      await log(user, playlist, "Changed a playlist on YouTube");
      return { playlist: await withItems(playlist.id) };
    });
  });

  app.delete("/api/youtube/playlists/:playlistId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const playlist = await playlistFor(reply, z.object({ playlistId: remoteId }).parse(request.params).playlistId); if (!playlist) return;
    return onYouTube(reply, playlist.channel, async (token) => {
      await deletePlaylist(fetcher, token, playlist.id).catch((error) => { if (!(error instanceof YouTubeApiError) || error.status !== 404) throw error; });
      await prisma.$transaction([prisma.projectSeries.updateMany({ where: { playlistId: playlist.id }, data: { playlistId: null } }), prisma.youTubePlaylist.delete({ where: { id: playlist.id } })]);
      await log(user, playlist, "Deleted a playlist on YouTube");
    });
  });

  app.post("/api/youtube/playlists/:playlistId/items", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const playlist = await playlistFor(reply, z.object({ playlistId: remoteId }).parse(request.params).playlistId); if (!playlist) return;
    const { videoIds } = z.object({ videoIds: z.array(ytId).min(1).max(50) }).strict().parse(request.body || {});
    return onYouTube(reply, playlist.channel, async (token) => {
      const inside = new Set((await prisma.youTubePlaylistItem.findMany({ where: { playlistId: playlist.id }, select: { videoId: true } })).map((item: any) => item.videoId));
      try { for (const videoId of videoIds) if (!inside.has(videoId)) await addToPlaylist(fetcher, token, playlist.id, videoId); }
      finally { await syncPlaylistItems(prisma, fetcher, token, playlist.id).catch(() => undefined); }
      await log(user, playlist, `Added ${videoIds.length === 1 ? "a video" : `${videoIds.length} videos`}`);
      return { playlist: await withItems(playlist.id) };
    });
  });

  app.patch("/api/youtube/playlists/:playlistId/items/:itemId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const params = z.object({ playlistId: remoteId, itemId: remoteId }).parse(request.params), { position } = z.object({ position: z.number().int().min(0).max(5000) }).strict().parse(request.body || {});
    const playlist = await playlistFor(reply, params.playlistId); if (!playlist) return;
    const item = await prisma.youTubePlaylistItem.findFirst({ where: { id: params.itemId, playlistId: playlist.id } });
    if (!item) return reply.code(404).send({ ok: false, code: "YOUTUBE_PLAYLIST_ITEM_NOT_FOUND", error: "That video isn't in the playlist anymore." });
    return onYouTube(reply, playlist.channel, async (token) => {
      try { await movePlaylistEntry(fetcher, token, item, position); }
      catch (error) { if (error instanceof YouTubeApiError && error.reason === "manualSortRequired") throw new YouTubeApiError("This playlist sorts itself. Set it to Manual in YouTube Studio to order it by hand.", 400, error.reason); throw error; }
      await syncPlaylistItems(prisma, fetcher, token, playlist.id);
      return { playlist: await withItems(playlist.id) };
    });
  });

  app.delete("/api/youtube/playlists/:playlistId/items/:itemId", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const params = z.object({ playlistId: remoteId, itemId: remoteId }).parse(request.params);
    const playlist = await playlistFor(reply, params.playlistId); if (!playlist) return;
    return onYouTube(reply, playlist.channel, async (token) => {
      await removePlaylistEntry(fetcher, token, params.itemId).catch((error) => { if (!(error instanceof YouTubeApiError) || error.status !== 404) throw error; });
      await syncPlaylistItems(prisma, fetcher, token, playlist.id);
      await log(user, playlist, "Took a video out");
      return { playlist: await withItems(playlist.id) };
    });
  });
}
