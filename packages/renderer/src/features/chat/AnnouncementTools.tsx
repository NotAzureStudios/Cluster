import { useEffect, useState } from "react";
import type { StudioAudience } from "@cluster/shared";
import { api, apiErrorText } from "../../core/api";
import { ClusterActionMenu } from "../../components/ClusterContextActions";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { PresenceAvatar } from "../../components/PresenceAvatar";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { formatRelativeTime } from "../../core/format";
import { AudienceField, describeAudience, type AudienceCatalog } from "./AudienceField";

type Channel = "studio" | "player" | "client";
export type WaitingAnnouncement = {
  id: string; revision: number; status: "draft" | "scheduled"; scheduledAt: string | null; title: string; body: string;
  priority: "low" | "normal" | "high" | "urgent"; requiresAcknowledgement: boolean; discordDeliveryRequested: boolean;
  homeBanner: boolean; bannerEndsAt: string | null; channels: string; audience: StudioAudience | null; projectId?: string | null;
};
const PRIORITY_LABEL: Record<string, string> = { normal: "Normal", high: "Important", urgent: "Urgent" };
const CHANNEL_LABEL: Record<Channel, string> = { studio: "Studio", client: "Clients", player: "Players" };
const everyone: StudioAudience = { mode: "all", targets: [] };
const path = (id: string, rest = "") => `/api/studio-systems/announcements/${encodeURIComponent(id)}${rest}`;
const send = <T,>(method: string, url: string, body?: unknown) => api<T>(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
/** What a datetime-local field expects: the local clock, without a zone. */
const localTime = (value: string | Date) => { const date = new Date(value); return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };
const clock = (value: string) => new Date(value).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export async function loadWaiting() {
  return (await api<{ announcements: WaitingAnnouncement[] }>("/api/studio-systems/announcements?waiting=1&limit=100")).announcements
    .sort((a, b) => (a.scheduledAt ? Date.parse(a.scheduledAt) : Infinity) - (b.scheduledAt ? Date.parse(b.scheduledAt) : Infinity));
}

/** Writes, schedules or posts one. Give it an existing draft to edit that instead. */
export function AnnouncementComposer({ editing, onDone, catalog }: { editing: WaitingAnnouncement | null; onDone: (posted: boolean) => Promise<void>; catalog: AudienceCatalog | null }) {
  const [audience, setAudience] = useState<StudioAudience>(editing?.audience || everyone);
  const [banner, setBanner] = useState(Boolean(editing?.homeBanner)), [bannerUntil, setBannerUntil] = useState(editing?.bannerEndsAt ? localTime(editing.bannerEndsAt) : "");
  const [where, setWhere] = useState<Channel[]>(editing ? editing.channels.split(",") as Channel[] : ["studio"]);
  const [title, setTitle] = useState(editing?.title || ""), [body, setBody] = useState(editing?.body || "");
  const [priority, setPriority] = useState<string>(editing?.priority || "normal"), [ack, setAck] = useState(Boolean(editing?.requiresAcknowledgement)), [discord, setDiscord] = useState(Boolean(editing?.discordDeliveryRequested));
  const [later, setLater] = useState(Boolean(editing?.scheduledAt)), [at, setAt] = useState(editing?.scheduledAt ? localTime(editing.scheduledAt) : "");
  const [project, setProject] = useState(editing?.projectId || "");
  const [reach, setReach] = useState<number | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const ready = Boolean(title.trim() && body.trim() && !busy), studio = where.includes("studio");

  useEffect(() => {
    if (!studio && !where.includes("client")) { setReach(null); return; }
    let gone = false;
    const timer = window.setTimeout(() => void send<{ eligibleNow: number }>("POST", "/api/studio-systems/announcements/audience-preview", { audience, channels: where }).then((result) => { if (!gone) setReach(result.eligibleNow); }).catch(() => { if (!gone) setReach(null); }), 200);
    return () => { gone = true; window.clearTimeout(timer); };
  }, [where.join(), JSON.stringify(audience)]);

  async function save(how: "post" | "schedule" | "draft") {
    if (!ready) return;
    if (how === "schedule" && !at) { setError("Pick a time."); return; }
    setBusy(true); setError("");
    const content = { title: title.trim(), body: body.trim(), priority, requiresAcknowledgement: ack, discordDeliveryRequested: discord, audience, channels: where, projectId: where.includes("player") && project || null, homeBanner: banner, bannerEndsAt: banner && bannerUntil ? new Date(bannerUntil).toISOString() : null };
    const scheduledAt = how === "schedule" ? new Date(at).toISOString() : null;
    try {
      let id = editing?.id;
      if (editing) {
        const saved = await send<{ announcement: WaitingAnnouncement }>("PUT", path(editing.id, "/draft"), { ...content, revision: editing.revision });
        if (scheduledAt || editing.status === "scheduled") await send("PUT", path(editing.id, "/schedule"), { revision: saved.announcement.revision, scheduledAt });
      } else id = (await send<{ id: string }>("POST", "/api/studio-systems/announcements", { createIntentId: crypto.randomUUID(), ...content, scheduledAt })).id;
      if (how === "post") await send("POST", path(id!, "/publish"), {});
      if (!editing) { setTitle(""); setBody(""); setPriority("normal"); setAck(false); setDiscord(false); setAudience(everyone); setBanner(false); setBannerUntil(""); setWhere(["studio"]); setProject(""); setLater(false); setAt(""); }
      await onDone(how === "post");
    } catch (cause) { setError(apiErrorText(cause)); }
    finally { setBusy(false); }
  }
  const main = later ? "schedule" : "post";

  return <form className="chat__composer" onSubmit={(event) => { event.preventDefault(); void save(main); }}>
    {studio ? <AudienceField value={audience} onChange={setAudience} catalog={catalog} reach={reach} /> : <p className="chat__to"><span className="chat__to-label">To</span><span className="chat__chip chat__chip--all">{where.map((value) => value === "player" ? "Player portal" : "Clients").join(" and ")}</span></p>}
    <input className="chat__composer-title" value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Title" maxLength={200} aria-label="Announcement title" />
    <textarea className="chat__composer-body" value={body} onChange={(event) => setBody(event.target.value)} placeholder="Write an announcement…" rows={3} aria-label="Announcement message"
      onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void save(main); } }} />
    <div className="chat__composer-bar">
      <div className="chat__seg" role="radiogroup" aria-label="Priority">
        {["normal", "high", "urgent"].map((value) => <button key={value} type="button" role="radio" aria-checked={priority === value} data-priority={value} onClick={() => setPriority(value)}>{PRIORITY_LABEL[value]}</button>)}
      </div>
      <label className="chat__opt"><input type="checkbox" checked={ack} onChange={(event) => setAck(event.target.checked)} /> Require acknowledgement</label>
      <div className="chat__seg" role="group" aria-label="Post to">
        {(["studio", "client", "player"] as const).map((value) => <button key={value} type="button" aria-pressed={where.includes(value)} aria-checked={where.includes(value)} onClick={() => setWhere((current) => current.includes(value) ? (current.length > 1 ? current.filter((entry) => entry !== value) : current) : [...current, value])}>{CHANNEL_LABEL[value]}</button>)}
      </div>
      {where.includes("player") && catalog?.projects.length ? <select className="chat__about" value={project} onChange={(event) => setProject(event.target.value)} aria-label="Player portal page" title="Also shows on this project's page">
        <option value="">Portal home</option>{catalog.projects.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select> : null}
      <label className="chat__opt" title="Show this as a banner on Home"><input type="checkbox" checked={banner} onChange={(event) => setBanner(event.target.checked)} /> Home banner</label>
      {banner ? <label className="chat__opt">until <input className="chat__until" type="datetime-local" value={bannerUntil} onChange={(event) => setBannerUntil(event.target.value)} aria-label="Banner ends" /></label> : null}
      <label className="chat__opt"><input type="checkbox" checked={discord} onChange={(event) => setDiscord(event.target.checked)} /> Discord</label>
      {error ? <span className="chat__error" role="alert">{error}</span> : null}
      <span className="chat__composer-end">
        {later ? <input className="chat__until" type="datetime-local" value={at} min={localTime(new Date())} onChange={(event) => setAt(event.target.value)} aria-label="Post at" /> : null}
        <button type="button" className="chat__head-btn" aria-pressed={later} title={later ? "Post now instead" : "Post later"} aria-label="Post later" onClick={() => setLater(!later)}><ClusterIcon name="clock" /></button>
        <ClusterButton variant="quiet" size="compact" disabled={!ready} onClick={() => void save("draft")}>Save draft</ClusterButton>
        <ClusterButton type="submit" variant="primary" size="compact" busy={busy} disabled={!ready || (later && !at)} title="Ctrl/Cmd+Enter">{later ? "Schedule" : "Post"}</ClusterButton>
      </span>
    </div>
  </form>;
}

/** Drafts and scheduled announcements, soonest first. */
export function WaitingAnnouncements({ rows, catalog, onEdit, onChanged }: { rows: WaitingAnnouncement[]; catalog: AudienceCatalog | null; onEdit: (row: WaitingAnnouncement) => void; onChanged: (posted: boolean) => Promise<void> }) {
  const [error, setError] = useState("");
  async function act(work: () => Promise<unknown>, posted = false) { try { await work(); setError(""); } catch (cause) { setError(apiErrorText(cause)); } await onChanged(posted); }
  const unschedule = (row: WaitingAnnouncement) => send("PUT", path(row.id, "/schedule"), { revision: row.revision, scheduledAt: null });
  async function postNow(row: WaitingAnnouncement) {
    if (!await confirmCluster({ title: `Post "${row.title}" now?`, message: `Goes to ${row.channels.split(",").map((value) => value === "studio" ? describeAudience(row.audience, catalog) : CHANNEL_LABEL[value as Channel]).join(", ")}.`, confirmLabel: "Post" })) return;
    await act(async () => { if (row.status === "scheduled") await unschedule(row); await send("POST", path(row.id, "/publish"), {}); }, true);
  }
  async function remove(row: WaitingAnnouncement) {
    if (await confirmCluster({ title: `Delete "${row.title}"?`, message: "Nobody has seen it yet.", confirmLabel: "Delete", tone: "danger" })) await act(() => send("DELETE", path(row.id)));
  }
  return <>
    {error ? <p className="chat__empty" role="alert">{error}</p> : null}
    {rows.length ? <ul className="chat__waiting">{rows.map((row) => <li key={row.id}>
      <button type="button" onClick={() => onEdit(row)}><b>{row.title}</b><small>{row.body.split("\n")[0]}</small></button>
      <span className="chat__waiting-facts">{row.priority === "high" || row.priority === "urgent" ? <i className="chat__tag" data-priority={row.priority}>{PRIORITY_LABEL[row.priority]}</i> : null}<small>{row.channels.split(",").map((value) => value === "studio" ? describeAudience(row.audience, catalog) : CHANNEL_LABEL[value as Channel]).join(", ")}</small>
        <time data-draft={row.scheduledAt ? undefined : ""}>{row.scheduledAt ? <><ClusterIcon name="clock" aria-hidden="true" />{clock(row.scheduledAt)}</> : "Draft"}</time></span>
      <ClusterActionMenu iconOnly label={`${row.title} actions`} items={[
        { id: "edit", label: "Edit", icon: "note", onSelect: () => onEdit(row) },
        { id: "post", label: "Post now", icon: "forward", onSelect: () => postNow(row) },
        ...(row.status === "scheduled" ? [{ id: "hold", label: "Take off the schedule", icon: "pause" as const, onSelect: () => act(() => unschedule(row)) }] : []),
        { id: "delete", label: "Delete", icon: "trash", danger: true, separatorBefore: true, onSelect: () => remove(row) },
      ]} />
    </li>)}</ul> : <p className="chat__empty">Nothing scheduled, and no drafts.</p>}
  </>;
}

type Reader = { id: string; name: string; avatarUrl: string | null; readAt: string | null; acknowledgedAt: string | null };
/** Who has read one, and who hasn't. */
export function AnnouncementReaders({ item, onClose }: { item: { id: string; title: string; requiresAcknowledgement: boolean }; onClose: () => void }) {
  const [people, setPeople] = useState<Reader[] | null>(null), [error, setError] = useState("");
  useEffect(() => { let gone = false; void api<{ people: Reader[] }>(path(item.id, "/report")).then((result) => { if (!gone) setPeople(result.people); }).catch((cause) => { if (!gone) setError(apiErrorText(cause)); }); return () => { gone = true; }; }, [item.id]);
  const done = (person: Reader) => item.requiresAcknowledgement ? person.acknowledgedAt : person.readAt;
  const groups: Array<[string, Reader[]]> = people ? [[item.requiresAcknowledgement ? "Not acknowledged" : "Not read", people.filter((person) => !done(person))], [item.requiresAcknowledgement ? "Acknowledged" : "Read", people.filter(done)]] : [];
  return <ClusterModal open onClose={onClose} className="cluster-dialog chat__readers-dialog" ariaLabel={`Who has read ${item.title}`}>
    <header><h3>{item.title}</h3><ClusterIconButton size="compact" label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    {error ? <p role="alert" className="chat__empty">{error}</p> : !people ? <p className="chat__empty">Loading…</p> : !people.length ? <p className="chat__empty">Nobody else received this.</p> : <>
      <div className="chat__read-bar" role="img" aria-label={`${people.filter(done).length} of ${people.length}`}><i style={{ width: `${Math.round((people.filter(done).length / people.length) * 100)}%` }} /></div>
      {groups.filter(([, rows]) => rows.length).map(([label, rows]) => <section key={label} className="chat__readers"><h4>{label}<span>{rows.length}</span></h4><ul>{rows.map((person) => <li key={person.id}>
        <PresenceAvatar userId={person.id} imageUrl={person.avatarUrl} label={person.name} fallback={person.name.slice(0, 1).toUpperCase()} /><b>{person.name}</b>
        {done(person) ? <time title={new Date(done(person)!).toLocaleString()}>{formatRelativeTime(done(person)!)}</time> : item.requiresAcknowledgement && person.readAt ? <time>Read</time> : null}</li>)}</ul></section>)}
    </>}
  </ClusterModal>;
}
