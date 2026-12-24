import { useEffect, useMemo, useState } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterMultiSelect } from "../../components/ClusterMultiSelect";
import { ClusterTextarea } from "../../components/ClusterNativeControls";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { CollaborationPanel } from "../../components/CollaborationPanel";
import { PersonAvatar } from "../../components/PersonAvatar";
import { api, formatApiError } from "../../core/api";
import { levelLabel } from "../../core/format";
import type { User } from "../application/application-models";
import { displayUserName } from "../people/people-utils";
import { PeopleMultiPicker } from "../people/PeoplePicker";
import type { SourceApi, SourceComparison, SourceLineComment, SourceOperation, SourceRefs, SourceReview } from "./source-api";
import { SourceChanges, type SourceCommenting } from "./SourceChanges";
import { ChangeCount, fullDate, SourceEmpty, SourceLoading, useSourceData, when } from "./source-parts";

export type SourceReviewDraft = { head: string; base: string };
type WorkCandidate = { kind: string; id: string; label: string; context?: string | null };
type Shared = {
  source: SourceApi; projectId: string; refs: SourceRefs | null; users: User[]; teams: Array<{ id: string; name: string }>; currentUser: User; version: number;
  canContribute: boolean; canManage: boolean; busy: boolean;
  perform: (label: string, action: () => Promise<unknown>) => Promise<boolean>; onCommit: (revision: string) => void; copyLink: (id: string) => void; onDeleteBranch: (name: string) => void;
};

const STATE: Record<string, { label: string; tone: string }> = {
  ready: { label: "Ready", tone: "good" }, blocked: { label: "Waiting", tone: "warning" }, checking: { label: "Checking", tone: "accent" }, conflicted: { label: "Conflicts", tone: "danger" }, merged: { label: "Merged", tone: "accent" }, closed: { label: "Closed", tone: "" },
};
export const reviewState = (review: SourceReview) => STATE[review.status === "open" ? review.eligibilityState : review.status] || { label: levelLabel(review.eligibilityState), tone: "" };

function useWork(projectId: string) {
  const [work, setWork] = useState<WorkCandidate[]>([]);
  useEffect(() => {
    void api<{ candidates?: WorkCandidate[] }>(`/api/projects/${projectId}/workflow-link-candidates?limit=80`).then((result) => setWork((result.candidates || []).filter((row) => ["card", "ticket", "timeline", "control", "build", "qa_plan", "qa_session", "release"].includes(row.kind)))).catch(() => setWork([]));
  }, [projectId]);
  return work;
}
const workOptions = (work: WorkCandidate[], chosen: string[]) => [...work.map((row) => ({ value: `${row.kind}:${row.id}`, label: row.label })), ...chosen.filter((value) => !work.some((row) => `${row.kind}:${row.id}` === value)).map((value) => ({ value, label: levelLabel(value.split(":")[0]) }))];
const asLinks = (values: string[]) => values.map((value) => { const cut = value.indexOf(":"); return { targetType: value.slice(0, cut), targetId: value.slice(cut + 1) }; });

export function SourceReviews({ reviews, focused, onFocus, draft, onDraft, operation, missing, onShowAll, ...shared }: Shared & { reviews: SourceReview[]; focused: string | null; onFocus: (id: string | null) => void; draft: SourceReviewDraft | null; onDraft: (draft: SourceReviewDraft | null) => void; operation: SourceOperation | null; missing: boolean; onShowAll: () => void }) {
  const [show, setShow] = useState<"open" | "done">("open");
  const open = reviews.filter((review) => review.status === "open"), done = reviews.filter((review) => review.status !== "open");
  const current = reviews.find((review) => review.id === focused);
  if (draft) return <NewReview {...shared} draft={draft} onDraft={onDraft} onOpened={(id) => { onDraft(null); onFocus(id); }} />;
  if (current) return <ReviewView key={current.id} {...shared} review={current} operation={operation} onBack={() => onFocus(null)} />;
  const rows = show === "open" ? open : done, start = shared.refs?.branches.find((branch) => !branch.isDefault && !branch.merged && !open.some((review) => review.sourceBranch === branch.name))?.name;
  const nameOf = (id?: string | null) => { const person = shared.users.find((user) => user.id === id); return person ? displayUserName(person) : ""; };
  return <>
    <div className="cl-toolrow" role="group" aria-label="Reviews">
      <ClusterSegmentedControl value={show} onChange={setShow} label="Show" options={[{ value: "open", label: open.length ? `Open ${open.length}` : "Open" }, { value: "done", label: "Done" }]} />
      {shared.canContribute ? <span className="cl-toolrow__end"><ClusterButton size="compact" variant="primary" disabled={(shared.refs?.branches.length || 0) < 2} title={(shared.refs?.branches.length || 0) < 2 ? "Push a branch first" : undefined} onClick={() => onDraft({ head: start || shared.refs!.branches.find((branch) => !branch.isDefault)!.name, base: shared.refs!.defaultBranch })}><ClusterIcon name="plus" aria-hidden="true" />New review</ClusterButton></span> : null}
    </div>
    <section className="sx-card" aria-label="Reviews">
      {missing ? <p className="sx-notice" data-tone="warning">That review isn't in this project any more. <ClusterButton size="compact" variant="quiet" onClick={onShowAll}>Show all</ClusterButton></p> : null}
      {rows.length ? <ul className="sx-refs">{rows.map((review) => {
        const state = reviewState(review), summary = review.changeSummary || {};
        return <li key={review.id} id={`cluster-source-review-${review.id}`} tabIndex={-1}>
          <button type="button" className="sx-refs__main" onClick={() => onFocus(review.id)}><span><i data-tone={state.tone || undefined}>{state.label}</i><b>{review.title}</b></span><small>{review.sourceBranch} → {review.targetBranch}{nameOf(review.createdById) ? ` · ${nameOf(review.createdById)}` : ""} · <span title={fullDate(review.updatedAt)}>{when(review.updatedAt)}</span></small></button>
          <span className="sx-facts">{summary.requiredApprovals ? <span data-tone={(summary.approvals || 0) >= summary.requiredApprovals ? "good" : undefined}><ClusterIcon name="check" aria-hidden="true" />{summary.approvals || 0}/{summary.requiredApprovals}</span> : null}{summary.files ? <span>{summary.files} {summary.files === 1 ? "file" : "files"}</span> : null}</span>
          <ChangeCount additions={summary.additions ?? null} deletions={summary.deletions ?? null} />
          <ClusterActionMenu iconOnly label={`${review.title} actions`} items={[{ id: "open", label: "Open", icon: "chevron-right", onSelect: () => onFocus(review.id) }, { id: "copy-link", label: "Copy link", icon: "link", onSelect: () => shared.copyLink(review.id) }]} />
        </li>;
      })}</ul> : <SourceEmpty icon="check">{show === "open" ? "Nothing is waiting for review." : "No finished reviews yet."}</SourceEmpty>}
    </section>
  </>;
}

function NewReview({ source, projectId, refs, users, teams, currentUser, version, canContribute, busy, perform, onCommit, draft, onDraft, onOpened }: Shared & { draft: SourceReviewDraft; onDraft: (draft: SourceReviewDraft | null) => void; onOpened: (id: string) => void }) {
  const { data, error } = useSourceData(() => source.get<SourceComparison>("compare", draft), [source.key, draft.head, draft.base, version]);
  const [title, setTitle] = useState(""), [description, setDescription] = useState(""), [people, setPeople] = useState<string[]>([]), [groups, setGroups] = useState<string[]>([]), [links, setLinks] = useState<string[]>([]);
  const work = useWork(projectId), options = (refs?.branches || []).map((branch) => ({ value: branch.name, label: branch.name }));
  // One commit already says what the change is; more than one reads better as the branch's name.
  const suggested = data?.commits.length === 1 ? data.commits[0].message.split("\n")[0] : levelLabel((draft.head.split("/").pop() || "").replace(/[-_]+/g, " "));
  const send = () => perform("Review opened.", async () => {
    const result = await source.send<{ review: { id: string } }>("POST", "reviews", { sourceBranch: draft.head, targetBranch: draft.base, title: title.trim() || suggested, description: description.trim() || null, reviewerIds: people, reviewerTeamIds: groups, links: asLinks(links) });
    onOpened(result.review.id);
  });
  return <>
    <div className="cl-toolrow" role="group" aria-label="New review">
      <ClusterIconButton size="compact" label="Cancel" onClick={() => onDraft(null)}><ClusterIcon name="chevron-left" /></ClusterIconButton>
      <ClusterSelect ariaLabel="Branch to review" value={draft.head} options={options} onChange={(head) => onDraft({ ...draft, head })} /><ClusterIcon name="arrow" className="sx-into" aria-label="into" /><ClusterSelect ariaLabel="Into" value={draft.base} options={options} onChange={(base) => onDraft({ ...draft, base })} />
      <span className="cl-toolrow__end"><ClusterButton size="compact" variant="primary" disabled={!canContribute || busy || !data?.ahead} onClick={() => void send()}>Open review</ClusterButton></span>
    </div>
    <section className="sx-card sx-form">
      <ClusterTextInput value={title} onChange={(event) => setTitle(event.target.value)} placeholder={suggested || "Title"} aria-label="Title" />
      <ClusterTextarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="What to look at" aria-label="Description" />
      <div className="sx-form__pick"><PeopleMultiPicker label="Reviewers" values={people} onChange={setPeople} people={users.filter((user) => user.id !== currentUser.id)} />
        {teams.length ? <label><span>Teams</span><ClusterMultiSelect values={groups} onChange={setGroups} options={teams.map((team) => ({ value: team.id, label: team.name }))} ariaLabel="Reviewer teams" placeholder="Add team" /></label> : null}
        {work.length ? <label><span>Covers</span><ClusterMultiSelect values={links} onChange={setLinks} options={workOptions(work, links)} ariaLabel="Linked work" placeholder="Link work" /></label> : null}</div>
    </section>
    <section className="sx-card">{error ? <SourceEmpty icon="warning">{error}</SourceEmpty> : !data ? <SourceLoading /> : !data.ahead ? <SourceEmpty icon="check">{draft.head} has nothing that {draft.base} doesn't.</SourceEmpty> : <>
      {data.conflicts.length ? <p className="sx-notice" data-tone="danger"><ClusterIcon name="warning" aria-hidden="true" />Conflicts in {data.conflicts.slice(0, 4).join(", ")}. You can open the review, but it can't merge until they're resolved.</p> : null}
      <CommitList commits={data.commits} onCommit={onCommit} open={data.commits.length <= 5} /><SourceChanges source={source} base={data.mergeBase} head={data.headRevision} changes={data} /></>}</section>
  </>;
}

function CommitList({ commits, onCommit, open }: { commits: SourceComparison["commits"]; onCommit: (revision: string) => void; open: boolean }) {
  return <details className="sx-commits" open={open}><summary>{commits.length} {commits.length === 1 ? "commit" : "commits"}</summary><ul>{commits.map((commit) => <li key={commit.revision}><button type="button" onClick={() => onCommit(commit.revision)}><b>{commit.message.split("\n")[0]}</b><small>{commit.authorName} · {when(commit.committedAt)}</small><code>{commit.shortRevision}</code></button></li>)}</ul></details>;
}

function ReviewView({ source, projectId, review, users, teams, currentUser, refs, version, canContribute, canManage, busy, perform, onCommit, copyLink, onDeleteBranch, operation, onBack }: Shared & { review: SourceReview; operation: SourceOperation | null; onBack: () => void }) {
  const live = review.status === "open", state = reviewState(review), path = `reviews/${encodeURIComponent(review.id)}`;
  // An open review follows its branches; a finished one keeps the commits it ended with.
  const range = live ? { base: review.targetBranch, head: review.sourceBranch } : { base: review.targetRevision, head: review.sourceRevision };
  const { data, error } = useSourceData(() => source.get<SourceComparison>("compare", range), [source.key, range.base, range.head, version]);
  const [tab, setTab] = useState<"changes" | "talk">("changes"), [note, setNote] = useState(""), [deciding, setDeciding] = useState(false);
  const [comments, setComments] = useState<SourceLineComment[]>([]), [problem, setProblem] = useState("");
  const work = useWork(projectId), links = (review.linkedWork || []).map((link) => `${link.targetType}:${link.targetId}`);
  useEffect(() => { let gone = false; void source.get<{ comments: SourceLineComment[] }>(`${path}/comments`, {}, { force: true }).then((result) => { if (!gone) setComments(result.comments); }).catch(() => undefined); return () => { gone = true; }; }, [source.key, path, version]);
  useEffect(() => { document.getElementById(`cluster-source-review-${review.id}`)?.focus({ preventScroll: true }); }, [review.id]);
  const talk = async (work: () => Promise<{ comments: SourceLineComment[] }>) => { try { setComments((await work()).comments); setProblem(""); return true; } catch (cause) { setProblem(formatApiError(cause)); return false; } };
  const commenting = useMemo<SourceCommenting>(() => ({
    comments, currentUserId: currentUser.id, canComment: canContribute && live,
    add: (place, body) => talk(() => source.send("POST", `${path}/comments`, { ...place, body, revision: data?.headRevision })),
    resolve: (id, resolved) => void talk(() => source.send("PATCH", `${path}/comments/${id}`, { resolved })),
    remove: (id) => void talk(() => source.send("DELETE", `${path}/comments/${id}`)),
  }), [comments, currentUser.id, canContribute, live, source.key, path, data?.headRevision]);
  const mine = review.createdById === currentUser.id, summary = review.changeSummary || {}, waiting = comments.filter((comment) => !comment.threadId && !comment.resolvedAt).length;
  const decide = async (decision: "approved" | "changes_requested") => { if (await perform(decision === "approved" ? "Approved." : "Changes requested.", () => source.send("POST", `${path}/decision`, { decision, comment: note.trim() || undefined }))) { setNote(""); setDeciding(false); } };
  const merging = operation?.payload?.sourceControl?.operationType === "merge_review";
  const branchLeft = review.status === "merged" && refs?.branches.some((branch) => branch.name === review.sourceBranch && !branch.protected);
  const nameOf = (id: string) => { const person = users.find((user) => user.id === id); return person ? displayUserName(person) : "Someone"; };
  const verdicts = (review.decisions || []).filter((decision) => decision.decision !== "commented" || decision.comment);
  return <>
    <section className="sx-card sx-review" id={`cluster-source-review-${review.id}`} tabIndex={-1} aria-label={`Source review: ${review.title}`}>
      <header className="sx-detail-head"><ClusterIconButton size="compact" label="Back to reviews" onClick={onBack}><ClusterIcon name="chevron-left" /></ClusterIconButton>
        <div><h3>{review.title}</h3><small><i data-tone={state.tone || undefined}>{state.label}</i>{review.sourceBranch} → {review.targetBranch}{review.createdById ? ` · ${nameOf(review.createdById)}` : ""}</small></div>
        {live && canContribute && !mine ? <ClusterButton size="compact" variant={deciding ? "secondary" : review.eligibilityState === "ready" && canManage ? "secondary" : "primary"} disabled={busy} onClick={() => setDeciding(!deciding)}>Decide</ClusterButton> : null}
        {live && canManage ? <ClusterButton size="compact" variant="primary" disabled={busy || merging || review.eligibilityState !== "ready"} title={review.eligibilityState === "ready" ? undefined : review.eligibilityMessage || undefined} onClick={() => void perform("Merging…", () => source.send("POST", `${path}/merge`))}>{merging ? "Merging…" : "Merge"}</ClusterButton> : null}
        {branchLeft && canContribute ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => onDeleteBranch(review.sourceBranch)}>Delete branch</ClusterButton> : null}
        <ClusterActionMenu iconOnly label="Review actions" items={[
          { id: "copy", label: "Copy link", icon: "link", onSelect: () => copyLink(review.id) },
          ...(live ? [{ id: "recheck", label: "Check again", icon: "refresh" as const, disabled: busy, onSelect: () => void perform("Checked.", () => source.send("POST", `${path}/refresh`)) }] : []),
          ...(canContribute && review.status !== "merged" ? [{ id: "state", label: live ? "Close without merging" : "Open again", icon: live ? "close" as const : "undo" as const, separatorBefore: true, disabled: busy, onSelect: () => void perform(live ? "Review closed." : "Review opened again.", () => source.send("POST", `${path}/state`, { open: !live })) }] : []),
        ]} /></header>
      {review.description ? <p className="sx-commit__body">{review.description}</p> : null}
      {live && review.eligibilityState !== "ready" && review.eligibilityMessage ? <p className="sx-notice" data-tone={review.eligibilityState === "conflicted" ? "danger" : "warning"}><ClusterIcon name="warning" aria-hidden="true" />{review.eligibilityMessage}</p> : null}
      {review.mergedRevision ? <p className="sx-notice" data-tone="good"><ClusterIcon name="check" aria-hidden="true" />Merged {when(review.mergedAt)} as <button type="button" className="sx-link" onClick={() => onCommit(review.mergedRevision!)}><code>{review.mergedRevision.slice(0, 8)}</code></button></p> : null}
      {deciding ? <div className="sx-say"><ClusterTextarea rows={2} autoFocus value={note} onChange={(event) => setNote(event.target.value)} placeholder="What should change? Optional when approving." aria-label="Review note" /><span><ClusterButton size="compact" variant="secondary" disabled={busy || !note.trim()} onClick={() => void decide("changes_requested")}>Request changes</ClusterButton><ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void decide("approved")}>Approve</ClusterButton></span></div> : null}
      {verdicts.length ? <ul className="sx-verdicts">{verdicts.map((decision) => <li key={decision.id} data-tone={decision.decision === "approved" ? "good" : decision.decision === "changes_requested" ? "warning" : undefined}><PersonAvatar userId={decision.userId} name={nameOf(decision.userId)} /><b>{nameOf(decision.userId)}</b><span>{decision.decision === "approved" ? "approved" : decision.decision === "changes_requested" ? "asked for changes" : "commented"}</span>{decision.comment ? <q>{decision.comment}</q> : null}<small>{when(decision.updatedAt)}</small></li>)}</ul> : null}
      {live ? <div className="sx-form__pick">
        <PeopleMultiPicker label={summary.requiredApprovals ? `Reviewers · ${summary.approvals || 0} of ${summary.requiredApprovals} approved` : "Reviewers"} values={review.reviewerIds || []} onChange={(reviewerIds) => void perform("Reviewers updated.", () => source.send("PATCH", path, { reviewerIds, reviewerTeamIds: review.reviewerTeamIds || [] }))} people={users.filter((user) => user.id !== review.createdById)} disabled={!canContribute || busy} />
        {teams.length ? <label><span>Teams</span><ClusterMultiSelect values={review.reviewerTeamIds || []} onChange={(reviewerTeamIds) => void perform("Reviewers updated.", () => source.send("PATCH", path, { reviewerIds: review.reviewerIds || [], reviewerTeamIds }))} options={teams.map((team) => ({ value: team.id, label: team.name }))} ariaLabel="Reviewer teams" placeholder="Add team" disabled={!canContribute || busy} /></label> : null}
        {work.length || links.length ? <label><span>Covers</span><ClusterMultiSelect values={links} onChange={(values) => void perform("Linked work updated.", () => source.send("PUT", `${path}/links`, { links: asLinks(values) }))} options={workOptions(work, links)} ariaLabel="Linked work" placeholder="Link work" disabled={!canContribute || busy} /></label> : null}
      </div> : null}
    </section>
    <div className="cl-toolrow"><ClusterSegmentedControl value={tab} onChange={setTab} label="Review" options={[{ value: "changes", label: data ? `Changes ${data.total}` : "Changes" }, { value: "talk", label: "Discussion" }]} />
      {data?.behind && live ? <span className="sx-toolfacts">{data.behind} behind {review.targetBranch}</span> : null}{waiting ? <span className="sx-toolfacts"><ClusterIcon name="comment" aria-hidden="true" />{waiting} open</span> : null}</div>
    <section className="sx-card">{problem ? <p className="sx-notice" data-tone="danger" role="alert">{problem}</p> : null}
      {tab === "talk" ? <CollaborationPanel title="Discussion" entityType="source_review" entityId={review.id} users={users} currentUser={currentUser} compact />
        : error ? <SourceEmpty icon="warning">{live ? error : "These commits are no longer in the repository."}</SourceEmpty> : !data ? <SourceLoading /> : <><CommitList commits={data.commits} onCommit={onCommit} open={false} /><SourceChanges source={source} base={data.mergeBase} head={data.headRevision} changes={data} commenting={commenting} /></>}
    </section>
  </>;
}
