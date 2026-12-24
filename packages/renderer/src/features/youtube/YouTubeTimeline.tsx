import { useLayoutEffect, useRef, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { shortDate } from "./youtube-types";
import "./youtube-timeline.css";

export type TimelineStep = { key: string; label: string; done: boolean; at: string | null; auto: boolean };
export type Timeline = { steps: TimelineStep[]; current: string | null };

/** Where a video is, step by step, ending on the day it goes live. Uploaded and Live fill themselves in. */
export function VideoTimeline({ timeline, onToggle }: { timeline: Timeline; onToggle?: (key: string, done: boolean) => void }) {
  const list = useRef<HTMLOListElement | null>(null);
  // On a narrow screen, start with the current step in view.
  useLayoutEffect(() => {
    const row = list.current, current = row?.querySelector<HTMLElement>("[data-state='current']");
    if (row && current) row.scrollLeft = current.offsetLeft - (row.clientWidth - current.clientWidth) / 2;
  }, [timeline.current]);
  return <ol className="yt-steps" ref={list}>{timeline.steps.map((step) => {
    const state = step.done ? "done" : step.key === timeline.current ? "current" : "todo";
    const body = <><i>{step.done ? <ClusterIcon name="check" /> : null}</i><span>{step.label}</span><small>{step.at ? shortDate(step.at) : ""}</small></>;
    return <li key={step.key} data-state={state}>{onToggle && !step.auto ? <button type="button" aria-pressed={step.done} aria-label={`${step.label}: ${step.done ? "done" : "not done"}`} onClick={() => onToggle(step.key, !step.done)}>{body}</button> : <span>{body}</span>}</li>;
  })}</ol>;
}

/** The studio's own steps. A renamed step keeps its ticks. */
export function StepsEditor({ steps, onClose, onSaved }: { steps: Array<{ key?: string; label: string }>; onClose: () => void; onSaved: () => void }) {
  const [rows, setRows] = useState(steps.map((step) => ({ ...step })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save() {
    setBusy(true); setError("");
    try { await api("/api/youtube/video-steps", { method: "PUT", body: JSON.stringify({ steps: rows.filter((row) => row.label.trim()).map(({ key, label }) => ({ ...(key ? { key } : {}), label: label.trim() })) }) }); onSaved(); }
    catch (cause) { setError(apiErrorPresentation(cause).message); setBusy(false); }
  }
  const move = (index: number, by: number) => setRows((current) => { const next = [...current]; const [row] = next.splice(index, 1); next.splice(index + by, 0, row); return next; });
  return <ClusterModal open onClose={onClose} busy={busy} className="yt-dialog yt-dialog--small" ariaLabel="Video steps">
    <header><h2>Video steps</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <ul className="yt-stepedit">{rows.map((row, index) => <li key={index}>
      <ClusterTextInput aria-label={`Step ${index + 1}`} value={row.label} maxLength={24} onChange={(event) => setRows(rows.map((entry, at) => at === index ? { ...entry, label: event.target.value } : entry))} />
      <button type="button" className="yt__icon" aria-label={`Move ${row.label} earlier`} disabled={!index} onClick={() => move(index, -1)}><ClusterIcon name="chevron-up" /></button>
      <button type="button" className="yt__icon" aria-label={`Move ${row.label} later`} disabled={index === rows.length - 1} onClick={() => move(index, 1)}><ClusterIcon name="chevron-down" /></button>
      <button type="button" className="yt__icon" aria-label={`Remove ${row.label}`} disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button>
    </li>)}</ul>
    {rows.length < 8 ? <ClusterButton size="compact" variant="quiet" onClick={() => setRows([...rows, { label: "" }])}><ClusterIcon name="plus" />Add step</ClusterButton> : null}
    <p className="yt__fine">Uploaded and Live come after these.</p>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <footer><ClusterButton variant="quiet" onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!rows.some((row) => row.label.trim())} onClick={() => void save()}>Save</ClusterButton></footer>
  </ClusterModal>;
}
