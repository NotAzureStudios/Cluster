import { z } from "zod";
import { bearer, count, googleJson, isoDay, videoDetails, YouTubeApiError, type Fetcher } from "./youtube-api.js";
import { createYouTubeCaller } from "./youtube-caller.js";

/**
 * Looking into a search: who comes up, how big and how recent they are, the
 * tags they use, and what the channel already gets from it. Only counts of
 * what YouTube returned; no scores, and nothing about other people's videos
 * is kept past 30 days.
 */
const DATA = "https://www.googleapis.com/youtube/v3";
const DAY = 86_400_000;
const KEEP = 30 * DAY;
/** Google's own allowance for searching, on top of everything else. */
export const SEARCHES_A_DAY = 100;
const SEARCH_KEY = "_internal.youtube.searches";

export type SearchResult = { videoId: string; title: string; channelId: string; channelTitle: string; subscribers: number | null; publishedAt: string | null; views: number; likes: number; durationSeconds: number | null; thumbnailUrl: string | null; tags: string[] };

/** Google's day for allowances starts at midnight in California. */
const quotaDay = (now: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
export async function searchesLeft(prisma: any, now = new Date()) {
  const row = await prisma.appSetting.findUnique({ where: { key: SEARCH_KEY } });
  try { const value = JSON.parse(row?.value || "{}"); return value.day === quotaDay(now) ? Math.max(0, SEARCHES_A_DAY - Number(value.count || 0)) : SEARCHES_A_DAY; } catch { return SEARCHES_A_DAY; }
}
async function noteSearch(prisma: any, now: Date) {
  const value = JSON.stringify({ day: quotaDay(now), count: SEARCHES_A_DAY - (await searchesLeft(prisma, now)) + 1 });
  await prisma.appSetting.upsert({ where: { key: SEARCH_KEY }, create: { key: SEARCH_KEY, value }, update: { value } });
}

/** The first fifty videos for a search, with what's public about each. */
export async function searchVideos(fetcher: Fetcher, token: string, term: string): Promise<SearchResult[]> {
  const found = await googleJson(fetcher, `${DATA}/search?${new URLSearchParams({ part: "snippet", type: "video", q: term, maxResults: "50", order: "relevance" })}`, bearer(token));
  const order: string[] = (found.items || []).map((item: any) => String(item.id?.videoId || "")).filter(Boolean);
  if (!order.length) return [];
  const videos = new Map((await videoDetails(fetcher, token, order)).map((video) => [video.videoId, video]));
  const owners = new Map<string, { id: string; title: string }>((found.items || []).map((item: any) => [String(item.id?.videoId), { id: String(item.snippet?.channelId || ""), title: String(item.snippet?.channelTitle || "") }]));
  const channels = [...new Set([...owners.values()].map((owner) => owner.id).filter(Boolean))], subscribers = new Map<string, number | null>();
  for (let start = 0; start < channels.length; start += 50) {
    const body = await googleJson(fetcher, `${DATA}/channels?${new URLSearchParams({ part: "statistics", id: channels.slice(start, start + 50).join(","), maxResults: "50" })}`, bearer(token));
    for (const item of body.items || []) subscribers.set(String(item.id), item.statistics?.hiddenSubscriberCount ? null : count(item.statistics?.subscriberCount));
  }
  return order.flatMap((videoId) => {
    const video = videos.get(videoId), owner = owners.get(videoId)!;
    return video ? [{ videoId, title: video.title, channelId: owner.id, channelTitle: owner.title, subscribers: subscribers.get(owner.id) ?? null, publishedAt: video.publishedAt?.toISOString() || null, views: video.views, likes: video.likes, durationSeconds: video.durationSeconds, thumbnailUrl: video.thumbnailUrl, tags: video.tags.slice(0, 40) }] : [];
  });
}

const words = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).join(" ");
/** Every word of the search is there, in any order. */
export const mentions = (text: string, term: string) => { const inside = new Set(words(text).split(" ")); return words(term).split(" ").every((word) => inside.has(word)); };

/** What the results say, as plain counts over the first twenty. */
export function searchFacts(results: SearchResult[], term: string, own: { channelId: string; subscribers: number | null }, now = new Date()) {
  const top = results.slice(0, 20), others = top.filter((row) => row.channelId !== own.channelId);
  const tags = new Map<string, number>();
  for (const row of others) for (const tag of new Set(row.tags.map((entry) => entry.toLowerCase().trim()))) tags.set(tag, (tags.get(tag) || 0) + 1);
  const rank = results.findIndex((row) => row.channelId === own.channelId);
  return {
    looked: top.length,
    smaller: own.subscribers == null ? null : others.filter((row) => row.subscribers != null && row.subscribers <= own.subscribers!).length,
    under10k: others.filter((row) => row.subscribers != null && row.subscribers < 10_000).length,
    thisYear: top.filter((row) => row.publishedAt && now.getTime() - Date.parse(row.publishedAt) < 365 * DAY).length,
    thisMonth: top.filter((row) => row.publishedAt && now.getTime() - Date.parse(row.publishedAt) < 30 * DAY).length,
    inTitle: top.filter((row) => mentions(row.title, term)).length,
    shorts: top.filter((row) => row.durationSeconds && row.durationSeconds <= 180).length,
    views: { least: Math.min(...top.map((row) => row.views), Infinity) === Infinity ? 0 : Math.min(...top.map((row) => row.views)), most: Math.max(0, ...top.map((row) => row.views)) },
    rank: rank < 0 ? null : rank + 1,
    tags: [...tags].filter(([, used]) => used > 1).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30).map(([tag, used]) => ({ tag, used })),
  };
}

async function look(prisma: any, keyword: { id: string; term: string }, channel: { channelId: string }, fetcher: Fetcher, token: string, now: Date) {
  if (!(await searchesLeft(prisma, now))) throw new YouTubeApiError(`Today's ${SEARCHES_A_DAY} YouTube searches are used up. They come back at midnight Pacific time.`, 429, "quotaExceeded");
  await noteSearch(prisma, now);
  const results = await searchVideos(fetcher, token, keyword.term), rank = results.findIndex((row) => row.channelId === channel.channelId), day = isoDay(now);
  const data = { rank: rank < 0 ? null : rank + 1 };
  await prisma.youTubeKeywordRank.upsert({ where: { keywordId_day: { keywordId: keyword.id, day } }, create: { keywordId: keyword.id, day, ...data }, update: data });
  return prisma.youTubeKeyword.update({ where: { id: keyword.id }, data: { resultJson: JSON.stringify(results), checkedAt: now } });
}

/** Followed searches once a week, a few at a time, and nothing of other people's kept past its time. */
export async function refreshKeywords(prisma: any, channel: { id: string; channelId: string }, fetcher: Fetcher, token: string, now: Date) {
  await prisma.youTubeKeyword.updateMany({ where: { channelId: channel.id, checkedAt: { lt: new Date(now.getTime() - KEEP) } }, data: { resultJson: null } });
  const due = await prisma.youTubeKeyword.findMany({ where: { channelId: channel.id, tracked: true, OR: [{ checkedAt: null }, { checkedAt: { lt: new Date(now.getTime() - 7 * DAY) } }] }, orderBy: { checkedAt: { sort: "asc", nulls: "first" } }, take: 10 });
  for (const keyword of due) if ((await searchesLeft(prisma, now)) > 20) await look(prisma, keyword, channel, fetcher, token, now);
}

const parse = (text: string | null) => { try { return text ? JSON.parse(text) as SearchResult[] : null; } catch { return null; } };
const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);

export function registerKeywordRoutes(deps: { app: any; prisma: any; authorization: any; fetcher?: Fetcher }) {
  const { app, prisma } = deps, { fetcher, tool, onYouTube, channelFor } = createYouTubeCaller(deps);

  /** What the channel already has on it: views from that search, and its own videos about it. */
  async function ownSide(channel: any, term: string) {
    const videos = await prisma.youTubeVideo.findMany({ where: { channelId: channel.id }, select: { videoId: true, title: true, tags: true, thumbnailUrl: true, views: true, views28d: true }, orderBy: { publishedAt: "desc" }, take: 500 });
    let reports: Record<string, any> = {};
    try { reports = JSON.parse(channel.insightsJson || "{}"); } catch { /* Not reported yet. */ }
    const widest = ["365", "90", "28", "7"].find((range) => reports[range]?.data?.search?.length), searches: Array<{ term: string; views: number }> = widest ? reports[widest].data.search : [];
    return {
      days: widest ? Number(widest) : null, searches: searches.filter((row) => mentions(row.term, term) || mentions(term, row.term)).slice(0, 8),
      videos: videos.filter((video: any) => mentions(`${video.title} ${video.tags || ""}`, term)).slice(0, 8).map((video: any) => ({ videoId: video.videoId, title: video.title, thumbnailUrl: video.thumbnailUrl, views: Number(video.views), views28d: video.views28d })),
    };
  }
  async function view(channel: any, keyword: any) {
    const results = parse(keyword.resultJson), ranks = await prisma.youTubeKeywordRank.findMany({ where: { keywordId: keyword.id }, orderBy: { day: "asc" }, take: 120 });
    return { id: keyword.id, term: keyword.term, tracked: keyword.tracked, checkedAt: keyword.checkedAt, results, facts: results ? searchFacts(results, keyword.term, { channelId: channel.channelId, subscribers: channel.subscriberCount }) : null, ranks: ranks.map((row: any) => ({ day: row.day, rank: row.rank })), own: await ownSide(channel, keyword.term) };
  }

  app.get("/api/youtube/channels/:channelId/keywords", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const channel = await channelFor(reply, z.object({ channelId: id }).parse(request.params).channelId); if (!channel) return;
    const rows = await prisma.youTubeKeyword.findMany({ where: { channelId: channel.id }, orderBy: [{ tracked: "desc" }, { checkedAt: "desc" }], take: 200, include: { ranks: { orderBy: { day: "desc" }, take: 2 } } });
    let reports: Record<string, any> = {};
    try { reports = JSON.parse(channel.insightsJson || "{}"); } catch { /* Not reported yet. */ }
    reply.header("Cache-Control", "no-store");
    return { ok: true, left: await searchesLeft(prisma), keywords: rows.map((row: any) => ({ id: row.id, term: row.term, tracked: row.tracked, checkedAt: row.checkedAt, rank: row.ranks[0]?.rank ?? null, before: row.ranks[1] ? row.ranks[1].rank : undefined })), found: (reports["90"]?.data?.search || reports["28"]?.data?.search || []).slice(0, 15) };
  });

  // Looks it up when there's nothing from the last day, or when asked to.
  app.post("/api/youtube/channels/:channelId/keywords", async (request: any, reply: any) => {
    const user = await tool(request, reply, "edit"); if (!user) return;
    const { channelId } = z.object({ channelId: id }).parse(request.params);
    const body = z.object({ term: z.string().trim().min(2).max(100), refresh: z.boolean().default(false) }).strict().parse(request.body || {}), term = body.term.replace(/\s+/g, " ").toLowerCase();
    const channel = await channelFor(reply, channelId); if (!channel) return;
    const keyword = await prisma.youTubeKeyword.upsert({ where: { channelId_term: { channelId, term } }, create: { channelId, term, createdById: user.id }, update: {} }), now = new Date();
    if (!body.refresh && keyword.resultJson && keyword.checkedAt && now.getTime() - new Date(keyword.checkedAt).getTime() < DAY) return { ok: true, left: await searchesLeft(prisma), keyword: await view(channel, keyword) };
    return onYouTube(reply, channel, async (token) => { const fresh = await look(prisma, keyword, channel, fetcher, token, now); return { left: await searchesLeft(prisma), keyword: await view(channel, fresh) }; }, false);
  });

  app.get("/api/youtube/keywords/:keywordId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "view"))) return;
    const keyword = await prisma.youTubeKeyword.findUnique({ where: { id: z.object({ keywordId: id }).parse(request.params).keywordId }, include: { channel: true } });
    if (!keyword) return reply.code(404).send({ ok: false, code: "YOUTUBE_KEYWORD_NOT_FOUND" });
    reply.header("Cache-Control", "no-store");
    return { ok: true, left: await searchesLeft(prisma), keyword: await view(keyword.channel, keyword) };
  });
  app.patch("/api/youtube/keywords/:keywordId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    const { keywordId } = z.object({ keywordId: id }).parse(request.params), { tracked } = z.object({ tracked: z.boolean() }).strict().parse(request.body || {});
    const changed = await prisma.youTubeKeyword.updateMany({ where: { id: keywordId }, data: { tracked } });
    return changed.count ? { ok: true } : reply.code(404).send({ ok: false, code: "YOUTUBE_KEYWORD_NOT_FOUND" });
  });
  app.delete("/api/youtube/keywords/:keywordId", async (request: any, reply: any) => {
    if (!(await tool(request, reply, "edit"))) return;
    await prisma.youTubeKeyword.deleteMany({ where: { id: z.object({ keywordId: id }).parse(request.params).keywordId } });
    return { ok: true };
  });
}
