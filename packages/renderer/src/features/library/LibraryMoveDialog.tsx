import { useMemo, useState, type CSSProperties } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { LibraryGlyph } from "./LibraryIcons";
import type { LibraryItem } from "./library-types";
import "./library-move-dialog.css";
import { ClusterSearchField } from "../../components/ClusterSearchField";

type Node = { folder: PickerFolder; depth: number };

type PickerFolder = Pick<LibraryItem, "id" | "title" | "parentId" | "folderColor" | "folderIcon">;

/** Move items into a folder. */
export function LibraryMoveDialog({ items, folders, onMove, onClose }: { items: LibraryItem[]; folders: LibraryItem[]; onMove: (parentId: string | null) => void; onClose: () => void }) {
  return <LibraryFolderPicker title={`Move ${items.length === 1 ? items[0].title : `${items.length} items`}`} actionLabel="Move" items={items} folders={folders} allowRoot onPick={onMove} onClose={onClose} />;
}

/** Pick a folder: searchable tree, current location marked, invalid targets disabled. */
export function LibraryFolderPicker({ title, actionLabel, items = [], folders, allowRoot = false, disabledIds, onPick, onClose }: {
  title: string; actionLabel: string; items?: Array<Pick<LibraryItem, "id" | "type" | "parentId">>; folders: PickerFolder[]; allowRoot?: boolean;
  disabledIds?: ReadonlyMap<string, string>; onPick: (folderId: string | null) => void; onClose: () => void;
}) {
  const onMove = onPick;
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  const moving = new Set(items.map((item) => item.id));
  const currentParents = new Set(items.map((item) => item.parentId || null));
  const children = useMemo(() => {
    const map = new Map<string | null, PickerFolder[]>();
    for (const folder of folders) {
      const key = folder.parentId && folders.some((entry) => entry.id === folder.parentId) ? folder.parentId : null;
      map.set(key, [...(map.get(key) || []), folder]);
    }
    for (const list of map.values()) list.sort((a, b) => a.title.localeCompare(b.title));
    return map;
  }, [folders]);
  // A folder can't move into itself or anything inside it.
  const blocked = useMemo(() => {
    const out = new Set<string>();
    const walk = (id: string) => { out.add(id); for (const child of children.get(id) || []) walk(child.id); };
    for (const item of items) if (item.type === "folder") walk(item.id);
    return out;
  }, [items, children]);
  const rows = useMemo(() => {
    const out: Node[] = [];
    const needle = query.trim().toLowerCase();
    const walk = (parent: string | null, depth: number) => {
      for (const folder of children.get(parent) || []) {
        if (!needle || folder.title.toLowerCase().includes(needle)) out.push({ folder, depth: needle ? 0 : depth });
        walk(folder.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }, [children, query]);
  const disabledReason = (id: string | null) => (id && disabledIds?.get(id)) || (items.length && currentParents.size === 1 && currentParents.has(id) ? "Current location" : id && (blocked.has(id) || moving.has(id)) ? "Can't move into itself" : "");
  const choose = target === undefined ? undefined : target;
  return <ClusterModal open onClose={onClose} className="modal panel lib-move" ariaLabel={title}>
    <header className="lib-move__head"><strong>{title}</strong></header>
    <ClusterSearchField className="lib-move__search" inputClassName="cl-bare" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a folder" aria-label="Find a folder" />
    <div className="lib-move__list" role="listbox" aria-label="Destination folder">
      {!query && allowRoot ? <button type="button" role="option" aria-selected={choose === null} disabled={Boolean(disabledReason(null))} className="lib-move__row" onClick={() => setTarget(null)} onDoubleClick={() => !disabledReason(null) && onMove(null)}>
        <ClusterIcon name="library" /><span>Library</span>{disabledReason(null) ? <small>{disabledReason(null)}</small> : null}
      </button> : null}
      {rows.map(({ folder, depth }) => {
        const reason = disabledReason(folder.id);
        return <button key={folder.id} type="button" role="option" aria-selected={choose === folder.id} disabled={Boolean(reason)} className="lib-move__row" style={{ paddingLeft: 12 + depth * 16 }}
          onClick={() => setTarget(folder.id)} onDoubleClick={() => !reason && onMove(folder.id)}>
          <span className="lib-move__glyph" style={{ "--library-folder-color": folder.folderColor || "#7aa8ff" } as CSSProperties}><LibraryGlyph icon={folder.folderIcon || "folder"} size={16} label="" /></span>
          <span>{folder.title}</span>{reason ? <small>{reason}</small> : null}
        </button>;
      })}
      {query && !rows.length ? <p className="lib-move__empty">No folders match.</p> : null}
    </div>
    <footer className="lib-move__foot">
      <ClusterButton variant="quiet" onClick={onClose}>Cancel</ClusterButton>
      <ClusterButton variant="primary" disabled={choose === undefined} onClick={() => choose !== undefined && onMove(choose)}>{actionLabel}</ClusterButton>
    </footer>
  </ClusterModal>;
}
