import { z } from "zod";
import { median, YouTubeApiError, YouTubeReauthError, type Fetcher } from "./youtube-api.js";
import { createYouTubeCaller } from "./youtube-caller.js";
import { chapterCheck } from "./youtube-rules.js";
import { syncPlaylistItems } from "./youtube-playlists.js";
import { channelAccessToken, googleFetch, readYouTubeConfig } from "./youtube-sync.js";
import { recordTitleChange } from "./youtube-variants.js";
import { addToPlaylist, parseDetails, updateVideo, videoResource, type VideoPatch } from "./youtube-write.js";

/** The same change on many videos. */
const noAngles = (value: string) => !/[<>]/.test(value), text = (max: number) => z.string().max(max).refine(noAngles, "YouTube doesn't allow < or >.");
export const bulkOps = z.object({
  /** In the description. Nothing to put in its place takes it out. */
  replace: z.object({ find: text(5000).min(1), with: text(5000) }).strict().optional(),
  append: text(3000).min(1).optional(), prepend: text(3000).min(1).optional(),
  addTags: z.array(text(100).min(1)).max(60).optional(), removeTags: z.array(text(100).min(1)).max(60).optional(),
  categoryId: z.string().regex(/^\d{1,4}$/).optional(), privacyStatus: z.enum(["public", "unlisted", "private"]).optional(), paidPromotion: z.boolean().optional(), embeddable: z.boolean().optional(),
  playlistId: z.string().regex(/^[A-Za-z0-9_-]{2,200}$/).optional(),
}).strict().refine((ops) => Object.keys(ops).length > 0, "Pick something to change.");
export type BulkOps = z.infer<typeof bulkOps>;
type Now = { description: string; tags: string[]; categoryId?: string; privacyStatus: string | null; paidPromotion?: boolean; embeddable?: boolean };
const tagLength = (tags: string[]) => tags.reduce((total, tag) => total + tag.length + (tag.includes(" ") ? 2 : 0), 0) + Math.max(0, tags.length - 1);

/** What changes on one video, and why it can't when it can't. */
export function bulkPatch(now: Now, ops: BulkOps): { patch: VideoPatch; problem?: string } {
  const patch: VideoPatch = {};
  let description = now.description;
  if (ops.replace) description = description.split(ops.replace.find).join(ops.replace.with);
  if (ops.prepend && !description.startsWith(ops.prepend)) description = `${ops.prepend}\n\n${description}`.trim();
  if (ops.append && !description.trimEnd().endsWith(ops.append.trimEnd())) description = `${description.trimEnd()}\n\n${ops.append}`.trim();
  if (description !== now.description) patch.description = description;
  if (ops.addTags || ops.removeTags) {
    const gone = new Set((ops.removeTags || []).map((tag) => tag.toLowerCase())), tags = now.tags.filter((tag) => !gone.has(tag.toLowerCase()));
    for (const tag of ops.addTags || []) if (!tags.some((other) => other.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    if (tags.join("\n") !== now.tags.join("\n")) patch.tags = tags;
  }
  for (const key of ["categoryId", "privacyStatus", "paidPromotion", "embeddable"] as const) if (ops[key] !== undefined && ops[key] !== now[key]) (patch as any)[key] = ops[key];
  const problem = Buffer.byteLength(patch.description || "", "utf8") > 5000 ? "The description would be over 5,000 characters." : tagLength(patch.tags || []) > 500 ? "The tags would be over 500 characters." : undefined;
  return { patch, problem };
}

type Item = { videoId: string; title: string; ops?: BulkOps; patch?: VideoPatch; expect?: VideoPatch; before?: VideoPatch; after?: VideoPatch; status: "waiting" | "done" | "same" | "failed"; error?: string };
const parseItems = (value: string): Item[] => { try { const list = JSON.parse(value); return Array.isArray(list) ? list : []; } catch { return []; } };
const pick = (details: any, patch: VideoPatch) => Object.fromEntries(Object.keys(patch).map((key) => [key, details[key]])) as VideoPatch;
const same = (one: unknown, two: unknown) => JSON.stringify(one) === JSON.stringify(two);

/** One video after another, noting each as it goes so a restart carries on. */
export async function runBulkEdit(prisma: any, editId: string, options: { fetcher?: Fetcher; signal?: AbortSignal; onProgress?: (percent: number, message: string) => Promise<unknown> } = {}) {
  const edit = await prisma.youTubeBulkEdit.findUnique({ where: { id: editId }, include: { channel: true } });
  if (!edit || !["queued", "running"].includes(edit.status)) return { skipped: true };
  const fetcher = options.fetcher || googleFetch, items = parseItems(edit.items), config = await readYouTubeConfig(prisma);
  if (!config) throw new Error("YouTube isn't set up.");
  await prisma.youTubeBulkEdit.updateMany({ where: { id: editId, status: "queued" }, data: { status: "running" } });
  const save = (data: Record<string, unknown> = {}) => prisma.youTubeBulkEdit.update({ where: { id: editId }, data: { items: JSON.stringify(items), ...data } });
  const touched = new Set<string>();
  let token = await channelAccessToken(edit.channel, config, fetcher), tokenAt = Date.now(), stopped = "";
  for (const [index, item] of items.entries()) {
    if (item.status !== "waiting") continue;
    if (options.signal?.aborted) throw new Error("The server is shutting down.");
    if ((await prisma.youTubeBulkEdit.findUnique({ where: { id: editId }, select: { status: true } }))?.status === "stopped") return { stopped: true };
    if (Date.now() - tokenAt > 45 * 60_000) { token = await channelAccessToken(edit.channel, config, fetcher); tokenAt = Date.now(); }
    try {
      const details = parseDetails(await videoResource(fetcher, token, item.videoId));
      // Undoing leaves alone whatever someone has changed since.
      const planned = item.ops ? bulkPatch(details, item.ops) : { patch: Object.fromEntries(Object.entries(item.patch || {}).filter(([key]) => same((details as any)[key], (item.expect as any)?.[key]))) as VideoPatch, problem: undefined };
      if (planned.problem) throw new YouTubeApiError(planned.problem, 400, "invalid");
      const changes = Object.keys(planned.patch).length > 0;
      if (changes) {
        const updated = await updateVideo(fetcher, token, item.videoId, planned.patch);
        item.before = pick(details, planned.patch); item.after = pick(updated, planned.patch);
        if (planned.patch.title) await recordTitleChange(prisma, await prisma.youTubeVideo.findUnique({ where: { videoId: item.videoId } }), details.title, updated.title);
        await prisma.youTubeVideo.updateMany({ where: { videoId: item.videoId }, data: { description: updated.description, tags: JSON.stringify(updated.tags), privacyStatus: updated.privacyStatus, publishAt: updated.publishAt ? new Date(updated.publishAt) : null } });
      }
      const playlistId = item.ops?.playlistId, inside = playlistId ? await prisma.youTubePlaylistItem.count({ where: { playlistId, videoId: item.videoId } }) : 1;
      if (playlistId && !inside) { await addToPlaylist(fetcher, token, playlistId, item.videoId); touched.add(playlistId); }
      item.status = changes || !inside ? "done" : "same";
    } catch (error) {
      if (error instanceof YouTubeReauthError) { stopped = error.message; }
      else if (error instanceof YouTubeApiError && error.status < 500) { item.status = "failed"; item.error = error.message; if (error.reason === "quotaExceeded") { item.status = "waiting"; item.error = undefined; stopped = "YouTube's daily allowance ran out. Start it again tomorrow to do the rest."; } }
      else throw error;
    }
    await save(); await options.onProgress?.(Math.round(((index + 1) / items.length) * 98), `${edit.label}: ${index + 1} of ${items.length}`);
    if (stopped) break;
  }
  for (const playlistId of touched) await syncPlaylistItems(prisma, fetcher, token, playlistId).catch(() => undefined);
  await save({ status: stopped ? "stopped" : "done", finishedAt: new Date() });
  return { done: items.filter((item) => item.status === "done").length, stopped };
}

const parseTags = (value: unknown): string[] => { try { const tags = JSON.parse(String(value || "[]")); return Array.isArray(tags) ? tags.map(String) : []; } catch { return []; } };
type Checked = { videoId: string; title: string; thumbnailUrl: string | null; views: number; detail: string };
export type CheckGroup = { key: string; label: string; why: string; videos: Checked[] };

/** What's missing across the channel, most watched first. */
export function channelCheckup(videos: any[], inPlaylist: Set<string>, blocks: Array<{ name: string; text: string }>): CheckGroup[] {
  const rows = videos.filter((video) => video.privacyStatus !== "private" || video.publishAt).map((video) => ({ ...video, tagList: parseTags(video.tags), description: video.description || "", views: Number(video.views), long: Number(video.durationSeconds || 0) > 180 })).sort((a, b) => b.views28d - a.views28d || b.views - a.views);
  const shown = rows.filter((video) => video.long && video.impressions28d >= 1000 && video.ctr28d > 0), usual = shown.length >= 5 ? median(shown.map((video) => video.ctr28d)) : 0;
  const group = (key: string, label: string, why: string, test: (video: any) => string | null): CheckGroup => ({ key, label, why, videos: rows.flatMap((video) => { const detail = test(video); return detail == null ? [] : [{ videoId: video.videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, views: video.views, detail }]; }) });
  return [
    group("clicks", "Shown a lot, clicked less", "Try another title or thumbnail.", (video) => usual && shown.includes(video) && video.ctr28d < usual * 0.7 ? `${video.ctr28d.toFixed(1)}% click it. Your usual is ${usual.toFixed(1)}%.` : null),
    group("chapters", "No chapters", "Long videos are easier to watch in parts.", (video) => { if (!video.long) return null; const check = chapterCheck(video.description, video.durationSeconds); return check.state === "fail" || check.state === "warn" ? check.detail : null; }),
    group("playlist", "Not in a playlist", "Playlists keep people watching.", (video) => inPlaylist.has(video.videoId) ? null : ""),
    group("tags", "No tags", "They help with words people misspell.", (video) => video.tagList.length ? null : ""),
    group("description", "Hardly any description", "The first lines show in search.", (video) => video.description.trim().length < 80 ? video.description.trim() ? `${video.description.trim().length} characters.` : "Empty." : null),
    ...(blocks.length ? [group("links", "None of your links", "None of your link blocks are in it.", (video) => blocks.some((block) => video.description.includes(block.text)) ? null : "")] : []),
    group("captions", "Only automatic captions", "Your own read better.", (video) => video.long && video.hasCaptions === false ? "" : null),
  ].filter((entry) => entry.videos.length);
}

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), ytId = z.string().regex(/^[A-Za-z0-9_-]{6,20}$/);
const summary = (edit: any) => { const items = parseItems(edit.items), by = (status: string) => items.filter((item) => item.status === status).length;
  return { id: edit.id, label: edit.label, status: edit.status, total: items.length, done: by("done"), same: by("same"), failed: items.filter((item) => item.status === "failed").map(({ videoId, title, error }) => ({ videoId, title, error })), waiting: by("waiting"), canUndo: !edit.undoOfId && ["done", "stopped"].includes(edit.status) && items.some((item) => item.before), createdAt: edit.createdAt, finishedAt: edit.finishedAt }; };

export function createBulkEdits({ prisma, enqueue }: { prisma: any; enqueue: (editId: string, userId: string) => Promise<unknown> }) {
  return {
    async start(channelId: string, label: string, videos: Array<{ videoId: string; title: string }>, ops: BulkOps, userId: string) {
      const edit = await prisma.youTubeBulkEdit.create({ data: { channelId, label: label.slice(0, 160), items: JSON.stringify(videos.map(({ videoId, title }) => ({ videoId, title, ops, status: "waiting" }))), createdById: userId } });
      await enqueue(edit.id, userId);
      return summary(edit);
    },
  };
}

export function registerBulkEditRoutes(deps: { app: any; prisma: any; authorization: any; logActivity: (input: any) => Promise<unknown>; enqueue: (editId: string, userId: string) => Promise<unknown>; fetcher?: Fetcher }) {
  const { app, prisma, enqueue } = deps, { tool, channelFor } = createYouTubeCaller(deps), edits = createBulkEdits({ prisma, enqueue });
  const body = z.object({ videoIds: z.array(ytId).min(1, "Pick some videos.").max(200, "200 videos at a time."), ops: bulkOps, label: z.string().trim().max(160).default("Changed videos") }).strict();

  app.get("/api/youtube/channels/:channelId/checkup", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const [videos, entries, blocks] = await Promise.all([prisma.youTubeVideo.findMany({ where: { channelId }, take: 500, orderBy: { publishedAt: "desc" } }), prisma.youTubePlaylistItem.findMany({ where: { playlist: { channelId } }, select: { videoId: true } }), prisma.channelLinkBlock.findMany({ where: { channelId } })]);
    reply.header("Cache-Control", "no-store");
    return { ok: true, videos: videos.length, groups: channelCheckup(videos, new Set(entries.map((entry: any) => entry.videoId)), blocks) };
  });

  // What would change, from what Cluster has. Nothing is sent.
  app.post("/api/youtube/channels/:channelId/edits/preview", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "manage"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params), { videoIds, ops } = body.parse(request.body || {});
    const videos = await prisma.youTubeVideo.findMany({ where: { channelId, videoId: { in: videoIds } } }), inside = new Set(ops.playlistId ? (await prisma.youTubePlaylistItem.findMany({ where: { playlistId: ops.playlistId, videoId: { in: videoIds } }, select: { videoId: true } })).map((item: any) => item.videoId) : []);
    return { ok: true, videos: videos.map((video: any) => {
      const now = { description: video.description || "", tags: parseTags(video.tags), privacyStatus: video.privacyStatus }, { patch, problem } = bulkPatch(now, ops);
      return { videoId: video.videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, problem: problem || null, changes: [...Object.entries(patch).map(([field, after]) => ({ field, before: (now as any)[field] ?? null, after })), ...(ops.playlistId && !inside.has(video.videoId) ? [{ field: "playlist", before: null, after: ops.playlistId }] : [])] };
    }) };
  });

  app.get("/api/youtube/channels/:channelId/edits", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    reply.header("Cache-Control", "no-store");
    return { ok: true, edits: (await prisma.youTubeBulkEdit.findMany({ where: { channelId, createdAt: { gt: new Date(Date.now() - 30 * 86_400_000) } }, orderBy: { createdAt: "desc" }, take: 20 })).map(summary) };
  });

  app.post("/api/youtube/channels/:channelId/edits", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params), { videoIds, ops, label } = body.parse(request.body || {});
    const channel = await channelFor(reply, channelId); if (!channel) return;
    if (!channel.canWrite) return reply.code(409).send({ ok: false, code: "YOUTUBE_WRITE_ACCESS", error: "Reconnect the channel to let Cluster make changes on YouTube." });
    if (await prisma.youTubeBulkEdit.count({ where: { channelId, status: { in: ["queued", "running"] } } })) return reply.code(409).send({ ok: false, code: "YOUTUBE_EDIT_RUNNING", error: "Another change is still going through. Wait for it to finish." });
    const videos = await prisma.youTubeVideo.findMany({ where: { channelId, videoId: { in: videoIds } }, select: { videoId: true, title: true } });
    await deps.logActivity({ userId: user.id, type: "updated", entityType: "youtube_channel", entityId: channelId, title: channel.internalName || channel.title, message: `${label} (${videos.length} video${videos.length === 1 ? "" : "s"})`, metadata: { notifyInbox: false } }).catch(() => undefined);
    return { ok: true, edit: await edits.start(channelId, label, videos, ops, user.id) };
  });

  app.post("/api/youtube/edits/:editId/:action", async (request: any, reply: any) => {
    const user = await tool(request, reply, "manage"); if (!user) return;
    const { editId, action } = z.object({ editId: id, action: z.enum(["stop", "resume", "undo"]) }).parse(request.params);
    const edit = await prisma.youTubeBulkEdit.findUnique({ where: { id: editId } });
    if (!edit) return reply.code(404).send({ ok: false, code: "YOUTUBE_EDIT_NOT_FOUND" });
    if (action === "stop") { await prisma.youTubeBulkEdit.updateMany({ where: { id: editId, status: { in: ["queued", "running"] } }, data: { status: "stopped", finishedAt: new Date() } }); return { ok: true }; }
    if (!["done", "stopped"].includes(edit.status)) return reply.code(409).send({ ok: false, code: "YOUTUBE_EDIT_RUNNING", error: "It's still going through." });
    if (action === "resume") { await prisma.youTubeBulkEdit.update({ where: { id: editId }, data: { status: "queued", finishedAt: null } }); await enqueue(editId, user.id); return { ok: true }; }
    const items = parseItems(edit.items).filter((item) => item.before).map((item) => ({ videoId: item.videoId, title: item.title, patch: item.before, expect: item.after, status: "waiting" }));
    if (!items.length || edit.undoOfId) return reply.code(409).send({ ok: false, code: "YOUTUBE_EDIT_NOTHING", error: "There's nothing to undo." });
    const undo = await prisma.youTubeBulkEdit.create({ data: { channelId: edit.channelId, label: `Undo: ${edit.label}`.slice(0, 160), items: JSON.stringify(items), undoOfId: edit.id, createdById: user.id } });
    await enqueue(undo.id, user.id);
    return { ok: true, edit: summary(undo) };
  });
}
