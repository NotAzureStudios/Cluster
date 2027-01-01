import { useEffect, useRef, useState } from "react";
import { unfilledTicketReply } from "@cluster/shared";
import { api } from "../../core/api";
import { showToast } from "../../core/toasts";
import { looksLikeSecret } from "../../core/secret-catcher";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { confirmCluster } from "../../components/cluster-dialog-service";
import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { ItemPicker } from "../picker";
import { markReplyUsed, SavedReplies, useSavedReplies } from "../tickets/SavedReplies";
import { Avatar } from "./ChatMessage";
import { CHAT_FILES, fileIcon, iconFor, objectKey, type ChatObject, type MakeKind, type Message, type Outgoing, type Person } from "./chat-types";

const MAX_FILES = 10, MB = 1024 * 1024;
const COMMANDS: Array<[Extract<MakeKind, "card" | "ticket" | "poll" | "event" | "remind">, ClusterIconName, string]> = [["card", "board", "Add a card to a board"], ["ticket", "ticket", "Open a ticket"], ["poll", "chart", "Ask everyone to pick"], ["event", "calendar", "Put it in the calendar"], ["remind", "clock", "Remind yourself"]];
export type ComposerHandle = { focus: () => void; share: (items: ChatObject[]) => void; files: (files: File[]) => void };

/** Where a message is written: the room's box and a thread's. */
export function ChatComposer({ id, title, basic, outside = false, thread = false, replying, editing, handle, onCancel, onTyping, onSend, onEdit, onMake, onEditLast }: {
  id: string; title: string; basic: boolean; outside?: boolean; thread?: boolean; replying: Message | null; editing: Message | null; handle?: { current: ComposerHandle | null };
  onCancel: () => void; onTyping: () => void; onSend: (outgoing: Outgoing) => Promise<unknown>; onEdit: (message: Message, body: string) => Promise<void>; onMake: (kind: MakeKind, text: string) => void; onEditLast: () => void;
}) {
  const [draft, setDraft] = useState(""), [files, setFiles] = useState<File[]>([]), [shared, setShared] = useState<ChatObject[]>([]), [browsing, setBrowsing] = useState(false), [important, setImportant] = useState(false), [note, setNote] = useState(false), [error, setError] = useState(""), [caught, setCaught] = useState(false), [active, setActive] = useState(0);
  const box = useRef<HTMLTextAreaElement | null>(null), picker = useRef<HTMLInputElement | null>(null);
  const focus = () => window.setTimeout(() => box.current?.focus(), 60), share = (items: ChatObject[]) => setShared((current) => [...current, ...items.filter((item) => !current.some((entry) => objectKey(entry) === objectKey(item)))].slice(0, MAX_FILES));
  if (handle) handle.current = { focus, share, files: addFiles };
  useEffect(() => { if (editing) { setDraft(editing.body); focus(); } }, [editing]);
  useEffect(() => { if (replying) focus(); }, [replying]);
  useEffect(() => { const el = box.current; if (el) { el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; } }, [draft]);
  const typed = /^\/(\w*)$/.exec(draft), commands = typed && !basic && !editing ? COMMANDS.filter(([id]) => id.startsWith(typed[1]!.toLowerCase()) && !(outside && id === "poll")) : [];
  // An @ offers the people in this chat.
  const [people, setPeople] = useState<Array<Person & { username: string }> | null>(null), at = basic ? null : /(?:^|\s)@([\w.-]*)$/.exec(draft);
  useEffect(() => { if (at && !people) void api<{ people: Array<Person & { username: string }> }>(`/api/chat/conversations/${id}/handles`).then((value) => setPeople(value.people)).catch(() => setPeople([])); }, [Boolean(at)]);
  const handles = at && people?.length ? [...people.map((person) => ({ handle: person.username, name: person.name, person: person as Person | null })), ...(people.length > 1 && !outside ? [{ handle: "everyone", name: "Everyone here", person: null }] : [])].filter((entry) => `${entry.handle} ${entry.name}`.toLowerCase().split(" ").some((word) => word.startsWith(at[1]!.toLowerCase())) && entry.handle !== at[1]).slice(0, 7) : [];
  const mention = (handle: string) => { setDraft(draft.replace(/@[\w.-]*$/, `@${handle} `)); setActive(0); box.current?.focus(); };
  // In a ticket, "/" also offers the answers the studio saved.
  const answering = outside && !basic && !thread && !editing, [saving, setSaving] = useState(false), saved = useSavedReplies(answering && Boolean(typed || saving), id);
  const answers = typed && answering ? saved.replies.filter((entry) => entry.title.toLowerCase().replace(/\s+/g, "").includes(typed[1]!.toLowerCase())).slice(0, 6) : [];
  const answer = (entry: (typeof answers)[number]) => { markReplyUsed(entry.id); setDraft(typed ? entry.text : [draft.trimEnd(), entry.text].filter(Boolean).join("\n\n")); setSaving(false); setActive(0);
    window.setTimeout(() => { const el = box.current, gap = el && unfilledTicketReply(el.value); el?.focus(); if (el && gap) { const at = el.value.indexOf(gap); el.setSelectionRange(at, at + gap.length); } }, 60); };
  const options = [...commands.map(([id]) => () => { setDraft(""); onMake(id, ""); }), ...answers.map((entry) => () => answer(entry))];
  const choices = options.length || handles.length;
  const empty = !draft.trim() && !files.length && !shared.length, inside = outside && note;

  function addFiles(list: FileList | File[] | null) {
    const all = [...(list || [])], picked = all.filter((file) => CHAT_FILES.split(",").includes(file.type) && file.size <= (file.type.startsWith("video/") ? 300 : file.type === "application/pdf" ? 25 : 20) * MB);
    setError(picked.length < all.length ? "Send pictures up to 20 MB, videos up to 300 MB or PDFs up to 25 MB." : "");
    setFiles((current) => [...current, ...picked].slice(0, MAX_FILES));
    if (picker.current) picker.current.value = "";
  }
  async function submit(options: { anyway?: boolean } = {}) {
    const body = draft.trim(), command = /^\/(card|ticket|poll|event|remind)\b\s*([\s\S]*)$/i.exec(body);
    if (editing) { if (body && body !== editing.body) await onEdit(editing, body).catch((reason) => setError(reason instanceof Error ? reason.message : "That edit didn't save.")); setDraft(""); onCancel(); return; }
    if (empty) return;
    if (command && !basic) { setDraft(""); onMake(command[1]!.toLowerCase() as MakeKind, command[2]!); return; }
    const gap = outside && !note ? unfilledTicketReply(body) : null;
    if (gap) { setError(`Fill in ${gap} first.`); return; }
    if (!options.anyway && !inside && looksLikeSecret(body)) { setCaught(true); return; }
    // Files leave the studio for good, so sending one outside takes a second look.
    if (outside && !note && files.length && !(await confirmCluster({ title: files.length === 1 ? `Send ${files[0]!.name}?` : `Send ${files.length} files?`, message: `${title} can open and keep ${files.length === 1 ? "it" : "them"}.`, confirmLabel: "Send" }))) return;
    const sending = { files, shared, priority: important };
    setDraft(""); setFiles([]); setShared([]); setBrowsing(false); setImportant(false); setError(""); setCaught(false);
    try { await onSend({ body, files: sending.files, objects: sending.shared, priority: sending.priority ? "high" : "normal", note: inside }); }
    catch (reason) { setDraft(body); setFiles(sending.files); setShared(sending.shared); setImportant(sending.priority); setError(reason instanceof Error ? reason.message : "That didn't send."); }
  }
  const later: ClusterActionMenuItem[] = [{ id: "later", label: "Send later", icon: "clock", disabled: !draft.trim() || files.length > 0 || shared.length > 0 || inside, onSelect: () => { const body = draft; setDraft(""); onMake("later", body); } }];
  const extras: ClusterActionMenuItem[] = [...(thread || basic ? [] : later), { id: "share", label: "Share from Cluster", icon: "link", onSelect: () => setBrowsing(true) }, ...COMMANDS.filter(([id]) => !(outside && id === "poll")).map(([id, icon, label]) => ({ id, icon, label, onSelect: () => { const body = draft; setDraft(""); onMake(id, body); } }) as ClusterActionMenuItem), ...(outside ? [] : [{ id: "important", label: important ? "Not important" : "Mark important", description: "Reaches people who muted this chat", icon: "warning", onSelect: () => setImportant(!important) } as ClusterActionMenuItem])];

  return <form className="chat__send" data-inside={inside || undefined} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    {outside && !thread ? <div className="chat__who"><div className="chat__seg" role="radiogroup" aria-label="Who sees it"><button type="button" role="radio" aria-checked={!note} onClick={() => setNote(false)}>Reply</button><button type="button" role="radio" aria-checked={note} onClick={() => setNote(true)}>Note</button></div><span>{note ? <><ClusterIcon name="lock" />Only the studio sees this</> : <><ClusterIcon name="globe" />{title || "They"} will see this</>}</span></div> : null}
    {replying || editing ? <div className="chat__context"><ClusterIcon name={editing ? "pen" : "undo"} /><span>{editing ? "Editing" : <>Replying to <strong>{replying!.author.name}</strong></>}</span><button type="button" aria-label="Cancel" onClick={() => { if (editing) setDraft(""); onCancel(); }}><ClusterIcon name="close" /></button></div> : null}
    {important ? <div className="chat__context chat__context--important"><ClusterIcon name="warning" /><span>Important: everyone hears about it</span><button type="button" aria-label="Not important" onClick={() => setImportant(false)}><ClusterIcon name="close" /></button></div> : null}
    {browsing ? <ItemPicker multiple max={MAX_FILES - shared.length} title="Share from Cluster" action="Add" added={shared as never} onClose={() => setBrowsing(false)} onChoose={(items) => { if (outside) setNote(true); share(items.map(({ kind, id, title: name, detail, projectId, avatarUrl }) => ({ kind, id, title: name, detail, projectId, avatarUrl }))); setBrowsing(false); focus(); }} /> : null}
    {shared.length || files.length ? <div className="chat__files">{shared.map((item) => <span key={objectKey(item)}><ClusterIcon name={iconFor(item)} />{item.title}<button type="button" aria-label={`Remove ${item.title}`} onClick={() => setShared(shared.filter((entry) => objectKey(entry) !== objectKey(item)))}><ClusterIcon name="close" /></button></span>)}
      {files.map((file, index) => <span key={`${file.name}-${index}`}><ClusterIcon name={fileIcon(file.type)} />{file.name}<button type="button" aria-label={`Remove ${file.name}`} onClick={() => setFiles(files.filter((_, at) => at !== index))}><ClusterIcon name="close" /></button></span>)}</div> : null}
    {caught ? <div className="chat__caught" role="alert"><ClusterIcon name="lock" /><span>That looks like a password. Everyone here could read it.</span><button type="button" onClick={() => { openClusterWorkNavigation({ screen: "vault" }); showToast({ tone: "info", title: "Save it in the Vault, then share who may see it" }); }}>Open the Vault</button><button type="button" data-quiet onClick={() => void submit({ anyway: true })}>Send anyway</button></div> : null}
    {options.length ? <div className="chat__commands" role="listbox">{commands.map(([id, icon, label], index) => <button key={id} type="button" role="option" aria-selected={index === active % options.length} onClick={options[index]}><ClusterIcon name={icon} /><b>/{id}</b><span>{label}</span></button>)}
      {answers.map((entry, index) => <button key={entry.id} type="button" role="option" aria-selected={commands.length + index === active % options.length} onClick={options[commands.length + index]}><ClusterIcon name="comment" /><b>{entry.title}</b><span>{entry.text}</span></button>)}</div> : null}
    {handles.length ? <div className="chat__commands" role="listbox" aria-label="Mention">{handles.map((entry, index) => <button key={entry.handle} type="button" role="option" aria-selected={index === active % handles.length} onMouseDown={(event) => event.preventDefault()} onClick={() => mention(entry.handle)}>{entry.person ? <Avatar person={entry.person} /> : <ClusterIcon name="users" />}<b>{entry.name}</b><span>@{entry.handle}</span></button>)}</div> : null}
    {saving && answering ? <SavedReplies state={saved} draft={draft} onUse={answer} onClose={() => { setSaving(false); focus(); }} /> : null}
    <div className="chat__send-row">
      {!basic && !editing ? <><button type="button" className="chat__attach" aria-label="More to add" title="Add" onClick={(event) => openClusterMenu(event, "Add", extras)}><ClusterIcon name="plus" /></button><button type="button" className="chat__attach" aria-label="Attach pictures, videos or PDFs" title="Attach" onClick={() => picker.current?.click()}><ClusterIcon name="image" /></button>{answering ? <button type="button" className="chat__attach" aria-label="Saved replies" title="Saved replies" aria-expanded={saving} onClick={() => setSaving(!saving)}><ClusterIcon name="star" /></button> : null}</> : null}
      <input ref={picker} type="file" hidden multiple accept={CHAT_FILES} onChange={(event) => addFiles(event.target.files)} />
      <textarea ref={box} rows={1} value={draft} placeholder={thread ? "Reply in the thread" : inside ? "Write a note" : `Message ${title}`.trim()} aria-label="Message" maxLength={8000}
        onChange={(event) => { setDraft(event.target.value); setCaught(false); setActive(0); if (!inside) onTyping(); }}
        onPaste={(event) => { if (!basic && event.clipboardData.files.length) { event.preventDefault(); addFiles(event.clipboardData.files); } }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && (editing || replying)) { event.preventDefault(); if (editing) setDraft(""); onCancel(); }
          if (choices && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); setActive((active + (event.key === "ArrowDown" ? 1 : choices - 1)) % choices); return; }
          if (handles.length && !event.shiftKey && (event.key === "Enter" || event.key === "Tab") && !event.nativeEvent.isComposing) { event.preventDefault(); mention(handles[active % handles.length]!.handle); return; }
          if (event.key === "ArrowUp" && !draft && !editing) { event.preventDefault(); onEditLast(); }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); if (options.length) options[active % options.length]!(); else void submit(); }
        }} />
      <ClusterButton type="submit" variant="primary" size="compact" disabled={empty} aria-label={editing ? "Save" : "Send"} title={editing || thread || basic ? undefined : "Right-click to send later"} onContextMenu={(event) => { if (!editing && !thread && !basic) openClusterMenu(event, "Send", later); }}><ClusterIcon name={editing ? "check" : "forward"} /></ClusterButton>
    </div>
    {error ? <span className="chat__error" role="alert">{error}</span> : null}
  </form>;
}
