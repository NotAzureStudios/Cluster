import { useState, type DragEvent, type ReactNode } from "react";
import {
  CLUSTER_PROJECT_MODULES, CLUSTER_REVIEW_SUBJECTS, CLUSTER_TEAM_PRESETS, normalizeClusterProjectTypeId,
  type ClusterProjectModuleId, type ClusterProjectReviewRule, type ClusterProjectStep,
} from "@cluster/shared";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { ClusterSelect } from "../../../components/ClusterSelect";
import { ClusterTextInput } from "../../../components/ClusterTextInput";
import { LibraryIcon } from "../../../components/LibraryIcon";
import "./shape-editors.css";

/* The parts of a project's shape, edited the same way on a type and on one project. */

export const APPROVERS: Array<{ value: string; label: string; meta?: string }> = [
  { value: "lead", label: "Project lead" }, { value: "crew", label: "Anyone on the crew" },
  ...CLUSTER_TEAM_PRESETS.flatMap((team) => team.roles.map((role) => ({ value: role.key, label: role.name, meta: team.name }))),
];
export const approverLabel = (key: string) => APPROVERS.find((entry) => entry.value === key)?.label || key;

export function moved<T>(list: readonly T[], from: number, to: number) {
  const next = [...list], [row] = next.splice(from, 1);
  next.splice(to, 0, row);
  return next;
}

/** Reordering by the grip, or with the arrow keys while it's focused. */
export function useReorder(count: number, onMove: (from: number, to: number) => void) {
  const [from, setFrom] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const end = () => { setFrom(null); setOver(null); };
  return {
    row: (index: number) => ({
      "data-over": over === index && from !== null && from !== index ? (from < index ? "after" : "before") : undefined, "data-dragging": from === index || undefined,
      onDragOver: (event: DragEvent) => { if (from === null) return; event.preventDefault(); setOver(index); },
      onDrop: (event: DragEvent) => { if (from === null) return; event.preventDefault(); if (from !== index) onMove(from, index); end(); },
    }),
    grip: (index: number, label: string) => <button type="button" className="sh-grip" draggable aria-label={`Move ${label}`} title="Drag, or use the arrow keys"
      onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", label); setFrom(index); }} onDragEnd={end}
      onKeyDown={(event) => { const to = event.key === "ArrowUp" ? index - 1 : event.key === "ArrowDown" ? index + 1 : -1; if (to >= 0 && to < count) { event.preventDefault(); onMove(index, to); } }}><ClusterIcon name="drag" /></button>,
  };
}

export function ModuleGrid({ on, onToggle, disabled, note }: { on: readonly ClusterProjectModuleId[]; onToggle: (id: ClusterProjectModuleId, next: boolean) => void; disabled?: boolean; note?: (id: ClusterProjectModuleId) => ReactNode }) {
  return <div className="sh-modules">{CLUSTER_PROJECT_MODULES.map((module) => {
    const active = on.includes(module.id), extra = note?.(module.id);
    return <button key={module.id} type="button" role="switch" aria-checked={active} disabled={disabled} onClick={() => onToggle(module.id, !active)}>
      <LibraryIcon set="tabler" name={module.icon} /><span><b>{module.label}</b><small>{extra || module.detail}</small></span><i aria-hidden="true" />
    </button>;
  })}</div>;
}

const freshKey = (label: string, taken: string[]) => { const base = normalizeClusterProjectTypeId(label).slice(0, 48); let key = base; for (let n = 2; taken.includes(key); n += 1) key = `${base}_${n}`; return key; };

/** Renaming keeps a step's key, so projects keep what they've ticked. */
export function StepsEditor({ steps, onChange, disabled }: { steps: ClusterProjectStep[]; onChange: (steps: ClusterProjectStep[]) => void; disabled?: boolean }) {
  const drag = useReorder(steps.length, (from, to) => onChange(moved(steps, from, to)));
  const add = (label: string) => { const value = label.trim().slice(0, 24); if (value) onChange([...steps, { key: freshKey(value, steps.map((step) => step.key)), label: value }]); };
  return <div className="sh-steps"><ol>{steps.map((step, index) => <li key={step.key} {...drag.row(index)}>
    {disabled ? null : drag.grip(index, step.label)}
    <Name value={step.label} max={24} label={`Step ${index + 1}`} disabled={disabled} onSave={(label) => onChange(steps.map((entry) => entry.key === step.key ? { ...entry, label } : entry))} />
    {disabled || steps.length < 2 ? null : <ClusterIconButton size="compact" label={`Remove ${step.label}`} onClick={() => onChange(steps.filter((entry) => entry.key !== step.key))}><ClusterIcon name="close" /></ClusterIconButton>}
  </li>)}</ol>
    {disabled || steps.length >= 10 ? null : <AddLine placeholder="Add a step" max={24} onAdd={add} />}
  </div>;
}

/** A name that saves when you leave it, and goes back if it's emptied. */
export function Name({ value, onSave, label, max, disabled, placeholder, optional }: { value: string; onSave: (value: string) => void; label: string; max: number; disabled?: boolean; placeholder?: string; optional?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const save = () => { const next = (draft ?? value).trim(); if ((next || optional) && next !== value) onSave(next); setDraft(null); };
  return <ClusterTextInput aria-label={label} value={draft ?? value} maxLength={max} disabled={disabled} placeholder={placeholder} onChange={(event) => setDraft(event.target.value)} onBlur={save}
    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { event.stopPropagation(); setDraft(null); } }} />;
}

export function AddLine({ placeholder, onAdd, max = 80 }: { placeholder: string; onAdd: (value: string) => void; max?: number }) {
  const [value, setValue] = useState("");
  return <form className="sh-add" onSubmit={(event) => { event.preventDefault(); if (!value.trim()) return; onAdd(value); setValue(""); }}>
    <ClusterTextInput aria-label={placeholder} placeholder={placeholder} value={value} maxLength={max} onChange={(event) => setValue(event.target.value)} />
    <ClusterIconButton size="compact" label={placeholder} type="submit" disabled={!value.trim()}><ClusterIcon name="plus" /></ClusterIconButton>
  </form>;
}

export function ReviewsEditor({ reviews, steps, modules, onChange, disabled }: { reviews: ClusterProjectReviewRule[]; steps: ClusterProjectStep[]; modules: readonly ClusterProjectModuleId[]; onChange: (reviews: ClusterProjectReviewRule[]) => void; disabled?: boolean }) {
  const drag = useReorder(reviews.length, (from, to) => onChange(moved(reviews, from, to)));
  const change = (key: string, patch: Partial<ClusterProjectReviewRule>) => onChange(reviews.map((entry) => entry.key === key ? { ...entry, ...patch } : entry));
  const subjects = (current: string) => CLUSTER_REVIEW_SUBJECTS.filter((entry) => entry.id === current || !("module" in entry) || modules.includes(entry.module)).map((entry) => ({ value: entry.id, label: entry.label }));
  return <div className="sh-reviews">
    {reviews.length ? <ul>{reviews.map((review, index) => <li key={review.key} {...drag.row(index)}>
      {disabled ? null : drag.grip(index, review.label)}
      <Name value={review.label} max={40} label="Review name" disabled={disabled} onSave={(label) => change(review.key, { label })} />
      <ClusterSelect ariaLabel={`What ${review.label} looks at`} value={review.subject} disabled={disabled} options={subjects(review.subject)} onChange={(subject) => change(review.key, { subject: subject as ClusterProjectReviewRule["subject"] })} />
      <ClusterSelect ariaLabel={`Who approves ${review.label}`} value={review.approver} disabled={disabled} options={APPROVERS} onChange={(approver) => change(review.key, { approver })} />
      <ClusterSelect ariaLabel={`How many approve ${review.label}`} value={review.everyone ? "all" : "one"} disabled={disabled} options={[{ value: "one", label: "One of them" }, { value: "all", label: "All of them" }]} onChange={(value) => change(review.key, { everyone: value === "all" })} />
      <ClusterSelect ariaLabel={`Step for ${review.label}`} value={steps.some((step) => step.key === review.step) ? review.step : steps[steps.length - 1]?.key || ""} disabled={disabled} options={steps.map((step) => ({ value: step.key, label: step.label }))} onChange={(step) => change(review.key, { step })} />
      {disabled ? null : <ClusterIconButton size="compact" label={`Remove ${review.label}`} onClick={() => onChange(reviews.filter((entry) => entry.key !== review.key))}><ClusterIcon name="close" /></ClusterIconButton>}
    </li>)}</ul> : <p className="sh-none">No reviews.</p>}
    {disabled || reviews.length >= 16 ? null : <AddLine placeholder="Add a review" max={40} onAdd={(label) => onChange([...reviews, { key: freshKey(label, reviews.map((entry) => entry.key)), label: label.trim(), subject: "none", approver: "lead", everyone: false, step: steps[steps.length - 1]?.key || "" }])} />}
  </div>;
}

export function ChipList({ items, onChange, placeholder, max, disabled, least = 0 }: { items: string[]; onChange: (items: string[]) => void; placeholder: string; max: number; disabled?: boolean; least?: number }) {
  const drag = useReorder(items.length, (from, to) => onChange(moved(items, from, to)));
  return <div className="sh-steps"><ol>{items.map((item, index) => <li key={item} {...drag.row(index)}>
    {disabled ? null : drag.grip(index, item)}
    <Name value={item} max={80} label={item} disabled={disabled} onSave={(next) => onChange(items.map((entry, at) => at === index ? next : entry).filter((entry, at, all) => all.indexOf(entry) === at))} />
    {disabled || items.length <= least ? null : <ClusterIconButton size="compact" label={`Remove ${item}`} onClick={() => onChange(items.filter((_, at) => at !== index))}><ClusterIcon name="close" /></ClusterIconButton>}
  </li>)}</ol>
    {disabled || items.length >= max ? null : <AddLine placeholder={placeholder} onAdd={(value) => { const next = value.trim(); if (!items.includes(next)) onChange([...items, next]); }} />}
  </div>;
}

export function ShapeCard({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <section className="sp-card sh-card"><header><h3>{title}</h3>{action}</header>{children}</section>;
}
export const FollowType = ({ label, onReset, disabled }: { label: string; onReset: () => void; disabled?: boolean }) => <ClusterButton size="compact" variant="quiet" disabled={disabled} onClick={onReset}><ClusterIcon name="reset" />Same as {label}</ClusterButton>;
