import { useLayoutEffect, useRef } from "react";
import { ClusterIcon } from "../../components/ClusterIcon";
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
