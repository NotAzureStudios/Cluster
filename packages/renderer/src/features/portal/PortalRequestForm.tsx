import { useEffect, useRef, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";

/** The portal's composer: one box for bugs, help and feedback. The kind
 *  switches at the top; what each kind needs sits in the footer. */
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

const KIND_LABEL: Record<PortalKind, string> = { bug: "Bug", help: "Help", feedback: "Feedback", request: "Request" };
const TITLE_HINT: Record<PortalKind, string> = { bug: "What broke?", help: "What do you need help with?", feedback: "Your idea or thought", request: "What do you need?" };
const BODY_HINT: Record<PortalKind, string> = { bug: "What happened, and how to make it happen again", help: "Details", feedback: "Tell us more", request: "Details" };

export function PortalComposer({ kinds, projects, projectId, contact, onSubmit, attachmentTarget, onDone }: {
  kinds: PortalKind[];
  projects: PortalProject[];
  /** A project picked elsewhere on the page, such as a project tile. */
  projectId?: string;
  contact: boolean;
  onSubmit: (payload: Record<string, unknown>) => Promise<PortalSubmitResult>;
  /** Where a created ticket's files go: the upload path and any query (the player key). */
  attachmentTarget: (result: PortalSubmitResult) => { base: string; query: string };
  onDone: (result: PortalSubmitResult, title: string, kind: PortalKind, failedUploads: number) => void;
}) {
  const [kind, setKind] = useState<PortalKind>(kinds[0]);
  const blank = { title: "", body: "", platform: "", category: "", projectId: projectId || (projects.length === 1 ? projects[0].id : ""), contactEmail: "", website: "" };
  const [draft, setDraft] = useState(blank);
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const picker = useRef<HTMLInputElement | null>(null);
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  useEffect(() => { if (projectId) setDraft((current) => ({ ...current, projectId })); }, [projectId]);
  const category = draft.category || (kind === "feedback" ? "idea" : "");
  const needsProject = kind === "bug" && projects.length > 0;
  const missing = draft.title.trim().length < 3 ? "Add a title" : !draft.body.trim() ? "Add some details" : needsProject && !draft.projectId ? "Pick the project" : kind === "help" && !category ? "Pick a topic" : "";

  function addFiles(list: FileList | null) {
    const picked = Array.from(list || []);
    const rejected = picked.filter((file) => !ACCEPT.split(",").includes(file.type) || tooBig(file));
    setError(rejected.length ? `${rejected.map((file) => file.name).join(", ")}: pictures up to 20 MB, videos up to 300 MB.` : "");
    setFiles([...files, ...picked.filter((file) => !rejected.includes(file))].slice(0, MAX_FILES));
    if (picker.current) picker.current.value = "";
  }

  async function send() {
    if (busy) return;
    if (missing) { setError(missing); return; }
    setBusy(true); setError("");
    try {
      const result = await onSubmit({
        kind, title: draft.title.trim(), body: draft.body.trim(),
        ...(kind === "bug" && draft.platform.trim() ? { platform: draft.platform.trim() } : {}),
        ...(kind === "help" || kind === "feedback" ? { category: category || undefined } : {}),
        ...(draft.projectId ? { projectId: draft.projectId } : {}),
        ...(contact ? { contactEmail: draft.contactEmail.trim(), website: draft.website } : {}),
        attachments: files.map((file) => ({ name: file.name, type: file.type, size: file.size })),
      });
      let failed = 0;
      if (files.length && result.uploads.length) {
        setProgress(0);
        const target = attachmentTarget(result);
        try { await uploadPortalAttachments(target.base, target.query, result.uploads, files, (done, total) => setProgress(total ? Math.round(done / total * 100) : 100)); }
        catch { failed = files.length; }
      }
      onDone(result, draft.title.trim(), kind, failed);
      setDraft({ ...blank, projectId: draft.projectId }); setFiles([]);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't send. Try again."); }
    finally { setBusy(false); setProgress(null); }
  }

  return <form className="pc" data-kind={kind} onSubmit={(event) => { event.preventDefault(); void send(); }}>
    {kinds.length > 1 ? <div className="pc__kinds" role="tablist">{kinds.map((value) => <button key={value} type="button" role="tab" aria-selected={kind === value} onClick={() => { setKind(value); setDraft({ ...draft, category: "" }); setError(""); }}>{KIND_LABEL[value]}</button>)}</div> : null}
    <input className="pc__title" value={draft.title} maxLength={160} placeholder={TITLE_HINT[kind]} aria-label="Title" onChange={(event) => set({ title: event.target.value })} />
    <textarea className="pc__body" value={draft.body} maxLength={8000} rows={4} placeholder={BODY_HINT[kind]} aria-label="Details" onChange={(event) => set({ body: event.target.value })} />
    {files.length ? <div className="pc__files">{files.map((file, index) => <span key={`${file.name}-${index}`}><ClusterIcon name={file.type.startsWith("video/") ? "video" : "image"} /><span>{file.name}</span><button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button></span>)}</div> : null}
    {progress !== null ? <div className="pc__progress" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${progress}%` }} /></div> : null}
    {error ? <p className="pc__error" role="alert">{error}</p> : null}
    <footer className="pc__bar">
      {projects.length && kind !== "help" ? <select className="pc__chip" value={draft.projectId} aria-label="Project" data-empty={!draft.projectId || undefined} onChange={(event) => set({ projectId: event.target.value })}>
        <option value="">{kind === "bug" ? "Project" : "Any project"}</option>{projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}</select> : null}
      {kind === "help" ? <select className="pc__chip" value={category} aria-label="Topic" data-empty={!category || undefined} onChange={(event) => set({ category: event.target.value })}>
        <option value="">Topic</option>{HELP_TOPICS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select> : null}
      {kind === "feedback" ? <select className="pc__chip" value={category} aria-label="Type" onChange={(event) => set({ category: event.target.value })}>
        {FEEDBACK_TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select> : null}
      {kind === "bug" ? <input className="pc__chip pc__chip--input" value={draft.platform} maxLength={120} placeholder="Platform" aria-label="Platform and version" onChange={(event) => set({ platform: event.target.value })} /> : null}
      {contact ? <input className="pc__chip pc__chip--input" type="email" value={draft.contactEmail} maxLength={200} placeholder="Email" aria-label="Email for replies" onChange={(event) => set({ contactEmail: event.target.value })} /> : null}
      {files.length < MAX_FILES ? <button type="button" className="pc__icon" aria-label="Attach pictures or videos" title="Attach" onClick={() => picker.current?.click()}><ClusterIcon name="image" /></button> : null}
      <input ref={picker} type="file" hidden multiple accept={ACCEPT} onChange={(event) => addFiles(event.target.files)} />
      {contact ? <label className="pp__trap" aria-hidden="true">Website<input tabIndex={-1} autoComplete="off" value={draft.website} onChange={(event) => set({ website: event.target.value })} /></label> : null}
      <ClusterButton type="submit" variant="primary" size="compact" busy={busy}>Send</ClusterButton>
    </footer>
  </form>;
}
