import { useEffect, useState } from "react";
import { ClusterButton, ClusterIconButton } from "../../../components/ClusterButton";
import { ClusterIcon } from "../../../components/ClusterIcon";
import { promptCluster } from "../../../components/cluster-dialog-service";
import { PersonPicture } from "../../../components/PersonAvatar";
import { formatRelativeTime } from "../../../core/format";
import type { User } from "../../application/application-models";
import { ItemPicker } from "../../picker";
import { approverLabel } from "./shape-editors";
import type { ProjectReview, ProjectSetupControl } from "./use-project-setup";
import "./project-progress.css";

const nameOf = (users: User[], id: string | null | undefined) => { const user = users.find((entry) => entry.id === id); return user?.displayName || user?.username || "Someone"; };

/** Where the project is: its steps, and the reviews on the one that's open. */
export function ProjectProgress({ control, users, me, onOpenSubject }: { control: ProjectSetupControl; users: User[]; me: string; onOpenSubject: (type: string, id: string) => void }) {
  const { setup, run, busy, error } = control;
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [setup?.projectId, setup?.current]);
  if (!setup) return null;
  const { steps, current, reviews, canContribute } = setup;
  const open = picked && steps.some((step) => step.key === picked) ? picked : current || steps[steps.length - 1].key;
  const step = steps.find((entry) => entry.key === open)!, shown = reviews.filter((review) => review.step === open);
  const post = (body: unknown) => run(`/api/projects/${setup.projectId}/step`, "POST", body);
  const waitingOnMe = (key: string) => reviews.some((review) => review.step === key && review.latest?.status === "waiting" && review.latest.approverIds.includes(me) && !review.latest.decisions.some((entry) => entry.userId === me));
  const held = setup.reviewsBlock && !step.doneAt && shown.some((review) => review.latest?.status !== "approved");
  return <section className="pg" aria-label="Progress" data-busy={busy || undefined}>
    <ol className="pg-steps">{steps.map((entry) => <li key={entry.key} data-state={entry.doneAt ? "done" : entry.key === current ? "current" : "todo"} data-open={entry.key === open || undefined}>
      <button type="button" className="pg-tick" disabled={!canContribute || busy} aria-pressed={Boolean(entry.doneAt)} aria-label={`${entry.label}: ${entry.doneAt ? "done" : "not done"}`} title={entry.doneAt ? "Mark as not done" : "Mark as done"} onClick={() => void post({ tick: { [entry.key]: !entry.doneAt } })}>{entry.doneAt ? <ClusterIcon name="check" /> : null}</button>
      <button type="button" className="pg-name" aria-expanded={entry.key === open} onClick={() => setPicked(entry.key)}>{entry.label}{waitingOnMe(entry.key) ? <i title="Waiting on you" /> : null}</button>
    </li>)}</ol>
    <div className="pg-body">
      <header><strong>{step.label}</strong><small>{step.doneAt ? `Done ${formatRelativeTime(step.doneAt)}` : step.key === current ? "Now" : ""}</small>
        {canContribute && !step.doneAt ? <ClusterButton size="compact" variant={step.key === current && !held ? "primary" : "secondary"} disabled={busy || held} title={held ? "Its reviews have to be approved first" : undefined} onClick={() => void post({ tick: { [step.key]: true } })}><ClusterIcon name={held ? "lock" : "check"} />Done</ClusterButton> : null}
        {canContribute && step.key !== current ? <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => void post({ to: step.key })}>Move here</ClusterButton> : null}
      </header>
      {shown.length ? <ul className="pg-reviews">{shown.map((review) => <Review key={review.key} review={review} control={control} users={users} me={me} onOpenSubject={onOpenSubject} />)}</ul> : null}
      {error ? <p className="pg-error" role="alert">{error}</p> : null}
    </div>
  </section>;
}

const STATUS = { waiting: "Waiting", approved: "Approved", changes: "Changes asked", cancelled: "" } as const;

function Review({ review, control, users, me, onOpenSubject }: { review: ProjectReview; control: ProjectSetupControl; users: User[]; me: string; onOpenSubject: (type: string, id: string) => void }) {
  const { setup, run, busy } = control;
  const [picking, setPicking] = useState(false);
  const last = review.latest?.status === "cancelled" ? null : review.latest;
  const waiting = last?.status === "waiting", mine = waiting && last.approverIds.includes(me) && !last.decisions.some((entry) => entry.userId === me);
  const people = waiting ? last.approverIds : review.approverIds;
  const ask = (subjectId?: string) => run(`/api/projects/${setup!.projectId}/reviews`, "POST", { key: review.key, ...(subjectId ? { subjectId } : {}) });
  const answer = async (decision: "approved" | "changes") => {
    const note = decision === "changes" ? await promptCluster({ title: "Ask for changes", message: "", label: "What should change?", initialValue: "", confirmLabel: "Send" }) : null;
    if (decision === "changes" && note === null) return;
    void run(`/api/project-reviews/${last!.id}/decision`, "POST", { decision, ...(note?.trim() ? { note: note.trim() } : {}) });
  };
  const reply = last && last.status !== "waiting" ? last.decisions.find((entry) => entry.decision === last.status) : null;
  return <li data-status={last?.status || "none"}>
    <i className="pg-dot" aria-hidden="true">{last?.status === "approved" ? <ClusterIcon name="check" /> : null}</i>
    <span className="pg-copy"><b>{review.label}</b>
      <small>{last ? <>{STATUS[last.status]}{last.round > 1 ? ` · round ${last.round}` : ""}{last.subjectTitle && last.subjectId ? <> · <button type="button" onClick={() => onOpenSubject(last.subjectType, last.subjectId!)}>{last.subjectTitle}</button></> : null}</> : `${approverLabel(review.approver)}${review.everyone && people.length > 1 ? ", all of them" : ""}`}</small>
      {reply?.note ? <q>{reply.note}<cite> {nameOf(users, reply.userId)}</cite></q> : waiting && last.note ? <q>{last.note}<cite> {nameOf(users, last.requestedById)}</cite></q> : null}
    </span>
    <span className="pg-people">{people.slice(0, 5).map((id) => <span key={id} title={`${nameOf(users, id)}${last?.decisions.some((entry) => entry.userId === id && entry.decision === "approved") ? ", approved" : ""}`} data-approved={last?.decisions.some((entry) => entry.userId === id && entry.decision === "approved") || undefined}><PersonPicture userId={id} name={nameOf(users, id)} imageUrl={users.find((user) => user.id === id)?.avatarUrl} /></span>)}</span>
    <span className="pg-act">
      {mine ? <><ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void answer("approved")}>Approve</ClusterButton><ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void answer("changes")}>Ask for changes</ClusterButton></>
        : !waiting && setup!.canContribute ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => review.subject === "file" ? setPicking(true) : void ask()}>{last?.status === "approved" ? "Review again" : last ? "Send again" : "Ask for review"}</ClusterButton> : null}
      {waiting && (last.requestedById === me || setup!.canManage) ? <ClusterIconButton size="compact" label="Take the review back" disabled={busy} onClick={() => void run(`/api/project-reviews/${last.id}`, "DELETE")}><ClusterIcon name="close" /></ClusterIconButton> : null}
    </span>
    {picking ? <ItemPicker filesOnly title={`${review.label}: pick the file`} action="Ask for review" onClose={() => setPicking(false)} onChoose={async (items) => { setPicking(false); const file = items[0]?.library; if (file) await ask(file.id); }} /> : null}
  </li>;
}
