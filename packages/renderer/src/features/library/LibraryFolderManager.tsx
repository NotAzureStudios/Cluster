import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { api, queryApi } from "../../core/api";
import { LibraryGlyph } from "./LibraryIcons";
import { LibraryGovernancePanel } from "./LibraryGovernancePanel";
import { saveLibraryDetails } from "./library-item-save";
import type { LibraryItem, User } from "./library-types";
import { FOLDER_COLORS, FolderAppearancePicker, formatBytes, formatDate, isProtectedLibraryFolder, userName } from "./library-ui";
import "./library-folder-manager.css";

export type FolderManagerSection = "overview" | "details" | "sharing" | "cleanup" | "lifecycle";
type Brief = { id: string; title: string; parentId: string | null; sizeBytes: number; kind: string; updatedAt: string };
type Summary = {
  totals: { items: number; files: number; folders: number; bytes: number };
  byKind: Array<{ kind: string; count: number; bytes: number }>;
  subfolders: Array<{ id: string; title: string; folderColor: string | null; folderIcon: string | null; items: number; files: number; bytes: number; updatedAt: string }>;
  largest: Brief[];
  recent: Brief[];
  duplicates: { groups: number; wastedBytes: number; top: Array<{ sizeBytes: number; copies: number; wastedBytes: number; items: Brief[] }> };
  stale: { afterDays: number; count: number; bytes: number; oldest: Brief[] };
  truncated?: boolean;
};
type FolderAccess = "none" | "view" | "contribute" | "edit" | "manage";
type Explanation = { effectiveAccess: string; reasonCode: string; contributors: Array<{ detail: string; inherited?: boolean }> };
export type FolderBulkAction = "trash" | "archive";

const KIND_LOOK: Record<string, { label: string; color: string; icon: ClusterIconName }> = {
  image: { label: "Images", color: "#57c1ff", icon: "image" },
  video: { label: "Video", color: "#b18cff", icon: "video" },
  audio: { label: "Audio", color: "#ff8fb1", icon: "audio" },
  model: { label: "3D models", color: "#ffb454", icon: "model" },
  pdf: { label: "PDFs", color: "#ff6b6b", icon: "pdf" },
  document: { label: "Documents", color: "#7ed6a5", icon: "file" },
  text: { label: "Text & code", color: "#9fb4c8", icon: "code" },
  code: { label: "Code", color: "#9fb4c8", icon: "code" },
  archive: { label: "Archives", color: "#d4b483", icon: "archive" },
};
const kindLook = (kind: string) => KIND_LOOK[kind] || { label: kind.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()), color: "#7d8796", icon: "file" as ClusterIconName };

function useFolderSummary(folderId: string, refreshKey: unknown) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    void queryApi<Summary>(`/api/library/folder-summary${folderId === "root" ? "" : `?folderId=${encodeURIComponent(folderId)}`}`, { force: true, tags: ["library", `library:${folderId}:summary`] })
      .then((result) => { if (active) setSummary(result); })
      .catch((reason) => { if (active) setError(reason instanceof Error ? reason.message : "Could not load this folder."); });
    return () => { active = false; };
  }, [folderId, refreshKey]);
  return { summary, error };
}

function SpaceBar({ summary }: { summary: Summary }) {
  const total = Math.max(1, summary.byKind.reduce((sum, entry) => sum + entry.bytes, 0));
  return <div className="lfm-space">
    <div className="lfm-space__bar" role="img" aria-label={summary.byKind.map((entry) => `${kindLook(entry.kind).label} ${formatBytes(entry.bytes)}`).join(", ")}>
      {summary.byKind.filter((entry) => entry.bytes > 0).map((entry) => <i key={entry.kind} style={{ width: `${entry.bytes / total * 100}%`, background: kindLook(entry.kind).color }} />)}
    </div>
    <ul className="lfm-space__legend">
      {summary.byKind.map((entry) => <li key={entry.kind}><span style={{ background: kindLook(entry.kind).color }} />{kindLook(entry.kind).label}<b>{formatBytes(entry.bytes)}</b><small>{entry.count}</small></li>)}
    </ul>
  </div>;
}

function FileRow({ row, checked, onCheck, onOpen, extra }: { row: Brief; checked?: boolean; onCheck?: (checked: boolean) => void; onOpen: () => void; extra?: ReactNode }) {
  return <div className="lfm-file">
    {onCheck ? <input type="checkbox" checked={Boolean(checked)} onChange={(event) => onCheck(event.target.checked)} aria-label={`Select ${row.title}`} /> : null}
    <span className="lfm-file__icon" style={{ color: kindLook(row.kind).color }}><ClusterIcon name={kindLook(row.kind).icon} /></span>
    <button type="button" className="lfm-file__name" onClick={onOpen} title={row.title}>{row.title}</button>
    {extra}
    <span className="lfm-file__size">{formatBytes(row.sizeBytes)}</span>
    <span className="lfm-file__date">{formatDate(row.updatedAt)}</span>
  </div>;
}

function Overview({ summary, onOpenFolder, onOpenItem, onSection }: { summary: Summary; onOpenFolder: (id: string) => void; onOpenItem: (id: string) => void; onSection: (section: FolderManagerSection) => void }) {
  const maxSub = Math.max(1, ...summary.subfolders.map((entry) => entry.bytes));
  return <>
    <dl className="lfm-tiles">
      <div><dt>Size</dt><dd>{formatBytes(summary.totals.bytes)}</dd></div>
      <div><dt>Files</dt><dd>{summary.totals.files}</dd></div>
      <div><dt>Folders</dt><dd>{summary.totals.folders}</dd></div>
      <button type="button" onClick={() => onSection("cleanup")}><dt>Reclaimable</dt><dd>{formatBytes(summary.duplicates.wastedBytes)}</dd><small>{summary.duplicates.groups} duplicate set{summary.duplicates.groups === 1 ? "" : "s"}</small></button>
    </dl>
    {summary.byKind.length ? <section className="lfm-card"><h3>Space by kind</h3><SpaceBar summary={summary} /></section> : null}
    {summary.subfolders.length ? <section className="lfm-card"><h3>Folders <small>{summary.subfolders.length}</small></h3>
      <div className="lfm-subfolders">{summary.subfolders.map((folder) => <button key={folder.id} type="button" className="lfm-subfolder" onClick={() => onOpenFolder(folder.id)} style={{ "--library-folder-color": folder.folderColor || "#7aa8ff" } as CSSProperties}>
        <LibraryGlyph icon={folder.folderIcon || "folder"} size={18} label="" />
        <strong>{folder.title}</strong>
        <span className="lfm-subfolder__bar"><i style={{ width: `${folder.bytes / maxSub * 100}%` }} /></span>
        <small>{folder.items} item{folder.items === 1 ? "" : "s"}</small>
        <b>{formatBytes(folder.bytes)}</b>
      </button>)}</div>
    </section> : null}
    {summary.recent.length ? <section className="lfm-card"><h3>Recently changed</h3>{summary.recent.map((row) => <FileRow key={row.id} row={row} onOpen={() => onOpenItem(row.id)} />)}</section> : null}
    {!summary.totals.items ? <p className="lfm-empty">This folder is empty.</p> : null}
  </>;
}

function Cleanup({ summary, onOpenItem, onBulk, onMove }: { summary: Summary; onOpenItem: (id: string) => void; onBulk: (ids: string[], action: FolderBulkAction) => void; onMove: (rows: Brief[]) => void }) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const all = useMemo(() => new Map([...summary.largest, ...summary.stale.oldest, ...summary.duplicates.top.flatMap((group) => group.items)].map((row) => [row.id, row])), [summary]);
  useEffect(() => setPicked(new Set()), [summary]);
  const toggle = (id: string, on: boolean) => setPicked((current) => { const next = new Set(current); if (on) next.add(id); else next.delete(id); return next; });
  const pickedRows = [...picked].map((id) => all.get(id)).filter((row): row is Brief => Boolean(row));
  const pickedBytes = pickedRows.reduce((sum, row) => sum + row.sizeBytes, 0);
  return <>
    <section className="lfm-card">
      <h3>Duplicates <small>{summary.duplicates.groups ? `${formatBytes(summary.duplicates.wastedBytes)} in extra copies` : "None found"}</small></h3>
      {summary.duplicates.top.map((group) => {
        const newest = group.items.slice().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
        return <div key={group.items[0].id} className="lfm-dupe">
          <header><span>{group.copies} copies · {formatBytes(group.sizeBytes)} each</span>
            <ClusterButton size="compact" variant="quiet" onClick={() => setPicked((current) => new Set([...current, ...group.items.filter((row) => row.id !== newest.id).map((row) => row.id)]))}>Select all but newest</ClusterButton></header>
          {group.items.map((row) => <FileRow key={row.id} row={row} checked={picked.has(row.id)} onCheck={(on) => toggle(row.id, on)} onOpen={() => onOpenItem(row.id)} extra={row.id === newest.id ? <em className="lfm-tag">Newest</em> : null} />)}
        </div>;
      })}
    </section>
    <section className="lfm-card">
      <h3>Largest files</h3>
      {summary.largest.length ? summary.largest.map((row) => <FileRow key={row.id} row={row} checked={picked.has(row.id)} onCheck={(on) => toggle(row.id, on)} onOpen={() => onOpenItem(row.id)} />) : <p className="lfm-empty">No files yet.</p>}
    </section>
    <section className="lfm-card">
      <h3>Untouched for {summary.stale.afterDays}+ days <small>{summary.stale.count ? `${summary.stale.count} files · ${formatBytes(summary.stale.bytes)}` : "None"}</small></h3>
      {summary.stale.oldest.map((row) => <FileRow key={row.id} row={row} checked={picked.has(row.id)} onCheck={(on) => toggle(row.id, on)} onOpen={() => onOpenItem(row.id)} />)}
    </section>
    {picked.size ? <div className="lfm-cleanup-bar" role="region" aria-label="Selected files">
      <span>{picked.size} selected · {formatBytes(pickedBytes)}</span>
      <ClusterButton size="compact" variant="quiet" onClick={() => setPicked(new Set())}>Clear</ClusterButton>
      <ClusterButton size="compact" variant="secondary" onClick={() => onMove(pickedRows)}>Move…</ClusterButton>
      <ClusterButton size="compact" variant="secondary" onClick={() => onBulk([...picked], "archive")}>Archive</ClusterButton>
      <ClusterButton size="compact" variant="danger" onClick={() => onBulk([...picked], "trash")}>Move to Trash</ClusterButton>
    </div> : null}
  </>;
}

function Details({ folder, users, onSaved }: { folder: LibraryItem; users: User[]; onSaved: (item: LibraryItem) => void }) {
  const look = { color: folder.folderColor || FOLDER_COLORS[0], icon: folder.folderIcon || "folder" };
  const [draft, setDraft] = useState({ title: folder.title, body: folder.body || "", ownerId: folder.ownerId || "", visibility: folder.visibility || "internal", tags: (folder.tags || []).join(", "), ...look });
  const [state, setState] = useState<{ busy: boolean; message: string; ok: boolean }>({ busy: false, message: "", ok: true });
  useEffect(() => setDraft({ title: folder.title, body: folder.body || "", ownerId: folder.ownerId || "", visibility: folder.visibility || "internal", tags: (folder.tags || []).join(", "), color: folder.folderColor || FOLDER_COLORS[0], icon: folder.folderIcon || "folder" }), [folder.id, folder.updatedAt]);
  const locked = isProtectedLibraryFolder(folder);
  const dirty = draft.title !== folder.title || draft.body !== (folder.body || "") || draft.ownerId !== (folder.ownerId || "") || draft.visibility !== (folder.visibility || "internal") || draft.tags !== (folder.tags || []).join(", ") || draft.color !== look.color || draft.icon !== look.icon;
  async function save() {
    if (!draft.title.trim()) return;
    setState({ busy: true, message: "", ok: true });
    try {
      const metadata = { ...(folder.metadata || {}), folderColor: draft.color, folderIcon: draft.icon };
      const result = await saveLibraryDetails(folder, { title: draft.title, body: draft.body, ownerId: draft.ownerId, status: folder.status || "active", visibility: draft.visibility, tags: draft.tags.split(",").map((tag) => tag.trim()).filter(Boolean), externalUrl: "", metadata });
      onSaved(result.saved);
      setState({ busy: false, message: result.message, ok: result.ok });
    } catch (error) { setState({ busy: false, message: error instanceof Error ? error.message : "Could not save the folder.", ok: false }); }
  }
  return <div className="lfm-form">
    <div className="lfm-form__grid">
      <label className="is-wide"><span>Name</span><ClusterTextInput value={draft.title} disabled={locked} onChange={(event) => setDraft((value) => ({ ...value, title: event.target.value }))} /></label>
      <label className="is-wide"><span>Description</span><ClusterTextArea value={draft.body} placeholder="What belongs in this folder?" onChange={(event) => setDraft((value) => ({ ...value, body: event.target.value }))} /></label>
      <label><span>Owner</span><ClusterSelect value={draft.ownerId} onChange={(ownerId) => setDraft((value) => ({ ...value, ownerId }))} ariaLabel="Folder owner" options={[{ value: "", label: "Unassigned" }, ...users.map((user) => ({ value: user.id, label: userName(user) }))]} /></label>
      <label><span>Visible to</span><ClusterSelect value={draft.visibility} onChange={(visibility) => setDraft((value) => ({ ...value, visibility }))} ariaLabel="Folder visibility" options={[{ value: "internal", label: "Everyone" }, { value: "project", label: "Project members" }, { value: "private", label: "Only me" }]} /></label>
      <label className="is-wide"><span>Tags</span><ClusterTextInput value={draft.tags} placeholder="art, approved, reference" onChange={(event) => setDraft((value) => ({ ...value, tags: event.target.value }))} /></label>
    </div>
    {locked ? <p className="lfm-note">Cluster manages this folder's name and location.</p> : null}
    <section><h3>Appearance</h3><FolderAppearancePicker color={draft.color} icon={draft.icon} onColor={(color) => setDraft((value) => ({ ...value, color }))} onIcon={(icon) => setDraft((value) => ({ ...value, icon }))} /></section>
    <footer className="lfm-form__foot">
      {state.message ? <span className={state.ok ? "lfm-ok" : "lfm-error"} role={state.ok ? "status" : "alert"}>{state.message}</span> : <span />}
      <ClusterButton variant="quiet" disabled={!dirty || state.busy} onClick={() => setDraft({ title: folder.title, body: folder.body || "", ownerId: folder.ownerId || "", visibility: folder.visibility || "internal", tags: (folder.tags || []).join(", "), ...look })}>Revert</ClusterButton>
      <ClusterButton variant="primary" disabled={!dirty || !draft.title.trim()} busy={state.busy} onClick={() => void save()}>Save</ClusterButton>
    </footer>
  </div>;
}

/** Explicit folder grants, plus who can actually reach the folder and why. */
function Sharing({ folder, onChanged }: { folder: LibraryItem; onChanged: () => void }) {
  const [people, setPeople] = useState<User[]>([]);
  const [grants, setGrants] = useState<Record<string, FolderAccess>>({});
  const [saved, setSaved] = useState<Record<string, FolderAccess>>({});
  const [roster, setRoster] = useState<Array<{ user: User; explanation: Explanation }> | null>(null);
  const [state, setState] = useState<{ busy: boolean; message: string; ok: boolean }>({ busy: true, message: "", ok: true });
  const [query, setQuery] = useState("");
  async function load() {
    setState((value) => ({ ...value, busy: true }));
    try {
      const [result, access] = await Promise.all([
        api<{ users: User[]; permissions: Array<{ userId: string; access: FolderAccess }> }>(`/api/library/${folder.id}/permissions`),
        queryApi<{ roster: Array<{ user: User; explanation: Explanation }> | null }>(`/api/library/${folder.id}/access-explanation`, { force: true, tags: ["library", `library:${folder.id}:access`] }),
      ]);
      const map = Object.fromEntries((result.permissions || []).map((entry) => [entry.userId, entry.access])) as Record<string, FolderAccess>;
      setPeople(result.users || []); setGrants(map); setSaved(map); setRoster(access.roster);
      setState({ busy: false, message: "", ok: true });
    } catch (error) { setState({ busy: false, message: error instanceof Error ? error.message : "Sharing could not be loaded.", ok: false }); }
  }
  useEffect(() => { void load(); }, [folder.id]);
  async function save() {
    setState({ busy: true, message: "", ok: true });
    try {
      await api(`/api/library/${folder.id}/permissions`, { method: "PUT", body: JSON.stringify({ entries: people.map((user) => ({ userId: user.id, access: grants[user.id] || "none" })) }) });
      await load();
      setState({ busy: false, message: "Sharing saved", ok: true });
      onChanged();
    } catch (error) { setState({ busy: false, message: error instanceof Error ? error.message : "Sharing could not be saved.", ok: false }); }
  }
  const dirty = people.some((user) => (grants[user.id] || "none") !== (saved[user.id] || "none"));
  const explain = new Map((roster || []).map((entry) => [entry.user.id, entry.explanation]));
  const needle = query.trim().toLowerCase();
  const shown = people.filter((user) => !needle || `${userName(user)} ${user.username}`.toLowerCase().includes(needle))
    .sort((a, b) => Number(Boolean(grants[b.id] && grants[b.id] !== "none")) - Number(Boolean(grants[a.id] && grants[a.id] !== "none")) || userName(a).localeCompare(userName(b)));
  return <div className="lfm-form">
    <label className="lfm-search"><ClusterIcon name="search" /><input className="cl-bare" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a person" aria-label="Find a person" /></label>
    <div className="lfm-people">
      {shown.map((user) => {
        const effective = explain.get(user.id);
        return <div key={user.id} className="lfm-person">
          <span className="lfm-person__name"><strong>{userName(user)}</strong><small>{effective ? `Can ${effective.effectiveAccess === "none" ? "not open" : effective.effectiveAccess}${effective.contributors.some((entry) => entry.inherited) ? " · inherited" : ""}` : `@${user.username}`}</small></span>
          <ClusterSelect ariaLabel={`${userName(user)} folder access`} value={grants[user.id] || "none"} onChange={(access) => setGrants((value) => ({ ...value, [user.id]: access as FolderAccess }))}
            options={[{ value: "none", label: "No grant" }, { value: "view", label: "View" }, { value: "contribute", label: "Add files" }, { value: "edit", label: "Edit" }, { value: "manage", label: "Manage" }]} />
        </div>;
      })}
      {!state.busy && !shown.length ? <p className="lfm-empty">No one matches.</p> : null}
    </div>
    <p className="lfm-note">Grants add to ownership, project membership and studio roles. Subfolders inherit them.</p>
    <footer className="lfm-form__foot">
      {state.message ? <span className={state.ok ? "lfm-ok" : "lfm-error"} role={state.ok ? "status" : "alert"}>{state.message}</span> : <span />}
      <ClusterButton variant="quiet" disabled={!dirty || state.busy} onClick={() => setGrants(saved)}>Revert</ClusterButton>
      <ClusterButton variant="primary" disabled={!dirty} busy={state.busy && dirty} onClick={() => void save()}>Save sharing</ClusterButton>
    </footer>
  </div>;
}

/** Full folder management: overview, details, sharing, cleanup and lifecycle. folder = null manages the whole Library. */
export function LibraryFolderManager({ folder, initialSection = "overview", users, refreshKey, onSaved, onOpenFolder, onOpenItem, onBulk, onMove, onChanged, onClose }: {
  folder: LibraryItem | null; initialSection?: FolderManagerSection; users: User[]; refreshKey: unknown;
  onSaved: (item: LibraryItem) => void; onOpenFolder: (id: string | null) => void; onOpenItem: (id: string) => void;
  onBulk: (ids: string[], action: FolderBulkAction) => void; onMove: (items: LibraryItem[]) => void; onChanged: () => void; onClose: () => void;
}) {
  const [full, setFull] = useState<LibraryItem | null>(folder);
  const [section, setSection] = useState<FolderManagerSection>(folder ? initialSection : "overview");
  const folderId = folder?.id || "root";
  const { summary, error } = useFolderSummary(folderId, refreshKey);
  useEffect(() => {
    if (!folder) return;
    let active = true;
    void queryApi<LibraryItem>(`/api/library/${folder.id}`, { force: true, tags: ["library", `library:${folder.id}`] }).then((item) => { if (active) setFull(item); }).catch(() => {});
    return () => { active = false; };
  }, [folder?.id, folder?.updatedAt]);
  const current = full || folder;
  const sections: Array<[FolderManagerSection, string, ClusterIconName]> = current
    ? [["overview", "Overview", "grid"], ["details", "Details", "note"], ["sharing", "Sharing", "users"], ["cleanup", "Cleanup", "trash"], ["lifecycle", "Lifecycle", "archive"]]
    : [["overview", "Overview", "grid"], ["cleanup", "Cleanup", "trash"]];
  const location = current?.path?.length ? current.path.map((part) => part.title).join(" › ") : current?.parent?.title || "Library";
  const asItems = (rows: Brief[]) => rows.map((row) => ({ id: row.id, title: row.title, parentId: row.parentId, type: "file" }) as LibraryItem);
  const title = current?.title || "Library";
  return <ClusterModal open onClose={onClose} className="modal panel lfm" ariaLabel={`Manage ${title}`}>
    <header className="lfm__head" style={{ "--library-folder-color": current?.folderColor || "#7aa8ff" } as CSSProperties}>
      <span className="lfm__glyph">{current ? <LibraryGlyph icon={current.folderIcon || "folder"} size={28} label="" /> : <ClusterIcon name="library" />}</span>
      <div className="lfm__title"><strong>{title}</strong><span>{current ? location : "Everything you can see in the Library"}{summary ? ` · ${summary.totals.items} items · ${formatBytes(summary.totals.bytes)}` : ""}</span></div>
      {current ? <ClusterButton size="compact" variant="secondary" onClick={() => { onOpenFolder(current.id); onClose(); }}>Open</ClusterButton> : null}
      {current && !isProtectedLibraryFolder(current) ? <ClusterButton size="compact" variant="quiet" onClick={() => onMove([current])}>Move…</ClusterButton> : null}
      <ClusterIconButton label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton>
    </header>
    <div className="lfm__body">
      <nav className="lfm__nav" aria-label="Folder sections">
        {sections.map(([id, label, icon]) => <button key={id} type="button" aria-current={section === id ? "page" : undefined} onClick={() => setSection(id)}><ClusterIcon name={icon} />{label}</button>)}
      </nav>
      <div className="lfm__content">
        {error ? <p className="lfm-error" role="alert">{error}</p> : null}
        {summary?.truncated ? <p className="lfm-note">This Library is very large; totals cover the first 20,000 items.</p> : null}
        {section === "overview" ? (summary ? <Overview summary={summary} onOpenFolder={(id) => { onOpenFolder(id); onClose(); }} onOpenItem={onOpenItem} onSection={setSection} /> : <p className="lfm-empty">Loading…</p>) : null}
        {section === "cleanup" ? (summary ? <Cleanup summary={summary} onOpenItem={onOpenItem} onBulk={onBulk} onMove={(rows) => onMove(asItems(rows))} /> : <p className="lfm-empty">Loading…</p>) : null}
        {section === "details" && current ? <Details folder={current} users={users} onSaved={(item) => { setFull(item); onSaved(item); }} /> : null}
        {section === "sharing" && current ? <Sharing folder={current} onChanged={onChanged} /> : null}
        {section === "lifecycle" && current ? <LibraryGovernancePanel item={current} onSaved={(item) => { setFull(item); onSaved(item); }} onDestroyed={onClose} /> : null}
      </div>
    </div>
  </ClusterModal>;
}
