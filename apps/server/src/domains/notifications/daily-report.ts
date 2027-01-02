import { clusterDailyReport } from "@cluster/shared";
import { hourlyViews } from "../youtube/youtube-live.js";
import { parseObject } from "./notification-classify.js";

/**
 * The report a person asked for, once a day at the time they picked: how the
 * channels did since yesterday, and what's on them today.
 */
const DAY = 86_400_000;
const compact = (value: number) => Intl.NumberFormat("en-US", { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
const some = (count: number, one: string, many = `${one}s`) => `${compact(count)} ${count === 1 ? one : many}`;
const listed = (names: string[], most = 3) => names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", ");

/** The day and the minute it is somewhere. */
export function localClock(now: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(now).map((part) => [part.type, part.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** Due from the time they picked until three hours later, so a server that was off doesn't send a morning report at night. */
export function reportDue(preferences: unknown, now: Date) {
  const report = clusterDailyReport(preferences);
  if (!report.on) return null;
  const clock = localClock(now, report.timeZone), [hour, minute] = report.time.split(":").map(Number), at = hour! * 60 + minute!, late = (clock.minutes - at + 1440) % 1440;
  if (late >= 180) return null;
  // Past midnight, it's still yesterday's report.
  return { ...report, day: clock.minutes >= at ? clock.day : localClock(new Date(now.getTime() - late * 60_000), report.timeZone).day };
}

type ReportDeps = {
  prisma: any;
  /** The person as the rest of Cluster sees them, or nothing when they can't sign in. */
  loadUser: (userId: string) => Promise<any>;
  seesChannels: (user: any) => boolean; visibleProjects: (user: any, projects: any[]) => Promise<any[]>;
  onNotified?: (userIds: string[]) => void;
};

async function channelLines(prisma: any, now: Date) {
  const since = new Date(now.getTime() - DAY), lines: string[] = [], channels = await prisma.youTubeChannel.findMany({ orderBy: [{ isMain: "desc" }, { createdAt: "asc" }], select: { id: true, title: true, internalName: true, isMain: true } });
  let views = 0;
  for (const channel of channels) {
    const [videos, recent, before, fresh, questions, out] = await Promise.all([
      prisma.youTubeVideo.findMany({ where: { channelId: channel.id }, select: { videoId: true, title: true, publishedAt: true } }),
      prisma.youTubeViewSample.findMany({ where: { channelId: channel.id, at: { gt: since } }, orderBy: { at: "asc" } }),
      prisma.youTubeViewSample.findMany({ where: { channelId: channel.id, at: { lte: since } }, distinct: ["videoId"], orderBy: [{ videoId: "asc" }, { at: "desc" }] }),
      prisma.youTubeComment.count({ where: { channelId: channel.id, hiddenAt: null, publishedAt: { gt: since } } }), prisma.youTubeComment.count({ where: { channelId: channel.id, hiddenAt: null, status: "new", flags: { contains: "question" } } }),
      prisma.youTubeVideo.findMany({ where: { channelId: channel.id, publishAt: { gt: now, lt: new Date(now.getTime() + DAY) } }, select: { title: true } }),
    ]);
    const samples = [...before, ...recent].map((row: any) => ({ videoId: row.videoId, at: new Date(row.at), views: Number(row.views) })), published = new Map<string, Date | null>(videos.map((video: any) => [video.videoId, video.publishedAt]));
    const gained = (rows: typeof samples) => hourlyViews(rows, now, 24, published).reduce((total, hour) => total + hour.views, 0), total = gained(samples);
    const best = videos.map((video: any) => ({ title: video.title, views: gained(samples.filter((row) => row.videoId === video.videoId)) })).sort((a: any, b: any) => b.views - a.views)[0];
    views += total;
    lines.push(`${channel.internalName || channel.title}: ${[some(total, "view"), fresh ? some(fresh, "comment") : "", questions ? `${some(questions, "question")} to answer` : ""].filter(Boolean).join(", ")}`);
    if (best?.views) lines.push(`Most watched: ${best.title} (${compact(best.views)})`);
    if (out.length) lines.push(`Going out: ${listed(out.map((video: any) => video.title))}`);
  }
  return { lines, views, channelId: channels[0]?.id as string | undefined };
}

async function workLines(prisma: any, user: any, now: Date, timeZone: string, visibleProjects: ReportDeps["visibleProjects"]) {
  const today = localClock(now, timeZone).day, lines: string[] = [];
  const cards = await prisma.card.findMany({ where: { archived: false, assigneeId: user.id, dueDate: { lt: new Date(now.getTime() + 2 * DAY) }, list: { isDone: false, archived: false, board: { archived: false } } }, orderBy: { dueDate: "asc" }, take: 200, select: { title: true, dueDate: true } });
  const day = (date: Date) => new Date(date).toISOString().slice(0, 10), due = cards.filter((card: any) => day(card.dueDate) === today), late = cards.filter((card: any) => day(card.dueDate) < today);
  if (due.length) lines.push(`Due today: ${listed(due.map((card: any) => card.title))}`);
  if (late.length) lines.push(`${some(late.length, "card")} late`);
  const reviews = await prisma.projectReview.findMany({ where: { status: "waiting", approverIds: { contains: user.id } }, select: { label: true, project: { select: { name: true } } }, take: 20 });
  if (reviews.length) lines.push(`Waiting on you: ${listed(reviews.map((review: any) => `${review.label} for ${review.project.name}`))}`);
  const rows = await prisma.project.findMany({ where: { archived: false, status: "active", OR: [{ targetDate: { gte: new Date(`${today}T00:00:00Z`), lt: new Date(Date.parse(`${today}T00:00:00Z`) + 3 * DAY) } }] }, include: { memberships: { where: { status: "active" } } }, take: 200 });
  const soon = await visibleProjects(user, rows);
  if (soon.length) lines.push(`Due in the next 3 days: ${listed(soon.map((project: any) => project.name))}`);
  return lines;
}

/** Everyone whose report is due and hasn't gone out today. */
export async function runDailyReports(deps: ReportDeps, now = new Date()) {
  const { prisma } = deps, users = await prisma.user.findMany({ where: { archived: false, preferences: { contains: '"userDailyReport"' } }, select: { id: true, preferences: true } }), sent: string[] = [];
  for (const row of users) {
    const due = reportDue(parseObject(row.preferences), now);
    if (!due) continue;
    const groupKey = `daily-report:${due.day}`;
    if (await prisma.notificationInboxItem.count({ where: { userId: row.id, groupKey } })) continue;
    const user = await deps.loadUser(row.id);
    if (!user) continue;
    const channels = due.parts.includes("channels") && deps.seesChannels(user) ? await channelLines(prisma, now) : null, work = due.parts.includes("work") ? await workLines(prisma, user, now, due.timeZone, deps.visibleProjects) : [];
    const lines = [...(channels?.lines || []), ...work];
    await prisma.notificationInboxItem.create({ data: { userId: row.id, category: "activity", priority: "normal", title: channels?.lines.length ? `Daily report: ${some(channels.views, "view")} since yesterday` : "Daily report", message: (lines.length ? lines.join("\n") : "Nothing due, and nothing waiting on you.").slice(0, 1000),
      entityType: "daily_report", entityId: channels?.channelId || null, tool: channels ? "youtube" : "system", signal: "report", groupKey } });
    sent.push(row.id);
  }
  if (sent.length) deps.onNotified?.(sent);
  return { sent: sent.length };
}
