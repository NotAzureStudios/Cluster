import { YouTubeApiError, YouTubeReauthError, YouTubeScopeError, type Fetcher } from "./youtube-api.js";
import { channelAccessToken, googleFetch, readYouTubeConfig } from "./youtube-sync.js";

const RECONNECT = { ok: false, code: "YOUTUBE_WRITE_ACCESS", error: "Reconnect the channel to let Cluster make changes on YouTube." };

/** Looking things up for a request, and running something against the channel on YouTube. */
export function createYouTubeCaller({ prisma, authorization, fetcher = googleFetch }: { prisma: any; authorization: any; fetcher?: Fetcher }) {
  /** Answers plainly when Google refuses. */
  async function onYouTube(reply: any, channel: any, work: (token: string) => Promise<unknown>, writes = true) {
    if (writes && !channel.canWrite) return reply.code(409).send(RECONNECT);
    try {
      const config = await readYouTubeConfig(prisma);
      if (!config) return reply.code(409).send({ ok: false, code: "YOUTUBE_NOT_CONFIGURED", error: "Set up the YouTube connection first." });
      const result = await work(await channelAccessToken(channel, config, fetcher));
      reply.header("Cache-Control", "no-store");
      return reply.sent ? undefined : { ok: true, ...(result as object || {}) };
    } catch (error) {
      if (error instanceof YouTubeScopeError) {
        if (writes) await prisma.youTubeChannel.update({ where: { id: channel.id }, data: { canWrite: false } });
        return reply.code(409).send(RECONNECT);
      }
      if (error instanceof YouTubeReauthError) return reply.code(409).send({ ok: false, code: "YOUTUBE_REAUTH_REQUIRED", error: error.message });
      if (error instanceof YouTubeApiError) return reply.code(422).send({ ok: false, code: "YOUTUBE_API_ERROR", error: error.message });
      if ((error as any)?.statusCode) throw error;
      // Not a 5xx: Cluster is fine, and those replies lose their message on the way out.
      return reply.code(424).send({ ok: false, code: "YOUTUBE_UNREACHABLE", error: "Couldn't reach YouTube. Try again shortly." });
    }
  }
  const found = (reply: any, row: any, code: string) => { if (!row) reply.code(404).send({ ok: false, code }); return row; };
  return {
    fetcher, onYouTube,
    tool: (request: any, reply: any, level: "view" | "edit" | "manage") => authorization.requireTool(request, reply, "youtube", level),
    videoFor: async (reply: any, videoId: string) => found(reply, await prisma.youTubeVideo.findUnique({ where: { videoId }, include: { channel: true } }), "YOUTUBE_VIDEO_NOT_FOUND"),
    channelFor: async (reply: any, channelId: string) => found(reply, await prisma.youTubeChannel.findUnique({ where: { id: channelId } }), "YOUTUBE_CHANNEL_NOT_FOUND"),
    commentFor: async (reply: any, id: string) => found(reply, await prisma.youTubeComment.findUnique({ where: { id }, include: { channel: true } }), "YOUTUBE_COMMENT_NOT_FOUND"),
  };
}
