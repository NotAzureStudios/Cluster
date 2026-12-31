import type { ReactNode } from "react";
import { ClusterIcon } from "../../components/ClusterIcon";
import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { LibraryIcon } from "../../components/LibraryIcon";
import { PersonPicture } from "../../components/PersonAvatar";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { daysUntil } from "../../core/date-time";
import { useLibraryDerivative } from "../library/library-derivative-client";
import { dayLabel, needsYou, openTab, stepLabel, type BoardProject } from "./projects-board";

export type CardActions = { open: (id: string) => void; openBoard: (id: string) => void; menu: (project: BoardProject) => ClusterActionMenuItem[]; star: (id: string) => void; starred: (id: string) => boolean; nameOf: (id: string) => string };

/** The video's thumbnail, its key art or the picture someone chose; its color and icon until there is one. */
export function ProjectCover({ project, children }: { project: BoardProject; children?: ReactNode }) {
  const { image } = useLibraryDerivative(project.coverItemId, "thumbnail"), src = project.coverUrl || image;
  return <span className="prj-cover" style={{ "--project": project.color || "var(--accent)" } as React.CSSProperties}>
    {src ? <img src={src} alt="" loading="lazy" /> : <ResourceIdentityMark iconId={project.iconId} projectId={project.id} projectType={project.category} label={project.typeLabel} />}
    {children}
  </span>;
}
export function StepBar({ project }: { project: BoardProject }) {
  if (!project.steps.length) return null;
  return <span className="prj-steps" aria-hidden="true">{project.steps.map((step) => <i key={step.key} data-state={step.doneAt ? "done" : step.key === project.current ? "current" : undefined} title={step.label} />)}</span>;
}
export function Crew({ project, nameOf, max = 4 }: { project: BoardProject; nameOf: (id: string) => string; max?: number }) {
  const ids = [...new Set([project.leadId, ...project.crewIds].filter((id): id is string => Boolean(id)))];
  if (!ids.length) return null;
  return <span className="prj-crew" title={ids.map(nameOf).filter(Boolean).join(", ")}>{ids.slice(0, max).map((id) => <span key={id}><PersonPicture userId={id} name={nameOf(id) || "?"} /></span>)}{ids.length > max ? <small>+{ids.length - max}</small> : null}</span>;
}
export function NextDate({ project }: { project: BoardProject }) {
  if (!project.next) return null;
  const days = daysUntil(project.next.at);
  return <span className="prj-next" data-tone={days < 0 ? "late" : days < 3 ? "soon" : undefined} title={project.next.label}><ClusterIcon name="calendar" />{dayLabel(project.next.at)}</span>;
}

export function ProjectCard({ project, actions }: { project: BoardProject; actions: CardActions }) {
  const waiting = needsYou(project), starred = actions.starred(project.id), step = stepLabel(project);
  const quick = [
    project.open.boardId ? { label: "Board", icon: "layout-kanban", go: () => actions.openBoard(project.open.boardId!) } : null,
    project.open.script ? { label: project.open.script.kind === "scene" ? "Story" : "Script", icon: project.open.script.kind === "scene" ? "book-2" : "script", go: () => openTab(project.id, project.open.script!.kind === "scene" ? "story" : "script") } : null,
    project.open.cutId ? { label: "Latest cut", icon: "movie", go: () => openTab(project.id, "viewer") } : null,
  ].filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  return <article className="prj-card" onContextMenu={(event) => openClusterMenu(event, project.name, actions.menu(project))}>
    <button type="button" className="prj-card__open" onClick={() => actions.open(project.id)}>
      <ProjectCover project={project} />
      <strong>{project.name}</strong>
      <span className="prj-card__step">{step || project.typeLabel}</span>
      <StepBar project={project} />
      <span className="prj-card__foot"><NextDate project={project} /><Crew project={project} nameOf={actions.nameOf} /></span>
    </button>
    {waiting.length ? <span className="prj-waiting" title={waiting.join("\n")}>{waiting.length === 1 ? waiting[0] : `${waiting.length} waiting`}</span> : project.status === "on_hold" ? <span className="prj-hold">On hold</span> : null}
    <button type="button" className="prj-star" aria-pressed={starred} aria-label={starred ? `Unstar ${project.name}` : `Star ${project.name}`} title={starred ? "Unstar" : "Star"} onClick={() => actions.star(project.id)}><ClusterIcon name={starred ? "star-filled" : "star"} /></button>
    {quick.length ? <span className="prj-quick">{quick.map((entry) => <button key={entry.label} type="button" aria-label={`${entry.label}: ${project.name}`} title={entry.label} onClick={entry.go}><LibraryIcon set="tabler" name={entry.icon} /></button>)}</span> : null}
  </article>;
}
