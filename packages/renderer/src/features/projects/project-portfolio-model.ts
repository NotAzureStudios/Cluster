import { calendarDay, daysUntil } from "../../core/date-time";
import type { Project } from "../application/application-models";

export type ProjectScheduleTone = "good" | "warning" | "danger" | "neutral";

export function projectScheduleMeta(project: Project, status: string): { label: string; tone: ProjectScheduleTone; days: number | null } {
  if (project.archived || ["completed", "cancelled"].includes(status)) return { label: project.archived ? "Archived" : "Closed", tone: "neutral", days: null };
  if (!project.targetDate) return { label: "No due date", tone: "neutral", days: null };
  const days = daysUntil(project.targetDate);
  if (days < 0) return { label: `${-days}d overdue`, tone: "danger", days };
  if (days === 0) return { label: "Due today", tone: "danger", days };
  return { label: `${days}d left`, tone: days <= 30 ? "warning" : "good", days };
}

export function formatProjectDate(value?: string | null, fallback = "No due date") {
  if (!value) return fallback;
  const day = calendarDay(value);
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric", year: day.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
