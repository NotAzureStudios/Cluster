import { useRef, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";

/** The portal's ticket forms. A bug report, a help ticket and feedback each
 *  ask for what that kind needs, and all of them take pictures and videos. */
export type PortalKind = "bug" | "help" | "feedback" | "request";
export type PortalProject = { id: string; name: string };
type Upload = { id: string; name: string };
export type PortalSubmitResult = { code: string; key?: string; uploads: Upload[] };

const ACCEPT = "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/quicktime,video/webm";
const MAX_FILES = 6;
const CHUNK = 4 * 1024 * 1024;
const tooBig = (file: File) => file.size > (file.type.startsWith("video/") ? 300 : 20) * 1024 * 1024;

export const HELP_TOPICS: Array<[string, string]> = [["account", "Account"], ["gameplay", "Gameplay"], ["purchase", "Purchase or billing"], ["technical", "Technical problem"], ["other", "Something else"]];
export const FEEDBACK_TYPES: Array<[string, string]> = [["idea", "Idea"], ["praise", "Praise"], ["problem", "Problem"], ["other", "Other"]];

/** Send each picked file to the ticket in 4 MB pieces. */
export async function uploadPortalAttachments(base: string, query: string, uploads: Upload[], files: File[], onProgress: (done: number, total: number) => void) {
  const total = files.reduce((sum, file) => sum + file.size, 0);
  let sent = 0;
  for (let index = 0; index < uploads.length; index += 1) {
    const file = files[index];
    if (!file) continue;
    for (let offset = 0; offset < file.size; offset += CHUNK) {
      const piece = file.slice(offset, Math.min(file.size, offset + CHUNK));
      await api(`${base}/${encodeURIComponent(uploads[index].id)}?offset=${offset}${query}`, { method: "PUT", headers: new Headers({ "Content-Type": "application/octet-stream" }), body: piece, skipCacheInvalidation: true, timeoutMs: 120_000 });
      sent += piece.size;
      onProgress(sent, total);
    }
  }
}

export function PortalRequestForm({ kind, projects, contact, submitLabel = "Send", onSubmit, attachmentTarget, onDone }: {
  kind: PortalKind;
  projects: PortalProject[];
  contact: boolean;
  submitLabel?: string;
  onSubmit: (payload: Record<string, unknown>) => Promise<PortalSubmitResult>;
  /** Where a created ticket's files go: the upload path and any query (the player key). */
  attachmentTarget: (result: PortalSubmitResult) => { base: string; query: string };
  onDone: (result: PortalSubmitResult, title: string, failedUploads: number) => void;
}) {
  const [draft, setDraft] = useState({ title: "", body: "", steps: "", expected: "", platform: "", category: kind === "help" ? "" : kind === "feedback" ? "idea" : "", projectId: projects.length === 1 ? projects[0].id : "", rating: 0, contactName: "", contactEmail: "", website: "" });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement | null>(null);
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const needsProject = kind === "bug" && projects.length > 0;
  const ready = draft.title.trim().length >= 3 && draft.body.trim() && (!needsProject || draft.projectId) && (kind !== "help" || draft.category) && !busy;

  function addFiles(list: FileList | null) {
    const picked = Array.from(list || []);
    const rejected = picked.filter((file) => !ACCEPT.split(",").includes(file.type) || tooBig(file));
    setError(rejected.length ? `${rejected.map((file) => file.name).join(", ")}: pictures (PNG, JPEG, GIF, WebP) up to 20 MB and videos (MP4, MOV, WebM) up to 300 MB.` : "");
    setFiles([...files, ...picked.filter((file) => !rejected.includes(file))].slice(0, MAX_FILES));
    if (picker.current) picker.current.value = "";
  }

  async function send() {
    if (!ready) return;
    setBusy(true); setError("");
    try {
      const result = await onSubmit({
        kind, title: draft.title.trim(), body: draft.body.trim(),
        ...(kind === "bug" ? { steps: draft.steps.trim() || undefined, expected: draft.expected.trim() || undefined, platform: draft.platform.trim() || undefined } : {}),
        ...(kind === "help" || kind === "feedback" ? { category: draft.category || undefined } : {}),
        ...(kind === "feedback" && draft.rating ? { rating: draft.rating } : {}),
        ...(draft.projectId ? { projectId: draft.projectId } : {}),
        ...(contact ? { contactName: draft.contactName.trim() || undefined, contactEmail: draft.contactEmail.trim(), website: draft.website } : {}),
        attachments: files.map((file) => ({ name: file.name, type: file.type, size: file.size })),
      });
      let failed = 0;
      if (files.length && result.uploads.length) {
        setProgress(0);
        const target = attachmentTarget(result);
        try { await uploadPortalAttachments(target.base, target.query, result.uploads, files, (done, total) => setProgress(total ? Math.round(done / total * 100) : 100)); }
        catch { failed = files.length; }
      }
      onDone(result, draft.title.trim(), failed);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send. Try again."); }
    finally { setBusy(false); setProgress(null); }
  }

  return <form className="portal__panel pp__form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
    {kind === "bug" && projects.length ? <label><span>Project</span><select value={draft.projectId} required onChange={(event) => set({ projectId: event.target.value })}>
      <option value="">Pick a project…</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label> : null}
    {kind === "request" && projects.length ? <label><span>Project <small>optional</small></span><select value={draft.projectId} onChange={(event) => set({ projectId: event.target.value })}>
      <option value="">None</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label> : null}
    {kind === "help" ? <label><span>Topic</span><select value={draft.category} required onChange={(event) => set({ category: event.target.value })}>
      <option value="">Pick a topic…</option>{HELP_TOPICS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label> : null}
    {kind === "feedback" ? <div className="pp__field"><span>Type</span><div className="portal__seg" role="radiogroup">{FEEDBACK_TYPES.map(([value, label]) => <button key={value} type="button" role="radio" aria-selected={draft.category === value} onClick={() => set({ category: value })}>{label}</button>)}</div></div> : null}
    <label><span>{kind === "bug" ? "Summary" : "Subject"}</span><input value={draft.title} maxLength={160} required minLength={3} placeholder={kind === "bug" ? "Crash when opening the map" : ""} onChange={(event) => set({ title: event.target.value })} /></label>
    <label><span>{kind === "bug" ? "What happened" : kind === "feedback" ? "Your feedback" : "Details"}</span><textarea value={draft.body} maxLength={8000} rows={kind === "bug" ? 4 : 6} required onChange={(event) => set({ body: event.target.value })} /></label>
    {kind === "bug" ? <>
      <label><span>Steps to reproduce <small>optional</small></span><textarea value={draft.steps} maxLength={4000} rows={3} placeholder={"1. \n2. \n3. "} onChange={(event) => set({ steps: event.target.value })} /></label>
      <div className="pp__row">
        <label><span>What you expected <small>optional</small></span><input value={draft.expected} maxLength={2000} onChange={(event) => set({ expected: event.target.value })} /></label>
        <label><span>Platform and version <small>optional</small></span><input value={draft.platform} maxLength={120} placeholder="Windows 11, build 0.4.2" onChange={(event) => set({ platform: event.target.value })} /></label>
      </div>
    </> : null}
    {kind === "feedback" ? <div className="pp__field"><span>Rating <small>optional</small></span><div className="pp__stars" role="radiogroup" aria-label="Rating">
      {[1, 2, 3, 4, 5].map((value) => <button key={value} type="button" role="radio" aria-checked={draft.rating === value} aria-label={`${value} of 5`} data-on={draft.rating >= value || undefined} onClick={() => set({ rating: draft.rating === value ? 0 : value })}>★</button>)}
    </div></div> : null}
    <div className="pp__field"><span>{kind === "bug" ? "Screenshots or clips" : "Pictures or videos"} <small>optional · up to {MAX_FILES}</small></span>
      <div className="pp__files">
        {files.map((file, index) => <span key={`${file.name}-${index}`} className="pp__file"><ClusterIcon name={file.type.startsWith("video/") ? "video" : "image"} /><span>{file.name}</span><button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button></span>)}
        {files.length < MAX_FILES ? <button type="button" className="pp__add-file" onClick={() => picker.current?.click()}><ClusterIcon name="plus" />Add</button> : null}
        <input ref={picker} type="file" hidden multiple accept={ACCEPT} onChange={(event) => addFiles(event.target.files)} />
      </div>
    </div>
    {contact ? <>
      <div className="pp__row">
        <label><span>Name <small>optional</small></span><input value={draft.contactName} maxLength={120} onChange={(event) => set({ contactName: event.target.value })} /></label>
        <label><span>Email <small>{kind === "help" ? "for replies" : "optional"}</small></span><input type="email" value={draft.contactEmail} maxLength={200} onChange={(event) => set({ contactEmail: event.target.value })} /></label>
      </div>
      <label className="pp__trap" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={draft.website} onChange={(event) => set({ website: event.target.value })} /></label>
    </> : null}
    {progress !== null ? <div className="pp__progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /><span>Uploading {progress}%</span></div> : null}
    {error ? <p className="portal__error" role="alert">{error}</p> : null}
    <ClusterButton type="submit" variant="primary" busy={busy} disabled={!ready}>{submitLabel}</ClusterButton>
  </form>;
}
