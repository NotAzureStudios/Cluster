import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterNativeSelect } from "../../components/ClusterNativeControls";
import { MentionComposer, mentionDisplayName, resolveMentionedUserIds, type MentionComposerUser } from "../../components/MentionComposer";
import { PersonPicture } from "../../components/PersonAvatar";
import { formatRelativeTime } from "../../core/format";
import { SUGGESTED_BREAK } from "@cluster/shared";
import type { NewComment, NoteAnchor, NoteComment, NoteThread } from "./note-comments";
import type { NoteSuggestion } from "./note-editor";
import "./note-comments.css";

/** One card beside the note: a thread, a suggested edit, or both. `key` is what's marked in the text. */
export type NoteCard = { key: string; thread: NoteThread | null; suggestion: NoteSuggestion | null };
export type CommentActions = {
  add: (input: NewComment) => Promise<void>;
  edit: (comment: NoteComment, body: string) => Promise<void>;
  resolve: (thread: NoteThread, resolved: boolean) => Promise<void>;
  remove: (comment: NoteComment) => Promise<void>;
  assign?: (thread: NoteThread, userId: string | null) => Promise<void>;
  settle?: (card: NoteCard, accept: boolean) => void;
};
type Shared = { people: MentionComposerUser[]; actions: CommentActions; canSettle: boolean; canResolveAll: boolean };

const shown = (text: string) => text.replaceAll(SUGGESTED_BREAK, " ↵ ").trim() || "a space";

export function CommentComposer({ people, placeholder, submit, initial = "", autoFocus, onSubmit, onCancel, extra }: { people: MentionComposerUser[]; placeholder: string; submit: string; initial?: string; autoFocus?: boolean; onSubmit: (body: string) => Promise<void>; onCancel: () => void; extra?: ReactNode }) {
  const [body, setBody] = useState(initial);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => { if (autoFocus) root.current?.querySelector("textarea")?.focus({ preventScroll: true }); }, []);
  const send = async () => { if (!body.trim() || busy) return; setBusy(true); try { await onSubmit(body.trim()); setBody(""); } catch { /* The note shows why; the words stay here. */ } finally { setBusy(false); } };
  return <div ref={root} className="nc-composer" onKeyDown={(event) => {
    if (event.key === "Escape") { event.stopPropagation(); onCancel(); }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void send(); }
  }}>
    <MentionComposer value={body} onChange={setBody} users={people} rows={body.length > 80 ? 4 : 2} placeholder={placeholder} ariaLabel={placeholder} disabled={busy} />
    {body.trim() || autoFocus ? <div className="nc-composer__bar">{extra}<span /><ClusterButton size="compact" variant="quiet" onClick={onCancel}>Cancel</ClusterButton><ClusterButton size="compact" variant="primary" disabled={!body.trim() || busy} onClick={() => void send()}>{submit}</ClusterButton></div> : null}
  </div>;
}

function Entry({ comment, people, actions, children }: { comment: NoteComment; people: MentionComposerUser[]; actions: CommentActions; children?: ReactNode }) {
  const [editing, setEditing] = useState(false);
  if (comment.deleted) return <div className="nc-entry nc-entry--gone">Deleted</div>;
  return <div className="nc-entry">
    <header><i className="nc-face"><PersonPicture userId={comment.authorId} name={comment.author} /></i>
      <span><strong>{comment.author}</strong><small>{comment.outside ? <em>Outside</em> : null}<time dateTime={comment.createdAt} title={new Date(comment.createdAt).toLocaleString()}>{formatRelativeTime(comment.createdAt)}</time></small></span>
      <span className="nc-entry__tools">{comment.mine && !editing ? <>
        <ClusterIconButton size="compact" label="Edit" onClick={() => setEditing(true)}><ClusterIcon name="pen" /></ClusterIconButton>
        <ClusterIconButton size="compact" label="Delete" onClick={() => void actions.remove(comment).catch(() => undefined)}><ClusterIcon name="trash" /></ClusterIconButton>
      </> : null}{children}</span>
    </header>
    {editing ? <CommentComposer people={people} placeholder="Edit comment" submit="Save" initial={comment.body} autoFocus onCancel={() => setEditing(false)} onSubmit={async (body) => { await actions.edit(comment, body); setEditing(false); }} />
      : comment.anchor.kind === "note-suggestion" ? null : <p>{comment.body}</p>}
  </div>;
}

function Card({ card, active, people, actions, canSettle, canResolveAll, onOpen }: Shared & { card: NoteCard; active: boolean; onOpen: () => void }) {
  const { thread, suggestion } = card;
  const quote = thread?.anchor.quote;
  return <article className="nc-card" data-card={card.key} data-active={active || undefined} data-resolved={thread?.resolved || undefined} onClick={(event) => { if (!active && !(event.target as HTMLElement).closest("button, textarea, select")) onOpen(); }}>
    {thread ? <Entry comment={thread} people={people} actions={actions}>
      {suggestion ? null : canResolveAll || thread.mine ? <ClusterIconButton size="compact" className="nc-done" label={thread.resolved ? "Reopen" : "Resolve"} onClick={() => void actions.resolve(thread, !thread.resolved).catch(() => undefined)}><ClusterIcon name={thread.resolved ? "refresh" : "check"} /></ClusterIconButton> : null}
    </Entry> : null}
    {suggestion ? <div className="nc-suggestion">
      <p>{suggestion.removed && suggestion.added ? <>Replace <del>{shown(suggestion.removed)}</del> with <ins>{shown(suggestion.added)}</ins></> : suggestion.added ? <>Add <ins>{shown(suggestion.added)}</ins></> : <>Delete <del>{shown(suggestion.removed)}</del></>}</p>
      {canSettle ? <span><ClusterButton size="compact" variant="secondary" onClick={() => actions.settle?.(card, false)}><ClusterIcon name="close" />Reject</ClusterButton><ClusterButton size="compact" variant="primary" onClick={() => actions.settle?.(card, true)}><ClusterIcon name="check" />Accept</ClusterButton></span> : null}
    </div> : thread?.anchor.kind === "note-suggestion" ? <p className="nc-gone">{thread.anchor.label || "Suggested edit"}{thread.resolved ? "" : " · no longer in the note"}</p> : null}
    {!active && quote && thread?.resolved ? <q>{quote}</q> : null}
    {thread && (active ? thread.replies : thread.replies.slice(-1)).map((reply) => <Entry key={reply.id} comment={reply} people={people} actions={actions} />)}
    {!active && thread && thread.replies.length > 1 ? <button type="button" className="nc-more" onClick={onOpen}>{thread.replies.length - 1} earlier</button> : null}
    {thread?.assignee && !(active && actions.assign) ? <p className="nc-assigned"><ClusterIcon name="user" />{thread.assignee.name}</p> : null}
    {active && thread && !thread.resolved ? <>
      {actions.assign ? <label className="nc-assign"><ClusterIcon name="user" /><ClusterNativeSelect aria-label="Assign to" value={thread.assignee?.id || ""} onChange={(event) => void actions.assign!(thread, event.target.value || null).catch(() => undefined)}><option value="">Assign to…</option>{people.filter((person) => person.id && !person.archived).map((person) => <option key={person.id} value={person.id}>{mentionDisplayName(person)}</option>)}</ClusterNativeSelect></label> : null}
      <CommentComposer key={card.key} people={people} placeholder="Reply" submit="Reply" onCancel={() => undefined} onSubmit={(body) => actions.add({ body, parentId: thread.id, mentionedUserIds: resolveMentionedUserIds(body, people) })} />
    </> : null}
  </article>;
}

/**
 * Comments in the margin, each level with its passage. The open one sits
 * exactly beside its text and the others make room above and below it.
 */
export function NoteMargin({ cards, active, onActive, draft, onDraftDone, tops, measure, ...shared }: Shared & {
  cards: NoteCard[]; active: string | null; onActive: (key: string | null) => void;
  draft: NoteAnchor | null; onDraftDone: () => void;
  /** Each card's passage height, from the top of the margin. */
  tops: () => Map<string, number>; measure: unknown;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [assignee, setAssignee] = useState("");
  const [size, setSize] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => setSize((value) => value + 1));
    for (const element of host.current?.children || []) observer.observe(element);
    return () => observer.disconnect();
  }, [cards.length, Boolean(draft)]);
  useLayoutEffect(() => {
    const root = host.current;
    if (!root) return;
    const places = tops(), gap = 10;
    const rows = [...root.children].map((element) => ({ element: element as HTMLElement, key: (element as HTMLElement).dataset.card || "", height: (element as HTMLElement).offsetHeight }))
      .map((row) => ({ ...row, want: places.get(row.key) ?? 0 })).sort((a, b) => a.want - b.want);
    const lead = Math.max(0, rows.findIndex((row) => row.key === (draft ? "draft" : active)));
    let floor = -Infinity;
    const at = new Map<HTMLElement, number>();
    for (const row of rows.slice(lead)) { const top = Math.max(row.want, floor); at.set(row.element, top); floor = top + row.height + gap; }
    let ceiling = at.get(rows[lead]?.element) ?? 0;
    for (const row of rows.slice(0, lead).reverse()) { const top = Math.min(row.want, ceiling - row.height - gap); at.set(row.element, top); ceiling = top; }
    for (const [element, top] of at) element.style.top = `${Math.round(top)}px`;
  }, [cards, active, draft, measure, size]);
  return <div ref={host} className="nc-margin" data-open={active || draft ? "true" : undefined}>
    {cards.map((card) => <Card key={card.key} card={card} active={!draft && active === card.key} onOpen={() => onActive(card.key)} {...shared} />)}
    {draft ? <article key="draft" className="nc-card" data-card="draft" data-active="true">
      {draft.quote ? null : <small className="nc-whole">On the whole note</small>}
      <CommentComposer people={shared.people} placeholder="Comment" submit="Comment" autoFocus onCancel={onDraftDone}
        extra={shared.actions.assign ? <ClusterNativeSelect aria-label="Assign to" value={assignee} onChange={(event) => setAssignee(event.target.value)}><option value="">Assign…</option>{shared.people.filter((person) => person.id && !person.archived).map((person) => <option key={person.id} value={person.id}>{mentionDisplayName(person)}</option>)}</ClusterNativeSelect> : null}
        onSubmit={async (body) => { await shared.actions.add({ body, anchor: draft.quote ? draft : null, mentionedUserIds: resolveMentionedUserIds(body, shared.people), assigneeId: assignee || null }); setAssignee(""); onDraftDone(); }} />
    </article> : null}
  </div>;
}

/** Every thread on the note, open or resolved, with search. */
export function NoteCommentList({ cards, active, onActive, onNew, ...shared }: Shared & { cards: NoteCard[]; active: string | null; onActive: (key: string) => void; onNew?: () => void }) {
  const [state, setState] = useState<"open" | "resolved">("open");
  const [query, setQuery] = useState("");
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cards.filter((card) => Boolean(card.thread?.resolved) === (state === "resolved")).filter((card) => !needle || [card.thread, ...(card.thread?.replies || [])].some((row) => row && `${row.author} ${row.body} ${row.anchor?.quote || ""}`.toLowerCase().includes(needle)) || `${card.suggestion?.added || ""} ${card.suggestion?.removed || ""}`.toLowerCase().includes(needle));
  }, [cards, state, query]);
  const open = cards.filter((card) => !card.thread?.resolved).length;
  return <div className="nc-list">
    <header><strong>Comments</strong>{onNew ? <ClusterButton size="compact" variant="quiet" onClick={onNew}><ClusterIcon name="plus" />Add</ClusterButton> : null}</header>
    <ClusterSearchField aria-label="Search comments" placeholder="Search comments" value={query} onChange={(event) => setQuery(event.target.value)} />
    <ClusterSegmentedControl label="Show" value={state} onChange={setState} options={[{ value: "open", label: `Open ${open || ""}`.trim() }, { value: "resolved", label: "Resolved" }]} />
    {rows.length ? rows.map((card) => <Card key={card.key} card={card} active={active === card.key} onOpen={() => onActive(card.key)} {...shared} />) : <p className="nc-none">{query ? "No matches." : state === "open" ? "No open comments." : "Nothing resolved yet."}</p>}
  </div>;
}
