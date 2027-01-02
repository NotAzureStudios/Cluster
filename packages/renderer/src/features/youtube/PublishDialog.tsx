import { useEffect, useRef, useState } from "react";
import { unfilledWords } from "@cluster/shared";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { useLibraryDerivative } from "../library/library-derivative-client";
import { ItemPicker } from "../picker";
import { ReconnectToEdit, TagsField } from "./YouTubeStudio";
import { problem, send, type Playlist } from "./channel-data";
import { localInput } from "./youtube-types";
import "./youtube.css";
import "./channel-hub.css";

type LibraryVideo = { id: string; title: string; originalName?: string | null; sizeBytes?: number | null };
type Visibility = "public" | "unlisted" | "private" | "scheduled";
type Draft = { title: string; description: string; tags: string[]; categoryId: string; visibility: Visibility; publishAt: string | null; madeForKids: boolean; paidPromotion: boolean; notifySubscribers: boolean; firstComment: string; playlistIds: string[]; thumbnailItemId: string | null };
type Publish = { channel: { id: string; name: string; title: string; canWrite: boolean }; series: { id: string; name: string } | null; episode: number | null; files: Array<LibraryVideo & { approved: boolean }>; draft: Draft };
const fileSize = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
const BLANK: Draft = { title: "", description: "", tags: [], categoryId: "", visibility: "private", publishAt: null, madeForKids: false, paidPromotion: false, notifySubscribers: true, firstComment: "", playlistIds: [], thumbnailItemId: null };

/** A Library picture where only its ID is known. */
export function LibraryPicture({ itemId, className }: { itemId: string; className?: string }) { const { image } = useLibraryDerivative(itemId, "thumbnail"); return image ? <img className={className} src={image} alt="" /> : <i className={className} />; }

/** Send a finished video to YouTube. From a project, everything's filled in from its series and channel; you check it. */
export function PublishDialog({ channel, projectId: from, projects = [], onClose, onStarted }: { channel?: { id: string; title: string }; projectId?: string; projects?: Array<{ id: string; name: string; channelId?: string | null }>; onClose: () => void; onStarted: () => void }) {
  const [projectId, setProjectId] = useState(from || ""), [publish, setPublish] = useState<Publish | null>(null), [loading, setLoading] = useState(Boolean(from)), [file, setFile] = useState<LibraryVideo | null>(null), [picking, setPicking] = useState<"video" | "image" | null>(from ? null : "video"), [draft, setDraft] = useState<Draft>(BLANK), [playlists, setPlaylists] = useState<Playlist[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState(""), touched = useRef(false);
  const target = publish?.channel || channel, set = (patch: Partial<Draft>) => { touched.current = true; setDraft((current) => ({ ...current, ...patch })); };
  useEffect(() => {
    if (!projectId) { setPublish(null); return; }
    let live = true; setLoading(true); setError("");
    api<Publish>(`/api/projects/${projectId}/publish`).then((result) => { if (!live) return; setPublish(result); if (!touched.current || from) setDraft(result.draft); setFile((current) => current || result.files[0] || null); }).catch((cause) => { if (live) setError(problem(cause)); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [projectId, from]);
  useEffect(() => { if (target?.id) api<{ playlists: Playlist[] }>(`/api/youtube/channels/${target.id}/playlists`).then((result) => setPlaylists(result.playlists)).catch(() => undefined); }, [target?.id]);
  const bytes = new TextEncoder().encode(draft.description).length, missing = unfilledWords(`${draft.title}\n${draft.description}\n${draft.firstComment}`), ready = Boolean(file && target && draft.title.trim() && draft.title.length <= 100 && bytes <= 5000 && (draft.visibility !== "scheduled" || (draft.publishAt && Date.parse(draft.publishAt) > Date.now())));
  async function start() {
    if (!file || !target) return;
    if (draft.visibility === "public" && !(await confirmCluster({ title: "Upload it as public?", message: `“${draft.title}” goes live on ${target.title} as soon as it's up.`, confirmLabel: "Upload as public" }))) return;
    setBusy(true); setError("");
    const { visibility, categoryId, publishAt, ...rest } = draft;
    try { await send(`/api/youtube/channels/${target.id}/uploads`, "POST", { ...rest, title: draft.title.trim(), libraryItemId: file.id, projectId: projectId || null, privacyStatus: visibility === "scheduled" ? "private" : visibility, publishAt: visibility === "scheduled" ? publishAt : null, ...(categoryId ? { categoryId } : {}) }); onStarted(); }
    catch (cause) { setError(problem(cause)); setBusy(false); }
  }
  const pickFile = (item: LibraryVideo) => { setFile(item); setPicking(null); if (!draft.title) setDraft((current) => ({ ...current, title: (item.title || "").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 100) })); };
  if (picking) return <ItemPicker filesOnly accept={picking === "video" ? "video/*" : "image/*"} title={picking === "video" ? `Upload to ${target?.title || "YouTube"}` : "Thumbnail"} action={picking === "video" ? "Next" : "Use"} onChoose={([picked]) => { if (picking === "video") pickFile(picked!.library!); else { set({ thumbnailItemId: picked!.library!.id }); setPicking(null); } }} onClose={() => { if (picking === "video" && !from && !file) onClose(); else setPicking(null); }} />;
  return <ClusterModal open onClose={onClose} busy={busy} closeOnBackdrop={false} className="yt-dialog" ariaLabel="Upload to YouTube">
    <header><h2>{publish?.series ? `${publish.series.name}${publish.episode ? ` #${publish.episode}` : ""} to ${target?.title}` : `Upload to ${target?.title || "YouTube"}`}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    {publish && !publish.channel.canWrite ? <ReconnectToEdit what="Uploading" /> : null}
    {loading ? <p className="muted">Filling it in…</p> : <div className="yt__details">
      <div className="yt-dialog__file"><ClusterIcon name="video" /><span>{file ? file.originalName || file.title : "No video picked"}</span><small>{publish?.files.find((entry) => entry.id === file?.id)?.approved ? "Approved cut" : file?.sizeBytes ? fileSize(file.sizeBytes) : ""}</small><ClusterButton size="compact" variant={file ? "quiet" : "primary"} onClick={() => setPicking("video")}>{file ? "Change" : "Pick a video"}</ClusterButton></div>
      <div className="ch-withthumb"><button type="button" title="Change the thumbnail" aria-label="Change the thumbnail" onClick={() => setPicking("image")}>{draft.thumbnailItemId ? <LibraryPicture itemId={draft.thumbnailItemId} /> : <span><ClusterIcon name="image" />Thumbnail</span>}</button>
        <label><span>Title<em data-over={draft.title.length > 100 || undefined}>{draft.title.length}/100</em></span><ClusterTextArea rows={2} value={draft.title} onChange={(event) => set({ title: event.target.value.replace(/\n/g, " ") })} /></label></div>
      <label><span>Description<em data-over={bytes > 5000 || undefined}>{bytes}/5,000</em></span><ClusterTextArea rows={7} value={draft.description} onChange={(event) => set({ description: event.target.value })} /></label>
      {missing.length ? <p className="yt__error">Nothing filled {missing.map((word) => `{${word}}`).join(", ")}.</p> : null}
      <div className="yt__field"><span>Tags</span><TagsField tags={draft.tags} onChange={(tags) => set({ tags })} /></div>
      <div className="yt__field"><span>Visibility</span><ClusterSegmentedControl<Visibility> label="Visibility" value={draft.visibility} onChange={(visibility) => set({ visibility })} options={[{ value: "private", label: "Private" }, { value: "unlisted", label: "Unlisted" }, { value: "public", label: "Public" }, { value: "scheduled", label: "Schedule" }]} />
        {draft.visibility === "scheduled" ? <ClusterTextInput type="datetime-local" aria-label="Goes public" value={localInput(draft.publishAt)} min={localInput(new Date().toISOString())} onChange={(event) => set({ publishAt: event.target.value ? new Date(event.target.value).toISOString() : null })} /> : null}</div>
      <div className="ch-half"><div className="yt__field"><span>Playlist</span><ClusterSelect ariaLabel="Playlist" value={draft.playlistIds[0] || ""} onChange={(value) => set({ playlistIds: value ? [value] : [] })} options={[{ value: "", label: "None" }, ...playlists.map((playlist) => ({ value: playlist.id, label: playlist.title }))]} /></div>
        {from ? null : <div className="yt__field"><span>Project</span><ClusterSelect ariaLabel="Project" value={projectId} onChange={setProjectId} options={[{ value: "", label: "No project" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} /></div>}</div>
      <label><span>First comment</span><ClusterTextInput value={draft.firstComment} maxLength={2000} placeholder="Left as the channel once it's public" onChange={(event) => set({ firstComment: event.target.value })} /></label>
      <div className="ch-toggles"><ClusterToggle checked={draft.notifySubscribers} onCheckedChange={(notifySubscribers) => set({ notifySubscribers })} label="Tell subscribers" /><ClusterToggle checked={draft.paidPromotion} onCheckedChange={(paidPromotion) => set({ paidPromotion })} label="Paid promotion" /><ClusterToggle checked={draft.madeForKids} onCheckedChange={(madeForKids) => set({ madeForKids })} label="Made for kids" /></div>
    </div>}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <footer><ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!ready || loading || publish?.channel.canWrite === false} onClick={() => void start()}>{draft.visibility === "scheduled" ? "Upload and schedule" : "Upload"}</ClusterButton></footer>
  </ClusterModal>;
}
