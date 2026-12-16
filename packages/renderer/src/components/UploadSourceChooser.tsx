import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../core/api";
import { showToast } from "../core/toasts";
import { libraryFileUrl } from "../features/library/library-file-url";
import type { LibraryItem } from "../features/library/library-types";
import { LibraryItemGlyph } from "../features/library/LibraryIcons";
import { ClusterButton, ClusterIconButton } from "./ClusterButton";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterIcon } from "./ClusterIcon";
import { ClusterModal } from "./ClusterModal";
import { ClusterSearchField } from "./ClusterSearchField";

import { acceptPatterns, acceptsLibraryFile, libraryGroupFor } from "../core/upload-source";
import "./upload-source-chooser.css";

/*
 * Every upload in the signed-in app asks where the files come from: this
 * computer, or the Library. File inputs keep working as they always have;
 * this listens for their click, offers the choice, and on "From Library"
 * puts the chosen Library files into the same input and fires its change
 * event, so each upload's own handler runs unchanged.
 *
 * An input opts out with data-upload-source="computer" (on it or a parent),
 * for places that already offer the Library or that upload into it.
 */

type Request = { input: HTMLInputElement; left: number; top: number; width: number; height: number };
const MAX_LIBRARY_BYTES = 2 * 1024 * 1024 * 1024;
let passThrough: HTMLInputElement | null = null;

function optedOut(input: HTMLInputElement) {
  return Boolean(input.closest("[data-upload-source='computer']")) || input.hasAttribute("webkitdirectory") || input.hasAttribute("capture");
}

/** Download Library files as File objects the browser can hand to an input. */
export async function libraryFilesAsFiles(items: LibraryItem[]) {
  const files: File[] = [];
  for (const item of items) {
    const url = libraryFileUrl(item);
    if (!url) throw new Error(`${item.title} has no file to use.`);
    const response = await fetch(url, { credentials: "include" });
    if (!response.ok) throw new Error(`${item.title} couldn't be read from the Library.`);
    const blob = await response.blob();
    const name = item.originalName || item.fileName || (item.extension && !item.title.toLowerCase().endsWith(`.${String(item.extension).toLowerCase()}`) ? `${item.title}.${item.extension}` : item.title);
    files.push(new File([blob], name, { type: item.mimeType || blob.type || "application/octet-stream", lastModified: item.updatedAt ? Date.parse(String(item.updatedAt)) || Date.now() : Date.now() }));
  }
  return files;
}

/** Put files into an input and tell its page, as if they'd been picked. */
export function deliverFilesToInput(input: HTMLInputElement, files: File[]) {
  const transfer = new DataTransfer();
  files.forEach((file) => transfer.items.add(file));
  input.files = transfer.files;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

export function UploadSourceChooser({ enabled }: { enabled: boolean }) {
  const [request, setRequest] = useState<Request | null>(null);
  const [picker, setPicker] = useState<HTMLInputElement | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const anchorRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    function onPointer(event: PointerEvent) { pointer.current = { x: event.clientX, y: event.clientY }; }
    function onClick(event: MouseEvent) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || input.type !== "file" || input.disabled) return;
      if (passThrough === input) { passThrough = null; return; }
      if (optedOut(input)) return;
      event.preventDefault();
      const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body && document.activeElement !== input ? document.activeElement : null;
      const visible = active || (input.offsetParent ? input : null);
      const rect = visible?.getBoundingClientRect();
      setRequest(rect && rect.width ? { input, left: rect.left, top: rect.top, width: rect.width, height: rect.height } : { input, left: pointer.current.x, top: pointer.current.y, width: 1, height: 1 });
    }
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("click", onClick, true);
    return () => { document.removeEventListener("pointerdown", onPointer, true); document.removeEventListener("click", onClick, true); };
  }, [enabled]);

  function fromComputer() {
    const input = request?.input;
    setRequest(null);
    if (!input) return;
    passThrough = input;
    input.click();
    // A click the browser refused leaves the flag set; clear it.
    window.setTimeout(() => { if (passThrough === input) passThrough = null; }, 0);
  }

  function fromLibrary() {
    const input = request?.input;
    setRequest(null);
    if (input) setPicker(input);
  }

  return <>
    {request ? <span ref={anchorRef} className="upload-source-anchor" style={{ left: request.left, top: request.top, width: request.width, height: request.height }} aria-hidden="true" /> : null}
    <ClusterFloatingSurface open={Boolean(request)} anchorRef={anchorRef} label="Upload from" role="menu" placement="bottom-start" mobileMode="sheet" autoFocus="first" onDismiss={() => setRequest(null)} className="upload-source-menu">
      <button type="button" role="menuitem" onClick={fromComputer}><ClusterIcon name="upload" /><span><strong>From this computer</strong><small>Choose files on this device</small></span></button>
      <button type="button" role="menuitem" onClick={fromLibrary}><ClusterIcon name="library" /><span><strong>From Library</strong><small>Use files already in Cluster</small></span></button>
    </ClusterFloatingSurface>
    {picker ? <LibraryFilePicker accept={picker.accept} multiple={picker.multiple} onClose={() => setPicker(null)}
      onChoose={async (items) => {
        const files = await libraryFilesAsFiles(items);
        if (picker.isConnected) deliverFilesToInput(picker, files);
        else showToast({ tone: "warning", title: "That upload closed before the files arrived", duration: 5000 });
        setPicker(null);
      }} /> : null}
  </>;
}

type Crumb = { id: string; title: string };
const ONE_OF: Record<string, string> = { images: "an image", videos: "a video", "audio files": "an audio file", PDFs: "a PDF", files: "a file" };

/** Browse or search the Library and pick files that fit an upload. */
export function LibraryFilePicker({ accept, multiple, onChoose, onClose }: { accept?: string; multiple?: boolean; onChoose: (items: LibraryItem[]) => Promise<void>; onClose: () => void }) {
  const patterns = useMemo(() => acceptPatterns(accept), [accept]);
  const group = useMemo(() => libraryGroupFor(patterns), [patterns]);
  const [path, setPath] = useState<Crumb[]>([]);
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [chosen, setChosen] = useState<LibraryItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const folderId = path.length ? path[path.length - 1].id : "root";

  useEffect(() => {
    let live = true;
    setItems(null);
    const search = query.trim();
    const params = (extra: Record<string, string>) => `/api/library/workspace?${new URLSearchParams({ includeContext: "0", limit: "120", sort: "updated-desc", ...extra })}`;
    const timer = window.setTimeout(() => {
      const requests: Array<Promise<LibraryItem[]>> = search
        ? [api<{ items: LibraryItem[] }>(params({ q: search, scope: "all", section: "folder", type: "file", mimeGroup: group })).then((result) => result.items || [])]
        : [
          api<{ items: LibraryItem[] }>(params({ parentId: folderId, scope: "folder", section: "folder" })).then((result) => result.items || []),
          ...(folderId === "root" ? [api<{ items: LibraryItem[] }>(params({ section: "projects" })).then((result) => result.items || []).catch(() => [] as LibraryItem[])] : []),
        ];
      Promise.all(requests).then((lists) => {
        if (!live) return;
        const seen = new Set<string>();
        const rows = lists.flat().filter((item) => !seen.has(item.id) && Boolean(seen.add(item.id)))
          .filter((item) => item.type === "folder" ? !search : item.type === "file" && Boolean(item.fileUrl) && acceptsLibraryFile(item, patterns));
        rows.sort((a, b) => (a.type === "folder" ? 0 : 1) - (b.type === "folder" ? 0 : 1) || (a.type === "folder" ? a.title.localeCompare(b.title) : 0));
        setItems(rows);
        setError("");
      }).catch((reason) => { if (live) { setItems([]); setError(reason instanceof Error ? reason.message : "The Library didn't load."); } });
    }, search ? 250 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [folderId, query, group, patterns]);

  function toggle(item: LibraryItem) {
    if (!multiple) { setChosen([item]); return; }
    setChosen((current) => current.some((entry) => entry.id === item.id) ? current.filter((entry) => entry.id !== item.id) : [...current, item]);
  }

  async function use(selection = chosen) {
    if (!selection.length || busy) return;
    const total = selection.reduce((sum, item) => sum + Number(item.sizeBytes || 0), 0);
    if (total > MAX_LIBRARY_BYTES) { setError("Those files are over 2 GB together. Choose fewer, or upload them from this computer."); return; }
    setBusy(true);
    setError("");
    try { await onChoose(selection); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Those files couldn't be read from the Library."); setBusy(false); }
  }

  const kind = group === "image" ? "images" : group === "video" ? "videos" : group === "audio" ? "audio files" : group === "pdf" ? "PDFs" : "files";

  return <ClusterModal open onClose={onClose} busy={busy} className="modal panel library-file-picker" ariaLabel="Choose files from the Library">
    <header className="library-file-picker__head">
      <div><p className="eyebrow">Upload from Library</p><h2>Choose {multiple ? kind : ONE_OF[kind]}</h2></div>
      <ClusterIconButton label="Close" onClick={onClose} disabled={busy}><ClusterIcon name="close" /></ClusterIconButton>
    </header>
    <ClusterSearchField value={query} onChange={(event) => setQuery(event.target.value)} placeholder={`Search ${kind} in the Library`} aria-label="Search the Library" autoFocus />
    {!query.trim() ? <nav className="library-file-picker__path" aria-label="Folder">
      <button type="button" onClick={() => setPath([])} aria-current={!path.length ? "location" : undefined}>Library</button>
      {path.map((crumb, index) => <span key={crumb.id}><ClusterIcon name="chevron-right" /><button type="button" onClick={() => setPath(path.slice(0, index + 1))} aria-current={index === path.length - 1 ? "location" : undefined}>{crumb.title}</button></span>)}
    </nav> : null}
    {error ? <p className="library-file-picker__error" role="alert">{error}</p> : null}
    <ul className="library-file-picker__list" role="listbox" aria-multiselectable={multiple || undefined} aria-label="Library files">
      {items === null ? <li className="library-file-picker__empty">Loading…</li>
        : !items.length ? <li className="library-file-picker__empty">{query.trim() ? `No ${kind} match.` : `No ${kind} in this folder.`}</li>
          : items.map((item) => item.type === "folder"
            ? <li key={item.id}><button type="button" className="library-file-picker__row" onClick={() => setPath([...path, { id: item.id, title: item.title }])}>
              <LibraryItemGlyph item={item} size={22} /><span><strong>{item.title}</strong><small>{item.childCount ? `${item.childCount} ${item.childCount === 1 ? "item" : "items"}` : "Folder"}</small></span><ClusterIcon name="chevron-right" />
            </button></li>
            : <li key={item.id} role="option" aria-selected={chosen.some((entry) => entry.id === item.id)}>
              <button type="button" className="library-file-picker__row" onClick={() => toggle(item)} onDoubleClick={() => void use([item])}>
                {item.previewKind === "image" && item.fileUrl ? <img src={libraryFileUrl(item)} alt="" loading="lazy" /> : <LibraryItemGlyph item={item} size={22} />}
                <span><strong>{item.title}</strong><small>{[item.extension?.toUpperCase(), formatSize(item.sizeBytes), item.project?.name].filter(Boolean).join(" · ")}</small></span>
                {chosen.some((entry) => entry.id === item.id) ? <ClusterIcon name="check" /> : null}
              </button>
            </li>)}
    </ul>
    <footer className="library-file-picker__foot">
      <span>{chosen.length ? `${chosen.length} chosen` : multiple ? "Choose one or more files" : "Choose a file"}</span>
      <ClusterButton variant="quiet" onClick={onClose} disabled={busy}>Cancel</ClusterButton>
      <ClusterButton variant="primary" busy={busy} busyLabel="Getting files…" disabled={!chosen.length} onClick={() => void use()}>{chosen.length > 1 ? `Use ${chosen.length} files` : "Use file"}</ClusterButton>
    </footer>
  </ClusterModal>;
}

function formatSize(bytes?: number | null) {
  const value = Number(bytes || 0);
  if (!value) return "";
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
