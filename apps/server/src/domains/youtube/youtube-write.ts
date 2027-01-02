import { randomUUID } from "node:crypto";
import { bearer, count, googleJson, YouTubeApiError, type Fetcher } from "./youtube-api.js";

/** Changing things on YouTube. Every call needs a grant with YOUTUBE_WRITE_SCOPE. */
const DATA = "https://www.googleapis.com/youtube/v3";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3";
const send = (token: string, method: string, body?: unknown): RequestInit => ({
  method, headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

/* ---- Video details ------------------------------------------------------ */

export type VideoDetails = {
  videoId: string; title: string; description: string; tags: string[]; categoryId: string; privacyStatus: string; publishAt: string | null;
  madeForKids: boolean | null; embeddable: boolean; license: string; syntheticMedia: boolean; paidPromotion: boolean;
};
export type VideoPatch = Partial<Omit<VideoDetails, "videoId" | "madeForKids">> & { madeForKids?: boolean };

/** The video as YouTube has it now. */
export async function videoResource(fetcher: Fetcher, token: string, videoId: string): Promise<any> {
  const body = await googleJson(fetcher, `${DATA}/videos?${new URLSearchParams({ part: "snippet,status,paidProductPlacementDetails", id: videoId })}`, bearer(token));
  if (!body.items?.[0]) throw new YouTubeApiError("YouTube no longer has this video.", 404, "videoNotFound");
  return body.items[0];
}

export function parseDetails(item: any): VideoDetails {
  const status = item?.status || {}, snippet = item?.snippet || {};
  return {
    videoId: String(item.id), title: String(snippet.title || ""), description: String(snippet.description || ""), tags: Array.isArray(snippet.tags) ? snippet.tags.map(String) : [],
    categoryId: String(snippet.categoryId || "22"), privacyStatus: String(status.privacyStatus || "private"), publishAt: status.publishAt || null,
    madeForKids: typeof status.selfDeclaredMadeForKids === "boolean" ? status.selfDeclaredMadeForKids : typeof status.madeForKids === "boolean" ? status.madeForKids : null,
    embeddable: status.embeddable !== false, license: String(status.license || "youtube"), syntheticMedia: status.containsSyntheticMedia === true,
    paidPromotion: item?.paidProductPlacementDetails?.hasPaidProductPlacement === true,
  };
}

/**
 * The update to send. YouTube clears any writable field left out of a part
 * that's sent, so only parts with a change go, filled in from the live video.
 */
export function videoUpdate(item: any, patch: VideoPatch) {
  const body: any = { id: item.id };
  const parts: string[] = [];
  const has = (...keys: Array<keyof VideoPatch>) => keys.some((key) => patch[key] !== undefined);
  if (has("title", "description", "tags", "categoryId")) {
    const { title, description, tags, categoryId, defaultLanguage, defaultAudioLanguage } = item.snippet || {};
    parts.push("snippet");
    body.snippet = {
      title: patch.title ?? title, description: patch.description ?? description ?? "", tags: patch.tags ?? tags ?? [], categoryId: patch.categoryId ?? categoryId ?? "22",
      ...(defaultLanguage ? { defaultLanguage } : {}), ...(defaultAudioLanguage ? { defaultAudioLanguage } : {}),
    };
  }
  if (has("privacyStatus", "publishAt", "madeForKids", "embeddable", "license", "syntheticMedia")) {
    const current = item.status || {};
    if (patch.publishAt && current.privacyStatus !== "private") throw new YouTubeApiError("Only a private video that's never been public can be scheduled.", 400, "invalidPublishAt");
    // Scheduling keeps it private until then; making it public or unlisted drops the schedule.
    const privacyStatus = patch.publishAt ? "private" : patch.privacyStatus ?? current.privacyStatus;
    const publishAt = privacyStatus !== "private" ? null : patch.publishAt === undefined ? current.publishAt : patch.publishAt;
    const madeForKids = patch.madeForKids ?? current.selfDeclaredMadeForKids;
    parts.push("status");
    body.status = {
      privacyStatus, ...(publishAt ? { publishAt } : {}), license: patch.license ?? current.license ?? "youtube", embeddable: patch.embeddable ?? current.embeddable ?? true,
      publicStatsViewable: current.publicStatsViewable ?? true, ...(madeForKids === undefined ? {} : { selfDeclaredMadeForKids: madeForKids }),
      containsSyntheticMedia: patch.syntheticMedia ?? current.containsSyntheticMedia ?? false,
    };
  }
  if (has("paidPromotion")) { parts.push("paidProductPlacementDetails"); body.paidProductPlacementDetails = { hasPaidProductPlacement: patch.paidPromotion }; }
  return { parts, body };
}

export async function updateVideo(fetcher: Fetcher, token: string, videoId: string, patch: VideoPatch): Promise<VideoDetails> {
  const current = await videoResource(fetcher, token, videoId);
  const { parts, body } = videoUpdate(current, patch);
  if (!parts.length) return parseDetails(current);
  const updated = await googleJson(fetcher, `${DATA}/videos?part=${parts.join(",")}`, send(token, "PUT", body));
  return parseDetails({ ...current, ...updated, id: videoId });
}

/** Categories a video can be filed under. */
export async function videoCategories(fetcher: Fetcher, token: string): Promise<Array<{ id: string; title: string }>> {
  const body = await googleJson(fetcher, `${DATA}/videoCategories?part=snippet&regionCode=US`, bearer(token));
  return (body.items || []).filter((item: any) => item?.snippet?.assignable).map((item: any) => ({ id: String(item.id), title: String(item.snippet.title) }));
}

/** JPEG or PNG, up to 2 MB. Returns the new thumbnail's address. */
export async function setThumbnail(fetcher: Fetcher, token: string, videoId: string, image: Buffer, mimeType: string): Promise<string | null> {
  const body = await googleJson(fetcher, `${UPLOAD}/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
    { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": mimeType }, body: image as unknown as BodyInit });
  const sizes = body.items?.[0] || {};
  return (sizes.medium || sizes.high || sizes.default)?.url || null;
}

/* ---- Comments ----------------------------------------------------------- */

export type ReplyInfo = { id: string; authorName: string; authorAvatarUrl: string | null; own: boolean; text: string; likeCount: number; publishedAt: string };
const parseReply = (item: any, ownChannel: string): ReplyInfo => ({
  id: String(item.id), authorName: String(item.snippet?.authorDisplayName || "Someone").slice(0, 200), authorAvatarUrl: item.snippet?.authorProfileImageUrl || null,
  own: item.snippet?.authorChannelId?.value === ownChannel, text: String(item.snippet?.textOriginal || item.snippet?.textDisplay || "").slice(0, 10_000),
  likeCount: count(item.snippet?.likeCount), publishedAt: String(item.snippet?.publishedAt || ""),
});

export async function commentReplies(fetcher: Fetcher, token: string, parentId: string, ownChannel: string) {
  const body = await googleJson(fetcher, `${DATA}/comments?${new URLSearchParams({ part: "snippet", parentId, maxResults: "100", textFormat: "plainText" })}`, bearer(token));
  return ((body.items || []) as any[]).map((item) => parseReply(item, ownChannel)).sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
}

export async function replyToComment(fetcher: Fetcher, token: string, parentId: string, text: string, ownChannel: string) {
  return parseReply(await googleJson(fetcher, `${DATA}/comments?part=snippet`, send(token, "POST", { snippet: { parentId, textOriginal: text } })), ownChannel);
}

/** A comment of the channel's own under a video. Apps can't pin it. */
export async function leaveComment(fetcher: Fetcher, token: string, channelId: string, videoId: string, text: string) {
  await googleJson(fetcher, `${DATA}/commentThreads?part=snippet`, send(token, "POST", { snippet: { channelId, videoId, topLevelComment: { snippet: { textOriginal: text } } } }));
}

/** Hide (rejected) or show again (published). Hiding a comment hides its replies too. */
export async function moderateComment(fetcher: Fetcher, token: string, commentId: string, status: "rejected" | "published", ban = false) {
  const params = new URLSearchParams({ id: commentId, moderationStatus: status, ...(ban && status === "rejected" ? { banAuthor: "true" } : {}) });
  await googleJson(fetcher, `${DATA}/comments/setModerationStatus?${params}`, send(token, "POST"));
}

/** Only the channel's own replies: YouTube lets other people's comments be hidden, not deleted. */
export async function deleteComment(fetcher: Fetcher, token: string, commentId: string) {
  await googleJson(fetcher, `${DATA}/comments?id=${encodeURIComponent(commentId)}`, send(token, "DELETE"));
}

/* ---- Playlists ---------------------------------------------------------- */

export type PlaylistInfo = { id: string; title: string; privacyStatus: string; count: number };

export async function createPlaylist(fetcher: Fetcher, token: string, title: string, privacyStatus: string, description = ""): Promise<PlaylistInfo> {
  const item = await googleJson(fetcher, `${DATA}/playlists?part=snippet,status`, send(token, "POST", { snippet: { title, description }, status: { privacyStatus } }));
  return { id: String(item.id), title, privacyStatus, count: 0 };
}

/** The video's entries in a playlist; empty when it isn't in it. */
export async function playlistEntries(fetcher: Fetcher, token: string, playlistId: string, videoId: string): Promise<string[]> {
  const body = await googleJson(fetcher, `${DATA}/playlistItems?${new URLSearchParams({ part: "id", playlistId, videoId, maxResults: "50" })}`, bearer(token));
  return (body.items || []).map((item: any) => String(item.id));
}

export async function addToPlaylist(fetcher: Fetcher, token: string, playlistId: string, videoId: string) {
  await googleJson(fetcher, `${DATA}/playlistItems?part=snippet`, send(token, "POST", { snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } }));
}

export async function removePlaylistEntry(fetcher: Fetcher, token: string, entryId: string) {
  await googleJson(fetcher, `${DATA}/playlistItems?id=${encodeURIComponent(entryId)}`, send(token, "DELETE"));
}

export type PlaylistPatch = { title?: string; description?: string; privacyStatus?: string };
/** YouTube clears what's left out, so the current text goes along. */
export async function updatePlaylist(fetcher: Fetcher, token: string, current: { id: string; title: string; description: string; privacyStatus: string }, patch: PlaylistPatch) {
  const next = { ...current, ...patch };
  await googleJson(fetcher, `${DATA}/playlists?part=snippet,status`, send(token, "PUT", { id: current.id, snippet: { title: next.title, description: next.description }, status: { privacyStatus: next.privacyStatus } }));
  return next;
}
export async function deletePlaylist(fetcher: Fetcher, token: string, playlistId: string) { await googleJson(fetcher, `${DATA}/playlists?id=${encodeURIComponent(playlistId)}`, send(token, "DELETE")); }
/** Works on playlists sorted by hand; others keep their own order. */
export async function movePlaylistEntry(fetcher: Fetcher, token: string, entry: { id: string; playlistId: string; videoId: string }, position: number) {
  await googleJson(fetcher, `${DATA}/playlistItems?part=snippet`, send(token, "PUT", { id: entry.id, snippet: { playlistId: entry.playlistId, resourceId: { kind: "youtube#video", videoId: entry.videoId }, position } }));
}

/* ---- Captions ----------------------------------------------------------- */

export type CaptionInfo = { id: string; language: string; name: string; automatic: boolean; draft: boolean };

export async function captionTracks(fetcher: Fetcher, token: string, videoId: string): Promise<CaptionInfo[]> {
  const body = await googleJson(fetcher, `${DATA}/captions?${new URLSearchParams({ part: "snippet", videoId })}`, bearer(token));
  return (body.items || []).map((item: any) => ({ id: String(item.id), language: String(item.snippet?.language || ""), name: String(item.snippet?.name || ""),
    automatic: String(item.snippet?.trackKind).toLowerCase() === "asr", draft: item.snippet?.isDraft === true }));
}

/** A caption file as YouTube has it: each line with when it's said. Costs 200 units. */
export async function captionLines(fetcher: Fetcher, token: string, captionId: string): Promise<Array<{ at: number; text: string }>> {
  const response = await fetcher(`${DATA}/captions/${encodeURIComponent(captionId)}?tfmt=srt`, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) await googleJson(async () => response, DATA);
  return parseCaptionLines(await response.text());
}
export function parseCaptionLines(text: string) {
  const lines: Array<{ at: number; text: string }> = [];
  for (const block of text.replace(/\r/g, "").split(/\n{2,}/)) {
    const time = /(\d{1,2}):(\d{2}):(\d{2})[.,](\d{3})\s*-->/.exec(block);
    if (!time) continue;
    const said = block.slice(block.indexOf("\n", time.index) + 1).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
    if (said) lines.push({ at: Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]) + Number(time[4]) / 1000, text: said });
  }
  return lines;
}

export async function addCaptions(fetcher: Fetcher, token: string, input: { videoId: string; language: string; name: string; text: string }) {
  const boundary = `cluster-${randomUUID()}`;
  const body = [`--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify({ snippet: { videoId: input.videoId, language: input.language, name: input.name, isDraft: false } }),
    `--${boundary}`, "Content-Type: application/octet-stream", "", input.text, `--${boundary}--`, ""].join("\r\n");
  await googleJson(fetcher, `${UPLOAD}/captions?part=snippet&uploadType=multipart`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` }, body });
}

export async function removeCaptions(fetcher: Fetcher, token: string, captionId: string) {
  await googleJson(fetcher, `${DATA}/captions?id=${encodeURIComponent(captionId)}`, send(token, "DELETE"));
}

/* ---- Uploading a video -------------------------------------------------- */

export type UploadDetails = VideoPatch & { title: string; notifySubscribers?: boolean };

/** Open a resumable upload. The address it returns takes the file in pieces and survives a restart. */
export async function startUpload(fetcher: Fetcher, token: string, input: UploadDetails, file: { size: number; mimeType: string }) {
  const { notifySubscribers = true, ...details } = input;
  // An upload starts private, so a schedule is allowed.
  const { parts, body } = videoUpdate({ snippet: {}, status: { privacyStatus: "private" } }, { privacyStatus: "private", ...details });
  delete body.id;
  const response = await fetcher(`${UPLOAD}/videos?${new URLSearchParams({ uploadType: "resumable", part: parts.join(","), notifySubscribers: String(notifySubscribers) })}`, {
    method: "POST", body: JSON.stringify(body),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Length": String(file.size), "X-Upload-Content-Type": file.mimeType },
  });
  const session = response.headers.get("location");
  if (response.ok && session) return session;
  await googleJson(async () => response, UPLOAD);
  throw new YouTubeApiError("YouTube didn't open the upload.", 502, "no_session");
}

export type UploadStep = { offset: number } | { videoId: string } | { expired: true };

/** Send a piece; without one, ask how much YouTube already has. */
export async function sendUploadPiece(fetcher: Fetcher, session: string, total: number, piece?: { offset: number; bytes: Buffer }): Promise<UploadStep> {
  const range = piece ? `bytes ${piece.offset}-${piece.offset + piece.bytes.length - 1}/${total}` : `bytes */${total}`;
  const response = await fetcher(session, { method: "PUT", headers: { "Content-Range": range }, ...(piece ? { body: piece.bytes as unknown as BodyInit } : {}) });
  if (response.status === 308) {
    const held = /bytes=0-(\d+)/.exec(response.headers.get("range") || "");
    return { offset: held ? Number(held[1]) + 1 : 0 };
  }
  if (response.status === 404 || response.status === 410) return { expired: true };
  const body = await googleJson(async () => response, UPLOAD);
  if (!body.id) throw new YouTubeApiError("YouTube didn't confirm the upload.", 502, "no_video");
  return { videoId: String(body.id) };
}
