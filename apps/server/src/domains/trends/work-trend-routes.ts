import { z } from "zod";
import { buildTrend, bucketOf, dayIn, projectGroups, trendQuery, trendWindow, type TrendGroup } from "../../core/trend-series.js";

type Deps = { app: any; prisma: any; authorization: any };
const DAY = 86_400_000;

type CardRow = { createdAt: Date; completedAt: Date | null; stateEnteredAt: Date; list: { isDone: boolean; boardId: string } };
/** When a card was finished. Older cards in a Done column carry no date, so they count from when they got there. */
export const finishedAt = (card: Pick<CardRow, "completedAt" | "stateEnteredAt"> & { list: { isDone: boolean } }) => card.completedAt ? new Date(card.completedAt) : card.list.isDone ? new Date(card.stateEnteredAt) : null;

/** How many cards were open at the end of each bucket. */
export function openOverTime(cards: Array<{ created: Date; finished: Date | null }>, buckets: string[], unit: "day" | "week" | "month", last: string, tz: string) {
  const change = new Map<string, number>();
  let before = 0;
  const note = (at: Date, by: number) => {
    const day = dayIn(at, tz);
    if (day > last) return;
    const bucket = bucketOf(day, unit);
    if (bucket < buckets[0]) before += by; else change.set(bucket, (change.get(bucket) || 0) + by);
  };
  for (const card of cards) { note(card.created, 1); if (card.finished) note(card.finished, -1); }
  return buckets.map((bucket) => { before += change.get(bucket) || 0; return Math.max(0, before); });
}

/** Work finished over time, across the projects and boards this person can open. */
export function registerWorkTrendRoutes({ app, prisma, authorization }: Deps) {
  app.get("/api/trends/work", async (request: any, reply: any) => {
    const identity = await authorization.requireTool(request, reply, "projects", "view");
    if (!identity) return;
    const { days, tz, projectId } = trendQuery.extend({ projectId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional() }).parse(request.query || {});
    const { user, role, decorated } = await authorization.identityForRequest(request);
    const boards = await prisma.board.findMany({ where: { archived: false, project: { archived: false, ...(projectId ? { id: projectId } : {}) } }, orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, projectId: true, project: { select: { id: true, source: true, archived: true, memberships: { where: { status: "active" } } } } } });
    const targets = [...new Set<string>(boards.flatMap((board: any) => [board.id, board.projectId]))];
    const rules = decorated?.isAdmin || !targets.length ? [] : await prisma.accessRule.findMany({ where: { status: "active", targetKind: { in: ["project", "board"] }, targetId: { in: targets } } });
    const visible = boards.filter((board: any) => decorated?.isAdmin || (authorization.hasTargetAccess(user, role, "project", board.projectId, board.project, rules, "view") && authorization.hasTargetAccess(user, role, "board", board.id, board.project, rules, "view")));
    const window = trendWindow(days, tz);
    const cards: CardRow[] = visible.length ? await prisma.card.findMany({ where: { archived: false, list: { boardId: { in: visible.map((board: any) => board.id) } } }, select: { createdAt: true, completedAt: true, stateEnteredAt: true, list: { select: { isDone: true, boardId: true } } }, orderBy: { updatedAt: "desc" }, take: 20_000 }) : [];
    const projectOf = new Map<string, string>(visible.map((board: any) => [String(board.id), String(board.projectId)]));
    const key = (card: CardRow) => projectId ? card.list.boardId : projectOf.get(card.list.boardId) || null;
    const groups: Map<string, TrendGroup> = projectId ? new Map(visible.map((board: any, index: number) => [String(board.id), { label: board.name, slot: (index % 8) + 1 }])) : await projectGroups(prisma, [...new Set(projectOf.values())]);
    const states = cards.map((card) => ({ card, created: new Date(card.createdAt), finished: finishedAt(card) }));
    const added = buildTrend(states.map((state) => ({ at: state.created, key: "all", value: 1 })), new Map([["all", { label: "Added" }]]), window, tz);
    const open = openOverTime(states, window.buckets, window.unit, window.last, tz);
    reply.header("Cache-Control", "private, no-store");
    return { ok: true, ...buildTrend(states.filter((state) => state.finished && state.finished.getTime() >= window.since.getTime() - DAY).map((state) => ({ at: state.finished!, key: key(state.card), value: 1 })), groups, window, tz),
      added: added.lines[0]?.values || window.buckets.map(() => 0), addedTotal: added.total, open, openNow: states.filter((state) => !state.finished).length };
  });
}
