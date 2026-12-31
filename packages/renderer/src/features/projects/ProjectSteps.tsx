import { useState } from "react";
import { ClusterIcon } from "../../components/ClusterIcon";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { Crew, NextDate, ProjectCover, type CardActions } from "./ProjectCard";
import { needsYou, type BoardProject, type BoardType } from "./projects-board";

const DONE = "\u0000done";
/** One type's projects in a column per step. Dragging one moves the project itself. */
export function ProjectSteps({ type, projects, actions, onMove }: { type: BoardType; projects: BoardProject[]; actions: CardActions; onMove: (project: BoardProject, to: string | null) => void }) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const columns = [...type.steps.map((step) => ({ key: step.key, label: step.label })), { key: DONE, label: "Done" }];
  // A project with its own steps sits in the column closest to where it is.
  const columnOf = (project: BoardProject) => {
    if (!project.current) return DONE;
    if (type.steps.some((step) => step.key === project.current)) return project.current;
    const at = project.steps.findIndex((step) => step.key === project.current);
    return type.steps[Math.min(type.steps.length - 1, Math.round(at / Math.max(1, project.steps.length) * type.steps.length))]?.key || DONE;
  };
  /** The same step in this project, when it has it. */
  const target = (project: BoardProject, key: string) => key === DONE ? null : project.steps.find((step) => step.key === key)?.key;
  const drop = (key: string) => { const project = projects.find((entry) => entry.id === dragging); setDragging(null); setOver(null); if (!project || columnOf(project) === key) return; const to = target(project, key); if (to !== undefined) onMove(project, to); };
  return <div className="prj-columns" style={{ "--columns": columns.length } as React.CSSProperties}>{columns.map((column) => {
    const here = projects.filter((project) => columnOf(project) === column.key);
    return <section key={column.key} aria-label={column.label} data-over={(over === column.key && dragging) || undefined}
      onDragOver={(event) => { const project = projects.find((entry) => entry.id === dragging); if (!project || target(project, column.key) === undefined) return; event.preventDefault(); setOver(column.key); }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); }} onDrop={(event) => { event.preventDefault(); drop(column.key); }}>
      <h3>{column.label}{here.length ? <small>{here.length}</small> : null}</h3>
      {here.map((project) => { const waiting = needsYou(project); return <article key={project.id} draggable data-dragging={dragging === project.id || undefined}
        onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", project.name); setDragging(project.id); }} onDragEnd={() => { setDragging(null); setOver(null); }}
        onContextMenu={(event) => openClusterMenu(event, project.name, [...actions.menu(project), ...columns.filter((entry) => entry.key !== column.key && target(project, entry.key) !== undefined).map((entry, index) => ({ id: `to-${entry.key}`, label: entry.key === DONE ? "Mark all steps done" : `Move to ${entry.label}`, icon: "forward" as const, separatorBefore: !index, onSelect: () => onMove(project, target(project, entry.key) ?? null) }))])}>
        <button type="button" onClick={() => actions.open(project.id)}><ProjectCover project={project} /><strong>{project.name}</strong>
          <span className="prj-card__foot"><NextDate project={project} /><Crew project={project} nameOf={actions.nameOf} max={3} /></span></button>
        {waiting.length ? <span className="prj-waiting" title={waiting.join("\n")}><ClusterIcon name="clock" />{waiting.length === 1 ? waiting[0] : waiting.length}</span> : null}
      </article>; })}
    </section>;
  })}</div>;
}
