import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterTextarea } from "../../components/ClusterNativeControls";
import { formatBytes } from "../../components/SpaceMeter";
import type { SourceApi, SourceChangedFile, SourceChangeSet, SourceFileDiff, SourceLineComment } from "./source-api";
import { parsePatch, type DiffLine } from "./source-lines";
import { ChangeCount, fileName, folderOf, previewKind, SourceEmpty, SourceLoading, SourcePicture, useSourceData, when } from "./source-parts";

export type SourceCommenting = {
  comments: SourceLineComment[]; currentUserId: string; canComment: boolean;
  add: (place: { path: string; side: "old" | "new"; line: number; lineText: string } | { threadId: string }, body: string) => Promise<boolean>;
  resolve: (id: string, resolved: boolean) => void; remove: (id: string) => void;
};
function CommentBox({ placeholder, onSend, onCancel }: { placeholder: string; onSend: (body: string) => Promise<boolean>; onCancel?: () => void }) {
  const [body, setBody] = useState(""), [busy, setBusy] = useState(false);
  const send = async () => { if (!body.trim() || busy) return; setBusy(true); if (await onSend(body.trim())) { setBody(""); onCancel?.(); } setBusy(false); };
  return <div className="sx-say">
    <ClusterTextarea rows={2} autoFocus={Boolean(onCancel)} value={body} placeholder={placeholder} aria-label={placeholder} onChange={(event) => setBody(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); } if (event.key === "Escape" && onCancel && !body) { event.stopPropagation(); onCancel(); } }} />
    <span>{onCancel ? <ClusterButton size="compact" variant="quiet" onClick={onCancel}>Cancel</ClusterButton> : null}<ClusterButton size="compact" variant="primary" disabled={!body.trim() || busy} onClick={() => void send()}>Comment</ClusterButton></span>
  </div>;
}

function Thread({ first, commenting, note }: { first: SourceLineComment; commenting: SourceCommenting; note?: ReactNode }) {
  const [replying, setReplying] = useState(false), [open, setOpen] = useState(!first.resolvedAt);
  useEffect(() => { setOpen(!first.resolvedAt); }, [first.resolvedAt]);
  const all = [first, ...commenting.comments.filter((comment) => comment.threadId === first.id)];
  if (!open) return <button type="button" className="sx-thread sx-thread--closed" onClick={() => setOpen(true)}><ClusterIcon name="check" aria-hidden="true" />Resolved · {first.author}: {first.body.split("\n")[0]}</button>;
  return <div className="sx-thread" data-resolved={first.resolvedAt ? "" : undefined}>
    {note}
    {all.map((comment) => <article key={comment.id}>
      <header><b>{comment.author}</b><small title={new Date(comment.createdAt).toLocaleString()}>{when(comment.createdAt)}{comment.edited ? " · edited" : ""}</small>
        {comment.userId === commenting.currentUserId ? <ClusterIconButton size="compact" label="Delete comment" onClick={() => commenting.remove(comment.id)}><ClusterIcon name="trash" /></ClusterIconButton> : null}</header>
      <p>{comment.body}</p>
    </article>)}
    {commenting.canComment ? replying ? <CommentBox placeholder="Reply" onSend={(body) => commenting.add({ threadId: first.id }, body)} onCancel={() => setReplying(false)} />
      : <footer><ClusterButton size="compact" variant="quiet" onClick={() => setReplying(true)}>Reply</ClusterButton><ClusterButton size="compact" variant="quiet" onClick={() => commenting.resolve(first.id, !first.resolvedAt)}><ClusterIcon name={first.resolvedAt ? "undo" : "check"} aria-hidden="true" />{first.resolvedAt ? "Reopen" : "Resolve"}</ClusterButton></footer> : null}
  </div>;
}

/** Two versions of something you look at rather than read. */
function BeforeAfter({ source, diff }: { source: SourceApi; diff: SourceFileDiff }) {
  const kind = previewKind(diff.path);
  const side = (label: string, info: SourceFileDiff["before"], at: string) => info ? <figure><figcaption>{label}<small>{formatBytes(info.size)}</small></figcaption>{(kind === "image" || kind === "unreal") && info.stored ? <SourcePicture source={source} path={info.path} at={at} alt={`${label}: ${fileName(info.path)}`} /> : null}</figure> : null;
  return <div className="sx-sides">{side("Before", diff.before, diff.base)}{side(diff.before ? "After" : "Added", diff.after, diff.head)}{!diff.after ? <figure><figcaption>Deleted</figcaption></figure> : null}</div>;
}

function FileDiff({ source, base, head, file, commenting }: { source: SourceApi; base: string; head: string; file: SourceChangedFile; commenting?: SourceCommenting }) {
  const [context, setContext] = useState(3), [writing, setWriting] = useState<string | null>(null);
  const { data: diff, error, loading } = useSourceData(() => source.get<SourceFileDiff>("diff", { base, head, path: file.path, previousPath: file.previousPath, context }, { settled: true }), [source.key, base, head, file.path, context]);
  const lines = useMemo(() => diff ? parsePatch(diff.patch) : [], [diff]);
  const threads = (commenting?.comments || []).filter((comment) => comment.path === file.path && !comment.threadId);
  // A comment stays with its line while the line is there; after that it moves below, with what it was about.
  const placed = useMemo(() => {
    const rows = new Map<number, SourceLineComment[]>(), loose: SourceLineComment[] = [];
    for (const thread of threads) {
      const fits = (line: DiffLine) => line.text === thread.lineText && line[thread.side] !== null;
      let row = lines.findIndex((line) => line[thread.side] === thread.line && fits(line));
      if (row < 0 && thread.lineText.trim()) row = lines.findIndex(fits);
      if (row < 0) loose.push(thread); else rows.set(row, [...(rows.get(row) || []), thread]);
    }
    return { rows, loose };
  }, [lines, commenting?.comments, file.path]);
  if (error) return <SourceEmpty>{error}</SourceEmpty>;
  if (!diff) return <SourceLoading rows={4} />;
  const text = !diff.binary && lines.length > 0;
  return <div className="sx-diff" aria-busy={loading || undefined}>
    {diff.binary ? <BeforeAfter source={source} diff={diff} /> : !lines.length ? <SourceEmpty>{file.changeType === "renamed" ? "Only the name changed." : "Nothing to show."}</SourceEmpty> : <div className="sx-code"><table><tbody>
      {lines.map((line, index) => {
        const key = `${index}`, side = line.kind === "del" ? "old" as const : "new" as const, number = line[side];
        return [
          <tr key={key} data-kind={line.kind}>
            {line.kind === "hunk" ? <><td colSpan={2} /><td>{line.text || "⋯"}</td></> : <>
              <td>{line.old}</td>
              <td>{line.new}{commenting?.canComment ? <button type="button" aria-label={`Comment on line ${number}`} title="Comment" onClick={() => setWriting(writing === key ? null : key)}><ClusterIcon name="plus" /></button> : null}</td>
              <td>{line.text || " "}</td></>}
          </tr>,
          ...(placed.rows.get(index) || []).map((thread) => <tr key={thread.id} className="sx-code__talk"><td colSpan={3}><Thread first={thread} commenting={commenting!} /></td></tr>),
          writing === key && commenting && number ? <tr key={`${key}w`} className="sx-code__talk"><td colSpan={3}><div className="sx-thread"><CommentBox placeholder={`Comment on line ${number}`} onSend={(body) => commenting.add({ path: file.path, side, line: number, lineText: line.text }, body)} onCancel={() => setWriting(null)} /></div></td></tr> : null,
        ];
      })}
    </tbody></table></div>}
    {placed.loose.map((thread) => <Thread key={thread.id} first={thread} commenting={commenting!} note={<small className="sx-thread__was">On an earlier version{thread.lineText.trim() ? <code>{thread.lineText.trim()}</code> : null}</small>} />)}
    {diff.truncated ? <SourceEmpty>Only the first part is shown. This change is very large.</SourceEmpty> : text && context === 3 ? <ClusterButton size="compact" variant="quiet" onClick={() => setContext(60)}>Show more around it</ClusterButton> : null}
  </div>;
}

const MARK: Record<string, string> = { added: "A", deleted: "D", renamed: "R", copied: "C", modified: "M" };

/** Every file in a change, each opening to what's different in it. */
export function SourceChanges({ source, base, head, changes, commenting, fileActions }: { source: SourceApi; base: string; head: string; changes: SourceChangeSet; commenting?: SourceCommenting; fileActions?: (file: SourceChangedFile) => ReactNode }) {
  const [query, setQuery] = useState(""), [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => { setOpen(new Set(changes.files.length <= 8 ? changes.files.map((file) => file.path) : [])); }, [source.key, base, head]);
  const shown = changes.files.filter((file) => file.path.toLowerCase().includes(query.trim().toLowerCase()));
  const toggle = (path: string) => setOpen((current) => { const next = new Set(current); if (!next.delete(path)) next.add(path); return next; });
  if (!changes.files.length) return <SourceEmpty>No files changed.</SourceEmpty>;
  return <section className="sx-changes" aria-label="Changed files">
    <header><b>{changes.total} {changes.total === 1 ? "file" : "files"}</b><ChangeCount additions={changes.additions} deletions={changes.deletions} />
      {changes.files.length > 8 ? <ClusterSearchField value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter files" aria-label="Filter files" /> : null}
      <ClusterButton size="compact" variant="quiet" onClick={() => setOpen(open.size ? new Set() : new Set(shown.slice(0, 40).map((file) => file.path)))}>{open.size ? "Close all" : "Open all"}</ClusterButton></header>
    <ul>{shown.slice(0, 500).map((file) => {
      const expanded = open.has(file.path), talk = commenting?.comments.filter((comment) => comment.path === file.path && !comment.resolvedAt).length || 0;
      return <li key={file.path} data-change={file.changeType}>
        <div className="sx-changes__file"><button type="button" aria-expanded={expanded} onClick={() => toggle(file.path)} title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}>
          <ClusterIcon name={expanded ? "chevron-down" : "chevron-right"} aria-hidden="true" /><i title={file.changeType}>{MARK[file.changeType] || "M"}</i><span><b>{fileName(file.path)}</b><small>{file.previousPath ? `from ${file.previousPath}` : folderOf(file.path)}</small></span>
          {talk ? <em><ClusterIcon name="comment" aria-hidden="true" />{talk}</em> : null}<ChangeCount additions={file.additions} deletions={file.deletions} /></button>{fileActions?.(file)}</div>
        {expanded ? <FileDiff source={source} base={base} head={head} file={file} commenting={commenting} /> : null}
      </li>;
    })}</ul>
    {shown.length > 500 ? <SourceEmpty>Showing 500 of {shown.length}. Filter to find the rest.</SourceEmpty> : null}
  </section>;
}
