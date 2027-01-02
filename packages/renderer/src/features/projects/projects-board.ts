import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, apiErrorPresentation, queryApi } from "../../core/api";
import { calendarDay, daysUntil } from "../../core/date-time";
import { subscribeResourceChanges, subscribeResourceChangeFeedResets } from "../../core/resource-change-client";
import { useServerState } from "../../core/server-state";
import { useVisibleRefresh } from "../../core/visible-refresh";
import type { ClusterProjectStep } from "@cluster/shared";
import { queueDesktopWorkNavigation } from "../workflow/work-navigation";

export type BoardStep = ClusterProjectStep & { doneAt: string | null };
export type BoardProject = {
  id: string; name: string; description: string | null; typeId: string; typeLabel: string; category: string; iconId: string | null; color: string | null;
  status: string; archived: boolean; startDate: string | null; targetDate: string | null; updatedAt: string; revision: number;
  series: { id: string; name: string } | null; episode: number | null; channelId: string | null; channel: { id: string; name: string } | null; aboutProjectId: string | null; department: { id: string; name: string } | null; crewIds: string[]; leadId: string | null;
  coverItemId: string | null; coverUrl: string | null; steps: BoardStep[]; current: string | null; next: { label: string; at: string } | null; waiting: string[]; overdue: number;
  open: { boardId: string | null; cutId: string | null; script: { id: string; kind: "scene" | "video" } | null };
};
export type BoardType = { id: string; label: string; category: string; iconId: string | null; steps: ClusterProjectStep[] };
export type ProjectsBoard = { projects: BoardProject[]; types: BoardType[]; series: Array<{ id: string; name: string; channelId: string | null }>; channels: BoardChannel[] };
export type BoardChannel = { id: string; name: string; title: string; isMain: boolean; thumbnailUrl: string | null };

/** Finished, cancelled, shelved or archived: folded away until you look for it. */
export const isClosed = (project: Pick<BoardProject, "status" | "archived">) => project.archived || ["completed", "cancelled", "paused"].includes(project.status);
export const closedLabel = (project: Pick<BoardProject, "status" | "archived">) => project.archived ? "Archived" : project.status === "completed" ? "Finished" : project.status === "cancelled" ? "Cancelled" : "Shelved";
export const currentStep = (project: BoardProject) => project.steps.find((step) => step.key === project.current) || null;
export const stepLabel = (project: BoardProject) => currentStep(project)?.label || (project.steps.length ? "All steps done" : "");
/** What's waiting on whoever is looking. */
export const needsYou = (project: BoardProject) => [...project.waiting, ...(project.overdue ? [project.overdue === 1 ? "1 card is late" : `${project.overdue} cards are late`] : [])];

export function dayLabel(value: string) {
  const days = daysUntil(value);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  const day = calendarDay(value);
  if (days > 1 && days < 7) return day.toLocaleDateString(undefined, { weekday: "short" });
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(Math.abs(days) < 200 ? {} : { year: "numeric" }) });
}

export const openTab = (projectId: string, projectTab: string) => queueDesktopWorkNavigation({ screen: "project", projectId, projectTab });

/** Everything on the page in one request, asked for again when a project changes. */
export function useProjectsBoard(revision: string) {
  const [board, setBoard] = useState<ProjectsBoard | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<ProjectsBoard>("/api/projects/board").then((next) => { const channels = new Map(next.channels.map((channel) => [channel.id, { id: channel.id, name: channel.name }])); setBoard({ ...next, projects: next.projects.map((project) => ({ ...project, channel: (project.channelId && channels.get(project.channelId)) || null })) }); setError(""); }).catch((reason) => setError(apiErrorPresentation(reason).message)), []);
  const timer = useRef(0);
  useEffect(() => { void load(); }, [load, revision]);
  useEffect(() => {
    const soon = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => { if (document.visibilityState === "visible") void load(); }, 700); };
    // Who can see what may have changed too, so people and access count as much as projects.
    const changes = subscribeResourceChanges(({ change }) => { if (["project", "approval", "user", "team", "department", "job_role", "policy"].includes(change.resource.kind)) soon(); });
    const resets = subscribeResourceChangeFeedResets(soon);
    return () => { changes(); resets(); window.clearTimeout(timer.current); };
  }, [load]);
  useVisibleRefresh(load, { intervalMs: 180_000, refreshOnFocus: false });
  return { board, setBoard, error, setError, load };
}

/** Starred first, then what needs you, then what you opened last. */
export function useProjectOrder() {
  const [starred, setStarred] = useServerState<string[]>("user", "projects.pinned", [], { merge: (value) => Array.isArray(value) ? value.map(String) : [] });
  const [opened] = useServerState<Record<string, string>>("user", "projects.last-seen", {}, { merge: (value) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, string> : {} });
  const stars = useMemo(() => new Set(starred), [starred]);
  const compare = useCallback((a: BoardProject, b: BoardProject) => Number(stars.has(b.id)) - Number(stars.has(a.id)) || Number(needsYou(b).length > 0) - Number(needsYou(a).length > 0) || (opened[b.id] || "").localeCompare(opened[a.id] || "") || b.updatedAt.localeCompare(a.updatedAt), [stars, opened]);
  const star = useCallback((id: string) => setStarred((current) => current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]), [setStarred]);
  return { stars, star, compare };
}

type Person = { id: string; username: string; displayName?: string | null };
export function usePeopleNames() {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => { queryApi<Person[]>("/api/users?summary=true&limit=1000", { staleMs: 30_000, maxAgeMs: 5 * 60_000, tags: ["users", "people"] }).then((people) => setNames(new Map(people.map((person) => [person.id, person.displayName || person.username])))).catch(() => undefined); }, []);
  return names;
}

export type GroupBy = "series" | "channel" | "type" | "department" | "none";
export function groupProjects(projects: BoardProject[], by: GroupBy) {
  if (by === "none") return [{ key: "", label: "", projects }];
  const groups = new Map<string, { key: string; label: string; projects: BoardProject[] }>();
  for (const project of projects) {
    const place = by === "type" ? { id: project.typeId, name: project.typeLabel } : project[by], key = place?.id || "";
    if (!groups.has(key)) groups.set(key, { key, label: place?.name || (by === "series" ? "On their own" : by === "channel" ? "Studio" : "No department"), projects: [] });
    groups.get(key)!.projects.push(project);
  }
  // Groups keep the order of the project that put them there; the ungrouped come last.
  const list = [...groups.values()].sort((a, b) => Number(!a.key) - Number(!b.key));
  return list.length === 1 && !list[0].key ? [{ ...list[0], label: "" }] : list;
}
