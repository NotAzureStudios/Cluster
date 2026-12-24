import { useEffect, useMemo, useRef, useState } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { formatBytes } from "../../components/SpaceMeter";
import { copyClusterText } from "../../core/clipboard";
import { renderMarkdown } from "../../core/markdown";
import type { SourceApi, SourceEntry, SourceFile, SourceLock } from "./source-api";
import { fileIcon, fileName, folderOf, fullDate, previewKind, SourceEmpty, SourceLoading, SourcePicture, useSourceData, when } from "./source-parts";

export type SourceFilesActions = {
  canContribute: boolean; busy: boolean; locks: SourceLock[] | null;
  lock: (path: string) => void; unlock: (lock: SourceLock) => void;
  history: (path: string) => void; commit: (revision: string) => void;
};

const MAX_LINES = 4_000;

/** The repository's files on one branch, tag or commit. */
export function SourceFiles({ source, at, path, onPath, version, actions }: { source: SourceApi; at: string; path: string; onPath: (path: string, isFile: boolean) => void; version: number; actions: SourceFilesActions }) {
  const [isFile, setIsFile] = useState(false);
  useEffect(() => { setIsFile(false); }, [source.key, at]);
  const open = (next: string, file: boolean) => { setIsFile(file); onPath(next, file); };
  const parts = path ? path.split("/") : [];
  const lockOf = (file: string) => actions.locks?.find((lock) => lock.path === file) || null;
  const fileMenu = (file: string): ClusterActionMenuItem[] => {
    const lock = lockOf(file);
    return [
      { id: "download", label: "Download", icon: "download", onSelect: () => { window.open(source.raw(file, at, true), "_blank", "noopener"); } },
      { id: "history", label: "History", icon: "clock", onSelect: () => actions.history(file) },
      { id: "copy-path", label: "Copy path", icon: "copy", onSelect: () => copyClusterText(file).then(() => undefined) },
      ...(actions.locks && actions.canContribute ? lock ? lock.canRelease ? [{ id: "unlock", label: lock.mine ? "Unlock" : `Release ${lock.owner}'s lock`, icon: "lock" as const, separatorBefore: true, disabled: actions.busy, onSelect: () => actions.unlock(lock) }] : []
        : [{ id: "lock", label: "Lock for me", icon: "lock" as const, separatorBefore: true, disabled: actions.busy, onSelect: () => actions.lock(file) }] : []),
    ];
  };
  return <section className="sx-card" aria-label="Files">
    <nav className="sx-crumbs" aria-label="Folder">
      <button type="button" onClick={() => open("", false)} aria-current={!path || undefined}><ClusterIcon name="folder" aria-hidden="true" />Files</button>
      {parts.map((part, index) => <span key={index}><ClusterIcon name="chevron-right" aria-hidden="true" /><button type="button" aria-current={index === parts.length - 1 || undefined} onClick={() => open(parts.slice(0, index + 1).join("/"), isFile && index === parts.length - 1)}>{part}</button></span>)}
    </nav>
    {isFile ? <FileView key={`${at}:${path}`} source={source} at={at} path={path} version={version} lock={lockOf(path)} menu={fileMenu(path)} actions={actions} />
      : <Folder source={source} at={at} path={path} version={version} open={open} lockOf={lockOf} fileMenu={fileMenu} actions={actions} />}
  </section>;
}

function Folder({ source, at, path, version, open, lockOf, fileMenu, actions }: { source: SourceApi; at: string; path: string; version: number; open: (path: string, file: boolean) => void; lockOf: (path: string) => SourceLock | null; fileMenu: (path: string) => ClusterActionMenuItem[]; actions: SourceFilesActions }) {
  const { data, error, loading } = useSourceData(() => source.get<{ path: string; entries: SourceEntry[] }>("tree", { ref: at, path }), [source.key, at, path, version]);
  const [limit, setLimit] = useState(300);
  useEffect(() => { setLimit(300); }, [path, at]);
  const readme = data?.path === path ? data.entries.find((entry) => entry.type === "file" && /^readme(\.md)?$/i.test(entry.name)) : undefined;
  if (error) return <SourceEmpty icon="warning">{error}</SourceEmpty>;
  if (!data || data.path !== path) return <SourceLoading rows={8} />;
  return <>
    <ul className="sx-tree" aria-busy={loading || undefined}>
      {path ? <li><button type="button" className="sx-tree__row" onClick={() => open(folderOf(path), false)}><ClusterIcon name="folder" aria-hidden="true" /><b>..</b></button></li> : null}
      {data.entries.slice(0, limit).map((entry) => {
        const folder = entry.type === "folder", lock = folder ? null : lockOf(entry.path);
        return <li key={entry.path} data-type={entry.type}>
          <button type="button" className="sx-tree__row" disabled={entry.type === "submodule"} onClick={() => open(entry.path, !folder)}>
            <ClusterIcon name={folder ? "folder" : entry.type === "submodule" ? "link" : fileIcon(entry.name)} aria-hidden="true" />
            <b>{entry.name}</b>{lock ? <em title={`Locked by ${lock.owner}`} data-mine={lock.mine || undefined}><ClusterIcon name="lock" aria-hidden="true" />{lock.mine ? "You" : lock.owner}</em> : null}
          </button>
          {entry.last ? <button type="button" className="sx-tree__last" title={`${entry.last.message}\n${entry.last.authorName}`} onClick={() => actions.commit(entry.last!.revision)}>{entry.last.message}</button> : <span className="sx-tree__last" />}
          <small title={fullDate(entry.last?.committedAt)}>{when(entry.last?.committedAt)}</small>
          <small>{entry.size === null ? "" : formatBytes(entry.size)}</small>
          {entry.type === "file" ? <ClusterActionMenu iconOnly label={`${entry.name} actions`} items={fileMenu(entry.path)} /> : <span />}
        </li>;
      })}
    </ul>
    {data.entries.length > limit ? <ClusterButton size="compact" variant="quiet" onClick={() => setLimit(limit + 500)}>Show {Math.min(500, data.entries.length - limit)} more</ClusterButton> : null}
    {!data.entries.length ? <SourceEmpty icon="folder">This folder is empty.</SourceEmpty> : null}
    {readme ? <Readme source={source} at={at} path={readme.path} version={version} /> : null}
  </>;
}

function Readme({ source, at, path, version }: { source: SourceApi; at: string; path: string; version: number }) {
  const { data } = useSourceData(() => source.get<SourceFile>("file", { ref: at, path }), [source.key, at, path, version]);
  return data?.text ? <article className="sx-readme pj-notes__read">{renderMarkdown(data.text)}</article> : null;
}

function FileView({ source, at, path, version, lock, menu, actions }: { source: SourceApi; at: string; path: string; version: number; lock: SourceLock | null; menu: ClusterActionMenuItem[]; actions: SourceFilesActions }) {
  const { data: file, error } = useSourceData(() => source.get<SourceFile>("file", { ref: at, path }), [source.key, at, path, version]);
  const [raw, setRaw] = useState(false), kind = previewKind(path), markdown = /\.md$/i.test(path);
  const lines = useMemo(() => file?.text?.replace(/\n$/, "").split("\n") || [], [file?.text]);
  if (error) return <SourceEmpty icon="warning">{error}</SourceEmpty>;
  if (!file) return <SourceLoading rows={10} />;
  return <>
    <header className="sx-file-head">
      <span><b>{fileName(path)}</b><small>{formatBytes(file.size)}{file.text !== null ? ` · ${lines.length.toLocaleString()} ${lines.length === 1 ? "line" : "lines"}` : ""}{file.lfs ? " · large file" : ""}</small></span>
      {file.last ? <button type="button" className="sx-tree__last" title={fullDate(file.last.committedAt)} onClick={() => actions.commit(file.last!.revision)}>{file.last.message.split("\n")[0]}<small>{file.last.authorName} · {when(file.last.committedAt)}</small></button> : null}
      {lock ? <span className="sx-held" data-mine={lock.mine || undefined}><ClusterIcon name="lock" aria-hidden="true" />{lock.mine ? "Locked by you" : lock.owner}</span> : null}
      {markdown && file.text !== null ? <ClusterButton size="compact" variant="quiet" onClick={() => setRaw(!raw)}>{raw ? "Reading view" : "Source"}</ClusterButton> : null}
      <ClusterIconButton size="compact" label="History" onClick={() => actions.history(path)}><ClusterIcon name="clock" /></ClusterIconButton>
      <ClusterActionMenu iconOnly label="File actions" items={menu} />
    </header>
    {!file.stored ? <SourceEmpty icon="cloud">This large file is kept by the repository's host, not on this server.</SourceEmpty>
      : kind === "image" || kind === "unreal" ? <div className="sx-stage"><SourcePicture source={source} path={path} at={at} alt={fileName(path)} /></div>
      : kind === "video" ? <div className="sx-stage"><video controls preload="metadata" src={source.raw(path, at)} /></div>
      : kind === "audio" ? <div className="sx-stage"><audio controls preload="metadata" src={source.raw(path, at)} /></div>
      : file.tooLarge ? <SourceEmpty icon="file">Too large to show. Download it instead.</SourceEmpty>
      : file.text === null ? <SourceEmpty icon="file">No preview for this kind of file.</SourceEmpty>
      : markdown && !raw ? <article className="sx-readme pj-notes__read">{renderMarkdown(file.text)}</article>
      : <CodeView lines={lines} />}
  </>;
}

function CodeView({ lines }: { lines: string[] }) {
  const host = useRef<HTMLDivElement>(null);
  return <div className="sx-code" ref={host}><table><tbody>{lines.slice(0, MAX_LINES).map((line, index) => <tr key={index}><td>{index + 1}</td><td>{line || " "}</td></tr>)}</tbody></table>
    {lines.length > MAX_LINES ? <SourceEmpty>Showing the first {MAX_LINES.toLocaleString()} lines. Download the file for the rest.</SourceEmpty> : null}</div>;
}
