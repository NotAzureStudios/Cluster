import { useEffect, useMemo, useRef, useState } from "react";
import { ClusterButton, ClusterIconButton, ClusterLinkButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSelect } from "../../components/ClusterSelect";
import { formatApiError } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import type { SourceApi, SourceCommitDetail, SourceCommitRow, SourceRefs } from "./source-api";
import { SourceChanges } from "./SourceChanges";
import { commitGraph, type GraphRow } from "./source-lines";
import { fileName, fullDate, SourceEmpty, SourceLoading, useSourceData, when } from "./source-parts";

export type SourceCommitActions = {
  canContribute: boolean; busy: boolean;
  browse: (revision: string) => void; branchFrom: (revision: string) => void; tag: (revision: string) => void;
  undo: (commit: SourceCommitRow) => void; restore: (path: string, revision: string) => void; copyLink: (id: string) => void;
};

const STEP = 14, HEIGHT = 44, HUES = ["var(--accent)", "#b18cff", "#4fd1a5", "#f0b429", "#ff8a7a", "#7aa7ff"];
const x = (column: number) => 9 + column * STEP, hue = (column: number) => HUES[column % HUES.length];

function Graph({ row, revision, width }: { row: GraphRow; revision: string; width: number }) {
  const middle = HEIGHT / 2, lines: Array<{ d: string; color: string }> = [];
  row.before.forEach((lane, index) => {
    if (!lane) return;
    if (lane === revision) lines.push({ d: `M${x(index)} 0 C${x(index)} ${middle * .7} ${x(row.column)} ${middle * .3} ${x(row.column)} ${middle}`, color: hue(index) });
    else { const to = row.after.indexOf(lane); if (to >= 0) lines.push({ d: `M${x(index)} 0 L${x(to)} ${HEIGHT}`, color: hue(index) }); }
  });
  for (const parent of row.parents) { const to = row.after.indexOf(parent); if (to >= 0) lines.push({ d: `M${x(row.column)} ${middle} C${x(row.column)} ${middle * 1.7} ${x(to)} ${middle * 1.3} ${x(to)} ${HEIGHT}`, color: hue(Math.max(to, row.column)) }); }
  return <svg className="sx-graph" width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden="true">{lines.map((line, index) => <path key={index} d={line.d} stroke={line.color} />)}<circle cx={x(row.column)} cy={middle} r={row.parents.length > 1 ? 3 : 4} fill={hue(row.column)} /></svg>;
}

/** Commits on one branch or all of them, searchable, and for one file when asked. */
export function SourceHistory({ source, refs, at, onAt, path, onPath, open, onOpen, version, actions }: { source: SourceApi; refs: SourceRefs | null; at: string; onAt: (ref: string) => void; path: string; onPath: (path: string) => void; open: string | null; onOpen: (revision: string | null) => void; version: number; actions: SourceCommitActions }) {
  const [everywhere, setEverywhere] = useState(false), [query, setQuery] = useState(""), [search, setSearch] = useState("");
  const [state, setState] = useState<{ commits: SourceCommitRow[]; more: boolean; loading: boolean; error: string }>({ commits: [], more: false, loading: true, error: "" });
  const turn = useRef(0);
  useEffect(() => { const timer = window.setTimeout(() => setSearch(query.trim()), 250); return () => window.clearTimeout(timer); }, [query]);
  const load = async (skip: number) => {
    const mine = ++turn.current;
    setState((current) => ({ ...current, loading: true, error: "" }));
    try {
      const result = await source.get<{ commits: SourceCommitRow[]; more: boolean }>("log", { ref: everywhere && !path ? undefined : at, path, search, skip: skip || undefined, limit: 50 });
      if (mine === turn.current) setState((current) => ({ commits: skip ? [...current.commits, ...result.commits] : result.commits, more: result.more, loading: false, error: "" }));
    } catch (error) { if (mine === turn.current) setState({ commits: [], more: false, loading: false, error: formatApiError(error) }); }
  };
  useEffect(() => { void load(0); return () => { turn.current += 1; }; }, [source.key, at, everywhere, path, search, version]);
  const names = useMemo(() => {
    const found = new Map<string, Array<{ name: string; tag: boolean }>>();
    for (const [rows, tag] of [[refs?.branches || [], false], [refs?.tags || [], true]] as const) for (const row of rows) found.set(row.revision, [...(found.get(row.revision) || []), { name: row.name, tag }]);
    return found;
  }, [refs]);
  const graph = useMemo(() => search || path ? null : commitGraph(state.commits), [state.commits, search, path]);
  const width = graph ? Math.min(9 * STEP, Math.max(...graph.map((row) => Math.max(row.before.length, row.after.length, row.column + 1)), 1) * STEP + 6) : 0;
  const menu = (commit: SourceCommitRow): ClusterActionMenuItem[] => [
    { id: "copy", label: "Copy revision", icon: "copy", onSelect: () => copyClusterText(commit.revision).then(() => undefined) },
    { id: "browse", label: "Browse files here", icon: "folder", onSelect: () => actions.browse(commit.revision) },
    ...(actions.canContribute ? [
      ...(path ? [{ id: "restore", label: `Restore ${fileName(path)} from here`, icon: "undo" as const, disabled: actions.busy, onSelect: () => actions.restore(path, commit.revision) }] : []),
      { id: "branch", label: "New branch from here…", icon: "timeline" as const, separatorBefore: true, onSelect: () => actions.branchFrom(commit.revision) },
      { id: "tag", label: "Add tag…", icon: "pin" as const, onSelect: () => actions.tag(commit.revision) },
      ...(commit.parents.length ? [{ id: "undo", label: "Undo this commit…", icon: "undo" as const, separatorBefore: true, disabled: actions.busy, onSelect: () => actions.undo(commit) }] : []),
    ] : []),
  ];
  if (open) return <CommitView source={source} revision={open} names={names} menu={menu} actions={actions} onBack={() => onOpen(null)} onOpen={onOpen} />;
  return <>
    <div className="cl-toolrow" role="group" aria-label="History filters">
      {path ? <span className="sx-chip"><ClusterIcon name="file" aria-hidden="true" /><b title={path}>{fileName(path)}</b><button type="button" aria-label="Show all files" onClick={() => onPath("")}><ClusterIcon name="close" /></button></span> : null}
      <ClusterSelect ariaLabel="Branch" value={everywhere && !path ? "" : at} onChange={(value) => { setEverywhere(!value); if (value) onAt(value); }}
        options={[...(path ? [] : [{ value: "", label: "All branches" }]), ...(refs && ![...refs.branches, ...refs.tags].some((row) => row.name === at) ? [{ value: at, label: at.slice(0, 8) }] : []), ...(refs?.branches || []).map((branch) => ({ value: branch.name, label: branch.name })), ...(refs?.tags || []).map((tag) => ({ value: tag.name, label: tag.name, meta: "tag" }))]} />
      <ClusterSearchField className="cl-toolrow__search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Message, person or revision" aria-label="Search history" />
    </div>
    <section className="sx-card sx-history" aria-label="Commits" aria-busy={state.loading || undefined}>
      {state.error ? <SourceEmpty icon="warning">{state.error}</SourceEmpty> : !state.commits.length ? state.loading ? <SourceLoading rows={8} /> : <SourceEmpty icon="search">{search ? "Nothing matches." : "No commits yet."}</SourceEmpty>
        : <ul>{state.commits.map((commit, index) => <li key={commit.revision}>
          {graph ? <Graph row={graph[index]} revision={commit.revision} width={width} /> : null}
          <button type="button" className="sx-history__open" onClick={() => onOpen(commit.revision)}>
            <span><b>{commit.message.split("\n")[0]}</b>{(names.get(commit.revision) || []).map((name) => <i key={name.name} data-tag={name.tag || undefined}>{name.name}</i>)}</span>
            <small>{commit.authorName || "Unknown"} · <time title={fullDate(commit.committedAt)}>{when(commit.committedAt)}</time></small>
          </button>
          <code>{commit.shortRevision}</code>
          <ClusterActionMenu iconOnly label={`${commit.shortRevision} actions`} items={menu(commit)} />
        </li>)}</ul>}
      {state.more && !search ? <ClusterButton size="compact" variant="quiet" disabled={state.loading} onClick={() => void load(state.commits.length)}>Show older</ClusterButton> : null}
    </section>
  </>;
}

function CommitView({ source, revision, names, menu, actions, onBack, onOpen }: { source: SourceApi; revision: string; names: Map<string, Array<{ name: string; tag: boolean }>>; menu: (commit: SourceCommitRow) => ClusterActionMenuItem[]; actions: SourceCommitActions; onBack: () => void; onOpen: (revision: string) => void }) {
  const { data, error } = useSourceData(() => source.get<SourceCommitDetail>(`revisions/${encodeURIComponent(revision)}`, {}, { settled: true }), [source.key, revision]);
  const [subject, ...rest] = (data?.commit.message || "").split("\n"), body = rest.join("\n").trim();
  return <section className="sx-card" id={data?.id ? `cluster-source-commit-${data.id}` : undefined} tabIndex={-1} aria-label="Commit">
    <header className="sx-detail-head"><ClusterIconButton size="compact" label="Back to history" onClick={onBack}><ClusterIcon name="chevron-left" /></ClusterIconButton>
      {data ? <><div><h3>{subject}</h3><small>{data.commit.authorName || "Unknown"} · <span title={fullDate(data.commit.committedAt)}>{when(data.commit.committedAt)}</span> · <code>{data.commit.shortRevision}</code>{(names.get(data.commit.revision) || []).map((name) => <i key={name.name} data-tag={name.tag || undefined}>{name.name}</i>)}</small></div>
        {data.webUrl ? <ClusterLinkButton size="compact" variant="quiet" href={data.webUrl} target="_blank" rel="noreferrer">Open remote</ClusterLinkButton> : null}
        <ClusterIconButton size="compact" label="Copy link" onClick={() => actions.copyLink(data.id || data.commit.revision)}><ClusterIcon name="link" /></ClusterIconButton>
        <ClusterActionMenu iconOnly label="Commit actions" items={menu(data.commit)} /></> : null}</header>
    {error ? <SourceEmpty icon="warning">{error}</SourceEmpty> : !data ? <SourceLoading /> : <>
      {body ? <p className="sx-commit__body">{body}</p> : null}
      {data.commit.parents.length > 1 ? <p className="sx-commit__from">Merges {data.commit.parents.map((parent) => <button key={parent} type="button" onClick={() => onOpen(parent)}><code>{parent.slice(0, 8)}</code></button>)}</p> : null}
      <SourceChanges source={source} base={data.base} head={data.commit.revision} changes={data} />
    </>}
  </section>;
}
