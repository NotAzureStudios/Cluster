import { useEffect, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterModal } from "../../components/ClusterModal";
import { formatBytes, formatDate } from "./library-ui";
import { LibraryItemGlyph } from "./LibraryIcons";
import type { LibraryItem } from "./library-types";

type Group = { checksumSha256: string; sizeBytes: number; wastedBytes: number; items: Array<LibraryItem & { path?: Array<{ id: string; title: string }> }> };

/** Same file uploaded more than once: keep one, trash the rest. */
export function LibraryDuplicatesDialog({ onClose, onOpen, onChanged }: { onClose: () => void; onOpen: (item: LibraryItem) => void; onChanged: () => void }) {
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [wasted, setWasted] = useState(0);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = () => api<{ groups: Group[]; wastedBytes: number }>("/api/library/duplicates").then((result) => { setGroups(result.groups); setWasted(result.wastedBytes); }).catch((reason) => setError(reason instanceof Error ? reason.message : "Couldn't look for duplicates."));
  useEffect(() => { void load(); }, []);

  async function trash(items: LibraryItem[]) {
    setBusy(items.map((item) => item.id).join(","));
    setError("");
    try {
      await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: items.map((item) => item.id), action: "trash", expectedRevisions: Object.fromEntries(items.map((item) => [item.id, Number(item.revision || 0)])) }) });
      await load();
      onChanged();
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Couldn't move to Trash."); }
    finally { setBusy(""); }
  }

  return <ClusterModal open onClose={onClose} className="modal panel lib-dupes" ariaLabel="Duplicate files">
    <header className="lib-dupes__head"><div><h2>Duplicates</h2><span>{groups === null ? "Looking…" : groups.length ? `${groups.length} ${groups.length === 1 ? "file" : "files"} with copies · ${formatBytes(wasted)} to free` : "No duplicates"}</span></div><ClusterButton variant="quiet" size="compact" onClick={onClose}>Done</ClusterButton></header>
    {error ? <p className="pj-work__error" role="alert">{error}</p> : null}
    <div className="lib-dupes__list">{(groups || []).map((group) => <section key={group.checksumSha256} className="lib-dupes__group">
      <header><b>{group.items[0].title}</b><span>{group.items.length} copies · {formatBytes(group.sizeBytes)} each</span>
        <ClusterButton size="compact" variant="secondary" busy={busy === group.items.slice(1).map((item) => item.id).join(",")} onClick={() => void trash(group.items.slice(1))} title="Keep the oldest copy and move the others to Trash">Keep oldest</ClusterButton></header>
      {group.items.map((item, index) => <div key={item.id} className="lib-dupes__row">
        <LibraryItemGlyph item={item} size={18} />
        <button type="button" className="lib-dupes__name" onClick={() => onOpen(item)}><b>{item.title}{index === 0 ? <em>Oldest</em> : null}</b><small>{["Library", ...(item.path || []).map((part) => part.title)].join(" › ")} · {formatDate(item.createdAt)}</small></button>
        <ClusterButton size="compact" variant="quiet" busy={busy === item.id} onClick={() => void trash([item])}>Trash</ClusterButton>
      </div>)}
    </section>)}</div>
  </ClusterModal>;
}
