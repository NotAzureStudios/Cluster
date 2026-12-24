import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterFileButton } from "../../components/ClusterFileButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { localInput } from "./youtube-types";

const message = (cause: unknown) => apiErrorPresentation(cause).message;
type Visibility = "public" | "unlisted" | "private" | "scheduled";

/** A channel connected before editing existed (or with the box left unticked) reads fine and can't be changed. */
export function ReconnectToEdit({ what = "Editing" }: { what?: string }) {
  const [error, setError] = useState("");
  async function connect() {
    try { window.location.assign((await api<{ url: string }>("/api/youtube/connect", { method: "POST", body: "{}" })).url); }
    catch (cause) { setError(message(cause)); }
  }
  return <section className="yt__panel yt__reconnect"><ClusterIcon name="lock" /><div><strong>{what} needs one more permission</strong><p>Reconnect the channel and leave every box ticked on Google's screen.</p>{error ? <p className="yt__error">{error}</p> : null}</div><ClusterButton variant="primary" size="compact" onClick={() => void connect()}>Reconnect</ClusterButton></section>;
}

function TagsField({ tags, onChange }: { tags: string[]; onChange: (tags: string[]) => void }) {
  const [draft, setDraft] = useState("");
  const add = (text: string) => { const fresh = text.split(",").map((tag) => tag.trim()).filter((tag) => tag && !tags.some((other) => other.toLowerCase() === tag.toLowerCase())); if (fresh.length) onChange([...tags, ...fresh]); setDraft(""); };
  return <div className="yt__tags">{tags.map((tag) => <span key={tag}>{tag}<button type="button" aria-label={`Remove ${tag}`} onClick={() => onChange(tags.filter((other) => other !== tag))}><ClusterIcon name="close" /></button></span>)}
    <input aria-label="Add a tag" placeholder={tags.length ? "" : "Add tags, separated by commas"} value={draft} onChange={(event) => event.target.value.includes(",") ? add(event.target.value) : setDraft(event.target.value)} onBlur={() => add(draft)}
      onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(draft); } if (event.key === "Backspace" && !draft && tags.length) onChange(tags.slice(0, -1)); }} /></div>;
}

/* ---- Details ------------------------------------------------------------ */

type Details = { title: string; description: string; tags: string[]; categoryId: string; privacyStatus: "public" | "unlisted" | "private"; publishAt: string | null; madeForKids: boolean | null; embeddable: boolean; license: string; syntheticMedia: boolean; paidPromotion: boolean };

/** Studio's details page: what YouTube has now, and saving sends only what changed. */
export function VideoDetailsEditor({ videoId, channelId, thumbnailUrl, canWrite, onChanged }: { videoId: string; channelId: string; thumbnailUrl: string | null; canWrite: boolean; onChanged: () => void }) {
  const [saved, setSaved] = useState<Details | null>(null);
  const [form, setForm] = useState<Details | null>(null);
  const [categories, setCategories] = useState<Array<{ id: string; title: string }>>([]);
  const [canSchedule, setCanSchedule] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [scheduling, setScheduling] = useState(false);
  const apply = useCallback((details: Details) => { setSaved(details); setForm(details); setScheduling(Boolean(details.publishAt)); setCanSchedule(details.privacyStatus === "private"); }, []);
  useEffect(() => {
    if (!canWrite) return;
    let live = true;
    setSaved(null); setForm(null); setError("");
    api<{ details: Details; categories: Array<{ id: string; title: string }> }>(`/api/youtube/videos/${videoId}/details`).then((result) => { if (live) { apply(result.details); setCategories(result.categories); } }).catch((cause) => { if (live) setError(message(cause)); });
    return () => { live = false; };
  }, [videoId, canWrite, apply]);
  const changes = useMemo(() => {
    if (!saved || !form) return {};
    const changed = Object.fromEntries((Object.keys(form) as Array<keyof Details>).filter((key) => JSON.stringify(form[key]) !== JSON.stringify(saved[key])).map((key) => [key, form[key]]));
    delete (changed as { videoId?: string }).videoId;
    return changed as Partial<Details>;
  }, [saved, form]);
  if (!canWrite) return <ReconnectToEdit />;
  if (!form || !saved) return <p className="muted">{error || "Loading from YouTube…"}</p>;
  const set = (patch: Partial<Details>) => { setDone(false); setForm({ ...form, ...patch }); };
  const visibility: Visibility = scheduling ? "scheduled" : form.privacyStatus;
  const dirty = Object.keys(changes).length > 0;
  const bytes = new TextEncoder().encode(form.description).length;
  const blocked = !form.title.trim() || form.title.length > 100 || bytes > 5000 || (scheduling && !form.publishAt);

  async function save() {
    // Going public can't be quietly taken back: subscribers are told and it's seen.
    if (changes.privacyStatus === "public" && !(await confirmCluster({ title: "Make it public now?", message: `“${form!.title}” goes live on YouTube for everyone.`, confirmLabel: "Make public" }))) return;
    setBusy(true); setError("");
    try { apply((await api<{ details: Details }>(`/api/youtube/videos/${videoId}/details`, { method: "PATCH", body: JSON.stringify(changes) })).details); setDone(true); onChanged(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }

  return <div className="yt__studio">
    <section className="yt__panel yt__details">
      <label><span>Title<em data-over={form.title.length > 100 || undefined}>{form.title.length}/100</em></span><ClusterTextInput value={form.title} onChange={(event) => set({ title: event.target.value })} /></label>
      <label><span>Description<em data-over={bytes > 5000 || undefined}>{bytes}/5,000</em></span><ClusterTextArea rows={12} value={form.description} onChange={(event) => set({ description: event.target.value })} /></label>
      <div className="yt__field"><span>Tags</span><TagsField tags={form.tags} onChange={(tags) => set({ tags })} /></div>
      <div className="yt__field"><span>Category</span><ClusterSelect ariaLabel="Category" value={form.categoryId} onChange={(categoryId) => set({ categoryId })} options={categories.map((category) => ({ value: category.id, label: category.title }))} /></div>
    </section>
    <div className="yt__studioside">
      <ThumbnailEditor videoId={videoId} thumbnailUrl={thumbnailUrl} onChanged={onChanged} />
      <section className="yt__panel yt__details">
        <div className="yt__field"><span>Visibility</span>
          <ClusterSegmentedControl<Visibility> label="Visibility" value={visibility} onChange={(next) => { if (next === "scheduled") { setScheduling(true); set({ privacyStatus: "private" }); } else { setScheduling(false); set({ privacyStatus: next, publishAt: null }); } }}
            options={[{ value: "private", label: "Private" }, { value: "unlisted", label: "Unlisted" }, { value: "public", label: "Public" }, { value: "scheduled", label: "Schedule", disabled: !canSchedule, title: canSchedule ? undefined : "Only a private video that's never been public can be scheduled" }]} />
          {scheduling ? <ClusterTextInput type="datetime-local" aria-label="Goes public" value={localInput(form.publishAt)} min={localInput(new Date().toISOString())} onChange={(event) => set({ publishAt: event.target.value ? new Date(event.target.value).toISOString() : null })} /> : null}
        </div>
        <ClusterToggle checked={form.paidPromotion} onCheckedChange={(paidPromotion) => set({ paidPromotion })} label="Paid promotion" />
        <ClusterToggle checked={form.syntheticMedia} onCheckedChange={(syntheticMedia) => set({ syntheticMedia })} label="Altered or synthetic content" />
        <ClusterToggle checked={form.madeForKids === true} onCheckedChange={(madeForKids) => set({ madeForKids })} label="Made for kids" />
        <ClusterToggle checked={form.embeddable} onCheckedChange={(embeddable) => set({ embeddable })} label="Allow embedding" />
      </section>
      <PlaylistsPanel videoId={videoId} channelId={channelId} />
      <CaptionsPanel videoId={videoId} />
    </div>
    <footer className="yt__savebar" data-on={dirty || error || done ? "" : undefined}>
      <span role="status">{error ? <span className="yt__error">{error}</span> : dirty ? "Not on YouTube yet" : done ? "Saved to YouTube" : ""}</span>
      <a href={`https://studio.youtube.com/video/${videoId}/edit`} target="_blank" rel="noreferrer">End screen and cards in Studio</a>
      <ClusterButton variant="quiet" size="compact" disabled={!dirty || busy} onClick={() => { setForm(saved); setScheduling(Boolean(saved.publishAt)); setError(""); }}>Undo</ClusterButton>
      <ClusterButton variant="primary" size="compact" busy={busy} disabled={!dirty || blocked} onClick={() => void save()}>Save to YouTube</ClusterButton>
    </footer>
  </div>;
}

/** Any image, fitted to 1280 × 720 and under YouTube's 2 MB. */
async function fitThumbnail(file: File) {
  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = 1280; canvas.height = 720;
  const scale = Math.max(1280 / image.width, 720 / image.height), width = image.width * scale, height = image.height * scale;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, (1280 - width) / 2, (720 - height) / 2, width, height);
  for (const quality of [0.95, 0.88, 0.8, 0.7]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if ((url.length - 23) * 0.75 < 2_000_000) return { url, cropped: Math.abs(image.width / image.height - 16 / 9) > 0.02 };
  }
  throw new Error("That image is too detailed to fit YouTube's 2 MB limit.");
}

function ThumbnailEditor({ videoId, thumbnailUrl, onChanged }: { videoId: string; thumbnailUrl: string | null; onChanged: () => void }) {
  const [next, setNext] = useState<{ url: string; cropped: boolean } | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; if (!file) return;
    setError("");
    try { setNext(await fitThumbnail(file)); } catch (cause) { setError(cause instanceof Error && cause.message.startsWith("That image") ? cause.message : "Couldn't open that image."); }
  }
  async function use() {
    if (!next) return;
    setBusy(true); setError("");
    try { await api(`/api/youtube/videos/${videoId}/thumbnail`, { method: "POST", body: JSON.stringify({ mimeType: "image/jpeg", data: next.url.split(",")[1], ...(note.trim() ? { note: note.trim() } : {}) }) }); setNext(null); setNote(""); onChanged(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  return <section className="yt__panel"><header><strong>Thumbnail</strong>{next ? null : <ClusterFileButton label="Change thumbnail" accept="image/jpeg,image/png,image/webp" size="compact" onChange={pick}>Change</ClusterFileButton>}</header>
    {next || thumbnailUrl ? <img className="yt__thumbpreview" src={next?.url || thumbnailUrl!} alt="" referrerPolicy="no-referrer" /> : <span className="yt__thumbpreview" />}
    {next ? <><ClusterTextInput aria-label="What it shows" placeholder="What it shows, for your tests (optional)" value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} />
      <div className="yt__formactions">{next.cropped ? <small className="muted">Cropped to 16:9</small> : null}<ClusterButton size="compact" variant="quiet" disabled={busy} onClick={() => setNext(null)}>Cancel</ClusterButton><ClusterButton size="compact" variant="primary" busy={busy} onClick={() => void use()}>Use on YouTube</ClusterButton></div></> : null}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
  </section>;
}

function PlaylistsPanel({ videoId, channelId }: { videoId: string; channelId: string }) {
  const [rows, setRows] = useState<Array<{ id: string; title: string; count: number; included: boolean }> | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = useCallback(() => api<{ playlists: NonNullable<typeof rows> }>(`/api/youtube/videos/${videoId}/playlists`).then((result) => setRows(result.playlists)).catch((cause) => setError(message(cause))), [videoId]);
  useEffect(() => { void load(); }, [load]);
  async function put(id: string, included: boolean) {
    setBusy(id); setError("");
    try { await api(`/api/youtube/videos/${videoId}/playlists/${id}`, { method: "PUT", body: JSON.stringify({ included }) }); setRows((current) => current?.map((row) => row.id === id ? { ...row, included, count: row.count + (included ? 1 : -1) } : row) || null); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(""); }
  }
  async function create() {
    setBusy("new"); setError("");
    try { const { playlist } = await api<{ playlist: { id: string } }>(`/api/youtube/channels/${channelId}/playlists`, { method: "POST", body: JSON.stringify({ title: name.trim() }) }); setName(""); await api(`/api/youtube/videos/${videoId}/playlists/${playlist.id}`, { method: "PUT", body: JSON.stringify({ included: true }) }); await load(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(""); }
  }
  return <section className="yt__panel"><header><strong>Playlists</strong></header>
    {!rows ? <p className="muted">{error ? "" : "Loading…"}</p> : <ul className="yt__checks">{rows.map((row) => <li key={row.id}><label><input type="checkbox" checked={row.included} disabled={Boolean(busy)} onChange={(event) => void put(row.id, event.target.checked)} /><span>{row.title}</span><small>{row.count}</small></label></li>)}</ul>}
    <form className="yt__inline" onSubmit={(event) => { event.preventDefault(); void create(); }}><ClusterTextInput aria-label="New playlist" placeholder="New playlist" value={name} maxLength={150} onChange={(event) => setName(event.target.value)} /><ClusterButton size="compact" variant="secondary" type="submit" busy={busy === "new"} disabled={!name.trim() || Boolean(busy)}>Add</ClusterButton></form>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
  </section>;
}

const LANGUAGES = ["en", "es", "fr", "de", "it", "pt", "nl", "pl", "sv", "tr", "ru", "uk", "ar", "hi", "id", "ja", "ko", "zh-Hans", "zh-Hant"];
const languageName = (code: string) => { try { return new Intl.DisplayNames(undefined, { type: "language" }).of(code) || code; } catch { return code; } };

function CaptionsPanel({ videoId }: { videoId: string }) {
  const [tracks, setTracks] = useState<Array<{ id: string; language: string; name: string; automatic: boolean }> | null>(null);
  const [language, setLanguage] = useState("en");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Listing captions costs fifty of the day's 10,000 units, so only when asked.
  const run = async (work: () => Promise<{ captions: NonNullable<typeof tracks> }>) => { setBusy(true); setError(""); try { setTracks((await work()).captions); } catch (cause) { setError(message(cause)); } finally { setBusy(false); } };
  async function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; if (!file) return;
    if (file.size > 2_000_000) { setError("That caption file is over 2 MB."); return; }
    const text = await file.text();
    await run(() => api(`/api/youtube/videos/${videoId}/captions`, { method: "POST", body: JSON.stringify({ language, text }) }));
  }
  async function remove(id: string, label: string) {
    if (!(await confirmCluster({ title: `Remove ${label} captions?`, message: "They come off the video on YouTube.", confirmLabel: "Remove", tone: "danger" }))) return;
    await run(() => api(`/api/youtube/videos/${videoId}/captions/${encodeURIComponent(id)}`, { method: "DELETE" }));
  }
  return <section className="yt__panel"><header><strong>Captions</strong>{tracks ? null : <ClusterButton size="compact" variant="quiet" busy={busy} onClick={() => void run(() => api(`/api/youtube/videos/${videoId}/captions`))}>Show</ClusterButton>}</header>
    {tracks ? <>
      {tracks.length ? <ul className="yt__checks">{tracks.map((track) => <li key={track.id}><span>{languageName(track.language)}{track.name ? ` (${track.name})` : ""}</span><small>{track.automatic ? "Automatic" : ""}</small>{track.automatic ? null : <button type="button" className="yt__icon" disabled={busy} aria-label={`Remove ${languageName(track.language)} captions`} onClick={() => void remove(track.id, languageName(track.language))}><ClusterIcon name="close" /></button>}</li>)}</ul> : <p className="muted">None yet.</p>}
      <div className="yt__inline"><ClusterSelect ariaLabel="Caption language" value={language} onChange={setLanguage} options={LANGUAGES.map((code) => ({ value: code, label: languageName(code) }))} /><ClusterFileButton label="Add captions" accept=".srt,.vtt" size="compact" busy={busy} onChange={pick}>Add SRT or VTT</ClusterFileButton></div>
    </> : null}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
  </section>;
}

/* ---- Uploading ---------------------------------------------------------- */

type LibraryVideo = { id: string; title: string; originalName?: string | null; sizeBytes?: number | null; type: string; updatedAt?: string };
const fileSize = (bytes: number) => bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;

/** Send a finished video from the Library to YouTube. Private unless someone picks otherwise. */
export function UploadDialog({ channelId, channelTitle, projects, onClose, onStarted }: { channelId: string; channelTitle: string; projects: Array<{ id: string; name: string }>; onClose: () => void; onStarted: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<LibraryVideo[] | null>(null);
  const [file, setFile] = useState<LibraryVideo | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<Visibility>("private");
  const [publishAt, setPublishAt] = useState<string | null>(null);
  const [kids, setKids] = useState<"no" | "yes">("no");
  const [paid, setPaid] = useState(false);
  const [notify, setNotify] = useState(true);
  const [projectId, setProjectId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(() => {
      api<{ items: LibraryVideo[] }>(`/api/library/workspace?${new URLSearchParams({ parentId: "root", scope: "all", section: "folder", q: query, mimeGroup: "video", includeContext: "0", limit: "40" })}`)
        .then((result) => { if (live) setResults((result.items || []).filter((item) => item.type === "file")); }).catch((cause) => { if (live) { setResults([]); setError(message(cause)); } });
    }, query ? 250 : 0);
    return () => { live = false; window.clearTimeout(timer); };
  }, [query]);
  const pick = (item: LibraryVideo) => { setFile(item); setTitle((item.title || "").replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 100)); };
  async function start() {
    if (!file) return;
    if (visibility === "public" && !(await confirmCluster({ title: "Upload it as public?", message: `“${title}” goes live on ${channelTitle} as soon as it's up.`, confirmLabel: "Upload as public" }))) return;
    setBusy(true); setError("");
    try {
      await api(`/api/youtube/channels/${channelId}/uploads`, { method: "POST", body: JSON.stringify({ libraryItemId: file.id, projectId: projectId || null, title: title.trim(), description, tags, privacyStatus: visibility === "scheduled" ? "private" : visibility, publishAt: visibility === "scheduled" ? publishAt : null, madeForKids: kids === "yes", paidPromotion: paid, notifySubscribers: notify }) });
      onStarted();
    } catch (cause) { setError(message(cause)); setBusy(false); }
  }
  return <ClusterModal open onClose={onClose} busy={busy} closeOnBackdrop={!file} className="yt-dialog" ariaLabel="Upload to YouTube">
    <header><h2>Upload to {channelTitle}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    {!file ? <>
      <ClusterSearchField autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search videos in the Library" aria-label="Search videos in the Library" />
      <ul className="yt-dialog__files">{!results ? <li className="muted">Loading…</li> : !results.length ? <li className="muted">{query ? "No videos match." : "No videos in the Library yet."}</li> : results.map((item) => <li key={item.id}><button type="button" onClick={() => pick(item)}><ClusterIcon name="video" /><span>{item.title}</span><small>{item.sizeBytes ? fileSize(item.sizeBytes) : ""}</small></button></li>)}</ul>
    </> : <div className="yt__details">
      <div className="yt-dialog__file"><ClusterIcon name="video" /><span>{file.originalName || file.title}</span><small>{file.sizeBytes ? fileSize(file.sizeBytes) : ""}</small><ClusterButton size="compact" variant="quiet" onClick={() => setFile(null)}>Change</ClusterButton></div>
      <label><span>Title<em data-over={title.length > 100 || undefined}>{title.length}/100</em></span><ClusterTextInput value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <label><span>Description</span><ClusterTextArea rows={5} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      <div className="yt__field"><span>Tags</span><TagsField tags={tags} onChange={setTags} /></div>
      <div className="yt__field"><span>Visibility</span><ClusterSegmentedControl<Visibility> label="Visibility" value={visibility} onChange={setVisibility} options={[{ value: "private", label: "Private" }, { value: "unlisted", label: "Unlisted" }, { value: "public", label: "Public" }, { value: "scheduled", label: "Schedule" }]} />
        {visibility === "scheduled" ? <ClusterTextInput type="datetime-local" aria-label="Goes public" value={localInput(publishAt)} min={localInput(new Date().toISOString())} onChange={(event) => setPublishAt(event.target.value ? new Date(event.target.value).toISOString() : null)} /> : null}</div>
      <div className="yt__field"><span>Made for kids</span><ClusterSegmentedControl label="Made for kids" value={kids} onChange={setKids} options={[{ value: "no", label: "No" }, { value: "yes", label: "Yes" }]} /></div>
      <div className="yt__field"><span>Project</span><ClusterSelect ariaLabel="Project" value={projectId} onChange={setProjectId} options={[{ value: "", label: "No project" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} /></div>
      <ClusterToggle checked={paid} onCheckedChange={setPaid} label="Paid promotion" />
      <ClusterToggle checked={notify} onCheckedChange={setNotify} label="Tell subscribers" />
    </div>}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    {file ? <footer><ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!title.trim() || title.length > 100 || (visibility === "scheduled" && !publishAt)} onClick={() => void start()}>Upload</ClusterButton></footer> : null}
  </ClusterModal>;
}

type Upload = { id: string; title: string; status: string; error: string | null; videoId: string | null; percent: number };

/** Uploads under way, and how today's ended. */
export function UploadsStrip({ channelId, refresh, canManage, onFinished }: { channelId: string; refresh: number; canManage: boolean; onFinished: () => void }) {
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  useEffect(() => {
    let live = true, timer = 0, running = false;
    const poll = async () => {
      const rows = await api<{ uploads: Upload[] }>(`/api/youtube/channels/${channelId}/uploads`).then((result) => result.uploads).catch(() => null);
      if (!live) return;
      if (rows) { setUploads(rows); const now = rows.some((row) => row.status === "queued" || row.status === "uploading"); if (running && !now) onFinished(); running = now; }
      if (running) timer = window.setTimeout(() => void poll(), 3000);
    };
    void poll();
    return () => { live = false; window.clearTimeout(timer); };
  }, [channelId, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = uploads.filter((upload) => !hidden.includes(upload.id) && upload.status !== "cancelled");
  if (!shown.length) return null;
  return <ul className="yt__uploads">{shown.map((upload) => {
    const running = upload.status === "queued" || upload.status === "uploading";
    return <li key={upload.id} data-state={upload.status}>
      <ClusterIcon name={upload.status === "failed" ? "warning" : upload.status === "done" ? "check" : "upload"} />
      <span><strong>{upload.title}</strong><small>{upload.status === "failed" ? upload.error : upload.status === "done" ? "On YouTube" : upload.status === "queued" ? "Waiting to start" : upload.error ? `${upload.percent}%, retrying` : `${upload.percent}%`}</small></span>
      {running ? <span className="yt__meter"><i style={{ width: `${upload.percent}%` }} /></span> : null}
      {running ? canManage ? <ClusterButton size="compact" variant="quiet" onClick={() => { setHidden([...hidden, upload.id]); void api(`/api/youtube/uploads/${upload.id}/cancel`, { method: "POST", body: "{}" }).catch(() => setHidden((current) => current.filter((id) => id !== upload.id))); }}>Cancel</ClusterButton> : null
        : <button type="button" className="yt__icon" aria-label="Dismiss" onClick={() => setHidden([...hidden, upload.id])}><ClusterIcon name="close" /></button>}
    </li>;
  })}</ul>;
}

/* ---- Answering comments ------------------------------------------------- */

type Reply = { id: string; authorName: string; own: boolean; text: string; publishedAt: string };

/** The replies under a comment, and answering it as the channel. */
export function CommentThread({ commentId, replyCount, canReply, onReplied }: { commentId: string; replyCount: number; canReply: boolean; onReplied: () => void }) {
  const [replies, setReplies] = useState<Reply[] | null>(replyCount ? null : []);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const base = `/api/youtube/comments/${encodeURIComponent(commentId)}`;
  useEffect(() => { if (replyCount) api<{ replies: Reply[] }>(`${base}/replies`).then((result) => setReplies(result.replies)).catch((cause) => { setReplies([]); setError(message(cause)); }); }, [base]); // eslint-disable-line react-hooks/exhaustive-deps
  async function send() {
    setBusy(true); setError("");
    try { const { reply } = await api<{ reply: Reply }>(`${base}/reply`, { method: "POST", body: JSON.stringify({ text: text.trim() }) }); setReplies((current) => [...(current || []), reply]); setText(""); onReplied(); }
    catch (cause) { setError(message(cause)); }
    finally { setBusy(false); }
  }
  async function remove(reply: Reply) {
    if (!(await confirmCluster({ title: "Delete this reply?", message: "It's removed from YouTube for good.", confirmLabel: "Delete", tone: "danger" }))) return;
    try { await api(`${base}/replies/${encodeURIComponent(reply.id)}`, { method: "DELETE" }); setReplies((current) => current?.filter((entry) => entry.id !== reply.id) || null); }
    catch (cause) { setError(message(cause)); }
  }
  return <div className="yt__thread">
    {!replies ? <p className="muted">Loading replies…</p> : replies.map((reply) => <div key={reply.id} data-own={reply.own || undefined}><b>{reply.authorName}</b><p>{reply.text}</p>{reply.own && canReply ? <button type="button" className="yt__icon" aria-label="Delete this reply" title="Delete" onClick={() => void remove(reply)}><ClusterIcon name="trash" /></button> : null}</div>)}
    {canReply ? <form onSubmit={(event) => { event.preventDefault(); void send(); }}><ClusterTextArea autoFocus aria-label="Reply as the channel" placeholder="Reply as the channel" rows={2} value={text} maxLength={10000} onChange={(event) => setText(event.target.value)} /><ClusterButton size="compact" variant="primary" type="submit" busy={busy} disabled={!text.trim()}>Reply</ClusterButton></form> : null}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
  </div>;
}
