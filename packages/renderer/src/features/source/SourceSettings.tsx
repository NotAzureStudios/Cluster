import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { formatBytes } from "../../components/SpaceMeter";
import type { SourceApi, SourceOperation, SourcePolicy, SourceUsage } from "./source-api";
import { fileIcon, fileName, folderOf, fullDate, SourceEmpty, SourceLoading, useSourceData, when } from "./source-parts";

const RULES = [
  ["allowDirectPush", "Push without a review", "To branches that aren't protected"],
  ["requireLinkedWorkItem", "Linked work", "Needed to merge"],
  ["requireBuild", "Linked build", "Needed to merge"],
  ["requireQa", "Linked QA", "Needed to merge"],
] as const;
const words = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);

export function SourceSettings({ source, policy, defaultBranch, operations, canManage, busy, version, perform, onFile }: { source: SourceApi; policy: SourcePolicy | null; defaultBranch: string; operations: SourceOperation[]; canManage: boolean; busy: boolean; version: number; perform: (label: string, action: () => Promise<unknown>) => Promise<boolean>; onFile: (path: string) => void }) {
  const saved = { protectedPatterns: (policy?.protectedPatterns || []).filter((name) => name !== defaultBranch).join(", "), branchPrefixes: (policy?.branchPrefixes || []).join(", "), allowDirectPush: policy?.allowDirectPush !== false, requireLinkedWorkItem: Boolean(policy?.requireLinkedWorkItem), requiredApprovals: policy?.requiredApprovals ?? 1, requireQa: Boolean(policy?.requireQa), requireBuild: Boolean(policy?.requireBuild) };
  const key = JSON.stringify(saved), [draft, setDraft] = useState(saved);
  useEffect(() => { setDraft(JSON.parse(key)); }, [key]);
  const save = () => perform("Rules saved.", () => source.send("PATCH", "policy", { ...draft, protectedPatterns: words(draft.protectedPatterns), branchPrefixes: words(draft.branchPrefixes) }));
  return <div className="sx-settings">
    <section className="sx-card" aria-label="Rules"><h3 className="sx-card__title">Rules</h3>
      <div className="sx-set"><span><b>Protected branches</b><small>{defaultBranch} always is. These change only through a review.</small></span>{canManage ? <ClusterTextInput aria-label="Protected branches" value={draft.protectedPatterns} onChange={(event) => setDraft({ ...draft, protectedPatterns: event.target.value })} placeholder="release/*" /> : <span className="sx-val">{saved.protectedPatterns || defaultBranch}</span>}</div>
      <div className="sx-set"><span><b>Branch prefixes</b><small>Suggested for new branches</small></span>{canManage ? <ClusterTextInput aria-label="Branch prefixes" value={draft.branchPrefixes} onChange={(event) => setDraft({ ...draft, branchPrefixes: event.target.value })} placeholder="feature/, fix/" /> : <span className="sx-val">{saved.branchPrefixes}</span>}</div>
      <div className="sx-set"><span><b>Approvals to merge</b></span>{canManage ? <ClusterSegmentedControl value={String(draft.requiredApprovals)} onChange={(value) => setDraft({ ...draft, requiredApprovals: Number(value) })} label="Approvals to merge" options={[0, 1, 2, 3].map((count) => ({ value: String(count), label: String(count) }))} /> : <span className="sx-val">{saved.requiredApprovals}</span>}</div>
      {RULES.map(([name, label, hint]) => <div key={name} className="sx-set"><span><b>{label}</b><small>{hint}</small></span>{canManage ? <ClusterToggle checked={draft[name]} aria-label={label} onCheckedChange={(checked) => setDraft({ ...draft, [name]: checked })} /> : <span className="sx-val">{saved[name] ? "On" : "Off"}</span>}</div>)}
      {canManage && JSON.stringify(draft) !== key ? <div className="sx-settings__save"><ClusterButton variant="quiet" size="compact" onClick={() => setDraft(saved)}>Cancel</ClusterButton><ClusterButton variant="primary" size="compact" disabled={busy} onClick={() => void save()}>Save</ClusterButton></div> : null}
    </section>
    <SourceSpace source={source} canManage={canManage} version={version} onFile={onFile} />
    {operations.length ? <section className="sx-card" aria-label="Recent activity"><h3 className="sx-card__title">Recent syncs and merges</h3><ul className="sx-ops">{operations.slice(0, 8).map((operation) => <li key={operation.id} data-tone={operation.status === "failed" ? "danger" : operation.status === "succeeded" ? "good" : "accent"}><i aria-hidden="true" /><b>{operation.payload?.sourceControl?.operationType === "merge_review" ? "Merge" : "Sync"}</b><span title={operation.lastError || undefined}>{operation.lastError || ""}</span><small title={fullDate(operation.createdAt)}>{when(operation.createdAt)}</small></li>)}</ul></section> : null}
  </div>;
}

const HUES = ["var(--accent)", "#b18cff", "#4fd1a5", "#f0b429", "#ff8a7a", "#7aa7ff", "#d58ad6", "#9aa4b2"];

function SourceSpace({ source, canManage, version, onFile }: { source: SourceApi; canManage: boolean; version: number; onFile: (path: string) => void }) {
  const [turn, setTurn] = useState(0), [tidying, setTidying] = useState(false), [problem, setProblem] = useState("");
  const { data, error } = useSourceData(() => source.get<SourceUsage>("usage", { fresh: turn || undefined }, { force: turn > 0 }), [source.key, version, turn]);
  const running = tidying || Boolean(data?.tidy.running);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => { void source.get<SourceUsage>("usage", {}, { force: true }).then((next) => { if (!next.tidy.running) { setTidying(false); setProblem(next.tidy.error || ""); setTurn((value) => value + 1); } }).catch(() => undefined); }, 3_000);
    return () => window.clearInterval(timer);
  }, [running, source.key]);
  const tidy = async () => { setTidying(true); setProblem(""); await source.send("POST", "usage/tidy", {}).catch((cause) => { setTidying(false); setProblem(cause instanceof Error ? cause.message : "Couldn't tidy the repository."); }); };
  if (error) return <section className="sx-card"><SourceEmpty icon="warning">{error}</SourceEmpty></section>;
  if (!data) return <section className="sx-card"><SourceLoading rows={5} /></section>;
  const total = data.gitBytes + data.lfsBytes, listed = data.types.reduce((sum, type) => sum + type.bytes, 0) || 1;
  return <section className="sx-card sx-space" aria-label="Space">
    <h3 className="sx-card__title">Space <b>{formatBytes(total)}</b><span className="sx-spacer" />{canManage ? <ClusterButton size="compact" variant="secondary" disabled={running} title="Repacks Git's data. Safe to run while people work." onClick={() => void tidy()}>{running ? "Tidying…" : "Tidy up"}</ClusterButton> : null}</h3>
    {problem ? <p className="sx-notice" data-tone="danger">{problem}</p> : null}
    <dl className="sx-space__facts"><div><dt>Git</dt><dd>{formatBytes(data.gitBytes)}</dd></div><div><dt>Large files</dt><dd>{formatBytes(data.lfsBytes)}</dd></div>{data.oldVersionBytes ? <div title={`Large file versions that aren't on the default branch now`}><dt>Older versions</dt><dd>{formatBytes(data.oldVersionBytes)}</dd></div> : null}<div><dt>Files</dt><dd>{data.files.toLocaleString()}</dd></div></dl>
    {data.types.length ? <><div className="sx-space__bar" role="img" aria-label={data.types.map((type) => `${type.type} ${formatBytes(type.bytes)}`).join(", ")}>{data.types.map((type, index) => <span key={type.type} style={{ flexGrow: Math.max(type.bytes / listed, .004), background: HUES[index] }} />)}</div>
      <ul className="sx-space__types">{data.types.map((type, index) => <li key={type.type}><i style={{ background: HUES[index] }} />{type.type}<small>{formatBytes(type.bytes)}</small></li>)}</ul></> : null}
    <ul className="sx-tree">{data.largest.slice(0, 8).map((file) => <li key={file.path}><button type="button" className="sx-tree__row" onClick={() => onFile(file.path)}><ClusterIcon name={fileIcon(file.path)} aria-hidden="true" /><b>{fileName(file.path)}</b></button><span className="sx-tree__last">{folderOf(file.path)}</span><span /><small>{formatBytes(file.size)}</small><span /></li>)}</ul>
  </section>;
}
