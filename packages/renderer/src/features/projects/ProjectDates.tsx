import { useMemo } from "react";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { addDays, calendarDay } from "../../core/date-time";
import type { CardActions } from "./ProjectCard";
import { currentStep, dayLabel, type BoardProject } from "./projects-board";

const DAY = 86_400_000;
/** Every project's dates on one line: when it started, each step as it finished, and what's next. */
export function ProjectDates({ groups, actions }: { groups: Array<{ key: string; label: string; projects: BoardProject[] }>; actions: CardActions }) {
  const today = useMemo(() => calendarDay(toNoon(new Date())), []);
  const all = groups.flatMap((group) => group.projects);
  const startOf = (project: BoardProject) => { const known = [project.startDate, ...project.steps.map((step) => step.doneAt)].filter((value): value is string => Boolean(value)).map((value) => calendarDay(value).getTime()); return known.length ? Math.min(...known) : null; };
  const endOf = (project: BoardProject) => project.targetDate ? calendarDay(project.targetDate).getTime() : null;
  const from = new Date(Math.max(addDays(today, -120).getTime(), Math.min(addDays(today, -14).getTime(), ...all.map((project) => startOf(project) ?? today.getTime())))), first = new Date(from.getFullYear(), from.getMonth(), 1).getTime();
  const until = new Date(Math.min(addDays(today, 540).getTime(), Math.max(addDays(today, 45).getTime(), ...all.flatMap((project) => [endOf(project), project.next ? calendarDay(project.next.at).getTime() : null].map((value) => (value ?? today.getTime()) + 7 * DAY))))), last = new Date(until.getFullYear(), until.getMonth() + 1, 1).getTime();
  const at = (time: number) => Math.min(100, Math.max(0, (time - first) / (last - first) * 100));
  const months: Date[] = [];
  for (let month = new Date(first); month.getTime() < last; month = new Date(month.getFullYear(), month.getMonth() + 1, 1)) months.push(month);
  return <div className="prj-dates"><div style={{ "--months": months.length } as React.CSSProperties}>
    <header><span /><div>{months.map((month) => <span key={month.getTime()} style={{ left: `${at(month.getTime())}%` }}>{month.toLocaleDateString(undefined, { month: "short", ...(month.getMonth() === 0 ? { year: "numeric" } : {}) })}</span>)}</div></header>
    <div className="prj-dates__today" aria-hidden="true"><span /><div><i style={{ left: `${at(today.getTime())}%` }} title="Today" /></div></div>
    {groups.map((group) => <section key={group.key || "all"}>{group.label ? <h3>{group.label}</h3> : null}
      {group.projects.map((project) => {
        const start = startOf(project) ?? Math.min(today.getTime(), endOf(project) ?? today.getTime()), end = endOf(project), stop = Math.max(end ?? today.getTime(), start + DAY), late = end !== null && end < today.getTime();
        const step = currentStep(project);
        return <div key={project.id} className="prj-date" onContextMenu={(event) => openClusterMenu(event, project.name, actions.menu(project))}>
          <button type="button" onClick={() => actions.open(project.id)}><ResourceIdentityMark iconId={project.iconId} projectId={project.id} projectType={project.category} label={project.typeLabel} accentColor={project.color || undefined} /><span>{project.name}</span></button>
          <div style={{ "--project": project.color || "var(--accent)" } as React.CSSProperties}>
            <button type="button" tabIndex={-1} className="prj-date__bar" data-open={end === null || undefined} data-late={late || undefined} style={{ left: `${at(start)}%`, width: `${Math.max(.6, at(stop) - at(start))}%` }} title={`${dayLabel(new Date(start).toISOString())} to ${project.targetDate ? dayLabel(project.targetDate) : "no due date"}`} onClick={() => actions.open(project.id)}><span>{step?.label || (project.steps.length ? "Done" : "")}</span></button>
            {project.steps.filter((entry) => entry.doneAt).map((entry) => <i key={entry.key} className="prj-date__done" style={{ left: `${at(calendarDay(entry.doneAt!).getTime())}%` }} title={`${entry.label} done ${dayLabel(entry.doneAt!)}`} />)}
            {project.next && project.next.at !== project.targetDate ? <i className="prj-date__next" style={{ left: `${at(calendarDay(project.next.at).getTime())}%` }} title={`${project.next.label} ${dayLabel(project.next.at)}`} /> : null}
          </div>
        </div>;
      })}
    </section>)}
  </div></div>;
}
function toNoon(value: Date) { return new Date(value.getFullYear(), value.getMonth(), value.getDate(), 12); }
