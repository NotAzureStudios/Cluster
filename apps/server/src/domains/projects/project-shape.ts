import {
  clusterProjectShape, parseClusterProjectSetup, resolveClusterProjectType,
  type ClusterProjectModuleId, type ClusterProjectReviewRule, type ClusterProjectShape, type ClusterProjectTypeDefinition,
} from "@cluster/shared";
import { createHttpError } from "../../core/http-errors.js";
import { crewOwners } from "./project-crew.js";

/*
 * What a project is right now: its type with the project's own changes on top, how far along
 * its steps it is, and where its reviews stand. The type is read live, so editing a type
 * changes every project on it.
 */

export type ProjectShape = ClusterProjectShape & { type: ClusterProjectTypeDefinition };

export function projectShape(project: { projectType: string; setup?: string | null }, presets: unknown): ProjectShape {
  const type = resolveClusterProjectType(project.projectType || "general", presets);
  return { type, ...clusterProjectShape(type, parseClusterProjectSetup(project.setup)) };
}

export function parseDone(value: unknown): Record<string, string> {
  try { const parsed = JSON.parse(String(value || "{}")); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.fromEntries(Object.entries(parsed).filter(([, at]) => typeof at === "string")) as Record<string, string> : {}; } catch { return {}; }
}
export const parseIds = (value: unknown): string[] => { try { const list = JSON.parse(String(value || "[]")); return Array.isArray(list) ? list.map(String) : []; } catch { return []; } };

/** Steps with when each was done. The project is on the first one that isn't. */
export function stepProgress(shape: Pick<ProjectShape, "steps">, done: Record<string, string>) {
  const steps = shape.steps.map((step) => ({ ...step, doneAt: done[step.key] || null }));
  return { steps, current: steps.find((step) => !step.doneAt)?.key || null };
}

/** The newest round of each review. */
export async function latestReviews(prisma: any, projectIds: string[]): Promise<Map<string, Map<string, any>>> {
  const rows = projectIds.length ? await prisma.projectReview.findMany({ where: { projectId: { in: projectIds } }, include: { decisions: { orderBy: { createdAt: "asc" } } }, orderBy: { round: "asc" } }) : [];
  const result = new Map<string, Map<string, any>>();
  for (const row of rows) result.set(row.projectId, (result.get(row.projectId) || new Map()).set(row.key, row));
  return result;
}

/**
 * Tick or untick steps. When the project's reviews block, a step can't be finished while one
 * of its reviews isn't approved.
 */
export async function tickSteps(prisma: any, project: any, shape: ProjectShape, changes: Record<string, boolean>) {
  const done = parseDone(project.stepsDone);
  const finishing = Object.entries(changes).filter(([key, on]) => on && !done[key]).map(([key]) => key);
  if (shape.reviewsBlock && finishing.length) {
    const reviews = (await latestReviews(prisma, [project.id])).get(project.id);
    const open = shape.reviews.filter((rule) => finishing.includes(rule.step) && reviews?.get(rule.key)?.status !== "approved");
    if (open.length) throw createHttpError("PROJECT_REVIEWS_OPEN", `${open.map((rule) => rule.label).join(", ")} ${open.length === 1 ? "has" : "have"} to be approved first.`, 409);
  }
  for (const [key, on] of Object.entries(changes)) {
    if (!shape.steps.some((step) => step.key === key)) throw createHttpError("PROJECT_STEP_NOT_FOUND", "That step isn't in this project any more.", 404);
    if (on) done[key] ||= new Date().toISOString(); else delete done[key];
  }
  const stepsDone = JSON.stringify(done);
  if (stepsDone !== (project.stepsDone || "{}")) await prisma.project.update({ where: { id: project.id }, data: { stepsDone, revision: { increment: 1 } } });
  return done;
}

/** Put the project on a step: everything before it is done, it and what follows isn't. Null finishes them all. */
export function moveChanges(shape: ProjectShape, to: string | null): Record<string, boolean> {
  const at = to === null ? shape.steps.length : shape.steps.findIndex((step) => step.key === to);
  if (at < 0) throw createHttpError("PROJECT_STEP_NOT_FOUND", "That step isn't in this project any more.", 404);
  return Object.fromEntries(shape.steps.map((step, index) => [step.key, index < at]));
}

/** Who approves: the lead, the crew, or whoever holds the role. The lead steps in when nobody does. */
export async function reviewApprovers(prisma: any, projectId: string, rule: Pick<ClusterProjectReviewRule, "approver">, requesterId?: string | null): Promise<string[]> {
  const members = await prisma.projectMembership.findMany({ where: { projectId, status: "active", user: { archived: false } }, select: { userId: true, isLead: true } });
  const lead = members.filter((member: any) => member.isLead).map((member: any) => String(member.userId));
  if (rule.approver === "lead") return lead;
  const active = new Set(members.map((member: any) => String(member.userId)));
  const people = rule.approver === "crew" ? [...active] as string[] : (await crewOwners(prisma, projectId, [rule.approver])).filter((id) => active.has(id));
  const others = people.filter((id) => id !== requesterId);
  return others.length ? others : people.length ? people : lead;
}

/** Modules with work in them, so turning one off never hides any. What a new project starts with doesn't count. */
export async function modulesInUse(prisma: any, projectId: string): Promise<ClusterProjectModuleId[]> {
  const where = { projectId };
  const [cards, whiteboards, scenes, entries, scripts, videos, plan, source, builds, qaPlans, qaSessions] = await Promise.all([
    prisma.card.count({ where: { list: { board: { projectId, archived: false } } } }), prisma.whiteboard.count({ where: { ...where, elements: { not: "[]" } } }),
    prisma.projectScript.count({ where: { ...where, kind: "scene", note: { deletedAt: null } } }), prisma.storyEntry.count({ where }),
    prisma.projectScript.count({ where: { ...where, kind: "video", note: { deletedAt: null, revision: { gt: 1 } } } }),
    prisma.reviewAsset.count({ where }), prisma.channelVideoPlan.count({ where }), prisma.projectSourceBinding.count({ where: { ...where, archived: false } }),
    prisma.deliveryBuild.count({ where }), prisma.deliveryQaPlan.count({ where }), prisma.deliveryQaSession.count({ where }),
  ]);
  const used: Array<[ClusterProjectModuleId, number]> = [["boards", cards + whiteboards], ["story", scenes + entries], ["script", scripts], ["viewer", videos], ["channel", plan], ["source", source], ["builds", builds], ["qa", qaPlans + qaSessions]];
  return used.filter(([, count]) => count > 0).map(([id]) => id);
}
