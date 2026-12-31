import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api, API_URL } from "../../core/api";
import { formatRelativeTime } from "../../core/format";
import { useLiveEvent } from "../../core/live-events";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterToggle } from "../../components/ClusterToggle";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { Avatar } from "./ChatMessage";
import { fileIcon, when, type ChatKind, type ChatTicket, type Conversation, type Message, type Person } from "./chat-types";

type CheckIn = { question: string; days: number[]; time: string; tz: string };
export type ChatDetails = {
  id: string; kind: ChatKind; space: Conversation["space"]; ticket: ChatTicket | null; canManage: boolean; canRemove: boolean; people: Person[]; note: { text: string; by: string | null; at: string } | null; pins: Message[]; decisions: Message[];
  files: Array<{ id: string; name: string; type: string; size: number; url: string; messageId: string; at: string; by: string }>; scheduled: Array<{ id: string; body: string; sendAt: string; error: string | null }>;
  expireDays?: number | null; updates?: string[]; checkIn?: CheckIn | null; checkInAt?: string | null; discord?: { id: string; name: string; error: string | null } | null;
};
type Tab = "people" | "kept" | "files" | "setup";
const DAYS = ["S", "M", "T", "W", "T", "F", "S"], DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const UPDATES: Array<[string, string]> = [["build", "New builds"], ["review", "Videos to review"], ["bug", "Bugs and ideas from players"], ["card", "Cards that get done"]];

export const SideHead = ({ title, onClose, children }: { title: string; onClose: () => void; children?: ReactNode }) => <header className="chat__side-head"><h3>{title}</h3>{children}<button type="button" className="chat__head-btn" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>;

/** What's around a chat: who's in it, what was kept, its files, and what it does by itself. */
export function ChatPanel({ id, me, onClose, onJump, onChanged }: { id: string; me: string; onClose: () => void; onJump: (messageId: string) => void; onChanged: () => void }) {
  const [details, setDetails] = useState<ChatDetails | null>(null), [tab, setTab] = useState<Tab>("people"), [error, setError] = useState("");
  const load = useCallback(() => api<ChatDetails>(`/api/chat/conversations/${id}/details`).then(setDetails).catch(() => setError("That didn't load.")), [id]);
  useEffect(() => { void load(); }, [load]);
  useLiveEvent(["chat"], (_type, payload) => { if ((payload?.conversationId === id && payload.kind !== "typing" && payload.kind !== "read" && payload.kind !== "seen") || payload?.message?.conversationId === id) void load(); });
  const run = async (work: () => Promise<unknown>) => { setError(""); try { await work(); await load(); onChanged(); } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't save."); } };
  const patch = (body: object) => run(() => api(`/api/chat/conversations/${id}`, { method: "PATCH", body: JSON.stringify(body) }));
  if (!details) return <aside className="chat__side"><SideHead title="Details" onClose={onClose} /><p className="chat__empty">{error || "Loading…"}</p></aside>;
  const kept = [...details.decisions, ...details.pins.filter((pin) => !details.decisions.some((entry) => entry.id === pin.id))], setup = details.canManage || details.scheduled.length > 0;
  return <aside className="chat__side" aria-label="Details">
    <SideHead title="Details" onClose={onClose} />
    <PinnedNote note={details.note} onSave={(note) => patch({ note })} />
    <div className="chat__seg" role="tablist">{([["people", `People ${details.people.length}`], ["kept", `Kept${kept.length ? ` ${kept.length}` : ""}`], ["files", `Files${details.files.length ? ` ${details.files.length}` : ""}`], ...(setup ? [["setup", "Set up"]] : [])] as Array<[Tab, string]>).map(([key, label]) => <button key={key} type="button" role="tab" aria-selected={tab === key} aria-checked={tab === key} onClick={() => setTab(key)}>{label}</button>)}</div>
    {error ? <p className="chat__error" role="alert">{error}</p> : null}
    {tab === "people" ? <People details={details} me={me} run={run} /> : null}
    {tab === "kept" ? kept.length ? <ul className="chat__kept">{kept.map((message) => <li key={message.id}><button type="button" onClick={() => onJump(message.id)}><small>{message.decided ? <ClusterIcon name="check" /> : <ClusterIcon name="pin" />}{message.author.name}<time>{formatRelativeTime(message.createdAt)}</time></small><span>{message.body || message.attachments[0]?.name || message.objects[0]?.title || "Attachment"}</span></button></li>)}</ul> : <p className="chat__empty">Pin a message, or mark one as a decision, and it stays here.</p> : null}
    {tab === "files" ? details.files.length ? <ul className="chat__filelist">{details.files.map((file) => <li key={file.id}>{file.type.startsWith("image/") ? <img src={`${API_URL}${file.url}`} alt="" loading="lazy" /> : <span><ClusterIcon name={fileIcon(file.type)} /></span>}<a href={`${API_URL}${file.url}`} target="_blank" rel="noreferrer"><b>{file.name}</b><small>{file.by} · {formatRelativeTime(file.at)}</small></a><button type="button" className="chat__head-btn" aria-label="Show in the chat" title="Show in the chat" onClick={() => onJump(file.messageId)}><ClusterIcon name="comment" /></button></li>)}</ul> : <p className="chat__empty">No files yet.</p> : null}
    {tab === "setup" ? <Setup details={details} patch={patch} run={run} /> : null}
  </aside>;
}

function PinnedNote({ note, onSave }: { note: ChatDetails["note"]; onSave: (text: string | null) => Promise<void> }) {
  const [draft, setDraft] = useState<string | null>(null);
  if (draft !== null) return <form className="chat__pinnote" onSubmit={(event) => { event.preventDefault(); void onSave(draft.trim() || null).then(() => setDraft(null)); }}><textarea autoFocus rows={4} maxLength={4000} value={draft} aria-label="Pinned note" onChange={(event) => setDraft(event.target.value)} /><footer><ClusterButton type="button" size="compact" variant="quiet" onClick={() => setDraft(null)}>Cancel</ClusterButton><ClusterButton type="submit" size="compact" variant="primary">Save</ClusterButton></footer></form>;
  return <button type="button" className="chat__pinnote" data-empty={!note || undefined} onClick={() => setDraft(note?.text || "")}><ClusterIcon name="sticky" />{note ? <span>{note.text}<small>{note.by} · {formatRelativeTime(note.at)}</small></span> : <span>Add a note everyone sees</span>}</button>;
}

function People({ details, me, run }: { details: ChatDetails; me: string; run: (work: () => Promise<unknown>) => Promise<void> }) {
  const [adding, setAdding] = useState(false), [query, setQuery] = useState(""), [people, setPeople] = useState<Array<Person & { username: string; type: string | null }>>([]);
  const open = details.kind === "group" || details.kind === "outside", needle = query.trim().toLowerCase();
  useEffect(() => { if (adding) void api<{ people: typeof people }>("/api/chat/people").then((value) => setPeople(value.people)).catch(() => undefined); }, [adding]);
  const matches = people.filter((person) => !details.people.some((entry) => entry.id === person.id) && !(details.kind === "outside" && person.type) && (!needle || `${person.name} ${person.username}`.toLowerCase().includes(needle))).slice(0, 30);
  const base = `/api/chat/conversations/${details.id}/people`;
  return <div className="chat__peoplelist">
    {open ? adding ? <input autoFocus value={query} placeholder="Name or username" aria-label="Find people" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") setAdding(false); }} /> : <button type="button" className="chat__addperson" onClick={() => setAdding(true)}><ClusterIcon name="plus" />Add someone</button> : null}
    {adding ? <ul className="chat__people">{matches.map((person) => <li key={person.id}><button type="button" onClick={() => { setAdding(false); setQuery(""); void run(() => api(base, { method: "POST", body: JSON.stringify({ userIds: [person.id] }) })); }}><Avatar person={person} /><span>{person.name}</span>{person.type ? <em>{person.type === "client" ? "Client" : "Contractor"}</em> : null}</button></li>)}</ul>
      : <ul className="chat__people">{details.people.map((person) => <li key={person.id}><span><Avatar person={person} /><span>{person.name}</span>{person.external ? <em>Outside</em> : null}{open && (person.id === me || details.canRemove || details.kind === "outside") ? <button type="button" className="chat__head-btn" aria-label={person.id === me ? "Leave" : `Remove ${person.name}`} title={person.id === me ? "Leave" : "Remove"} onClick={async () => { if (await confirmCluster({ title: person.id === me ? "Leave this chat?" : `Remove ${person.name}?`, message: person.id === me ? "Someone has to add you back." : "They stop seeing new messages.", confirmLabel: person.id === me ? "Leave" : "Remove", tone: "danger" })) void run(() => api(`${base}/${person.id}`, { method: "DELETE" })); }}><ClusterIcon name="minus" /></button> : null}</span></li>)}</ul>}
    {details.kind === "space" ? <p className="chat__sidenote">Follows who's in the {details.space?.kind}.</p> : null}
  </div>;
}

function Setup({ details, patch, run }: { details: ChatDetails; patch: (body: object) => Promise<void>; run: (work: () => Promise<unknown>) => Promise<void> }) {
  const [checkIn, setCheckIn] = useState<CheckIn | null>(null), [channels, setChannels] = useState<{ connected: boolean; channels: Array<{ id: string; name: string; group: string | null }> } | null>(null);
  const linked = details.kind === "group" || details.kind === "space";
  return <div className="chat__setup">
    {details.scheduled.length ? <section><h4>Waiting to send</h4><ul className="chat__kept">{details.scheduled.map((row) => <li key={row.id}><span><small><ClusterIcon name={row.error ? "warning" : "clock"} />{row.error || when(row.sendAt)}</small><span>{row.body}</span></span><button type="button" className="chat__head-btn" aria-label="Don't send" title="Don't send" onClick={() => void run(() => api(`/api/chat/scheduled/${row.id}`, { method: "DELETE" }))}><ClusterIcon name="trash" /></button></li>)}</ul></section> : null}
    {details.canManage && details.space?.kind === "project" ? <section><h4>Updates from the project</h4>{UPDATES.map(([key, label]) => <ClusterToggle key={key} checked={Boolean(details.updates?.includes(key))} onCheckedChange={(on) => void patch({ updates: on ? [...(details.updates || []), key] : (details.updates || []).filter((entry) => entry !== key) })} label={label} />)}</section> : null}
    {details.canManage ? <section><h4>Check-in</h4>
      {checkIn ? <form onSubmit={(event) => { event.preventDefault(); void patch({ checkIn }).then(() => setCheckIn(null)); }}><input autoFocus value={checkIn.question} maxLength={300} placeholder="What are you working on today?" aria-label="Question" onChange={(event) => setCheckIn({ ...checkIn, question: event.target.value })} />
          <div className="chat__days">{DAYS.map((label, day) => <button key={day} type="button" aria-label={DAY_NAMES[day]} aria-pressed={checkIn.days.includes(day)} onClick={() => setCheckIn({ ...checkIn, days: checkIn.days.includes(day) ? checkIn.days.filter((entry) => entry !== day) : [...checkIn.days, day].sort() })}>{label}</button>)}<input type="time" value={checkIn.time} aria-label="Time" onChange={(event) => setCheckIn({ ...checkIn, time: event.target.value })} /></div>
          <footer><ClusterButton type="button" size="compact" variant="quiet" onClick={() => setCheckIn(null)}>Cancel</ClusterButton><ClusterButton type="submit" size="compact" variant="primary" disabled={checkIn.question.trim().length < 3 || !checkIn.days.length}>Save</ClusterButton></footer></form>
        : details.checkIn ? <div className="chat__setrow"><span><b>{details.checkIn.question}</b><small>{details.checkIn.days.length === 7 ? "Every day" : details.checkIn.days.map((day) => DAY_NAMES[day]!.slice(0, 3)).join(", ")} at {details.checkIn.time}</small></span><button type="button" className="chat__head-btn" aria-label="Edit" onClick={() => setCheckIn(details.checkIn!)}><ClusterIcon name="pen" /></button><button type="button" className="chat__head-btn" aria-label="Turn off" onClick={() => void patch({ checkIn: null })}><ClusterIcon name="trash" /></button></div>
        : <button type="button" className="chat__addperson" onClick={() => setCheckIn({ question: "", days: [1, 2, 3, 4, 5], time: "10:00", tz: Intl.DateTimeFormat().resolvedOptions().timeZone })}><ClusterIcon name="plus" />Ask everyone a question on set days</button>}</section> : null}
    {details.canManage && linked && details.discord !== undefined ? <section><h4>Discord</h4>
      {details.discord ? <><div className="chat__setrow"><span><b>#{details.discord.name}</b><small>Messages show in both places</small></span><button type="button" className="chat__head-btn" aria-label="Unlink" title="Unlink" onClick={() => void run(() => api(`/api/chat/conversations/${details.id}/discord`, { method: "PUT", body: JSON.stringify({ channelId: null }) }))}><ClusterIcon name="trash" /></button></div>{details.discord.error ? <p className="chat__error">{details.discord.error}</p> : null}</>
        : channels ? channels.connected ? <select aria-label="Discord channel" defaultValue="" onChange={(event) => { if (event.target.value) void run(() => api(`/api/chat/conversations/${details.id}/discord`, { method: "PUT", body: JSON.stringify({ channelId: event.target.value }) })); }}><option value="">Pick a channel</option>{channels.channels.map((channel) => <option key={channel.id} value={channel.id}>#{channel.name}{channel.group ? ` (${channel.group})` : ""}</option>)}</select> : <p className="chat__sidenote">Connect the Discord bot in Settings first.</p>
        : <button type="button" className="chat__addperson" onClick={() => void run(async () => setChannels(await api("/api/chat/discord/channels")))}><ClusterIcon name="discord" />Link a channel</button>}</section> : null}
    {details.canManage ? <section><h4>Disappearing messages</h4><select aria-label="Messages disappear" value={details.expireDays || ""} onChange={async (event) => { const days = Number(event.target.value) || null; if (!days || await confirmCluster({ title: `Delete messages after ${days === 1 ? "a day" : `${days} days`}?`, message: "Older ones go right away, for everyone. Pinned messages and decisions stay.", confirmLabel: "Turn on", tone: "danger" })) void patch({ expireDays: days }); }}><option value="">Keep everything</option><option value="1">After a day</option><option value="7">After a week</option><option value="30">After 30 days</option><option value="90">After 90 days</option><option value="365">After a year</option></select></section> : null}
  </div>;
}

type CatchUpItem = { id: string; author: Person; at: string; text: string };
type CatchUp = { since: string; total: number; people: Array<Person & { count: number }>; forYou: CatchUpItem[]; decisions: CatchUpItem[]; questions: CatchUpItem[]; polls: CatchUpItem[]; updates: CatchUpItem[]; files: Array<{ id: string; name: string; messageId: string }>; links: string[] };
/** What someone missed: what's for them first, then decisions, open questions and files. */
export function CatchUpPanel({ id, since, onClose, onJump }: { id: string; since: string | null; onClose: () => void; onJump: (messageId: string) => void }) {
  const [value, setValue] = useState<CatchUp | null>(null), [days, setDays] = useState(0), first = useRef(since);
  useEffect(() => { const from = days ? new Date(Date.now() - days * 86_400_000).toISOString() : first.current; void api<CatchUp>(`/api/chat/conversations/${id}/catch-up${from ? `?since=${encodeURIComponent(from)}` : ""}`).then(setValue).catch(() => setValue(null)); }, [id, days]);
  const list = (title: string, items: CatchUpItem[]) => items.length ? <section><h4>{title}</h4><ul className="chat__kept">{items.map((item) => <li key={item.id}><button type="button" onClick={() => onJump(item.id)}><small>{item.author.name}<time>{formatRelativeTime(item.at)}</time></small><span>{item.text}</span></button></li>)}</ul></section> : null;
  return <aside className="chat__side" aria-label="Catch up"><SideHead title="Catch up" onClose={onClose}><div className="chat__seg">{[[0, "New"], [1, "Day"], [7, "Week"]].map(([key, label]) => <button key={key} type="button" aria-checked={days === key} role="radio" onClick={() => setDays(Number(key))}>{label}</button>)}</div></SideHead>
    {!value ? <p className="chat__empty">Loading…</p> : !value.total && !value.updates.length ? <p className="chat__empty">Nothing new since {formatRelativeTime(value.since)}.</p> : <div className="chat__setup">
      <p className="chat__catchpeople">{value.people.slice(0, 6).map((person) => <span key={person.id} title={`${person.name}: ${person.count}`}><Avatar person={person} /></span>)}<b>{value.total}</b> messages from {value.people.length === 1 ? value.people[0]!.name : `${value.people.length} people`}</p>
      {list("For you", value.forYou)}{list("Decided", value.decisions)}{list("Unanswered questions", value.questions)}{list("Open polls", value.polls)}{list("In the project", value.updates)}
      {value.files.length ? <section><h4>Files</h4><ul className="chat__filelist">{value.files.map((file) => <li key={file.id}><span><ClusterIcon name="file" /></span><button type="button" onClick={() => onJump(file.messageId)}><b>{file.name}</b></button></li>)}</ul></section> : null}
      {value.links.length ? <section><h4>Links</h4><ul className="chat__links">{value.links.map((link) => <li key={link}><a href={link} target="_blank" rel="noopener noreferrer">{link.replace(/^https?:\/\//, "")}</a></li>)}</ul></section> : null}</div>}
  </aside>;
}

type Found = { id: string; conversationId: string; conversation: string; author: Person; createdAt: string; text: string; files: number };
/** Search one chat, or every chat someone is in. */
export function SearchPanel({ conversationId, query: outer, onClose, onOpen }: { conversationId?: string; query?: string; onClose: () => void; onOpen: (found: Found) => void }) {
  const [query, setQuery] = useState(outer || ""), [has, setHas] = useState(""), [found, setFound] = useState<Found[] | null>(null);
  useEffect(() => {
    if (query.trim().length < 2 && !has) { setFound(null); return; }
    let current = true;
    const timer = window.setTimeout(() => void api<{ results: Found[] }>(`/api/chat/search?${new URLSearchParams({ q: query.trim(), ...(has ? { has } : {}), ...(conversationId ? { conversationId } : {}) })}`).then((value) => { if (current) setFound(value.results); }).catch(() => { if (current) setFound([]); }), 250);
    return () => { current = false; window.clearTimeout(timer); };
  }, [query, has, conversationId]);
  return <aside className="chat__side" aria-label="Search"><SideHead title="Search" onClose={onClose} />
    <label className="chat__find"><ClusterIcon name="search" /><input autoFocus value={query} placeholder={conversationId ? "In this chat" : "In every chat"} aria-label="Search messages" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Escape") onClose(); }} /></label>
    <div className="chat__seg">{[["file", "Files"], ["link", "Links"], ["poll", "Polls"], ["decision", "Decisions"]].map(([id, label]) => <button key={id} type="button" role="radio" aria-checked={has === id} onClick={() => setHas(has === id ? "" : id!)}>{label}</button>)}</div>
    {found ? found.length ? <ul className="chat__kept">{found.map((row) => <li key={row.id}><button type="button" onClick={() => onOpen(row)}><small>{row.author.name}{conversationId ? null : <i>{row.conversation}</i>}<time>{formatRelativeTime(row.createdAt)}</time></small><span>{row.text}</span></button></li>)}</ul> : <p className="chat__empty">No matches</p> : null}
  </aside>;
}
