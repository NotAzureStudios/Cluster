import { useEffect, useRef, useState } from "react";
import { showToast } from "../core/toasts";
import { libraryFileUrl } from "../features/library/library-file-url";
import type { LibraryItem } from "../features/library/library-types";
import { ItemPicker } from "../features/picker";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterIcon } from "./ClusterIcon";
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
    {picker ? <ItemPicker filesOnly title={picker.multiple ? "Choose files" : "Choose a file"} action="Use" accept={picker.accept} multiple={picker.multiple} onClose={() => setPicker(null)}
      onChoose={async (picked) => {
        const items = picked.map((entry) => entry.library!);
        if (items.reduce((sum, item) => sum + Number(item.sizeBytes || 0), 0) > MAX_LIBRARY_BYTES) throw new Error("Those files are over 2 GB together. Choose fewer, or upload them from this computer.");
        const files = await libraryFilesAsFiles(items);
        if (picker.isConnected) deliverFilesToInput(picker, files);
        else showToast({ tone: "warning", title: "That upload closed before the files arrived", duration: 5000 });
        setPicker(null);
      }} /> : null}
  </>;
}
