import { open, stat } from "node:fs/promises";
import { secureOutboundFetch } from "../../core/outbound-http.js";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import { videoDetails, YOUTUBE_OUTBOUND_HOSTS, YouTubeApiError, YouTubeReauthError, type Fetcher } from "./youtube-api.js";
import { channelAccessToken, googleFetch, readYouTubeConfig } from "./youtube-sync.js";
import { saveVideo } from "./youtube-live.js";
import { syncPlaylistItems } from "./youtube-playlists.js";
import { addToPlaylist, sendUploadPiece, setThumbnail, startUpload, type UploadDetails } from "./youtube-write.js";

/** Pieces have to be multiples of 256 KB. */
const PIECE_BYTES = 8 * 1024 * 1024;
const sessionPurpose = (id: string) => `youtube:upload:${id}`;

/** One piece on a slow line can take minutes. */
const uploadFetch: Fetcher = (url, init) => secureOutboundFetch(url, init, 10 * 60_000, { purpose: "YouTube upload", requireHttps: true, allowedHosts: YOUTUBE_OUTBOUND_HOSTS, maxRequestBytes: PIECE_BYTES + 1024, maxResponseBytes: 2 * 1024 * 1024 });

export type UploadRun = {
  /** The stored file behind a Library item, or null when it's gone. */
  resolveFile: (libraryItemId: string) => Promise<{ path: string; mimeType: string } | null>;
  thumbnailImage?: (libraryItemId: string) => Promise<Buffer | null>;
  lastAttempt?: boolean; signal?: AbortSignal; fetcher?: Fetcher; pieceBytes?: number; retryDelayMs?: number;
  onProgress?: (percent: number, message: string) => Promise<unknown>;
};

/**
 * Send a Library video to YouTube in pieces. Where it got to is stored after
 * each one, so a restart or a dropped connection carries on instead of starting over.
 */
export async function runYouTubeUpload(prisma: any, id: string, run: UploadRun) {
  const upload = await prisma.youTubeUpload.findUnique({ where: { id }, include: { channel: true } });
  if (!upload || ["done", "cancelled", "failed"].includes(upload.status)) return { skipped: true };
  const fetcher = run.fetcher || uploadFetch;
  const change = (data: Record<string, unknown>) => prisma.youTubeUpload.updateMany({ where: { id, status: { notIn: ["cancelled"] } }, data });
  const fail = async (message: string) => { await change({ status: "failed", error: message.slice(0, 300), encryptedSession: null, finishedAt: new Date() }); await notify(prisma, upload, null, message); return { failed: true }; };
  try {
    const config = await readYouTubeConfig(prisma);
    if (!config) return await fail("YouTube isn't set up.");
    const file = await run.resolveFile(upload.libraryItemId);
    if (!file) return await fail("The video is no longer in the Library.");
    const total = (await stat(file.path)).size;
    if (!total) return await fail("That file is empty.");
    let token = "", tokenAt = 0;
    const freshToken = async () => { if (Date.now() - tokenAt > 45 * 60_000) { token = await channelAccessToken(upload.channel, config, run.fetcher || googleFetch); tokenAt = Date.now(); } return token; };
    const { playlistIds = [], thumbnailItemId = null, firstComment = "", ...own } = JSON.parse(upload.detailsJson) as { playlistIds?: string[]; thumbnailItemId?: string | null; firstComment?: string };
    const details = { ...own, title: upload.title } as UploadDetails;
    const begin = async () => {
      const session = await startUpload(fetcher, await freshToken(), details, { size: total, mimeType: file.mimeType });
      await change({ encryptedSession: encryptSecuritySecret(sessionPurpose(id), session), sentBytes: 0n });
      return session;
    };
    await change({ status: "uploading", totalBytes: BigInt(total), error: null });
    let session: string, offset = 0, videoId: string | null = null;
    const held = upload.encryptedSession ? decryptSecuritySecret(sessionPurpose(id), upload.encryptedSession) : null;
    const resumed = held ? await sendUploadPiece(fetcher, held, total) : null;
    if (held && resumed && !("expired" in resumed)) { session = held; if ("videoId" in resumed) videoId = resumed.videoId; else offset = resumed.offset; }
    else session = await begin();
    const handle = await open(file.path, "r");
    try {
      let stumbles = 0;
      while (!videoId) {
        if (run.signal?.aborted) throw new Error("The server is shutting down.");
        const state = await prisma.youTubeUpload.findUnique({ where: { id }, select: { status: true } });
        if (!state || state.status === "cancelled") return { cancelled: true };
        const size = Math.min(run.pieceBytes || PIECE_BYTES, total - offset);
        const bytes = Buffer.alloc(size);
        const { bytesRead } = await handle.read(bytes, 0, size, offset);
        if (bytesRead !== size) return await fail("The file changed while it was uploading.");
        try {
          const step = await sendUploadPiece(fetcher, session, total, { offset, bytes });
          if ("expired" in step) { session = await begin(); offset = 0; }
          else if ("videoId" in step) videoId = step.videoId;
          else { if (step.offset <= offset) stumbles += 1; else stumbles = 0; offset = step.offset; }
          if (stumbles >= 5) throw new Error("YouTube stopped accepting the upload.");
        } catch (error) {
          // A refusal won't change by asking again; a dropped line or a busy server will.
          if (error instanceof YouTubeReauthError || (error instanceof YouTubeApiError && error.status < 500 && error.status !== 429)) throw error;
          stumbles += 1;
          if (stumbles >= 5) throw error;
          await new Promise((resolve) => setTimeout(resolve, (run.retryDelayMs ?? 2_000) * 2 ** stumbles));
          const where = await sendUploadPiece(fetcher, session, total);
          if ("videoId" in where) videoId = where.videoId; else if ("offset" in where) offset = where.offset; else { session = await begin(); offset = 0; }
        }
        await change({ sentBytes: BigInt(videoId ? total : offset) });
        await run.onProgress?.(Math.min(98, Math.round((offset / total) * 100)), `Uploading ${upload.title}`);
      }
    } finally { await handle.close(); }
    // It's on YouTube from here on: nothing below may turn that into a failure or a second upload.
    await change({ status: "done", videoId, sentBytes: BigInt(total), encryptedSession: null, finishedAt: new Date() });
    try { for (const video of await videoDetails(run.fetcher || googleFetch, await freshToken(), [videoId])) await saveVideo(prisma, upload.channelId, video, { projectId: upload.projectId, ...(firstComment ? { firstComment } : {}) }); } catch { /* The next hourly check finds it. */ }
    const missed: string[] = [], google = run.fetcher || googleFetch;
    if (thumbnailItemId) try {
      const image = await run.thumbnailImage?.(thumbnailItemId);
      if (!image) throw new Error("The picture is gone.");
      const url = await setThumbnail(google, await freshToken(), videoId, image, "image/jpeg");
      if (url) await prisma.youTubeVideo.updateMany({ where: { videoId }, data: { thumbnailUrl: `${url.split("?")[0]}?v=${Date.now()}` } });
    } catch { missed.push("thumbnail"); }
    for (const playlistId of playlistIds) try { await addToPlaylist(google, await freshToken(), playlistId, videoId); await syncPlaylistItems(prisma, google, await freshToken(), playlistId); } catch { missed.push("playlist"); break; }
    await notify(prisma, upload, videoId, null, missed);
    return { videoId };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The upload failed.";
    if (run.lastAttempt || error instanceof YouTubeReauthError || (error instanceof YouTubeApiError && error.status < 500 && error.status !== 429)) return fail(message);
    await change({ error: message.slice(0, 300) });
    throw error;
  }
}

async function notify(prisma: any, upload: any, videoId: string | null, problem: string | null, missed: string[] = []) {
  if (!upload.createdById) return;
  await prisma.notificationInboxItem.create({ data: {
    userId: upload.createdById, category: "activity", priority: problem ? "high" : "normal", title: (problem ? `Upload failed: ${upload.title}` : `On YouTube: ${upload.title}`).slice(0, 200),
    message: problem ? problem.slice(0, 1000) : missed.length ? `It's up, but the ${missed.join(" and ")} didn't go through. Set ${missed.length > 1 ? "them" : "it"} on the video's page.` : "YouTube may still be processing the higher resolutions.", entityType: videoId ? "youtube_video" : "youtube_channel", entityId: videoId || upload.channelId, tool: "youtube", signal: "youtube_upload", groupKey: `youtube-upload:${upload.id}`,
  } }).catch(() => undefined);
}
