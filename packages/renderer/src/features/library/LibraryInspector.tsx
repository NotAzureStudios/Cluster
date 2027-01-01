import { LIBRARY_EDITABLE_STATUSES, LIBRARY_ITEM_STATUS_LABELS } from "@cluster/shared";
import { DEFAULT_FOLDER_ICON } from "../../core/icon-library";
import { libraryFactRows } from "./library-facts";
import { setLibraryTagColor, TAG_SWATCHES, useLibraryTagColors } from "./library-tag-colors";
import { LibraryUsagePanel } from "./LibraryUsagePanel";
import { isLibraryObject, LibraryObjectPreview } from "./LibraryObjectPreview";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ClusterButton, ClusterIconButton, ClusterLinkButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { CollaborationPanel } from "../../components/CollaborationPanel";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { ApiError, api, queryApi } from "../../core/api";
import { copyClusterText } from "../../core/clipboard";
import { downloadAuthenticatedClusterFile } from "../../core/browser-download-transfers";
import { LinkedWorkPanel } from "../workflow/LinkedWorkPanel";
import { WorkActionMenu } from "../workflow/WorkActionMenu";
import { LibraryGlyph, LibraryIcon, LibraryItemGlyph, linkDomain } from "./LibraryIcons";
import { LibraryGovernancePanel } from "./LibraryGovernancePanel";
import { LibraryPreview } from "./LibraryMediaPreview";
import { LibraryResourceReferencesPanel } from "./LibraryResourceReferencesPanel";
import { libraryFileUrl } from "./library-file-url";
import type { LibraryDerivativesPayload, LibraryItem, LibraryReviewPayload, User } from "./library-types";
import { FOLDER_COLORS, folderStyle, formatBytes, formatDate, isProtectedLibraryFolder, isWebLink, LibraryLinkPreview, metadataToText, parseMetadataText, userName, type LibraryVersionRow, type LibraryVersionsPayload } from "./library-ui";
import { saveLibraryDetails } from "./library-item-save";
import "./library-inspector.css";

type Draft = { title: string; body: string; ownerId: string; status: string; visibility: string; tags: string[]; externalUrl: string; metadata: string; folderColor: string; folderIcon: string };
type Review = LibraryReviewPayload["review"];

const STATUS_OPTIONS = LIBRARY_EDITABLE_STATUSES.map((value) => ({ value, label: LIBRARY_ITEM_STATUS_LABELS[value] }));
const REVIEW_OPTIONS = [{ value: "draft", label: "Draft" }, { value: "in-review", label: "In review" }, { value: "approved", label: "Approved" }, { value: "changes-requested", label: "Changes requested" }, { value: "archived", label: "Archived" }];

function draftFor(item: LibraryItem): Draft {
  return { title: item.title, body: item.body || "", ownerId: item.ownerId || "", status: item.status || "active", visibility: item.visibility || "internal", tags: item.tags || [], externalUrl: item.externalUrl || "", metadata: metadataToText(item.metadata), folderColor: item.folderColor || FOLDER_COLORS[0], folderIcon: item.folderIcon || DEFAULT_FOLDER_ICON };
}

function kindLine(item: LibraryItem) {
  if (item.type === "folder") return `Folder · ${item.childCount || 0} ${item.childCount === 1 ? "item" : "items"}`;
  if (item.type === "file") return `${item.extension?.toUpperCase() || "File"} · ${formatBytes(item.sizeBytes)}`;
  if (isWebLink(item)) return `Link · ${linkDomain(item.externalUrl)}`;
  return item.type.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
}

// Open sections are remembered for the session so moving between items keeps the layout.
const openSections = new Set<string>();

function Section({ id, title, meta, children }: { id: string; title: string; meta?: ReactNode; children: () => ReactNode }) {
  const [open, setOpen] = useState(openSections.has(id));
  return <section className="lib-insp__section" data-open={open || undefined}>
    <button type="button" className="lib-insp__section-head" aria-expanded={open} onClick={() => { const next = !open; if (next) openSections.add(id); else openSections.delete(id); setOpen(next); }}>
      <ClusterIcon name="chevron-right" />
      <span>{title}</span>
      {meta !== undefined && meta !== null && meta !== "" ? <small>{meta}</small> : null}
    </button>
    {open ? <div className="lib-insp__section-body">{children()}</div> : null}
  </section>;
}

function TagEditor({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [value, setValue] = useState("");
  const colors = useLibraryTagColors();
  const [picking, setPicking] = useState<string | null>(null);
  const add = () => {
    const next = value.split(",").map((tag) => tag.trim()).filter(Boolean).filter((tag) => !tags.includes(tag));
    setValue("");
    if (next.length) onChange([...tags, ...next]);
  };
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" || event.key === ",") { event.preventDefault(); add(); }
    if (event.key === "Backspace" && !value && tags.length) onChange(tags.slice(0, -1));
  };
  return <div className="lib-insp__tags">
    {tags.map((tag) => <span key={tag} className="lib-insp__tag" style={colors[tag] ? { "--tag-color": colors[tag] } as CSSProperties : undefined}>
      <button type="button" className="lib-tag-dot" aria-label={`Color for ${tag}`} aria-expanded={picking === tag} onClick={() => setPicking(picking === tag ? null : tag)} />
      {tag}<button type="button" aria-label={`Remove tag ${tag}`} onClick={() => onChange(tags.filter((entry) => entry !== tag))}><ClusterIcon name="close" /></button>
      {picking === tag ? <span className="lib-tag-swatches" role="menu">{TAG_SWATCHES.map((color) => <button key={color} type="button" aria-label={color} style={{ background: color }} aria-pressed={colors[tag] === color} onClick={() => { setPicking(null); void setLibraryTagColor(tag, color); }} />)}
        <button type="button" className="lib-tag-swatches__none" aria-label="No color" onClick={() => { setPicking(null); void setLibraryTagColor(tag, null); }} /></span> : null}
    </span>)}
    <input className="cl-bare" value={value} onChange={(event) => setValue(event.target.value)} onKeyDown={keyDown} onBlur={add} placeholder={tags.length ? "Add" : "Add tags"} aria-label="Add tag" />
  </div>;
}

/** What the server thinks the picture shows. Click one to find more like it, or remove a wrong one. */
function AutoTags({ item, tags, onSaved, onSearch, onError }: { item: LibraryItem; tags: string[]; onSaved: (item: LibraryItem) => void; onSearch?: (query: string) => void; onError: (text: string) => void }) {
  const shown = (item.media?.autoTags || []).filter((tag) => !tags.some((own) => own.toLowerCase() === tag));
  if (!shown.length) return null;
  const remove = async (tag: string) => {
    try {
      const result = await api<{ ok: true; autoTags: string[] }>(`/api/library/${item.id}/auto-tags/${encodeURIComponent(tag)}`, { method: "DELETE" });
      onSaved({ ...item, media: { ...item.media, autoTags: result.autoTags } });
    } catch (reason) { onError(reason instanceof ApiError ? reason.userMessage : "The tag could not be removed."); }
  };
  return <div className="lib-insp__auto-tags" aria-label="Automatic tags"><ClusterIcon name="spark" />
    {shown.map((tag) => <span key={tag} className="lib-insp__tag"><button type="button" className="lib-insp__tag-name" title={`Find more: ${tag}`} onClick={() => onSearch?.(`tag:${/\s/.test(tag) ? `"${tag}"` : tag}`)}>{tag}</button><button type="button" aria-label={`Remove automatic tag ${tag}`} onClick={() => void remove(tag)}><ClusterIcon name="close" /></button></span>)}
  </div>;
}

function VersionsList({ item, busy, onRestore, onMessage }: { item: LibraryItem; busy: boolean; onRestore: (version: LibraryVersionRow, refresh: () => void) => void; onMessage: (message: string) => void }) {
  const [versions, setVersions] = useState<LibraryVersionRow[] | null>(null);
  const [compare, setCompare] = useState<string>("");
  const load = (force = false) => queryApi<LibraryVersionsPayload>(`/api/library/${item.id}/versions`, { force, staleMs: 15_000, maxAgeMs: 5 * 60_000, tags: ["library", `library:${item.id}:versions`] })
    .then((result) => setVersions(result.versions || [])).catch(() => setVersions([]));
  useEffect(() => { setVersions(null); void load(); }, [item.id, item.updatedAt]);
  if (!versions) return <p className="lib-insp__muted">Loading…</p>;
  if (!versions.length) return <p className="lib-insp__muted">No earlier versions. Uploading a file with the same name saves the current one here.</p>;
  const compared = versions.find((version) => version.id === compare);
  const differs = (a?: string | number | null, b?: string | number | null) => a == null || b == null ? "Unknown" : a === b ? "Same" : "Changed";
  return <div className="lib-insp__versions">
    {versions.map((version) => <article key={version.id}>
      <div><strong>v{version.versionNumber}</strong><span>{formatDate(version.createdAt)} · {formatBytes(version.sizeBytes)}</span>{version.note ? <em>{version.note}</em> : null}</div>
      <div className="lib-insp__row-actions">
        <ClusterIconButton size="compact" label={`Compare v${version.versionNumber} with current`} selected={compare === version.id} onClick={() => setCompare(compare === version.id ? "" : version.id)}><ClusterIcon name="list" /></ClusterIconButton>
        {version.downloadUrl ? <ClusterIconButton size="compact" label={`Download v${version.versionNumber}`} onClick={() => void downloadAuthenticatedClusterFile({ url: version.downloadUrl!, fileName: version.originalName || item.originalName || `library-version-${version.versionNumber}`, sizeBytes: version.sizeBytes, expectedSha256: version.checksumSha256, preferDiskStreaming: true }).then(() => onMessage(`Downloading v${version.versionNumber}. Progress is in Transfers.`)).catch((error) => onMessage(error instanceof Error ? error.message : "Version download failed."))}><ClusterIcon name="download" /></ClusterIconButton> : null}
        <ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => onRestore(version, () => void load(true))}>Restore</ClusterButton>
      </div>
    </article>)}
    {compared ? <dl className="lib-insp__compare" aria-label={`v${compared.versionNumber} compared with current`}>
      <div><dt>Contents</dt><dd>{differs(compared.checksumSha256, item.checksumSha256)}</dd></div>
      <div><dt>Size</dt><dd>{formatBytes(compared.sizeBytes)} → {formatBytes(item.sizeBytes)}</dd></div>
      <div><dt>File name</dt><dd>{differs(compared.originalName, item.originalName)}</dd></div>
      <div><dt>Type</dt><dd>{differs(compared.mimeType, item.mimeType)}</dd></div>
    </dl> : null}
  </div>;
}

function ReviewControls({ review, users, busy, onReview }: { review: Review; users: User[]; busy: boolean; onReview: (patch: { state?: string; reviewerId?: string | null }) => void }) {
  return <div className="lib-insp__fields">
    <label><span>State</span><ClusterSelect value={review.state} onChange={(state) => onReview({ state })} disabled={busy} ariaLabel="Review state" options={REVIEW_OPTIONS} /></label>
    <label><span>Reviewer</span><ClusterSelect value={review.reviewerId || ""} onChange={(reviewerId) => onReview({ reviewerId: reviewerId || null })} disabled={busy} ariaLabel="Reviewer" options={[{ value: "", label: "Unassigned" }, ...users.map((user) => ({ value: user.id, label: userName(user) }))]} /></label>
    {review.approvedAt ? <p className="lib-insp__muted">Approved {formatDate(review.approvedAt)}</p> : null}
  </div>;
}

function DerivedPreviews({ item }: { item: LibraryItem }) {
  const [rows, setRows] = useState<LibraryDerivativesPayload["derivatives"] | null>(null);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let cancelled = false;
    void queryApi<LibraryDerivativesPayload>(`/api/library/${item.id}/derivatives`, { staleMs: 10_000, maxAgeMs: 5 * 60_000, tags: ["library", `library:${item.id}:derivatives`] })
      .then((result) => { if (!cancelled) setRows(result.derivatives || []); }).catch(() => { if (!cancelled) setRows([]); });
    return () => { cancelled = true; };
  }, [item.id, item.updatedAt]);
  async function rebuild() {
    try {
      await api(`/api/library/${item.id}/derivatives/rebuild`, { method: "POST", body: JSON.stringify({}) });
      setMessage("Rebuilding previews.");
      setRows((current) => (current || []).map((entry) => ({ ...entry, status: "stale", invalidatedAt: new Date().toISOString() })));
    } catch (error) { setMessage(error instanceof Error ? error.message : "Could not rebuild previews."); }
  }
  return <div className="lib-insp__derived">
    {rows === null ? <p className="lib-insp__muted">Loading…</p> : rows.length ? rows.map((entry) => <article key={entry.id}>
      <strong>{entry.kind.replace(/-/g, " ")}</strong>
      <span>{entry.currentVersion === false ? "Out of date" : entry.invalidatedAt ? "Rebuilding" : entry.available ? "Ready" : entry.status} · {formatBytes(entry.sizeBytes)}</span>
      {entry.fileUrl ? <ClusterLinkButton size="compact" variant="quiet" href={entry.fileUrl}>Open</ClusterLinkButton> : null}
    </article>) : <p className="lib-insp__muted">No generated previews.</p>}
    <div className="lib-insp__inline-actions"><ClusterButton size="compact" variant="secondary" disabled={!item.checksumSha256} onClick={() => void rebuild()}>Rebuild previews</ClusterButton>{message ? <span>{message}</span> : null}</div>
  </div>;
}

/** Everything else: retention, generated previews, custom metadata and technical facts. */
function ManageSheet({ item, draft, setDraft, onSave, onSaved, onClose, onDestroyed }: { item: LibraryItem; draft: Draft; setDraft: (update: (draft: Draft) => Draft) => void; onSave: (patch?: Partial<Draft>) => Promise<boolean>; onSaved: (item: LibraryItem) => void; onClose: () => void; onDestroyed: () => void }) {
  const [metadataError, setMetadataError] = useState("");
  return <ClusterModal open onClose={onClose} className="modal panel lib-manage" ariaLabel={`Manage ${item.title}`}>
    <header className="lib-manage__head"><LibraryItemGlyph item={item} size={20} /><strong>{item.title}</strong><ClusterIconButton label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    <div className="lib-manage__body">
      <section><h3>Lifecycle and retention</h3><LibraryGovernancePanel item={item} onSaved={onSaved} onDestroyed={onDestroyed} /></section>
      {item.type === "file" ? <section><h3>Generated previews</h3><DerivedPreviews item={item} /></section> : null}
      <section><h3>Custom metadata</h3>
        <ClusterTextArea className="lib-manage__json" value={draft.metadata} spellCheck={false} aria-label="Custom metadata JSON" onChange={(event) => setDraft((value) => ({ ...value, metadata: event.target.value }))} />
        <div className="lib-insp__inline-actions">
          <ClusterButton size="compact" variant="secondary" onClick={() => { try { parseMetadataText(draft.metadata); setMetadataError(""); void onSave(); } catch (error) { setMetadataError(error instanceof Error ? error.message : "Invalid JSON."); } }}>Save metadata</ClusterButton>
          {metadataError ? <span className="lib-insp__error">{metadataError}</span> : null}
        </div>
      </section>
      <section><h3>Technical</h3><dl className="lib-insp__facts">
        <div><dt>Classification</dt><dd>{item.classification || "internal"}</dd></div>
        <div><dt>Integrity</dt><dd>{item.integrityState || (item.checksumSha256 ? "verified" : "unverified")}</dd></div>
        {item.originalName ? <div><dt>Original file</dt><dd>{item.originalName}</dd></div> : null}
        {item.mimeType ? <div><dt>Media type</dt><dd>{item.mimeType}</dd></div> : null}
        {item.checksumSha256 ? <div className="is-wide"><dt>SHA-256</dt><dd className="lib-insp__hash">{item.checksumSha256}</dd></div> : null}
        <div><dt>ID</dt><dd className="lib-insp__hash">{item.id}</dd></div>
      </dl></section>
    </div>
  </ClusterModal>;
}

/** One scrolling panel: preview, actions, facts, description and tags up top; review, versions, links, notes and history fold out below. */
export function LibraryInspector({ item, projects, users, currentUser, onSaved, onOpenFolder, onExpand, onManageFolder, onMove, favorite, onToggleFavorite, onClose, onOpenCollection, onSearch }: {
  item: LibraryItem | null; projects: Array<{ id: string; name: string; archived?: boolean }>; users: User[]; currentUser: User;
  onSaved: (item: LibraryItem) => void; onOpenFolder: (id: string) => void; onExpand: (item: LibraryItem) => void; onManageFolder: (item: LibraryItem) => void; onMove: (item: LibraryItem) => void;
  favorite: boolean; onToggleFavorite: (item: LibraryItem) => void; onClose: () => void; onOpenCollection?: (id: string) => void; onSearch?: (query: string) => void;
}) {
  const [draft, setDraftState] = useState<Draft | null>(item ? draftFor(item) : null);
  const draftRef = useRef<Draft | null>(draft);
  const setDraft = (update: (draft: Draft) => Draft) => setDraftState((current) => { const next = current ? update(current) : current; draftRef.current = next; return next; });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [manageOpen, setManageOpen] = useState(false);

  useEffect(() => {
    const next = item ? draftFor(item) : null;
    draftRef.current = next; setDraftState(next); setMessage(null);
  }, [item?.id, item?.updatedAt]);
  useEffect(() => {
    if (!item || item.type === "folder") { setReview(null); return; }
    let cancelled = false;
    void queryApi<LibraryReviewPayload>(`/api/library/${item.id}/review`, { staleMs: 5_000, maxAgeMs: 60_000, tags: ["library", `library:${item.id}:review`] })
      .then((result) => { if (!cancelled) setReview(result.review); }).catch(() => { if (!cancelled) setReview(null); });
    return () => { cancelled = true; };
  }, [item?.id, item?.updatedAt, item?.type]);
  useEffect(() => {
    if (!message || message.tone === "error") return;
    const timer = window.setTimeout(() => setMessage(null), 3500);
    return () => window.clearTimeout(timer);
  }, [message]);

  if (!item || !draft) return <aside className="lib-insp is-empty"><LibraryIcon name="file" size={36} /><strong>No selection</strong><span>Select a file or folder to see its details.</span></aside>;
  const current = item;
  const protectedFolder = isProtectedLibraryFolder(item);
  const projectId = item.projectId || item.project?.id || null;
  const lockedByOther = Boolean(review?.lock?.active && (review.lock.ownerId !== currentUser.id || (review.lock.deviceBound && !review.lock.ownedByCurrentDevice)));
  const iHoldLock = Boolean(review?.lock?.active && !lockedByOther);
  const say = (text: string, tone: "ok" | "error" = "ok") => setMessage({ text, tone });

  /** Saves the editable fields; edits apply as soon as a field is committed. */
  async function save(patchDraft?: Partial<Draft>): Promise<boolean> {
    const base = draftRef.current; if (!base) return false;
    const next = { ...base, ...patchDraft };
    if (!next.title.trim()) { setDraft(() => draftFor(current)); return false; }
    setBusy(true);
    try {
      const metadata = parseMetadataText(next.metadata);
      if (current.type === "folder") { metadata.folderColor = next.folderColor; metadata.folderIcon = next.folderIcon; }
      const result = await saveLibraryDetails(current, { ...next, metadata });
      say(result.message, result.ok ? "ok" : "error");
      onSaved(result.saved);
      return true;
    } catch (error) { say(error instanceof Error ? error.message : "Could not save changes.", "error"); return false; }
    finally { setBusy(false); }
  }
  const commitIfChanged = (field: "title" | "body" | "externalUrl") => { if (draftRef.current && draftRef.current[field] !== draftFor(current)[field]) void save(); };
  const set = <K extends keyof Draft>(field: K, value: Draft[K], commit = false) => { setDraft((d) => ({ ...d, [field]: value })); if (commit) void save({ [field]: value } as Partial<Draft>); };

  async function restoreVersion(version: LibraryVersionRow, refresh: () => void) {
    const approved = await confirmCluster({ title: `Restore v${version.versionNumber}?`, message: `The current file of ${current.title} is kept as a version, then v${version.versionNumber} becomes current.`, confirmLabel: "Restore" });
    if (!approved) return;
    setBusy(true);
    try {
      const result = await api<{ ok: boolean; item: LibraryItem }>(`/api/library/${current.id}/versions/${version.id}/restore`, { method: "POST", body: JSON.stringify({ expectedRevision: current.revision }) });
      onSaved(result.item); say(`Restored v${version.versionNumber}`); refresh();
    } catch (error) { say(error instanceof Error ? error.message : "Could not restore this version.", "error"); }
    finally { setBusy(false); }
  }
  async function updateReview(patch: { state?: string; reviewerId?: string | null }) {
    setBusy(true);
    try {
      const result = await api<{ ok: true; item: LibraryItem }>(`/api/library/${current.id}/review`, { method: "PATCH", body: JSON.stringify({ ...patch, expectedRevision: current.revision }) });
      onSaved({ ...current, ...result.item } as LibraryItem);
      setReview((value) => value ? { ...value, ...patch, approvedAt: patch.state === "approved" ? (result.item.approvedAt || new Date().toISOString()) : patch.state ? null : value.approvedAt } : value);
      say("Saved");
    } catch (error) { say(error instanceof Error ? error.message : "Could not update review.", "error"); }
    finally { setBusy(false); }
  }
  async function toggleWatch() {
    if (!review) return;
    try {
      await api(`/api/library/${current.id}/watch`, { method: review.watched ? "DELETE" : "POST", body: review.watched ? JSON.stringify({}) : undefined });
      setReview((value) => value ? { ...value, watched: !value.watched, watcherCount: Math.max(0, value.watcherCount + (value.watched ? -1 : 1)) } : value);
    } catch (error) { say(error instanceof Error ? error.message : "Could not update watching.", "error"); }
  }
  async function toggleLock() {
    if (!review) return;
    setBusy(true);
    try {
      if (iHoldLock) {
        const result = await api<{ ok: true; lock: Review["lock"] }>(`/api/library/${current.id}/lock`, { method: "DELETE", body: JSON.stringify({ force: false }) });
        setReview((value) => value ? { ...value, lock: result.lock || null } : value);
      } else {
        const result = await api<{ ok: true; lock: NonNullable<Review["lock"]> }>(`/api/library/${current.id}/lock`, { method: "POST", body: JSON.stringify({ ttlSeconds: 1800, sourceKind: "cluster", reason: "Editing from Library inspector" }) });
        setReview((value) => value ? { ...value, lock: result.lock } : value);
      }
    } catch (error) { say(error instanceof Error ? error.message : "Could not change the edit lock.", "error"); }
    finally { setBusy(false); }
  }
  const download = () => void downloadAuthenticatedClusterFile({ url: libraryFileUrl(current, true), fileName: current.originalName || current.title, sizeBytes: current.sizeBytes, expectedSha256: current.checksumSha256, preferDiskStreaming: true })
    .then(() => say("Downloading. Progress is in Transfers.")).catch((error) => say(error instanceof Error ? error.message : "Download failed.", "error"));

  const location = item.path?.length ? item.path.map((part) => part.title).join(" › ") : item.parent?.title || "Library";
  const owner = users.find((user) => user.id === draft.ownerId) || item.owner;
  return <aside className="lib-insp" aria-label={`${item.title} details`} aria-busy={busy || undefined}>
    <header className="lib-insp__head" style={item.type === "folder" ? folderStyle(item) : undefined}>
      <LibraryItemGlyph item={item} size={22} />
      <div className="lib-insp__title">
        <input className="lib-insp__name cl-bare" value={draft.title} aria-label="Name" disabled={item.type === "folder"}
          onChange={(event) => set("title", event.target.value)} onBlur={() => commitIfChanged("title")}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { set("title", current.title); event.currentTarget.blur(); } }} />
        <span>{kindLine(item)}</span>
      </div>
      <ClusterIconButton className={favorite ? "lib-insp__fav is-on" : "lib-insp__fav"} onClick={() => onToggleFavorite(item)} label={favorite ? "Remove from favorites" : "Add to favorites"}><LibraryIcon name="star" size={18} /></ClusterIconButton>
      <WorkActionMenu iconOnly context={{ source: { kind: "library", id: item.id, projectId, label: item.title }, navigation: { screen: "library", projectId, inspectScope: "library-item", inspectId: item.id }, projectId }} label={`${item.title} work actions`} />
      <ClusterIconButton className="library-inspector-close-v220" onClick={onClose} label="Close details"><LibraryIcon name="close" size={18} /></ClusterIconButton>
    </header>

    <div className="lib-insp__scroll">
      {item.type === "folder" ? <div className="lib-insp__folder" style={{ "--library-folder-color": draft.folderColor } as CSSProperties}>
        <LibraryGlyph icon={draft.folderIcon} size={46} label={draft.title} />
        <span>{protectedFolder ? "Managed by Cluster" : `${item.childCount || 0} ${item.childCount === 1 ? "item" : "items"}`}</span>
      </div> : <div className="lib-insp__preview">{isWebLink(item) ? <LibraryLinkPreview item={item} large /> : isLibraryObject(item) ? <LibraryObjectPreview item={item} large /> : <LibraryPreview item={item} />}</div>}

      <div className="lib-insp__actions">
        {item.type === "folder" ? <>
          <ClusterButton variant="primary" onClick={() => onOpenFolder(item.id)}>Open</ClusterButton>
          <ClusterButton variant="secondary" onClick={() => onManageFolder(item)}>Manage folder</ClusterButton>
        </> : isWebLink(item) ? <>
          <ClusterButton variant="primary" onClick={() => window.open(String(item.externalUrl), "_blank", "noopener,noreferrer")}>Open link</ClusterButton>
          <ClusterButton variant="secondary" onClick={() => { void navigator.clipboard?.writeText(String(item.externalUrl)); say("Link copied"); }}>Copy link</ClusterButton>
        </> : <>
          <ClusterButton variant="primary" onClick={() => onExpand(item)}>Open</ClusterButton>
          {item.hasFile ? <ClusterButton variant="secondary" onClick={download}>Download</ClusterButton> : null}
        </>}
        {item.type !== "folder" ? <ClusterButton variant="quiet" onClick={() => onMove(item)}>Move…</ClusterButton> : null}
      </div>

      <dl className="lib-insp__facts">
        <div className="is-wide"><dt>Location</dt><dd title={location}>{location}</dd></div>
        <div><dt>Project</dt><dd>{item.project?.name || projects.find((project) => project.id === projectId)?.name || "Workspace"}</dd></div>
        <div><dt>Owner</dt><dd>{userName(owner)}</dd></div>
        {item.type === "file" ? <div><dt>Size</dt><dd>{formatBytes(item.sizeBytes)}</dd></div> : null}
        <div><dt>Modified</dt><dd>{formatDate(item.fileModifiedAt || item.updatedAt)}</dd></div>
        <div><dt>Created</dt><dd>{formatDate(item.createdAt)}</dd></div>
        {item.versionCount ? <div><dt>Versions</dt><dd>{item.versionCount}</dd></div> : null}
        {libraryFactRows(item).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
        {item.legalHold ? <div><dt>Retention</dt><dd>Legal hold</dd></div> : null}
      </dl>

      {item.type === "folder" ? (item.body ? <p className="lib-insp__about">{item.body}</p> : null) : <div className="lib-insp__block">
        <ClusterTextArea className="lib-insp__description" value={draft.body} aria-label="Description" placeholder="Add a description"
          onChange={(event) => set("body", event.target.value)} onBlur={() => commitIfChanged("body")} />
        <TagEditor tags={draft.tags} onChange={(tags) => set("tags", tags, true)} />
        <AutoTags item={item} tags={draft.tags} onSaved={onSaved} onSearch={onSearch} onError={(text) => setMessage({ text, tone: "error" })} />
      </div>}

      {item.type !== "folder" ? <Section id="properties" title="Properties" meta={STATUS_OPTIONS.find((option) => option.value === draft.status)?.label}>{() => <div className="lib-insp__fields">
        <label><span>Owner</span><ClusterSelect value={draft.ownerId} onChange={(ownerId) => set("ownerId", ownerId, true)} ariaLabel="Owner" options={[{ value: "", label: "Unassigned" }, ...users.map((user) => ({ value: user.id, label: userName(user) }))]} /></label>
        <label><span>Status</span><ClusterSelect value={draft.status} onChange={(status) => set("status", status, true)} ariaLabel="Status" options={STATUS_OPTIONS} /></label>
        {item.externalUrl ? <label className="is-wide"><span>Link</span><ClusterTextInput value={draft.externalUrl} onChange={(event) => set("externalUrl", event.target.value)} onBlur={() => commitIfChanged("externalUrl")} /></label> : null}
      </div>}</Section> : null}

      {item.media?.text ? <Section id="text" title={item.mimeType === "application/pdf" ? "Text in scan" : "Text in picture"}>{() => <div className="lib-insp__picture-text">
        <pre>{item.media?.text}</pre>
        <ClusterButton size="compact" variant="quiet" onClick={() => { void copyClusterText(item.media?.text || "").then(() => say("Text copied")); }}><ClusterIcon name="copy" />Copy text</ClusterButton>
      </div>}</Section> : null}

      {item.type !== "folder" ? <Section id="review" title="Review" meta={review ? `${REVIEW_OPTIONS.find((option) => option.value === review.state)?.label || review.state}${review.lock?.active ? " · locked" : ""}` : ""}>{() => review ? <>
        <ReviewControls review={review} users={users} busy={busy} onReview={(patch) => void updateReview(patch)} />
        <div className="lib-insp__inline-actions">
          <ClusterButton size="compact" variant="secondary" onClick={() => void toggleWatch()}>{review.watched ? "Stop watching" : "Watch"}</ClusterButton>
          <ClusterButton size="compact" variant="secondary" disabled={busy || lockedByOther} onClick={() => void toggleLock()}>{iHoldLock ? "Release lock" : lockedByOther ? "Locked" : "Lock for editing"}</ClusterButton>
          <span>{review.watcherCount} watching</span>
        </div>
        {review.lock?.active ? <p className="lib-insp__muted">{lockedByOther ? (review.lock.ownerId === currentUser.id ? "You hold the lock on another device" : "Locked by another user") : "You hold the edit lock"}{review.lock.expiresAt ? ` until ${formatDate(review.lock.expiresAt)}` : ""}</p> : null}
      </> : <p className="lib-insp__muted">Review isn't available for this item.</p>}</Section> : null}

      {item.type === "file" ? <Section id="versions" title="Versions" meta={item.versionCount || ""}>{() => <VersionsList item={item} busy={busy} onRestore={(version, refresh) => void restoreVersion(version, refresh)} onMessage={(text) => say(text)} />}</Section> : null}

      <Section id="links" title="Used in" meta={item.backlinkCount || ""}>{() => <>
        <LibraryUsagePanel itemId={item.id} onOpenCollection={onOpenCollection} />
        {projectId ? <><LinkedWorkPanel projectId={projectId} kind="library" entityId={item.id} compact /><LibraryResourceReferencesPanel itemId={item.id} projectId={projectId} /></> : null}
      </>}</Section>

      {item.type !== "folder" ? <Section id="notes" title="Comments" meta={review?.openAnnotations || ""}>{() => <CollaborationPanel entityType="library" entityId={item.id} currentUser={currentUser} users={users} title="Comments" compact />}</Section> : null}

      <Section id="activity" title="Activity" meta={item.changelog?.length || ""}>{() => <ol className="lib-insp__history">
        {(item.changelog || []).slice().reverse().map((entry, index) => <li key={`${entry.at}-${index}`}><span>{formatDate(entry.at)}</span><strong>{entry.note || `${entry.from || "Created"} → ${entry.to || item.status}`}</strong></li>)}
        <li><span>{formatDate(item.createdAt)}</span><strong>Created</strong></li>
      </ol>}</Section>
    </div>

    <footer className="lib-insp__foot">
      {message ? <span className={`lib-insp__status${message.tone === "error" ? " is-error" : ""}`} role={message.tone === "error" ? "alert" : "status"}>{message.text}</span> : <span />}
      <ClusterButton size="compact" variant="quiet" onClick={() => setManageOpen(true)}>Manage…</ClusterButton>
    </footer>
    {manageOpen ? <ManageSheet item={item} draft={draft} setDraft={setDraft} onSave={save} onSaved={onSaved} onClose={() => setManageOpen(false)} onDestroyed={() => { setManageOpen(false); onClose(); }} /> : null}
  </aside>;
}
