import { useMemo, useState } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import type { SourceApi, SourceBranchRow, SourceComparison, SourceRefs, SourceReview } from "./source-api";
import { SourceChanges } from "./SourceChanges";
import { fullDate, SourceEmpty, SourceLoading, useSourceData, when } from "./source-parts";

export type SourceBranchActions = {
  canContribute: boolean; canManage: boolean; hosted: boolean; busy: boolean;
  create: (from: string) => void; rename: (name: string) => void; remove: (names: string[]) => void; makeDefault: (name: string) => void;
  tag: (at: string) => void; removeTag: (name: string) => void; browse: (ref: string) => void; history: (ref: string) => void; review: (branch: string) => void; commit: (revision: string) => void;
};

/** How far a branch has moved from the default one, both ways. */
function Distance({ branch, most }: { branch: SourceBranchRow; most: number }) {
  if (branch.isDefault || branch.ahead === null || branch.behind === null) return <span />;
  const size = (count: number) => `${count ? Math.max(6, Math.round((Math.log1p(count) / Math.log1p(most || 1)) * 100)) : 0}%`;
  return <span className="sx-distance" title={`${branch.ahead} ahead, ${branch.behind} behind`}><small>{branch.behind || ""}</small><i><b style={{ width: size(branch.behind) }} /></i><i><b style={{ width: size(branch.ahead) }} /></i><small>{branch.ahead || ""}</small></span>;
}

export function SourceBranches({ source, refs, reviews, compare, onCompare, version, actions }: { source: SourceApi; refs: SourceRefs | null; reviews: SourceReview[]; compare: { base: string; head: string } | null; onCompare: (value: { base: string; head: string } | null) => void; version: number; actions: SourceBranchActions }) {
  const [kind, setKind] = useState<"branches" | "tags">("branches"), [query, setQuery] = useState("");
  const find = query.trim().toLowerCase();
  const branches = useMemo(() => [...(refs?.branches || [])].sort((a, b) => Number(b.isDefault) - Number(a.isDefault)).filter((branch) => `${branch.name} ${branch.author} ${branch.subject}`.toLowerCase().includes(find)), [refs, find]);
  const tags = (refs?.tags || []).filter((tag) => `${tag.name} ${tag.subject}`.toLowerCase().includes(find));
  const most = Math.max(1, ...branches.flatMap((branch) => [branch.ahead || 0, branch.behind || 0]));
  const merged = (refs?.branches || []).filter((branch) => branch.merged && !branch.protected && !branch.isDefault);
  if (!refs) return <section className="sx-card"><SourceLoading rows={5} /></section>;
  if (compare) return <Compare source={source} refs={refs} value={compare} onChange={onCompare} version={version} actions={actions} />;
  const reviewOf = (name: string) => reviews.find((review) => review.status === "open" && review.sourceBranch === name);
  const menu = (branch: SourceBranchRow): ClusterActionMenuItem[] => [
    { id: "browse", label: "Browse files", icon: "folder", onSelect: () => actions.browse(branch.name) },
    { id: "history", label: "History", icon: "clock", onSelect: () => actions.history(branch.name) },
    ...(branch.isDefault ? [] : [{ id: "compare", label: `Compare with ${refs.defaultBranch}`, icon: "panel-open" as const, onSelect: () => onCompare({ base: refs.defaultBranch, head: branch.name }) }]),
    ...(actions.canContribute ? [
      { id: "create", label: "New branch from this…", icon: "plus" as const, separatorBefore: true, onSelect: () => actions.create(branch.name) },
      ...(branch.protected ? [] : [{ id: "rename", label: "Rename…", icon: "pen" as const, onSelect: () => actions.rename(branch.name) }]),
      ...(actions.canManage && actions.hosted && !branch.isDefault ? [{ id: "default", label: "Make default…", icon: "star" as const, onSelect: () => actions.makeDefault(branch.name) }] : []),
      ...(branch.protected ? [] : [{ id: "delete", label: "Delete…", icon: "trash" as const, danger: true, onSelect: () => actions.remove([branch.name]) }]),
    ] : []),
  ];
  return <>
    <div className="cl-toolrow" role="group" aria-label="Branches and tags">
      <ClusterSegmentedControl value={kind} onChange={setKind} label="Show" options={[{ value: "branches", label: `Branches ${refs.branches.length}` }, { value: "tags", label: `Tags${refs.tags.length ? ` ${refs.tags.length}` : ""}` }]} />
      <ClusterSearchField className="cl-toolrow__search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search" aria-label={`Search ${kind}`} />
      {kind === "branches" && merged.length && actions.canContribute ? <ClusterButton size="compact" variant="quiet" disabled={actions.busy} onClick={() => actions.remove(merged.map((branch) => branch.name))}>Delete {merged.length} merged</ClusterButton> : null}
      {actions.canContribute ? <ClusterButton size="compact" variant="primary" onClick={() => kind === "branches" ? actions.create(refs.defaultBranch) : actions.tag(refs.defaultBranch)}><ClusterIcon name="plus" aria-hidden="true" />{kind === "branches" ? "New branch" : "New tag"}</ClusterButton> : null}
    </div>
    <section className="sx-card" aria-label={kind === "branches" ? "Branches" : "Tags"}>
      {kind === "branches" ? branches.length ? <ul className="sx-refs">{branches.map((branch) => {
        const review = reviewOf(branch.name);
        return <li key={branch.name}>
          <button type="button" className="sx-refs__main" onClick={() => branch.isDefault ? actions.history(branch.name) : onCompare({ base: refs.defaultBranch, head: branch.name })}>
            <span><b>{branch.name}</b>{branch.isDefault ? <i>default</i> : null}{branch.protected ? <ClusterIcon name="lock" aria-label="Protected" /> : null}{branch.merged ? <i data-tone="good">merged</i> : null}{review ? <i data-tone="accent">in review</i> : null}</span>
            <small title={fullDate(branch.date)}>{branch.subject}{branch.author ? ` · ${branch.author}` : ""} · {when(branch.date)}</small>
          </button>
          <Distance branch={branch} most={most} />
          {!branch.isDefault && !branch.merged && !review && actions.canContribute ? <ClusterButton size="compact" variant="secondary" onClick={() => actions.review(branch.name)}>Review</ClusterButton> : <span />}
          <ClusterActionMenu iconOnly label={`${branch.name} actions`} items={menu(branch)} />
        </li>;
      })}</ul> : <SourceEmpty icon="search">No branches match.</SourceEmpty>
        : tags.length ? <ul className="sx-refs">{tags.map((tag) => <li key={tag.name}>
          <button type="button" className="sx-refs__main" onClick={() => actions.commit(tag.revision)}><span><b>{tag.name}</b><code>{tag.revision.slice(0, 8)}</code></span><small title={fullDate(tag.date)}>{tag.subject}{tag.author ? ` · ${tag.author}` : ""} · {when(tag.date)}</small></button>
          <span /><span />
          <ClusterActionMenu iconOnly label={`${tag.name} actions`} items={[
            { id: "browse", label: "Browse files", icon: "folder", onSelect: () => actions.browse(tag.name) },
            { id: "changes", label: `What's new since on ${refs.defaultBranch}`, icon: "panel-open", onSelect: () => onCompare({ base: tag.name, head: refs.defaultBranch }) },
            ...(actions.canContribute ? [{ id: "branch", label: "New branch from this…", icon: "plus" as const, onSelect: () => actions.create(tag.name) }] : []),
            ...(actions.canManage ? [{ id: "delete", label: "Delete…", icon: "trash" as const, danger: true, onSelect: () => actions.removeTag(tag.name) }] : []),
          ]} />
        </li>)}</ul> : <SourceEmpty icon="pin">{find ? "No tags match." : "Tags mark a point worth finding again, such as a build you shipped."}</SourceEmpty>}
    </section>
  </>;
}

function Compare({ source, refs, value, onChange, version, actions }: { source: SourceApi; refs: SourceRefs; value: { base: string; head: string }; onChange: (value: { base: string; head: string } | null) => void; version: number; actions: SourceBranchActions }) {
  const { data, error, loading } = useSourceData(() => source.get<SourceComparison>("compare", value), [source.key, value.base, value.head, version]);
  const options = [...refs.branches.map((branch) => ({ value: branch.name, label: branch.name })), ...refs.tags.map((tag) => ({ value: tag.name, label: tag.name, meta: "tag" }))];
  const isBranch = refs.branches.some((branch) => branch.name === value.head) && refs.branches.some((branch) => branch.name === value.base);
  return <>
    <div className="cl-toolrow" role="group" aria-label="Compare">
      <ClusterIconButton size="compact" label="Back to branches" onClick={() => onChange(null)}><ClusterIcon name="chevron-left" /></ClusterIconButton>
      <ClusterSelect ariaLabel="From" value={value.base} options={options} onChange={(base) => onChange({ ...value, base })} />
      <ClusterIconButton size="compact" label="Swap" onClick={() => onChange({ base: value.head, head: value.base })}><ClusterIcon name="arrow" /></ClusterIconButton>
      <ClusterSelect ariaLabel="To" value={value.head} options={options} onChange={(head) => onChange({ ...value, head })} />
      {data ? <span className="sx-toolfacts"><b>{data.ahead}</b> {data.ahead === 1 ? "commit" : "commits"}{data.behind ? <> · <b>{data.behind}</b> behind</> : null}</span> : null}
      {actions.canContribute && isBranch && data?.ahead ? <span className="cl-toolrow__end"><ClusterButton size="compact" variant="primary" onClick={() => actions.review(value.head)}>Open review</ClusterButton></span> : null}
    </div>
    <section className="sx-card" aria-busy={loading || undefined}>
      {error ? <SourceEmpty icon="warning">{error}</SourceEmpty> : !data ? <SourceLoading /> : <>
        {data.conflicts.length ? <p className="sx-notice" data-tone="danger"><ClusterIcon name="warning" aria-hidden="true" />Conflicts in {data.conflicts.slice(0, 4).join(", ")}{data.conflicts.length > 4 ? ` and ${data.conflicts.length - 4} more` : ""}</p> : null}
        {data.commits.length ? <details className="sx-commits" open={data.commits.length <= 5}><summary>Commits</summary><ul>{data.commits.map((commit) => <li key={commit.revision}><button type="button" onClick={() => actions.commit(commit.revision)}><b>{commit.message.split("\n")[0]}</b><small>{commit.authorName} · {when(commit.committedAt)}</small><code>{commit.shortRevision}</code></button></li>)}</ul></details> : null}
        <SourceChanges source={source} base={data.mergeBase} head={data.headRevision} changes={data} />
      </>}
    </section>
  </>;
}
