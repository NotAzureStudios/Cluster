import { useEffect, useMemo, useRef, useState } from "react";
import { CLUSTER_TEMPLATE_WORDS, fillPublishTemplate, resolvePublishTemplate, unfilledWords, type ClusterPublishTemplate } from "@cluster/shared";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterTextArea } from "../../components/ClusterTextArea";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { TagsField } from "./YouTubeStudio";
import { problem, send, type ChannelCard, type Hub, type LinkBlock, type Playlist, type Series } from "./channel-data";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const here = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
type Field = keyof ClusterPublishTemplate;

/** What a new upload starts with. In a series, a part left alone follows the channel. */
export function TemplateEditor({ value, base, blocks, words, onChange }: { value: Partial<ClusterPublishTemplate>; base?: Partial<ClusterPublishTemplate>; blocks: LinkBlock[]; words: Record<string, string | number | null | undefined>; onChange: (value: Partial<ClusterPublishTemplate>) => void }) {
  const all = resolvePublishTemplate(base, value), set = (patch: Partial<ClusterPublishTemplate>) => onChange({ ...value, ...patch, ...(patch.days || patch.time ? { timeZone: here() } : {}) }), [last, setLast] = useState<"title" | "description" | "firstComment">("description");
  const fields = useRef<Partial<Record<"title" | "description" | "firstComment", HTMLInputElement | HTMLTextAreaElement | null>>>({});
  const own = (field: Field) => base && value[field] !== undefined ? <button type="button" className="yt__cardlink" onClick={() => { const next = { ...value }; delete next[field]; onChange(next); }}>Use the channel's</button> : null;
  function insert(word: string) {
    const input = fields.current[last], text = all[last], at = input?.selectionStart ?? text.length, until = input?.selectionEnd ?? at;
    set({ [last]: `${text.slice(0, at)}{${word}}${text.slice(until)}` });
    requestAnimationFrame(() => { input?.focus(); input?.setSelectionRange(at + word.length + 2, at + word.length + 2); });
  }
  const title = fillPublishTemplate(all.title, words, blocks), missing = unfilledWords(fillPublishTemplate(`${all.title}\n${all.description}\n${all.firstComment}`, words, blocks));
  return <div className="yt__details ch-template">
    <label><span>Title{own("title")}</span><ClusterTextInput ref={(node: HTMLInputElement | null) => { fields.current.title = node; }} value={all.title} placeholder="{title}" maxLength={200} onFocus={() => setLast("title")} onChange={(event) => set({ title: event.target.value })} /><small className="ch-preview">{title || "Untitled"}</small></label>
    <label><span>Description{own("description")}</span><ClusterTextArea ref={(node: HTMLTextAreaElement | null) => { fields.current.description = node; }} rows={6} value={all.description} onFocus={() => setLast("description")} onChange={(event) => set({ description: event.target.value })} /></label>
    <div className="ch-chips" aria-label="Words that fill themselves in">{[...CLUSTER_TEMPLATE_WORDS, ...blocks.map((block) => block.name)].map((word) => <button key={word} type="button" title={`Put in {${word}}`} onMouseDown={(event) => event.preventDefault()} onClick={() => insert(word)}>{word}</button>)}</div>
    {missing.length ? <p className="yt__error">Nothing fills {missing.map((word) => `{${word}}`).join(", ")}.</p> : null}
    <div className="yt__field"><span>Tags{own("tags")}</span><TagsField tags={all.tags} onChange={(tags) => set({ tags })} /></div>
    <div className="yt__field"><span>Visibility{own("visibility")}</span><ClusterSegmentedControl label="Visibility" value={all.visibility} onChange={(visibility) => set({ visibility })} options={[{ value: "private", label: "Private" }, { value: "unlisted", label: "Unlisted" }, { value: "public", label: "Public" }, { value: "scheduled", label: "Schedule" }]} /></div>
    <div className="yt__field"><span>Upload days{own("days")}</span><div className="ch-days">{DAYS.map((day, index) => <button key={day} type="button" aria-pressed={all.days.includes(index)} onClick={() => set({ days: all.days.includes(index) ? all.days.filter((entry) => entry !== index) : [...all.days, index].sort() })}>{day}</button>)}<ClusterTextInput type="time" aria-label="Upload time" value={all.time} onChange={(event) => { if (event.target.value) set({ time: event.target.value }); }} /></div></div>
    <label><span>First comment{own("firstComment")}</span><ClusterTextInput ref={(node: HTMLInputElement | null) => { fields.current.firstComment = node; }} value={all.firstComment} placeholder="Left as the channel once it's public" maxLength={2000} onFocus={() => setLast("firstComment")} onChange={(event) => set({ firstComment: event.target.value })} /></label>
    <div className="ch-toggles"><ClusterToggle checked={all.notifySubscribers} onCheckedChange={(notifySubscribers) => set({ notifySubscribers })} label="Tell subscribers" /><ClusterToggle checked={all.paidPromotion} onCheckedChange={(paidPromotion) => set({ paidPromotion })} label="Paid promotion" /><ClusterToggle checked={all.madeForKids} onCheckedChange={(madeForKids) => set({ madeForKids })} label="Made for kids" /></div>
  </div>;
}

/** What the studio calls the channel, its series, its link blocks, and what uploads start with. */
export function ChannelSetup({ channel, hub, projects, canEdit, canManage, onHub, onChannels, onNext, onEdit, onOpenProject }: { channel: ChannelCard; hub: Hub | null; projects: Array<{ id: string; name: string }>; canEdit: boolean; canManage: boolean; onHub: () => void; onChannels: () => void; onNext: (series: Series) => void; onEdit: () => void; onOpenProject: (id: string) => void }) {
  const [name, setName] = useState(channel.internalName || ""), [template, setTemplate] = useState<Partial<ClusterPublishTemplate> | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false), [series, setSeries] = useState<Series | null>(null), [block, setBlock] = useState<LinkBlock | "new" | null>(null), [playlists, setPlaylists] = useState<Playlist[]>([]);
  useEffect(() => { setName(channel.internalName || ""); }, [channel.id, channel.internalName]);
  useEffect(() => { api<{ playlists: Playlist[] }>(`/api/youtube/channels/${channel.id}/playlists`).then((result) => setPlaylists(result.playlists)).catch(() => setPlaylists([])); }, [channel.id]);
  const words = useMemo(() => ({ title: "My video", series: "", episode: "", game: "", project: "My video", channel: channel.title, date: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }), year: new Date().getFullYear() }), [channel.title]);
  async function run(work: () => Promise<unknown>, then: () => void) { setBusy(true); setError(""); try { await work(); then(); return true; } catch (cause) { setError(problem(cause)); return false; } finally { setBusy(false); } }
  if (!hub) return <p className="muted">Loading…</p>;
  const current = template || hub.template, dirty = template !== null && JSON.stringify(template) !== JSON.stringify(hub.template);
  return <div className="ch-setup">
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <section className="yt__panel"><header><strong>Channel</strong></header>
      <form className="ch-name" onSubmit={(event) => { event.preventDefault(); void run(() => send(`/api/youtube/channels/${channel.id}`, "PATCH", { internalName: name.trim() || null }), onChannels); }}><label><span>Name in Cluster</span><ClusterTextInput value={name} maxLength={60} placeholder={channel.title} disabled={!canManage} onChange={(event) => setName(event.target.value)} /></label>{name.trim() !== (channel.internalName || "") ? <ClusterButton size="compact" variant="primary" type="submit" busy={busy}>Save</ClusterButton> : null}</form>
      <div className="ch-main">{channel.isMain ? <><ClusterIcon name="star-filled" /><span><strong>Main channel</strong><small>New video projects start here.</small></span></> : <><ClusterIcon name="star" /><span><strong>Not the main channel</strong><small>New video projects start on the main one.</small></span>{canManage ? <ClusterButton size="compact" variant="secondary" disabled={busy} onClick={() => void run(() => send(`/api/youtube/channels/${channel.id}`, "PATCH", { isMain: true }), onChannels)}>Make it main</ClusterButton> : null}</>}</div>
    </section>
    <section className="yt__panel"><header><strong>Series</strong>{canEdit ? <ClusterButton size="compact" variant="quiet" onClick={async () => { const next = await promptCluster({ title: "New series", message: "", label: "Name", initialValue: "", confirmLabel: "Create" }); if (next?.trim()) void run(() => send(`/api/youtube/channels/${channel.id}/series`, "POST", { name: next.trim() }), onHub); }}><ClusterIcon name="plus" />New series</ClusterButton> : null}</header>
      {!hub.series.length ? <p className="muted">A series numbers its episodes, fills in uploads and adds them to its playlist.</p> : <ul className="ch-series">{hub.series.map((entry) => { const playlist = playlists.find((row) => row.id === entry.playlistId), days = resolvePublishTemplate(hub.template, entry.template); return <li key={entry.id}>
        <button type="button" onClick={() => setSeries(entry)} disabled={!canEdit}><strong>{entry.name}</strong><small>{[`${entry.total} project${entry.total === 1 ? "" : "s"}`, playlist ? playlist.title : "No playlist", days.days.length ? `${days.days.map((day) => DAYS[day]).join(", ")} ${new Date(`2000-01-01T${days.time}`).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}` : "", entry.about ? `About ${entry.about.name}` : ""].filter(Boolean).join(" · ")}</small></button>
        {canEdit ? <ClusterButton size="compact" variant="secondary" onClick={() => onNext(entry)}><ClusterIcon name="plus" />Next episode</ClusterButton> : null}</li>; })}</ul>}</section>
    <section className="yt__panel"><header><strong>Link blocks</strong>{canEdit ? <ClusterButton size="compact" variant="quiet" onClick={() => setBlock("new")}><ClusterIcon name="plus" />New block</ClusterButton> : null}</header>
      {!hub.blocks.length ? <p className="muted">Keep your Discord, store and social links here. Change one, and every video with it can follow.</p> : <ul className="ch-blocks">{hub.blocks.map((entry) => <li key={entry.id}><button type="button" disabled={!canEdit} onClick={() => setBlock(entry)}><strong>{entry.name}<small>{entry.used ? `In ${entry.used} video${entry.used === 1 ? "" : "s"}` : "Not used yet"}</small></strong><p>{entry.text}</p></button></li>)}</ul>}</section>
    <section className="yt__panel ch-setup__wide"><header><strong>New uploads start with</strong>{dirty ? <span><ClusterButton size="compact" variant="quiet" onClick={() => setTemplate(null)}>Undo</ClusterButton><ClusterButton size="compact" variant="primary" busy={busy} onClick={() => void run(() => send(`/api/youtube/channels/${channel.id}`, "PATCH", { template: current }), () => { setTemplate(null); onHub(); })}>Save</ClusterButton></span> : null}</header>
      {canManage ? <TemplateEditor value={current} blocks={hub.blocks} words={words} onChange={setTemplate} /> : <p className="muted">People who manage Channels can change this.</p>}</section>
    {series ? <SeriesDialog series={series} hub={hub} channel={channel} playlists={playlists} projects={projects} canManage={canManage} onClose={() => setSeries(null)} onSaved={() => { setSeries(null); onHub(); }} onOpenProject={onOpenProject} /> : null}
    {block ? <BlockDialog channel={channel} block={block === "new" ? null : block} canManage={canManage} onClose={() => setBlock(null)} onSaved={(edited) => { setBlock(null); onHub(); if (edited) onEdit(); }} /> : null}
  </div>;
}

export function SeriesDialog({ series, hub, channel, playlists, projects, canManage, onClose, onSaved, onOpenProject }: { series: Series; hub: Hub; channel: ChannelCard; playlists: Playlist[]; projects: Array<{ id: string; name: string }>; canManage: boolean; onClose: () => void; onSaved: () => void; onOpenProject: (id: string) => void }) {
  const [name, setName] = useState(series.name), [playlistId, setPlaylist] = useState(series.playlistId || ""), [about, setAbout] = useState(series.about?.id || ""), [template, setTemplate] = useState(series.template), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const next = Math.max(0, series.total, ...series.episodes.map((entry) => entry.episode || 0)) + 1, aboutName = projects.find((project) => project.id === about)?.name;
  async function save() {
    setBusy(true); setError("");
    try {
      let list = playlistId || null;
      if (playlistId === "new") list = (await send<{ playlist: { id: string } }>(`/api/youtube/channels/${channel.id}/playlists`, "POST", { title: name.trim() })).playlist.id;
      await send(`/api/youtube/series/${series.id}`, "PATCH", { name: name.trim(), playlistId: list, aboutProjectId: about || null, template }); onSaved();
    } catch (cause) { setError(problem(cause)); setBusy(false); }
  }
  async function remove() { if (await confirmCluster({ title: `Delete the series ${series.name}?`, message: "Its projects and its playlist stay.", confirmLabel: "Delete series", tone: "danger" })) { try { await send(`/api/youtube/series/${series.id}`, "DELETE"); onSaved(); } catch (cause) { setError(problem(cause)); } } }
  return <ClusterModal open onClose={onClose} busy={busy} closeOnBackdrop={false} className="yt-dialog" ariaLabel={series.name}>
    <header><h2>Series</h2><span className="ch-dialogend">{canManage ? <ClusterActionMenu label="Series" iconOnly items={[{ id: "delete", label: "Delete series", icon: "trash", danger: true, onSelect: () => void remove() }]} /> : null}<button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></span></header>
    <div className="yt__details"><label><span>Name</span><ClusterTextInput value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
      <div className="ch-half"><div className="yt__field"><span>Playlist</span><ClusterSelect ariaLabel="Playlist" value={playlistId} onChange={setPlaylist} options={[{ value: "", label: "None" }, ...(channel.canWrite && canManage ? [{ value: "new", label: "Make one on YouTube" }] : []), ...playlists.map((playlist) => ({ value: playlist.id, label: playlist.title }))]} /></div>
        <div className="yt__field"><span>About</span><ClusterSelect ariaLabel="What it's about" value={about} onChange={setAbout} options={[{ value: "", label: "Nothing" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} /></div></div></div>
    <TemplateEditor value={template} base={hub.template} blocks={hub.blocks} words={{ title: "My video", series: name, episode: next, game: aboutName, project: "My video", channel: channel.title, date: new Date().toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }), year: new Date().getFullYear() }} onChange={setTemplate} />
    {series.episodes.length ? <div className="yt__field"><span>Episodes</span><ol className="ch-episodes">{series.episodes.map((entry) => <li key={entry.id}><button type="button" onClick={() => onOpenProject(entry.id)}><b>{entry.episode ?? "·"}</b><span>{entry.name}</span><small>{entry.closed ? "Finished" : entry.plannedAt ? new Date(entry.plannedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : ""}</small></button></li>)}</ol></div> : null}
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <footer><ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!name.trim()} onClick={() => void save()}>Save</ClusterButton></footer>
  </ClusterModal>;
}

function BlockDialog({ channel, block, canManage, onClose, onSaved }: { channel: ChannelCard; block: LinkBlock | null; canManage: boolean; onClose: () => void; onSaved: (edited: boolean) => void }) {
  const [name, setName] = useState(block?.name || ""), [text, setText] = useState(block?.text || ""), [follow, setFollow] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const changed = Boolean(block && block.used && text.trim() !== block.text), can = changed && canManage && channel.canWrite;
  async function save() { setBusy(true); setError(""); try { const result = await send<{ edit?: unknown }>(block ? `/api/youtube/blocks/${block.id}` : `/api/youtube/channels/${channel.id}/blocks`, block ? "PATCH" : "POST", { name: name.trim(), text: text.trim(), ...(block ? { updateVideos: can && follow } : {}) }); onSaved(Boolean(result.edit)); } catch (cause) { setError(problem(cause)); setBusy(false); } }
  async function remove() { if (block && await confirmCluster({ title: `Delete ${block.name}?`, message: block.used ? "Videos that already have it keep the text." : "", confirmLabel: "Delete", tone: "danger" })) { try { await send(`/api/youtube/blocks/${block.id}`, "DELETE"); onSaved(false); } catch (cause) { setError(problem(cause)); } } }
  return <ClusterModal open onClose={onClose} busy={busy} className="yt-dialog yt-dialog--small" ariaLabel="Link block">
    <header><h2>{block ? "Link block" : "New link block"}</h2><button type="button" className="yt__icon" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
    <div className="yt__details"><label><span>Name</span><ClusterTextInput autoFocus={!block} value={name} maxLength={40} placeholder="Socials" onChange={(event) => setName(event.target.value)} /></label><label><span>Text</span><ClusterTextArea rows={6} value={text} placeholder={"Discord: https://discord.gg/…\nWishlist: https://store.steampowered.com/…"} onChange={(event) => setText(event.target.value)} /></label>
      {can ? <ClusterToggle checked={follow} onCheckedChange={setFollow} label={`Change it in ${block!.used} video${block!.used === 1 ? "" : "s"} too`} /> : null}</div>
    {error ? <p className="yt__error" role="alert">{error}</p> : null}
    <footer>{block ? <ClusterButton variant="quiet" disabled={busy} onClick={() => void remove()}>Delete</ClusterButton> : null}<ClusterButton variant="quiet" disabled={busy} onClick={onClose}>Cancel</ClusterButton><ClusterButton variant="primary" busy={busy} disabled={!name.trim() || !text.trim()} onClick={() => void save()}>Save</ClusterButton></footer>
  </ClusterModal>;
}
