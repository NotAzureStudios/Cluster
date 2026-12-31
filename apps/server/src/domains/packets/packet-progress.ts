import { reconcileStudioKnowledgeAssignments } from "../studio-systems/studio-knowledge-runtime.js";
import { ensureStudioKnowledgePersonnelRecord } from "../studio-systems/studio-knowledge-evidence.js";

export type PartKey = { partId: string; hash: string; kind: string };
export type Progress = { done: Set<string>; total: number; completedAt: Date | null; partId: string | null; openedAt: Date | null; remindedAt: Date | null };
export const tickable = <T extends { kind: string }>(parts: T[]) => parts.filter((part) => part.kind !== "section");

/** Whether someone is finished: their last completion counts until a new version asks for more, or it runs out. */
export function packetCompletionState(completions: any[], now = new Date()) {
  const latest = [...completions].sort((a, b) => new Date(b.completedAt).getTime() - new Date(a.completedAt).getTime())[0] || null;
  if (!latest) return { state: "pending", completion: null } as const;
  if (!latest.current) return { state: "changed", completion: latest } as const;
  if (latest.validUntil && new Date(latest.validUntil) <= now) return { state: "expired", completion: latest } as const;
  return { state: "complete", completion: latest } as const;
}

/** How far people are through what's published. A tick counts while the part still says what it did. */
export async function packetProgress(prisma: any, definitionId: string, parts: PartKey[], userIds?: string[]): Promise<Map<string, Progress>> {
  const where = { packetDefinitionId: definitionId, ...(userIds ? { userId: { in: userIds } } : {}) };
  const [ticks, completions, readers] = await Promise.all([prisma.packetTick.findMany({ where }), prisma.packetCompletion.findMany({ where }), prisma.packetReader.findMany({ where })]);
  const wanted = new Map(tickable(parts).map((part) => [part.partId, part.hash])), result = new Map<string, Progress>();
  const byUser = new Map<string, any[]>();
  for (const row of completions) byUser.set(row.userId, [...(byUser.get(row.userId) || []), row]);
  const of = (userId: string) => { let row = result.get(userId); if (!row) result.set(userId, row = { done: new Set(), total: wanted.size, completedAt: null, partId: null, openedAt: null, remindedAt: null }); return row; };
  const states = new Map([...byUser].map(([userId, rows]) => [userId, packetCompletionState(rows)]));
  for (const [userId, state] of states) { const row = of(userId); if (state.state === "complete") row.completedAt = state.completion.completedAt; }
  for (const tick of ticks) {
    const state = states.get(tick.userId);
    // Time to do it again: ticks from the last time don't count.
    if (state?.state === "expired" && tick.tickedAt <= state.completion.completedAt) continue;
    if (wanted.get(tick.partId) === tick.hash) of(tick.userId).done.add(tick.partId);
  }
  for (const reader of readers) Object.assign(of(reader.userId), { partId: reader.partId, openedAt: reader.openedAt, remindedAt: reader.remindedAt });
  return result;
}
export const emptyProgress = (parts: PartKey[]): Progress => ({ done: new Set(), total: tickable(parts).length, completedAt: null, partId: null, openedAt: null, remindedAt: null });

/** Tick or untick one part. The last tick finishes the packet. */
export async function tickPart(deps: { prisma: any; logActivity: any }, input: { definition: any; title: string; packetId: string; release: any; parts: PartKey[]; part: PartKey; userId: string; done: boolean }) {
  const { prisma, logActivity } = deps, { definition, part, userId, parts } = input;
  const key = { packetDefinitionId: definition.id, userId, partId: part.partId };
  const before = (await packetProgress(prisma, definition.id, parts, [userId])).get(userId) || emptyProgress(parts);
  if (before.completedAt) return before;
  if (!input.done) await prisma.packetTick.deleteMany({ where: key });
  else await prisma.packetTick.upsert({ where: { packetDefinitionId_userId_partId: key }, create: { ...key, hash: part.hash }, update: { hash: part.hash, tickedAt: new Date() } });
  const after = (await packetProgress(prisma, definition.id, parts, [userId])).get(userId) || emptyProgress(parts);
  if (after.done.size < after.total || !after.total) return after;
  const now = new Date();
  const completion = await prisma.packetCompletion.create({ data: { packetDefinitionId: definition.id, userId, releaseNumber: input.release.number, completedAt: now, validUntil: definition.recertifyDays ? new Date(now.getTime() + definition.recertifyDays * 86_400_000) : null } });
  if (definition.recordCompletion) await ensureStudioKnowledgePersonnelRecord(prisma, { sourceKind: "packet_completion", sourceId: completion.id, subjectUserId: userId, actorUserId: userId, title: `${input.title} completion`, recordType: "packet_completion", effectiveAt: now, fields: { packetId: input.packetId, packetTitle: input.title, version: input.release.number } });
  await reconcileStudioKnowledgeAssignments({ prisma, logActivity, resourceKind: "packet", resourceId: input.packetId, userIds: [userId] });
  await logActivity({ userId, type: "completed", entityType: "packet", entityId: input.packetId, title: "Packet finished", message: input.title });
  return { ...after, completedAt: now };
}
