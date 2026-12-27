import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { canUseTool } from "../../core/permissions";
import { useSignedInPerson } from "../../core/use-tool-access";
import { acceptPatterns } from "../../core/upload-source";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSelect } from "../../components/ClusterSelect";
import { PersonPicture } from "../../components/PersonAvatar";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { LibraryCardPicture } from "../library/LibraryCardPicture";
import { LibraryItemGlyph } from "../library/LibraryIcons";
import { folderStyle } from "../library/library-ui";
import type { LibraryItem } from "../library/library-types";
import { FILE_SECTIONS, ITEM_SECTIONS, PLACES, isFilePlace, loadFiles, loadPlace, pickFromLibrary, pickKey, type PickGroup, type PickPlace, type PickSort, type PickedItem } from "./pick-data";
import "./item-picker.css";

export type ItemPickerProps = {
  title: string;
  /** What the button says. */
  action: string;
  /** Only Library files, optionally only some kinds (an input's accept list). */
  filesOnly?: boolean;
  accept?: string;
  multiple?: boolean;
  max?: number;
  /** Already added: shown ticked, and can't be picked again. */
  added?: Array<{ kind: string; id: string }>;
  onChoose: (items: PickedItem[]) => void | Promise<void>;
  onClose: () => void;
};

const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* only a convenience */ } };
const SORTS: Array<{ value: PickSort; label: string }> = [{ value: "updated-desc", label: "Newest" }, { value: "title-asc", label: "Name" }, { value: "size-desc", label: "Largest" }];

/**
 * Pick things from Cluster: projects, boards, notes, people and the rest each
 * have their own list, and Library files open in a small file browser.
 */
export default function ItemPicker({ title, action, filesOnly = false, accept, multiple = false, max = 100, added = [], onChoose, onClose }: ItemPickerProps) {
  const patterns = useMemo(() => acceptPatterns(accept), [accept]);
  const me = useSignedInPerson();
  const sections = useMemo(() => (filesOnly ? FILE_SECTIONS : ITEM_SECTIONS)
    .map((section) => section.filter((place) => !me || canUseTool(me, PLACES[place].tool, "view"))).filter((section) => section.length), [filesOnly, me]);
  const available = useMemo(() => sections.flat(), [sections]);

  const placeKey = filesOnly ? "cluster.picker.files-place" : "cluster.picker.place";
  const [place, setPlace] = useState<PickPlace>(() => { const last = read(placeKey) as PickPlace | null; return last && (filesOnly ? FILE_SECTIONS : ITEM_SECTIONS).flat().includes(last) ? last : "recent"; });
  useEffect(() => { if (me && available.length && !available.includes(place)) setPlace(available[0]!); }, [me, available, place]);
  const [path, setPath] = useState<Array<{ id: string; title: string }>>([]);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PickSort>("updated-desc");
  const [list, setList] = useState(() => read("cluster.picker.view") === "list");
  const [groups, setGroups] = useState<PickGroup[] | null>(null);
  const [files, setFiles] = useState<{ items: LibraryItem[]; next: string | null } | null>(null);
  const [chosen, setChosen] = useState<PickedItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const results = useRef<HTMLDivElement | null>(null);
  const search = query.trim();
  const folder = path[path.length - 1] || null;
  const browsing = filesOnly || isFilePlace(place);
  const taken = useMemo(() => new Set(added.map(pickKey)), [added]);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    const timer = window.setTimeout(() => {
      const failed = (reason: unknown) => { if (!controller.signal.aborted) { setError(reason instanceof Error ? reason.message : "That didn't load."); setGroups([]); setFiles({ items: [], next: null }); } };
      if (browsing) void loadFiles({ place, folderId: folder?.id || null, query: search, sort, patterns, filesOnly }, controller.signal).then((page) => { if (!controller.signal.aborted) setFiles(page); }).catch(failed);
      else void loadPlace(place, search, available, controller.signal).then((value) => { if (!controller.signal.aborted) setGroups(value); }).catch(failed);
    }, search ? 200 : 0);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [place, folder?.id, search, sort, patterns, filesOnly, browsing, available]);

  function go(next: PickPlace) { setPlace(next); setPath([]); setQuery(""); setGroups(null); setFiles(null); write(placeKey, next); }
  function openFolder(item: { id: string; title: string }) { setPath([...path, item]); setQuery(""); setFiles(null); }
  function upTo(depth: number) { setPath(path.slice(0, depth)); setQuery(""); setFiles(null); }

  const isChosen = (item: PickedItem) => chosen.some((entry) => pickKey(entry) === pickKey(item));
  function toggle(item: PickedItem) {
    if (taken.has(pickKey(item))) return;
    if (!multiple) setChosen([item]);
    else if (isChosen(item)) setChosen(chosen.filter((entry) => pickKey(entry) !== pickKey(item)));
    else if (chosen.length < max) setChosen([...chosen, item]);
    else setError(`Up to ${max} at once.`);
  }
  async function use(items: PickedItem[]) {
    if (!items.length || busy) return;
    setBusy(true); setError("");
    try { await onChoose(items); } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't work."); }
    setBusy(false);
  }
  const pickNow = (item: PickedItem) => { if (!taken.has(pickKey(item))) void use(multiple ? [...chosen.filter((entry) => pickKey(entry) !== pickKey(item)), item] : [item]); };

  async function more() {
    if (!files?.next) return;
    try {
      const page = await loadFiles({ place, folderId: folder?.id || null, query: search, sort, patterns, filesOnly, cursor: files.next });
      const seen = new Set(files.items.map((item) => item.id));
      setFiles({ items: [...files.items, ...page.items.filter((item) => !seen.has(item.id))], next: page.next });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't load."); }
  }

  /** Arrow keys move by where things are on screen; Backspace leaves a folder. */
  function onKeys(event: ReactKeyboardEvent<HTMLElement>) {
    const target = event.target as HTMLElement;
    const typing = target.tagName === "INPUT";
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void use(chosen); return; }
    const options = [...(results.current?.querySelectorAll<HTMLElement>("[data-pick]") || [])];
    if (typing) {
      if (event.key === "ArrowDown" && options[0]) { event.preventDefault(); options[0].focus(); }
      if (event.key === "Enter" && search && options[0]) { event.preventDefault(); options[0].click(); }
      return;
    }
    if (event.key === "Backspace" && path.length) { event.preventDefault(); upTo(path.length - 1); return; }
    const at = options.indexOf(target);
    if (at < 0 || !event.key.startsWith("Arrow")) return;
    event.preventDefault();
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") { options[at + (event.key === "ArrowRight" ? 1 : -1)]?.focus(); return; }
    const from = target.getBoundingClientRect(), down = event.key === "ArrowDown";
    const next = options.map((node) => ({ node, box: node.getBoundingClientRect() })).filter(({ box }) => down ? box.top >= from.bottom - 4 : box.bottom <= from.top + 4)
      .sort((a, b) => Math.abs(a.box.top - from.top) - Math.abs(b.box.top - from.top) || Math.abs(a.box.left - from.left) - Math.abs(b.box.left - from.left))[0]?.node;
    if (next) next.focus();
    else if (!down) event.currentTarget.querySelector<HTMLInputElement>(".ipk__search input")?.focus();
  }

  const state = (item: PickedItem) => taken.has(pickKey(item)) ? "added" : isChosen(item) ? "chosen" : undefined;
  const tick = (item: PickedItem) => state(item) ? <span className="ipk__tick" aria-hidden="true"><ClusterIcon name="check" /></span> : null;
  const row = (item: PickedItem) => <button key={pickKey(item)} type="button" role="option" data-pick="" data-state={state(item)} aria-selected={Boolean(state(item))} aria-disabled={taken.has(pickKey(item)) || undefined} className="ipk__row" onClick={() => toggle(item)} onDoubleClick={() => pickNow(item)}>
    <Mark item={item} /><span><strong>{item.title}</strong>{item.detail ? <small>{item.detail}</small> : null}</span>{tick(item)}
  </button>;
  const folders = files?.items.filter((item) => item.type === "folder") || [];
  const loose = files?.items.filter((item) => item.type !== "folder") || [];
  // Sending a folder is possible where any item is; opening it stays the plain click.
  const folderRow = (item: LibraryItem) => { const picked = pickFromLibrary(item); return <div key={item.id} className="ipk__folder" data-state={state(picked)}>
    <button type="button" data-pick="" style={folderStyle(item)} onClick={() => openFolder(item)}><LibraryItemGlyph item={item} size={22} /><span><strong>{item.title}</strong><small>{item.childCount ? `${item.childCount} ${item.childCount === 1 ? "item" : "items"}` : "Empty"}</small></span></button>
    {filesOnly ? <ClusterIcon name="chevron-right" /> : <button type="button" className="ipk__pick" aria-label={`Pick the folder ${item.title}`} aria-pressed={Boolean(state(picked))} title="Pick this folder" onClick={() => toggle(picked)}><ClusterIcon name={state(picked) ? "check" : "plus"} /></button>}
  </div>; };
  const loading = browsing ? files === null : groups === null;
  const empty = !loading && !error && (browsing ? !files!.items.length : !groups!.some((group) => group.rows.length));
  const here = folder?.title || (place === "recent" && !filesOnly ? "everything" : filesOnly && !folder ? "the Library" : PLACES[place].label);

  return <ClusterModal open onClose={onClose} busy={busy} className="modal panel ipk" ariaLabel={title} dialogProps={{ onKeyDown: onKeys }}>
    <header className="ipk__head">
      <h2>{title}</h2>
      <ClusterSearchField className="ipk__search" value={query} onChange={(event) => setQuery(event.target.value)} onClear={() => setQuery("")} placeholder={`Search ${here}`} aria-label={`Search ${here}`} autoFocus />
      <ClusterIconButton label="Close" onClick={onClose} disabled={busy}><ClusterIcon name="close" /></ClusterIconButton>
    </header>
    <nav className="ipk__rail" aria-label="Where to look">{sections.map((section, index) => <div key={index}>
      {!filesOnly && isFilePlace(section[0]!) ? <h3>Files</h3> : null}
      {section.map((entry) => <button key={entry} type="button" aria-current={entry === place ? "true" : undefined} onClick={() => go(entry)}><ClusterIcon name={PLACES[entry].icon} /><span>{PLACES[entry].label}</span></button>)}
    </div>)}</nav>
    <div className="ipk__main">
      {browsing ? <div className="ipk__bar">
        {path.length ? <button type="button" className="ipk__up" aria-label="Up a folder" title="Up (Backspace)" onClick={() => upTo(path.length - 1)}><ClusterIcon name="chevron-left" /></button> : null}
        <ol className="ipk__path" aria-label="Folder">
          <li><button type="button" aria-current={!path.length ? "location" : undefined} onClick={() => upTo(0)}>{PLACES[place].label}</button></li>
          {path.map((crumb, index) => <li key={crumb.id}><ClusterIcon name="chevron-right" /><button type="button" aria-current={index === path.length - 1 ? "location" : undefined} onClick={() => upTo(index + 1)}>{crumb.title}</button></li>)}
        </ol>
        <ClusterSelect ariaLabel="Sort" value={sort} onChange={(value) => { setSort(value as PickSort); }} options={SORTS} />
        <button type="button" className="ipk__view" aria-label={list ? "Show as pictures" : "Show as a list"} title={list ? "Pictures" : "List"} onClick={() => { setList(!list); write("cluster.picker.view", list ? "grid" : "list"); }}><ClusterIcon name={list ? "grid" : "list"} /></button>
      </div> : null}
      {error ? <p className="ipk__error" role="alert">{error}</p> : null}
      <div ref={results} className="ipk__results" role="listbox" aria-multiselectable={multiple || undefined} aria-label={PLACES[place].label} aria-busy={loading}>
        {loading ? <p className="ipk__empty">Loading…</p> : empty ? <p className="ipk__empty">{search ? `Nothing matches “${search}”` : "Nothing here yet"}</p> : null}
        {browsing ? <>
          {folders.length ? <div className="ipk__rows">{folders.map(folderRow)}</div> : null}
          {loose.length ? list ? <div className="ipk__rows ipk__rows--wide">{loose.map((item) => row(pickFromLibrary(item)))}</div>
            : <div className="ipk__tiles">{loose.map((item) => { const picked = pickFromLibrary(item); return <button key={item.id} type="button" role="option" data-pick="" data-state={state(picked)} aria-selected={Boolean(state(picked))} aria-disabled={taken.has(pickKey(picked)) || undefined} className="ipk__tile" title={item.title} onClick={() => toggle(picked)} onDoubleClick={() => pickNow(picked)}>
              <span className="ipk__picture"><LibraryCardPicture item={item} glyph={34} /></span><strong>{item.title}</strong><small>{picked.detail}</small>{tick(picked)}
            </button>; })}</div> : null}
          {files?.next ? <ClusterButton size="compact" variant="quiet" onClick={() => void more()}>Show more</ClusterButton> : null}
        </> : groups?.map((group) => <section key={group.key}>
          {group.label ? <h3>{group.project ? <ResourceIdentityMark iconId={group.project.iconId} projectId={group.project.id} projectType={group.project.projectType} accentColor={group.project.color} label={group.label} /> : null}{group.label}</h3> : null}
          <div className="ipk__rows">{group.rows.map(row)}</div>
        </section>)}
      </div>
    </div>
    <footer className="ipk__foot">
      <div className="ipk__chosen">{chosen.map((item) => <button key={pickKey(item)} type="button" title="Remove" aria-label={`Remove ${item.title}`} onClick={() => setChosen(chosen.filter((entry) => pickKey(entry) !== pickKey(item)))}><span>{item.title}</span><ClusterIcon name="close" /></button>)}</div>
      <ClusterButton variant="quiet" onClick={onClose} disabled={busy}>Cancel</ClusterButton>
      <ClusterButton variant="primary" busy={busy} disabled={!chosen.length} onClick={() => void use(chosen)}>{chosen.length > 1 ? `${action} ${chosen.length}` : action}</ClusterButton>
    </footer>
  </ClusterModal>;
}

function Mark({ item }: { item: PickedItem }) {
  if (item.kind === "user") return <span className="ipk__mark ipk__mark--person"><PersonPicture userId={item.id} name={item.title} imageUrl={item.avatarUrl} /></span>;
  if (item.kind === "project" && item.project) return <span className="ipk__mark"><ResourceIdentityMark iconId={item.project.iconId} projectId={item.project.id} projectType={item.project.projectType} accentColor={item.project.color} label={item.title} /></span>;
  if (item.library && (item.kind === "library" || item.kind === "packet")) return <span className="ipk__mark"><LibraryItemGlyph item={item.library} size={20} /></span>;
  return <span className="ipk__mark"><ClusterIcon name={PLACES[item.kind === "library" ? "files" : item.kind].icon} /></span>;
}
