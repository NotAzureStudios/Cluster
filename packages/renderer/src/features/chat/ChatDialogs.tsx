import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../../core/api";
import { detectData } from "../../core/data-detectors";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterToggle } from "../../components/ClusterToggle";
import type { ChatKind, ChatObject, MakeKind, Message, Outgoing, Person } from "./chat-types";

const pad = (value: number) => String(value).padStart(2, "0");
const localInput = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
/** A few obvious times, or any other. */
export function WhenPicker({ value, onChange }: { value: Date | null; onChange: (value: Date) => void }) {
  const choices = useMemo(() => {
    const at = (days: number, hours: number) => { const date = new Date(); date.setDate(date.getDate() + days); date.setHours(hours, 0, 0, 0); return date; }, now = new Date();
    return [["In an hour", new Date(Date.now() + 3_600_000)], ...(now.getHours() < 17 ? [["This evening", at(0, 18)]] : []), ["Tomorrow", at(1, 9)], ["Monday", at(((8 - now.getDay()) % 7) || 7, 9)]] as Array<[string, Date]>;
  }, []);
  return <div className="cd-when"><div className="cd-chips">{choices.map(([label, date]) => <button key={label} type="button" aria-pressed={value?.getTime() === date.getTime()} onClick={() => onChange(date)}>{label}</button>)}</div>
    <input type="datetime-local" aria-label="Date and time" value={value ? localInput(value) : ""} min={localInput(new Date())} onChange={(event) => { const date = new Date(event.target.value); if (!Number.isNaN(date.getTime())) onChange(date); }} /></div>;
}

export type BoardChoice = { id: string; name: string; color: string | null; boards: Array<{ id: string; name: string; lists: Array<{ id: string; title: string; isDone: boolean }> }> };
/** Where a new card goes: project, board and list in one line. */
export function ListPicker({ projectId, value, onChange }: { projectId?: string | null; value: string; onChange: (listId: string) => void }) {
  const [projects, setProjects] = useState<BoardChoice[] | null>(null);
  useEffect(() => { void api<{ projects: BoardChoice[] }>("/api/chat/boards").then((result) => {
    setProjects(result.projects);
    const project = result.projects.find((entry) => entry.id === projectId) || (result.projects.length === 1 ? result.projects[0] : null), first = project?.boards[0]?.lists.find((list) => !list.isDone);
    if (first) onChange(first.id);
  }).catch(() => setProjects([])); }, [projectId]);
  if (projects && !projects.length) return <p className="cd-empty">There's no board you can add to.</p>;
  return <select value={value} aria-label="Board and list" disabled={!projects} onChange={(event) => onChange(event.target.value)}><option value="">{projects ? "Pick a list" : "Loading…"}</option>
    {projects?.flatMap((project) => project.boards.map((board) => <optgroup key={board.id} label={`${project.name} · ${board.name}`}>{board.lists.map((list) => <option key={list.id} value={list.id}>{list.title}</option>)}</optgroup>))}</select>;
}

const TITLE: Record<MakeKind, string> = { card: "New card", ticket: "New ticket", poll: "New poll", event: "New event", remind: "Remind me", note: "New note", later: "Send later" };
const DONE: Record<MakeKind, string> = { card: "Add card", ticket: "Open ticket", poll: "Ask", event: "Add event", remind: "Remind me", note: "Make note", later: "Schedule" };
const Field = ({ label, children }: { label: string; children: ReactNode }) => <label className="cd-field"><span>{label}</span>{children}</label>;

/** Turns a message, or what follows a slash command, into something. What's made shows in the chat. */
export function MakeDialog({ kind, text, message, conversation, onSend, onClose }: { kind: MakeKind; text: string; message?: Message | null; conversation: { id: string; kind: ChatKind; projectId: string | null; people: Person[] }; onSend: (outgoing: Outgoing, replyTo?: Message | null) => Promise<{ id: string } | null>; onClose: () => void }) {
  const lines = text.trim().split("\n"), found = useMemo(() => detectData(text).find((item) => item.kind === "date"), [text]), date = found?.kind === "date" ? found.date : null;
  const bare = kind === "event" && found ? (text.slice(0, found.start) + text.slice(found.end)).replace(/\s+/g, " ").trim() : lines[0] || "";
  const [title, setTitle] = useState(bare.slice(0, 120)), [details, setDetails] = useState(lines.length > 1 || lines[0]!.length > 120 ? text.trim() : "");
  const [listId, setListId] = useState(""), [ticketKind, setTicketKind] = useState("bug"), [shown, setShown] = useState(false), [at, setAt] = useState<Date | null>(date && date > new Date() ? date : null), [minutes, setMinutes] = useState(60);
  const [options, setOptions] = useState(["", ""]), [multiple, setMultiple] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const outside = conversation.kind === "outside", share = (object: Pick<ChatObject, "kind" | "id">) => onSend({ body: "", objects: [{ title: "", detail: "", projectId: null, ...object } as ChatObject], note: outside }, message);
  const filled = options.map((option) => option.trim()).filter(Boolean);
  const ready = kind === "remind" || kind === "later" ? Boolean(at) && (Boolean(message) || Boolean(title.trim())) : kind === "poll" ? Boolean(title.trim()) && filled.length > 1 : kind === "event" ? Boolean(title.trim() && at) : kind === "card" ? Boolean(title.trim() && listId) : Boolean(title.trim());
  async function run() {
    if (!ready || busy) return;
    setBusy(true); setError("");
    try {
      const name = title.trim(), body = details.trim();
      if (kind === "card") await share({ kind: "card", id: (await api<{ id: string }>("/api/cards", { method: "POST", body: JSON.stringify({ listId, title: name, description: body }) })).id });
      if (kind === "ticket") await share({ kind: "ticket", id: (await api<{ id: string }>("/api/studio/tickets", { method: "POST", body: JSON.stringify({ kind: ticketKind, title: name, body, projectId: conversation.projectId, public: shown }) })).id });
      if (kind === "note") await share({ kind: "library", id: (await api<{ id: string }>("/api/library", { method: "POST", body: JSON.stringify({ title: name, type: "note", body: body || text, parentId: null }) })).id });
      if (kind === "event") {
        const event = await api<{ id: string; event?: { id: string } }>("/api/calendar/events", { method: "POST", body: JSON.stringify({ title: name, eventType: "event", allDay: false, startsAt: at!.toISOString(), endsAt: new Date(at!.getTime() + minutes * 60_000).toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(conversation.projectId ? { projectId: conversation.projectId, visibility: "project" } : { visibility: "participants" }), attendeeIds: conversation.people.filter((person) => !person.external).map((person) => person.id), reminderAudience: "participants", reminderMinutes: 15 }) });
        await share({ kind: "event", id: event.event?.id || event.id });
      }
      if (kind === "poll") await onSend({ body: name, poll: { options: filled, multiple } });
      if (kind === "later") await onSend({ body: text.trim(), sendAt: at!.toISOString() });
      if (kind === "remind") {
        const id = message?.id || (await onSend({ body: name, note: outside }))?.id;
        if (id) await api(`/api/chat/messages/${id}/reminder`, { method: "PUT", body: JSON.stringify({ at: at!.toISOString() }) });
      }
      onClose();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't work."); setBusy(false); }
  }
  return <ClusterModal open onClose={onClose} busy={busy} className="modal panel cd" ariaLabel={TITLE[kind]}>
    <form onSubmit={(event) => { event.preventDefault(); void run(); }}>
      <header><h3>{TITLE[kind]}</h3><button type="button" className="cd-close" aria-label="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
      {kind === "later" || (kind === "remind" && message) ? <blockquote>{text.trim().slice(0, 240)}</blockquote> : <Field label={kind === "poll" ? "Question" : kind === "remind" ? "What about" : "Title"}><input autoFocus value={title} maxLength={kind === "poll" || kind === "remind" ? 300 : 120} onChange={(event) => setTitle(event.target.value)} /></Field>}
      {kind === "ticket" ? <><div className="cd-chips">{[["bug", "Bug"], ["idea", "Idea"], ["support", "Support"], ["request", "Request"]].map(([id, label]) => <button key={id} type="button" aria-pressed={ticketKind === id} onClick={() => setTicketKind(id!)}>{label}</button>)}</div></> : null}
      {kind === "card" || kind === "ticket" || kind === "note" ? <Field label={kind === "note" ? "Text" : "Details"}><textarea rows={4} value={details} onChange={(event) => setDetails(event.target.value)} /></Field> : null}
      {kind === "card" ? <Field label="Goes in"><ListPicker projectId={conversation.projectId} value={listId} onChange={setListId} /></Field> : null}
      {kind === "ticket" && (ticketKind === "bug" || ticketKind === "idea") ? <ClusterToggle checked={shown} onCheckedChange={setShown} label="Show on the player portal" description="Title and details become public" /> : null}
      {kind === "poll" ? <div className="cd-options">{options.map((option, index) => <div key={index}><input value={option} maxLength={120} placeholder={`Choice ${index + 1}`} aria-label={`Choice ${index + 1}`} onChange={(event) => setOptions(options.map((entry, at) => at === index ? event.target.value : entry))} />{options.length > 2 ? <button type="button" aria-label="Remove" onClick={() => setOptions(options.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button> : null}</div>)}
        {options.length < 10 ? <button type="button" className="cd-add" onClick={() => setOptions([...options, ""])}><ClusterIcon name="plus" />Add a choice</button> : null}<ClusterToggle checked={multiple} onCheckedChange={setMultiple} label="Pick more than one" /></div> : null}
      {kind === "event" || kind === "remind" || kind === "later" ? <WhenPicker value={at} onChange={setAt} /> : null}
      {kind === "event" ? <div className="cd-chips">{[[15, "15 min"], [30, "30 min"], [60, "1 hour"], [120, "2 hours"]].map(([value, label]) => <button key={value} type="button" aria-pressed={minutes === value} onClick={() => setMinutes(Number(value))}>{label}</button>)}</div> : null}
      {error ? <p className="chat__error" role="alert">{error}</p> : null}
      <footer><ClusterButton type="button" variant="quiet" onClick={onClose}>Cancel</ClusterButton><ClusterButton type="submit" variant="primary" busy={busy} disabled={!ready}>{DONE[kind]}</ClusterButton></footer>
    </form>
  </ClusterModal>;
}
