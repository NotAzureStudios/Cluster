import { useCallback, useEffect, useRef, useState } from "react";
import { CLUSTER_TICKET_REPLY_FIELDS } from "@cluster/shared";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { confirmCluster } from "../../components/cluster-dialog-service";
import "./saved-replies.css";

/** `text` is the answer with this ticket's name, number and project filled in. */
export type SavedReply = { id: string; title: string; body: string; text: string; canEdit: boolean };
type State = { replies: SavedReply[]; loaded: boolean; reload: () => Promise<void> };
type Editing = { id: string | null; title: string; body: string };

export function useSavedReplies(wanted: boolean, conversationId: string): State {
  const [replies, setReplies] = useState<SavedReply[]>([]), [loaded, setLoaded] = useState(false);
  const reload = useCallback(() => api<{ replies: SavedReply[] }>(`/api/studio/ticket-replies?conversationId=${encodeURIComponent(conversationId)}`).then((value) => setReplies(value.replies)).catch(() => undefined).finally(() => setLoaded(true)), [conversationId]);
  useEffect(() => { if (wanted) void reload(); }, [wanted, reload]);
  return { replies, loaded, reload };
}
export const markReplyUsed = (id: string) => void api(`/api/studio/ticket-replies/${id}/used`, { method: "POST" }).catch(() => undefined);

/** Pick an answer the studio wrote before, or write one down for next time. */
export function SavedReplies({ state, draft, onUse, onClose }: { state: State; draft: string; onUse: (entry: SavedReply) => void; onClose: () => void }) {
  const [query, setQuery] = useState(""), [editing, setEditing] = useState<Editing | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), body = useRef<HTMLTextAreaElement | null>(null);
  const shown = state.replies.filter((entry) => `${entry.title} ${entry.body}`.toLowerCase().includes(query.trim().toLowerCase()));
  async function save() {
    if (!editing) return;
    setBusy(true); setError("");
    try {
      await api(`/api/studio/ticket-replies${editing.id ? `/${editing.id}` : ""}`, { method: editing.id ? "PATCH" : "POST", body: JSON.stringify({ title: editing.title.trim(), body: editing.body.trim() }) });
      await state.reload(); setEditing(null);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't save."); } finally { setBusy(false); }
  }
  async function remove(entry: Editing) {
    if (!(await confirmCluster({ title: `Delete "${entry.title}"?`, message: "It's gone for everyone. Answers already sent stay.", confirmLabel: "Delete", tone: "danger" }))) return;
    await api(`/api/studio/ticket-replies/${entry.id}`, { method: "DELETE" }).catch((reason) => setError(reason instanceof Error ? reason.message : "That didn't work."));
    await state.reload(); setEditing(null);
  }
  function insert(field: string) {
    const el = body.current, at = el?.selectionStart ?? editing!.body.length, end = el?.selectionEnd ?? at, text = `{${field}}`;
    setEditing({ ...editing!, body: `${editing!.body.slice(0, at)}${text}${editing!.body.slice(end)}` });
    window.setTimeout(() => { el?.focus(); el?.setSelectionRange(at + text.length, at + text.length); });
  }
  return <div className="replies" role="dialog" aria-label="Saved replies" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); if (editing) setEditing(null); else onClose(); } }}>
    {editing ? <>
      <header key="edit"><button type="button" aria-label="Back" title="Back" onClick={() => setEditing(null)}><ClusterIcon name="chevron-left" /></button><input autoFocus value={editing.title} maxLength={80} placeholder="Name" aria-label="Name" onChange={(event) => setEditing({ ...editing, title: event.target.value })} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); body.current?.focus(); } }} /></header>
      <textarea ref={body} rows={6} value={editing.body} maxLength={8000} placeholder="Hi {name}, thanks for writing in." aria-label="Answer" onChange={(event) => setEditing({ ...editing, body: event.target.value })} />
      <div className="replies__fields">{CLUSTER_TICKET_REPLY_FIELDS.map(([field, label]) => <button key={field} type="button" title={label} onClick={() => insert(field)}>{`{${field}}`}</button>)}</div>
      {error ? <p role="alert">{error}</p> : null}
      <footer>{editing.id ? <button type="button" aria-label="Delete" title="Delete" onClick={() => void remove(editing)}><ClusterIcon name="trash" /></button> : null}<ClusterButton type="button" size="compact" variant="primary" busy={busy} disabled={!editing.title.trim() || !editing.body.trim()} onClick={() => void save()}>Save</ClusterButton></footer>
    </> : <>
      <header key="list"><ClusterIcon name="search" /><input autoFocus value={query} placeholder="Saved replies" aria-label="Search saved replies" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (shown[0]) onUse(shown[0]); } }} />
        <button type="button" aria-label="New reply" title={draft.trim() ? "Save what you wrote" : "New reply"} onClick={() => setEditing({ id: null, title: "", body: draft.trim() })}><ClusterIcon name="plus" /></button><button type="button" aria-label="Close" title="Close" onClick={onClose}><ClusterIcon name="close" /></button></header>
      {shown.length ? <ul>{shown.map((entry) => <li key={entry.id}><button type="button" onClick={() => onUse(entry)}><b>{entry.title}</b><span>{entry.text}</span></button>{entry.canEdit ? <button type="button" aria-label={`Edit ${entry.title}`} title="Edit" onClick={() => setEditing({ id: entry.id, title: entry.title, body: entry.body })}><ClusterIcon name="pen" /></button> : null}</li>)}</ul>
        : <p>{!state.loaded ? "Loading…" : query ? "Nothing like that." : "None yet. Press + to write the first."}</p>}
    </>}
  </div>;
}
