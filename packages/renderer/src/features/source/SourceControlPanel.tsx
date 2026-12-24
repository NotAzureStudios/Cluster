import { useEffect, useMemo, useRef, useState } from "react";
import { serializeClusterDeepLink } from "@cluster/shared";
import { ClusterButton, ClusterIconButton, ClusterLinkButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { api, formatApiError } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import type { Project, User } from "../application/application-models";
import { ProjectCollaborationStrip } from "../collaboration";
import { useGitCloneUrl } from "../projects/git-clone-url";
import { readFocusedSourceCommit, readFocusedSourceReview } from "../projects/source-review-navigation";
import { clusterWorkPermalink } from "../workflow/work-actions";
import type { ClusterWorkNavigationTarget } from "../workflow/work-navigation-types";
import { useSourceApi, type SourceCommitRow, type SourceControlPayload, type SourceLock, type SourceRefs, type SourceReview, type SourceUndoResult } from "./source-api";
import { fileName, folderOf, fullDate, SourceEmpty, SourceLoading, when } from "./source-parts";
import { SourceBranches } from "./SourceBranches";
import { SourceFiles } from "./SourceFiles";
import { SourceHistory } from "./SourceHistory";
import { SourceReviews, type SourceReviewDraft } from "./SourceReviews";
import { SourceSettings } from "./SourceSettings";
import "./source.css";

/* Project → Source Control: the files on a branch, how they got there, and
   getting changes in. Styled only by source.css (sx-*). */

const HOSTS: Record<string, string> = { "source.github": "GitHub", "source.gitlab": "GitLab", "source.gitea": "Gitea", "source.forgejo": "Forgejo" };
function hostOf(url: string) {
  try { const host = new URL(url).hostname.replace(/^www\./, ""); return host === "github.com" ? "GitHub" : host === "gitlab.com" ? "GitLab" : host; } catch { return "Remote"; }
}
type View = "files" | "history" | "branches" | "reviews" | "locks" | "settings";

export function SourceControlPanel({ project, users, currentUser, canContribute, canManage, permissionReason, onOpenConnections }: { project: Project; users: User[]; currentUser: User; canContribute: boolean; canManage: boolean; permissionReason: string; onOpenConnections: () => void }) {
  const [repositoryId, setRepositoryId] = useState(""), source = useSourceApi(project.id, repositoryId);
  const [payload, setPayload] = useState<SourceControlPayload | null>(null), [refs, setRefs] = useState<SourceRefs | null>(null), [locks, setLocks] = useState<SourceLock[] | null>(null);
  const [view, setView] = useState<View>("files"), [ref, setRef] = useState(""), [path, setPath] = useState(""), [historyPath, setHistoryPath] = useState("");
  const [commit, setCommit] = useState<string | null>(null), [reviewId, setReviewId] = useState<string | null>(null), [compare, setCompare] = useState<{ base: string; head: string } | null>(null), [draft, setDraft] = useState<SourceReviewDraft | null>(null);
  const [status, setStatus] = useState<{ text: string; bad?: boolean } | null>(null), [busy, setBusy] = useState(false), [version, setVersion] = useState(0);
  const [linkedReview, setLinkedReview] = useState<SourceReview | null>(null), [missingReview, setMissingReview] = useState(false);
  const [teams, setTeams] = useState<Array<{ id: string; name: string; archived?: boolean }>>([]);
  const operationBusyRef = useRef(false), turn = useRef(0);

  const repository = payload?.repository || null, defaultBranch = refs?.defaultBranch || payload?.binding?.defaultBranch || repository?.defaultBranch || "main";
  const at = ref || defaultBranch, ready = payload?.runtime?.mirrorState === "ready", hosted = repository?.hostingMode === "cluster";
  const operation = useMemo(() => payload?.operations.find((row) => row.status === "queued" || row.status === "running") || null, [payload]);
  const reviews = useMemo(() => [...(linkedReview && !payload?.reviews?.some((review) => review.id === linkedReview.id) ? [linkedReview] : []), ...(payload?.reviews || [])], [payload, linkedReview]);

  async function load(force = false) {
    const mine = ++turn.current;
    try {
      const next = await source.get<SourceControlPayload>("", {}, { force });
      if (mine !== turn.current) return;
      setPayload(next);
      if (!next.repository || next.runtime?.mirrorState !== "ready") return;
      const [nextRefs, nextLocks] = await Promise.all([source.get<SourceRefs>("refs", {}, { force }), source.get<{ supported: boolean; locks: SourceLock[] }>("locks", {}, { force })]);
      if (mine === turn.current) { setRefs(nextRefs); setLocks(nextLocks.supported ? nextLocks.locks : null); }
    } catch (error) { if (mine === turn.current) setStatus({ text: formatApiError(error), bad: true }); }
  }
  useEffect(() => { setRepositoryId(""); }, [project.id]);
  useEffect(() => {
    setPayload(null); setRefs(null); setLocks(null); setRef(""); setPath(""); setHistoryPath(""); setCommit(null); setCompare(null); setDraft(null); setLinkedReview(null); setStatus(null);
    void load();
    return () => { turn.current += 1; };
  }, [source.key]);
  useEffect(() => { void api<Array<{ id: string; name: string; archived?: boolean }>>("/api/team/teams").then((rows) => setTeams(rows.filter((row) => !row.archived))).catch(() => setTeams([])); }, [project.id]);
  // While Git is working, watch it; when it finishes, everything on screen may have moved.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (operation) { wasRunning.current = true; const timer = window.setTimeout(() => void load(true), 1_200); return () => window.clearTimeout(timer); }
    if (wasRunning.current) { wasRunning.current = false; setVersion((value) => value + 1); setStatus((current) => current?.bad ? current : null); }
  }, [operation?.id, operation?.status, operation?.progress, payload]);
  // A message has done its job after a few seconds; a problem stays until something else happens.
  useEffect(() => { if (!status || status.bad) return; const timer = window.setTimeout(() => setStatus(null), 6_000); return () => window.clearTimeout(timer); }, [status]);

  /* Links open an exact commit or review, from the address or while the page is open. */
  function focus(search: string) {
    const review = readFocusedSourceReview(search), revision = readFocusedSourceCommit(search);
    if (review) { setDraft(null); setReviewId(review); setView("reviews"); }
    else if (revision) void openCommit(revision);
  }
  useEffect(() => {
    focus(window.location.search);
    const follow = (event: Event) => {
      const detail = (event as CustomEvent<{ scope?: string; id?: string | null }>).detail;
      if (detail?.id && (detail.scope === "source-review" || detail.scope === "source-commit")) focus(`?inspect=${encodeURIComponent(`${detail.scope}:${detail.id}`)}`);
    };
    window.addEventListener("cluster:inspector-state-changed", follow);
    return () => window.removeEventListener("cluster:inspector-state-changed", follow);
  }, [project.id]);
  useEffect(() => {
    setMissingReview(false);
    if (!reviewId || !payload || payload.reviews?.some((review) => review.id === reviewId) || linkedReview?.id === reviewId) return;
    let gone = false;
    void source.get<{ review: SourceReview }>(`reviews/${encodeURIComponent(reviewId)}`).then((result) => { if (!gone) setLinkedReview(result.review); }).catch(() => { if (!gone) setMissingReview(true); });
    return () => { gone = true; };
  }, [reviewId, payload?.reviews, source.key]);
  // Links carry Cluster's id for a commit; the repository knows it by revision.
  async function openCommit(id: string) {
    setView("history");
    const revision = payload?.commits.find((row) => row.id === id)?.revision || (/^[0-9a-f]{7,64}$/i.test(id) ? id : null);
    if (revision) { setCommit(revision); return; }
    try { setCommit((await source.get<{ commit: { revision: string } }>(`commits/${encodeURIComponent(id)}`)).commit.revision); }
    catch { setStatus({ text: "That commit isn't here, or you can't see it.", bad: true }); }
  }

  async function perform(label: string, action: () => Promise<unknown>): Promise<boolean> {
    // React state alone doesn't guard double clicks in the same event turn.
    if (operationBusyRef.current) return false;
    operationBusyRef.current = true;
    setBusy(true);
    try {
      await action();
      setStatus({ text: label });
      await load(true);
      setVersion((value) => value + 1);
      return true;
    } catch (error) {
      setStatus({ text: formatApiError(error), bad: true });
      return false;
    } finally { operationBusyRef.current = false; setBusy(false); }
  }
  async function copyLink(kind: "source_commit" | "source_review", id: string) {
    const target: ClusterWorkNavigationTarget = { screen: "project", projectId: project.id, projectTab: "source", inspectScope: kind === "source_commit" ? "source-commit" : "source-review", inspectId: id };
    const native = new URL(window.location.href).searchParams.get("clusterDesktop") === "1";
    const copied = await copyClusterText((native ? serializeClusterDeepLink({ type: "resource", resource: { kind, id, projectId: project.id } }) : null) || clusterWorkPermalink(target));
    setStatus({ text: copied ? "Link copied." : "The clipboard isn't available.", bad: !copied });
  }

  const prefix = payload?.policy?.branchPrefixes?.[0] || "feature/";
  async function createBranch(from: string) {
    const name = (await promptCluster({ title: "New branch", message: `Starts from ${/^[0-9a-f]{40}$/.test(from) ? from.slice(0, 8) : from}.`, label: "Name", initialValue: prefix, confirmLabel: "Create" }))?.trim();
    if (name && await perform(`Created ${name}.`, () => source.send("POST", "branches", { name, from }))) { setRef(name); setView("branches"); }
  }
  async function renameBranch(name: string) {
    const newName = (await promptCluster({ title: "Rename branch", message: "Anyone who has it needs to fetch the new name.", label: "Name", initialValue: name, confirmLabel: "Rename" }))?.trim();
    if (newName && newName !== name && await perform(`Renamed to ${newName}.`, () => source.send("PATCH", "branches", { name, newName })) && ref === name) setRef(newName);
  }
  async function deleteBranches(names: string[]) {
    const unmerged = names.filter((name) => !refs?.branches.find((branch) => branch.name === name)?.merged);
    if (!await confirmCluster({ title: names.length === 1 ? `Delete ${names[0]}?` : `Delete ${names.length} merged branches?`, message: unmerged.length ? "Its commits aren't in the default branch, so they'd be lost." : `${names.length === 1 ? "Its" : "Their"} work is already in ${defaultBranch}.${names.length > 1 ? `\n${names.slice(0, 12).join(", ")}${names.length > 12 ? "…" : ""}` : ""}`, confirmLabel: "Delete", tone: "danger" })) return;
    await perform(names.length === 1 ? "Branch deleted." : "Branches deleted.", async () => { for (const name of names) await source.send("DELETE", "branches", undefined, { name }); });
    if (names.includes(ref)) setRef("");
  }
  async function makeDefault(name: string) {
    if (await confirmCluster({ title: `Make ${name} the default?`, message: "New clones start here, it becomes protected, and reviews go into it.", confirmLabel: "Make default" })) await perform(`${name} is the default.`, () => source.send("POST", "branches/default", { name }));
  }
  async function createTag(revision: string) {
    const name = (await promptCluster({ title: "New tag", message: `Marks ${/^[0-9a-f]{40}$/.test(revision) ? revision.slice(0, 8) : `the newest commit on ${revision}`}.`, label: "Name", placeholder: "v0.2", confirmLabel: "Add tag" }))?.trim();
    if (name) await perform(`Tagged ${name}.`, () => source.send("POST", "tags", { name, at: revision }));
  }
  async function deleteTag(name: string) {
    if (await confirmCluster({ title: `Delete the tag ${name}?`, message: "The commit it marks stays.", confirmLabel: "Delete", tone: "danger" })) await perform("Tag deleted.", () => source.send("DELETE", "tags", undefined, { name }));
  }
  /** Changes to a protected branch land on one of their own, ready to be reviewed. */
  async function undo(input: { revision: string; path?: string }, title: string, message: string, label: string) {
    const branch = refs?.branches.some((row) => row.name === at) ? at : defaultBranch, held = refs?.branches.find((row) => row.name === branch)?.protected || payload?.policy?.allowDirectPush === false;
    if (!await confirmCluster({ title, message: `${message} ${held ? `${branch} is protected, so this goes on a new branch for review.` : `This adds a commit to ${branch}.`}`, confirmLabel: label })) return;
    let result: SourceUndoResult | null = null;
    if (!await perform("Done.", async () => { result = await source.send<SourceUndoResult>("POST", "undo", { ...input, branch }); })) return;
    const made = result as SourceUndoResult | null;
    if (made?.created) { setDraft({ head: made.branch, base: branch }); setReviewId(null); setView("reviews"); } else if (made) { setCommit(made.revision); setView("history"); }
  }
  const undoCommit = (row: SourceCommitRow) => void undo({ revision: row.revision }, "Undo this commit?", `"${row.message.split("\n")[0]}" is taken back; later work stays.`, "Undo");
  const restoreFile = (file: string, revision: string) => void undo({ revision, path: file }, `Restore ${fileName(file)}?`, `It goes back to how it was at ${revision.slice(0, 8)}.`, "Restore");
  const lockFile = (file: string) => void perform(`${fileName(file)} is locked for you.`, () => source.send("POST", "locks", { path: file }));
  async function unlockFile(lock: SourceLock) {
    if (!lock.mine && !await confirmCluster({ title: `Release ${fileName(lock.path)}?`, message: `${lock.owner} has it checked out. Their unsaved work on it may conflict.`, confirmLabel: "Release", tone: "danger" })) return;
    await perform("Lock released.", () => source.send("POST", `locks/${encodeURIComponent(lock.id)}/release`, {}));
  }

  const cloneUrl = useGitCloneUrl(repository);
  const show = (next: View) => { setView(next); if (next !== "history") setCommit(null); if (next === "reviews") { setReviewId(null); setDraft(null); } if (next === "branches") setCompare(null); };
  const browse = (next: string) => { setRef(next); setPath(""); setCommit(null); setView("files"); };
  const history = (file: string, branch?: string) => { if (branch) setRef(branch); setHistoryPath(file); setCommit(null); setView("history"); };
  const openRevision = (revision: string) => { setCommit(revision); setView("history"); };
  const review = (head: string) => { setDraft({ head, base: defaultBranch }); setReviewId(null); setView("reviews"); };

  if (!payload) return <section className="sx">{status ? <p className="sx-notice" data-tone="danger" role="alert"><ClusterIcon name="warning" aria-hidden="true" />{status.text}<ClusterButton size="compact" variant="quiet" onClick={() => { setStatus(null); void load(true); }}>Try again</ClusterButton></p> : <section className="sx-card"><SourceLoading rows={9} /></section>}</section>;
  if (!repository) return <section className="sx"><div className="sx-none"><ClusterIcon name="code" aria-hidden="true" /><b>No repository</b><span>Link one of the studio's repositories to this project.</span>{canManage ? <ClusterButton variant="primary" size="compact" onClick={onOpenConnections}>Link repository</ClusterButton> : <small>{permissionReason}</small>}</div></section>;

  const failed = payload.operations.find((row) => row.status === "failed"), lastRun = payload.operations[0];
  const trouble = payload.runtime?.runtime.available === false ? payload.runtime.runtime.message || "Git isn't available on the server."
    : repository.syncState === "failed" ? repository.healthMessage || "Sync failed." : failed && failed === lastRun ? `${failed.payload?.sourceControl?.operationType === "merge_review" ? "The merge" : "The last sync"} failed${failed.lastError ? `: ${failed.lastError}` : "."}` : "";
  const openReviews = reviews.filter((row) => row.status === "open").length, next = payload.versionSuggestion?.suggestion;
  const refOptions = [...(refs && ![...refs.branches, ...refs.tags].some((row) => row.name === at) ? [{ value: at, label: at.slice(0, 8), meta: "commit" }] : []), ...(refs?.branches || []).map((branch) => ({ value: branch.name, label: branch.name })), ...(refs?.tags || []).map((tag) => ({ value: tag.name, label: tag.name, meta: "tag" }))];

  return <section className="sx">
    <header className="sx-bar">
      <span className="sx-repo" title={[repository.connection ? `Connected through ${repository.connection.displayName}` : "", repository.healthMessage || ""].filter(Boolean).join("\n") || undefined}>
        <i data-tone={trouble ? "danger" : operation ? "accent" : ready ? "good" : "warning"} data-running={operation ? "" : undefined} aria-hidden="true" />
        {(payload.repositories?.length || 0) > 1 ? <ClusterSelect ariaLabel="Repository" value={repositoryId || repository.id} options={payload.repositories!.map((row) => ({ value: row.id, label: row.name }))} onChange={(value) => setRepositoryId(value === payload.repositories?.find((row) => row.isPrimary)?.id ? "" : value)} /> : <b>{repository.name}</b>}
        <small>{repository.connection ? HOSTS[repository.connection.providerId] || "Remote" : repository.remoteUrl ? hostOf(repository.remoteUrl) : "Cluster"}</small>
      </span>
      {operation ? <span className="sx-op" role="status" title={operation.progressMessage || undefined}><span><i style={{ width: `${Math.max(6, operation.progress || 0)}%` }} /></span>{operation.payload?.sourceControl?.operationType === "merge_review" ? "Merging" : "Syncing"}</span>
        : <small className="sx-synced" title={fullDate(repository.lastSyncedAt)}>{repository.lastSyncedAt ? `Synced ${when(repository.lastSyncedAt) === "now" ? "just now" : when(repository.lastSyncedAt)}` : "Never synced"}</small>}
      {status && (status.bad || !operation) ? <span className="sx-status" data-tone={status.bad ? "danger" : "good"} role={status.bad ? "alert" : "status"}>{status.text}{status.bad ? <ClusterIconButton size="compact" label="Dismiss" onClick={() => setStatus(null)}><ClusterIcon name="close" /></ClusterIconButton> : null}</span> : null}
      <span className="sx-bar__end">
        {cloneUrl ? <ClusterButton variant="secondary" size="compact" title={cloneUrl} onClick={() => void copyClusterText(cloneUrl).then((copied) => setStatus(copied ? { text: "Clone address copied. Sign in with a token from Account → Git access." } : { text: "The clipboard isn't available.", bad: true }))}><ClusterIcon name="copy" aria-hidden="true" />Clone</ClusterButton> : null}
        {repository.remoteUrl ? <ClusterLinkButton href={repository.remoteUrl} target="_blank" rel="noreferrer" variant="quiet" size="compact">Open remote</ClusterLinkButton> : null}
        <ClusterIconButton size="compact" label="Sync" disabled={busy || Boolean(operation) || !canContribute} onClick={() => void perform("Syncing…", () => source.send("POST", "sync"))}><ClusterIcon name="sync" /></ClusterIconButton>
      </span>
    </header>
    <ProjectCollaborationStrip tool="project" projectId={project.id} activity={reviewId ? `Source review · ${reviews.find((row) => row.id === reviewId)?.title || ""}` : `Source · ${at}`} />
    {trouble ? <p className="sx-notice" data-tone="danger" role="alert"><ClusterIcon name="warning" aria-hidden="true" />{trouble}</p> : null}

    {!ready ? <section className="sx-card"><SourceEmpty icon="sync">{operation ? "Bringing the repository over…" : "Sync once to see files and history."}</SourceEmpty></section> : <>
      <nav className="sx-tabs">
        <ClusterSegmentedControl value={view} onChange={show} label="Source control" options={[
          { value: "files", label: "Files" }, { value: "history", label: "History" }, { value: "branches", label: refs?.branches.length ? `Branches ${refs.branches.length}` : "Branches" },
          { value: "reviews", label: openReviews ? `Reviews ${openReviews}` : "Reviews" }, ...(locks ? [{ value: "locks" as const, label: locks.length ? `Locks ${locks.length}` : "Locks" }] : []), { value: "settings", label: "Settings" }]} />
        {view === "files" ? <ClusterSelect ariaLabel="Branch" value={at} options={refOptions} onChange={(value) => setRef(value)} /> : null}
        {!canContribute ? <span className="sx-readonly" title={permissionReason}><ClusterIcon name="lock" aria-hidden="true" />View only</span> : null}
      </nav>
      {view === "files" ? <SourceFiles source={source} at={at} path={path} onPath={setPath} version={version} actions={{ canContribute, busy, locks, lock: lockFile, unlock: (lock) => void unlockFile(lock), history, commit: openRevision }} /> : null}
      {view === "history" ? <>
        {!commit && !historyPath && payload.versionSuggestion?.configured && next?.hasChanges ? <div className="sx-notice" data-tone="accent" title={next.rationale.join(" ")}><ClusterIcon name="spark" aria-hidden="true" />Next version <b>{next.label}</b><small>{next.commitCount} {next.commitCount === 1 ? "change" : "changes"} since {payload.versionSuggestion.latest?.label || "the start"}</small>{canManage ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void perform("Draft version made.", () => source.send("POST", "version", { bump: "auto" }))}>Make draft</ClusterButton> : null}</div> : null}
        <SourceHistory source={source} refs={refs} at={at} onAt={setRef} path={historyPath} onPath={setHistoryPath} open={commit} onOpen={setCommit} version={version} actions={{ canContribute, busy, browse, branchFrom: (revision) => void createBranch(revision), tag: (revision) => void createTag(revision), undo: undoCommit, restore: restoreFile, copyLink: (id) => void copyLink("source_commit", id) }} /></> : null}
      {view === "branches" ? <SourceBranches source={source} refs={refs} reviews={reviews} compare={compare} onCompare={setCompare} version={version} actions={{ canContribute, canManage, hosted, busy, create: (from) => void createBranch(from), rename: (name) => void renameBranch(name), remove: (names) => void deleteBranches(names), makeDefault: (name) => void makeDefault(name), tag: (revision) => void createTag(revision), removeTag: (name) => void deleteTag(name), browse, history: (branch) => history("", branch), review, commit: openRevision }} /> : null}
      {view === "reviews" ? <SourceReviews source={source} projectId={project.id} refs={refs} users={users} teams={teams} currentUser={currentUser} version={version} canContribute={canContribute} canManage={canManage} busy={busy} perform={perform} onCommit={openRevision} copyLink={(id) => void copyLink("source_review", id)} onDeleteBranch={(name) => void deleteBranches([name])} reviews={reviews} focused={reviewId} onFocus={setReviewId} draft={draft} onDraft={setDraft} operation={operation} missing={missingReview} onShowAll={() => { setReviewId(null); setMissingReview(false); }} /> : null}
      {view === "locks" && locks ? <section className="sx-card" aria-label="Locked files">
        {locks.length ? <ul className="sx-refs">{locks.map((lock) => <li key={lock.id}>
          <button type="button" className="sx-refs__main" onClick={() => { setRef(""); setPath(folderOf(lock.path)); setView("files"); }}><span><ClusterIcon name="lock" aria-hidden="true" /><b>{fileName(lock.path)}</b></span><small>{folderOf(lock.path)}</small></button>
          <span className="sx-facts"><span data-tone={lock.mine ? "accent" : undefined}>{lock.mine ? "You" : lock.owner}</span><span title={fullDate(lock.lockedAt)}>{when(lock.lockedAt)}</span></span>
          {lock.canRelease ? <ClusterButton size="compact" variant={lock.mine ? "secondary" : "quiet"} disabled={busy} onClick={() => void unlockFile(lock)}>{lock.mine ? "Unlock" : "Release"}</ClusterButton> : <span />}
          <ClusterActionMenu iconOnly label={`${fileName(lock.path)} actions`} items={[{ id: "history", label: "History", icon: "clock", onSelect: () => history(lock.path) }, { id: "copy", label: "Copy path", icon: "copy", onSelect: () => copyClusterText(lock.path).then(() => undefined) }]} />
        </li>)}</ul> : <SourceEmpty icon="lock">Nothing is locked. Unreal locks assets while someone edits them; you can also lock a file from Files.</SourceEmpty>}
      </section> : null}
      {view === "settings" ? <SourceSettings source={source} policy={payload.policy || null} defaultBranch={defaultBranch} operations={payload.operations} canManage={canManage} busy={busy} version={version} perform={perform} onFile={(file) => { setRef(""); setPath(folderOf(file)); setView("files"); }} /> : null}
    </>}
  </section>;
}
