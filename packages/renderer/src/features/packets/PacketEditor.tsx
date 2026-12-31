import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PACKET_KINDS, type PacketSettings, type StudioAudience } from "@cluster/shared";
import { api, ApiError, queryApi } from "../../core/api";
import { showToast } from "../../core/toasts";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterActionMenu, type ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterInput, ClusterTextarea } from "../../components/ClusterNativeControls";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterToggle } from "../../components/ClusterToggle";
import { promptCluster } from "../../components/cluster-dialog-service";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { DeckWindow } from "../decks/DeckWindow";
import { GridWindow } from "../grids/GridWindow";
import { openItemInNewTab } from "../library/open-item";
import { NoteDocument } from "../notes/NoteDocument";
import { ItemPicker } from "../picker";
import { LibraryDropZone } from "../projects/ProjectOverviewWorkbench";
import { moved, useReorder } from "../projects/setup/shape-editors";
import { ShareDialog } from "../sharing/ShareDialog";
import { AudienceField } from "./AudienceField";
import { LibraryPacketCover, PartIcon } from "./PacketCover";
import { isWide, PacketPartBody } from "./PacketPartBody";
import { COVER_COLORS, KINDS, packetApi, TYPE_NAME, type DraftPart, type PacketDraft } from "./packet-types";
import "./packets.css";

const said = (reason: unknown, fallback = "That didn't save.") => reason instanceof ApiError ? reason.userMessage : fallback;
const REPEATS = [{ value: "", label: "Once" }, { value: "90", label: "Every 3 months" }, { value: "180", label: "Every 6 months" }, { value: "365", label: "Every year" }];
const DUE = [{ value: "", label: "No due date" }, { value: "1", label: "1 day" }, { value: "3", label: "3 days" }, { value: "7", label: "1 week" }, { value: "14", label: "2 weeks" }, { value: "30", label: "30 days" }, { value: "90", label: "90 days" }];
const withOwn = (options: Array<{ value: string; label: string }>, value: number | null) => value === null || options.some((option) => option.value === String(value)) ? options : [...options, { value: String(value), label: `${value} days` }];

/** Building a packet on the page people will read. */
export function PacketEditor({ id, onBack, tools, onChanged }: { id: string; onBack: () => void; tools: (draft: PacketDraft | null, reload: () => Promise<unknown>) => ReactNode; onChanged: () => void }) {
  const base = packetApi(id);
  const [draft, setDraft] = useState<PacketDraft | null>(null), [error, setError] = useState(""), [at, setAt] = useState<string | null>(null), [chapters, setChapters] = useState(false);
  const [picking, setPicking] = useState<{ after?: string | null } | null>(null), [policies, setPolicies] = useState<{ after?: string | null } | null>(null), [opened, setOpened] = useState<DraftPart | null>(null), [version, setVersion] = useState(0);
  const upload = useRef<((files: File[]) => void) | null>(null), chooser = useRef<HTMLInputElement | null>(null), latest = useRef(draft), page = useRef<HTMLElement | null>(null);
  latest.current = draft;
  const load = useCallback(() => api<PacketDraft>(`${base}/edit`).then((next) => { setDraft(next); setError(""); return next; }).catch((reason) => { setError(said(reason, "That packet couldn't be opened.")); return null; }), [base]);
  useEffect(() => { setDraft(null); setAt(null); void load(); }, [load]);
  const changed = useRef(onChanged); changed.current = onChanged;
  useEffect(() => () => changed.current(), []);

  const open = (partId: string | null) => { setAt(partId); setChapters(false); page.current?.scrollTo({ top: 0 }); };
  async function change(path: string, method: string, body?: object): Promise<(PacketDraft & { added?: string[]; skipped?: string[] }) | null> {
    try { const next = await api<PacketDraft & { added?: string[]; skipped?: string[] }>(`${base}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) }); setDraft(next); setError(""); return next; }
    catch (reason) { setError(said(reason)); return null; }
  }
  async function add(parts: object[], after?: string | null) {
    const next = await change("/parts", "POST", { parts, ...(after !== undefined ? { after } : {}) });
    if (next?.skipped?.length) showToast({ tone: "warning", title: next.skipped[0]!, duration: 6_000 });
    if (next?.added?.[0]) open(next.added[0]);
  }
  async function make(type: "note" | "deck" | "grid", after?: string | null) {
    try {
      const item = await api<{ id: string }>("/api/library", { method: "POST", body: JSON.stringify({ title: `Untitled ${type}`, type, parentId: id }) });
      await add([{ itemId: item.id }], after);
    } catch (reason) { setError(said(reason)); }
  }
  async function link(after?: string | null) {
    const url = await promptCluster({ title: "Add a link", message: "", label: "Address", initialValue: "", confirmLabel: "Add" });
    if (url?.trim()) await add([{ url: url.trim() }], after);
  }
  /** Files land in the packet's own folder; whatever's new there goes on the page. */
  async function uploaded() {
    const before = new Set((latest.current?.loose || []).map((item) => item.id)), next = await load(), fresh = (next?.loose || []).filter((item) => !before.has(item.id) && item.type !== "folder");
    if (fresh.length) await add(fresh.map((item) => ({ itemId: item.id })), after.current);
  }
  const after = useRef<string | null | undefined>(undefined);
  const save = async (settings: PacketSettings) => {
    try { await api(base, { method: "PATCH", body: JSON.stringify(settings) }); setError(""); await load(); } catch (reason) { setError(said(reason)); void load(); }
  };

  const parts = draft?.parts || [], part = parts.find((entry) => entry.id === at) || null;
  const drag = useReorder(parts.length, (from, to) => {
    const next = moved(parts, from, to);
    setDraft((current) => current && { ...current, parts: next });
    void change("/parts/order", "PUT", { ids: next.map((entry) => entry.id) });
  });
  const addItems = (where?: string | null): ClusterActionMenuItem[] => [
    { id: "note", label: "Note", icon: "note", onSelect: () => void make("note", where) },
    { id: "deck", label: "Deck", icon: "pages", onSelect: () => void make("deck", where) },
    { id: "grid", label: "Grid", icon: "grid", onSelect: () => void make("grid", where) },
    { id: "pick", label: "From Cluster", description: "Files, folders, boards, forms", icon: "library", separatorBefore: true, onSelect: () => setPicking({ after: where }) },
    { id: "upload", label: "Upload", icon: "upload", onSelect: () => { after.current = where; chooser.current?.click(); } },
    { id: "link", label: "Link", icon: "link", onSelect: () => void link(where) },
    { id: "policy", label: "Policy to sign", icon: "pen", onSelect: () => setPolicies({ after: where }) },
    { id: "section", label: "Section", icon: "list", separatorBefore: true, onSelect: () => void add([{ section: "New section" }], where) },
  ];
  const rowMenu = (entry: DraftPart): ClusterActionMenuItem[] => [
    { id: "add", label: "Add below", icon: "plus", items: addItems(entry.id) },
    ...(entry.itemId ? [{ id: "tab", label: "Open in new tab", icon: "arrow", onSelect: () => void openItemInNewTab({ id: entry.itemId!, title: entry.title } as never) } as ClusterActionMenuItem] : []),
    { id: "remove", label: "Take out", icon: "trash", danger: true, separatorBefore: true, onSelect: () => { if (at === entry.id) open(null); void change(`/parts/${entry.id}`, "DELETE"); } },
  ];

  if (!draft) return <div className="pkt-open" data-state="waiting">{error ? <div className="pkt-body__gone"><ClusterIcon name="lock" /><p>{error}</p><ClusterButton onClick={onBack}>Back to packets</ClusterButton></div> : null}</div>;
  const { packet } = draft, blocked = parts.filter((entry) => entry.problem).length;
  return <LibraryDropZone folderId={id} label={packet.title} enabled uploadRef={upload} onUploaded={uploaded}>
    <input ref={chooser} type="file" multiple hidden onChange={(event) => { upload.current?.([...(event.target.files || [])]); event.target.value = ""; }} />
    <div className="pkt-open" data-editing data-chapters={chapters || undefined}>
      <aside className="pkt-rail">
        <header>
          <ClusterIconButton size="compact" label="Back to packets" onClick={onBack}><ClusterIcon name="chevron-left" /></ClusterIconButton>
          <button type="button" className="pkt-rail__name" aria-current={part ? undefined : "page"} onClick={() => open(null)}><LibraryPacketCover size="small" title={packet.title} kind={packet.kind} color={packet.cover.color} itemId={packet.cover.itemId} /><span><strong>{packet.title}</strong><small>Cover and settings</small></span></button>
          <ClusterIconButton size="compact" className="pkt-rail__toggle" label={chapters ? "Hide parts" : "Show parts"} onClick={() => setChapters(!chapters)}><ClusterIcon name={chapters ? "chevron-up" : "list"} /></ClusterIconButton>
        </header>
        <nav aria-label="Parts">{parts.map((entry, index) => <div key={entry.id} className="pkt-row" data-kind={entry.kind} data-problem={entry.problem ? true : undefined} {...drag.row(index)} onContextMenu={(event) => openClusterMenu(event, entry.title || "Part", rowMenu(entry))}>
          {drag.grip(index, entry.title || "part")}
          <button type="button" aria-current={entry.id === at ? "page" : undefined} title={entry.problem} onClick={() => open(entry.id)}><span>{entry.title || (entry.kind === "section" ? "Untitled section" : "Untitled")}</span>{entry.problem ? <ClusterIcon name="warning" /> : entry.kind === "section" ? null : <PartIcon part={entry} />}</button>
          <ClusterActionMenu className="pkt-row__add" label={`Add below ${entry.title || "this"}`} iconOnly icon="plus" items={addItems(entry.id)} />
        </div>)}
          {parts.length ? null : <p className="pkt-rail__empty">Nothing in here yet.</p>}
        </nav>
        <footer><ClusterActionMenu label="Add to the packet" triggerLabel="Add" icon="plus" align="start" items={addItems()} />
          {draft.loose.length ? <button type="button" className="pkt-loose" title={draft.loose.map((item) => item.title).join("\n")} onClick={() => void add(draft.loose.map((item) => ({ itemId: item.id })))}>{draft.loose.length} in the folder, not on a page<b>Add</b></button> : null}</footer>
      </aside>
      <main className="pkt-page" ref={page} tabIndex={-1} data-wide={part && (isWide(part) || part.type === "note") ? true : undefined}>
        <div className="pkt-tools">{tools(draft, load)}</div>
        {error ? <p className="pkt-error" role="alert">{error}</p> : null}
        {blocked && !part ? <p className="pkt-error">{blocked === 1 ? "One part needs" : `${blocked} parts need`} fixing before you can publish.</p> : null}
        {part ? <PartEditor key={`${part.id}:${version}`} base={base} part={part} onSave={(body) => change(`/parts/${part.id}`, "PATCH", body)} onOpen={() => setOpened(part)} onRenamed={(title) => setDraft((current) => current && { ...current, parts: current.parts.map((entry) => entry.id === part.id ? { ...entry, title } : entry) })} onRemove={() => { open(null); void change(`/parts/${part.id}`, "DELETE"); }} />
          : <CoverEditor draft={draft} onSave={save} />}
      </main>
      {picking ? <ItemPicker title="Add to the packet" action="Add" multiple added={parts.flatMap((entry) => entry.itemId ? [{ kind: "library", id: entry.itemId }] : [])} onClose={() => setPicking(null)} onChoose={(items) => {
        const where = picking.after, known = items.filter((item) => ["library", "board", "whiteboard"].includes(item.kind));
        setPicking(null);
        if (known.length) void add(known.map((item) => item.kind === "board" ? { boardId: item.id } : item.kind === "whiteboard" ? { whiteboardId: item.id } : { itemId: item.id }), where); else showToast({ tone: "warning", title: "Packets hold files, notes, decks, grids, boards and forms." });
      }} /> : null}
      {policies ? <PolicyPicker onClose={() => setPolicies(null)} onChoose={(policyId) => { const where = policies.after; setPolicies(null); void add([{ policyId }], where); }} /> : null}
      {opened?.type === "deck" ? <DeckWindow id={opened.itemId!} canEdit onClose={() => { setOpened(null); setVersion((value) => value + 1); void load(); }} /> : opened?.type === "grid" ? <GridWindow id={opened.itemId!} canEdit onClose={() => { setOpened(null); setVersion((value) => value + 1); void load(); }} /> : null}
    </div>
  </LibraryDropZone>;
}

/** Saves when you leave the box, or press Enter in a single line. */
function Field({ label, value, placeholder, big = false, lines = false, onSave }: { label: string; value: string; placeholder?: string; big?: boolean; lines?: boolean; onSave: (next: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const props = { "aria-label": label, placeholder: placeholder || label, value: text, className: "pkt-field", "data-big": big || undefined, onBlur: () => { if (text !== value) onSave(text); } };
  return lines ? <ClusterTextarea {...props} rows={2} onChange={(event) => setText(event.target.value)} /> : <ClusterInput {...props} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />;
}

function PartEditor({ base, part, onSave, onOpen, onRenamed, onRemove }: { base: string; part: DraftPart; onSave: (body: object) => Promise<unknown>; onOpen: () => void; onRenamed: (title: string) => void; onRemove: () => void }) {
  if (part.problem) return <div className="pkt-body__gone"><ClusterIcon name="warning" /><strong>{part.title}</strong><p>{part.problem}</p><ClusterButton variant="danger" onClick={onRemove}>Take it out</ClusterButton></div>;
  if (part.kind === "section") return <header className="pkt-page__head"><small>Section</small><Field big label="Section name" value={part.title} onSave={(next) => void onSave({ title: next })} /></header>;
  // A note is written right here, name and all.
  if (part.type === "note") return <NoteDocument className="pkt-writing" id={part.itemId!} canEdit onChange={(doc) => { if (doc.title !== part.title) onRenamed(doc.title); }} />;
  return <>
    <header className="pkt-page__head"><small>{TYPE_NAME[part.type] || "File"}</small>
      <div className="pkt-page__title"><Field big label="Name" value={part.title} onSave={(next) => void onSave({ title: next })} />
        {part.type === "deck" || part.type === "grid" ? <ClusterButton size="compact" onClick={onOpen}><ClusterIcon name="pen" />Edit</ClusterButton> : part.itemId ? <ClusterIconButton size="compact" label="Open in new tab" onClick={() => void openItemInNewTab({ id: part.itemId!, title: part.title } as never)}><ClusterIcon name="arrow" /></ClusterIconButton> : null}</div>
      <Field lines label="A line about it" placeholder="Say what this is for (optional)" value={part.note} onSave={(next) => void onSave({ note: next })} />
      {part.kind === "link" ? <Field label="Address" value={part.url || ""} onSave={(next) => void onSave({ url: next })} /> : null}</header>
    <div className="pkt-body" data-type={part.type}><PacketPartBody base={`${base}/read`} draft part={part} canDownload={false} canAnswer={false} /></div>
  </>;
}

function CoverEditor({ draft, onSave }: { draft: PacketDraft; onSave: (settings: PacketSettings) => Promise<void> }) {
  const { packet, settings } = draft, [choosing, setChoosing] = useState(false), [sharing, setSharing] = useState(false);
  // Held here while there's nobody in it yet: an audience of no one isn't something to save.
  const [audience, setAudience] = useState<StudioAudience>(settings.audience), [outside, setOutside] = useState(settings.outside);
  useEffect(() => setAudience(settings.audience), [JSON.stringify(settings.audience)]);
  useEffect(() => setOutside(settings.outside), [JSON.stringify(settings.outside)]);
  const aim = (next: StudioAudience) => { setAudience(next); if (next.mode === "all" || next.targets.length) void onSave({ audience: next }); };
  const invite = (next: typeof outside) => { setOutside(next); if (next.mode !== "include" || next.targets.length) void onSave({ outside: next }); };
  const color = packet.cover.color || KINDS[packet.kind].color;
  return <div className="pkt-front" data-editing>
    <div className="pkt-front__cover">
      <LibraryPacketCover title={packet.title} kind={packet.kind} color={packet.cover.color} itemId={packet.cover.itemId} />
      <div className="pkt-swatches" role="group" aria-label="Cover">{COVER_COLORS.map((value) => <button key={value} type="button" aria-label={`Color ${value}`} aria-pressed={!packet.cover.itemId && color.toLowerCase() === value} style={{ background: value }} onClick={() => void onSave({ coverColor: value, coverItemId: null })} />)}
        <button type="button" className="pkt-swatches__picture" aria-label="Use a picture" title="Use a picture" aria-pressed={Boolean(packet.cover.itemId)} onClick={() => setChoosing(true)}><ClusterIcon name="image" /></button></div>
    </div>
    <div className="pkt-front__side">
      <Field big label="Name" value={packet.title} onSave={(title) => { if (title.trim()) void onSave({ title: title.trim() }); }} />
      <Field lines label="What it's about" placeholder="What's this for? (optional)" value={packet.description} onSave={(description) => void onSave({ description })} />
      <dl className="pkt-settings">
        <div><dt>Kind</dt><dd><ClusterSelect ariaLabel="Kind" value={packet.kind} onChange={(kind) => void onSave({ kind: kind as typeof packet.kind })} options={PACKET_KINDS.map((kind) => ({ value: kind, label: KINDS[kind].label }))} /></dd></div>
        <div><dt>Studio</dt><dd><ClusterSelect ariaLabel="Who in the studio" value={audience.mode} onChange={(mode) => aim({ mode: mode as StudioAudience["mode"], targets: mode === "all" ? [] : audience.targets })} options={[{ value: "all", label: "Everyone" }, { value: "include", label: "Only" }, { value: "exclude", label: "Everyone except" }]} />
          {audience.mode === "all" ? null : <AudienceField label="Teams, roles, projects and people" kinds={["department", "team", "role", "project", "user"]} value={audience.targets} onChange={(targets) => aim({ ...audience, targets: targets as StudioAudience["targets"] })} />}</dd></div>
        <div><dt>Clients</dt><dd><ClusterSelect ariaLabel="Clients and contractors" value={outside.mode} onChange={(mode) => invite({ mode: mode as typeof outside.mode, targets: mode === "include" ? outside.targets : [] })} options={[{ value: "none", label: "None" }, { value: "include", label: "Only" }, { value: "all", label: "All clients and contractors" }]} />
          {outside.mode === "include" ? <AudienceField label="Clients and projects" kinds={["user", "project"]} outside value={outside.targets} onChange={(targets) => invite({ ...outside, targets: targets as typeof outside.targets })} /> : null}</dd></div>
        <div><dt>Link</dt><dd><ClusterButton size="compact" onClick={() => setSharing(true)}><ClusterIcon name="link" />Share link</ClusterButton></dd></div>
        <div data-group><dt>Required</dt><dd><ClusterToggle aria-label="Required" checked={settings.required} onCheckedChange={(required) => void onSave({ required })} /></dd></div>
        {settings.required ? <>
          <div><dt>Starts for</dt><dd><ClusterSelect ariaLabel="Starts for" value={settings.startsFor} onChange={(startsFor) => void onSave({ startsFor: startsFor as typeof settings.startsFor })} options={[{ value: "everyone", label: "Everyone it's for" }, { value: "new", label: "New people only", meta: "When they join, change role or join the project" }]} /></dd></div>
          <div><dt>Due after</dt><dd><ClusterSelect ariaLabel="Due after" value={String(settings.dueDays ?? "")} onChange={(value) => void onSave({ dueDays: value ? Number(value) : null })} options={withOwn(DUE, settings.dueDays)} /></dd></div>
          <div><dt>Repeats</dt><dd><ClusterSelect ariaLabel="Repeats" value={String(settings.recertifyDays ?? "")} onChange={(value) => void onSave({ recertifyDays: value ? Number(value) : null })} options={withOwn(REPEATS, settings.recertifyDays)} /></dd></div>
          <div><dt>Keep on record</dt><dd><ClusterToggle aria-label="Keep on their personnel record" checked={settings.recordCompletion} onCheckedChange={(recordCompletion) => void onSave({ recordCompletion })} /></dd></div>
        </> : null}
      </dl>
    </div>
    {choosing ? <ItemPicker filesOnly accept="image/*" title="Cover picture" action="Use" onClose={() => setChoosing(false)} onChoose={(items) => { setChoosing(false); if (items[0]?.library) void onSave({ coverItemId: items[0].library.id }); }} /> : null}
    {sharing ? <ShareDialog itemId={packet.id} onClose={() => setSharing(false)} /> : null}
  </div>;
}

function PolicyPicker({ onClose, onChoose }: { onClose: () => void; onChoose: (policyId: string) => void }) {
  const [policies, setPolicies] = useState<Array<{ policy: { id: string; title: string }; version: { versionLabel: string } }> | null>(null);
  useEffect(() => { void queryApi<{ policies: Array<{ policy: { id: string; title: string }; version: { versionLabel: string } }> }>("/api/studio-policies/required", { staleMs: 10_000, tags: ["policies"] }).then((result) => setPolicies(result.policies)).catch(() => setPolicies([])); }, []);
  return <ClusterModal open onClose={onClose} className="modal panel pkt-dialog" ariaLabel="Add a policy">
    <header><h2>Policy to sign</h2><ClusterIconButton label="Close" onClick={onClose}><ClusterIcon name="close" /></ClusterIconButton></header>
    {policies?.length ? <ul className="pkt-pick">{policies.map(({ policy, version }) => <li key={policy.id}><button type="button" onClick={() => onChoose(policy.id)}><ClusterIcon name="pen" /><span>{policy.title}</span><small>{version.versionLabel}</small></button></li>)}</ul> : policies ? <p className="pkt-body__empty">No policies are published. Write one in Studio settings, under Forms and policies.</p> : null}
  </ClusterModal>;
}
