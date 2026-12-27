import { createPortal } from "react-dom";
import { GridEditor } from "./GridEditor";

/** A grid opened full-window, like a spreadsheet app, from the Library or a project. */
export function GridWindow({ id, canEdit, closeLabel = "Back", onClose, onDelete }: {
  id: string; canEdit: boolean; closeLabel?: string; onClose: () => void; onDelete?: () => void;
}) {
  return createPortal(<div id={`grid-window-${id}`} className="library-note-window grid-window" role="dialog" aria-modal="true" aria-label="Grid">
    <GridEditor key={id} id={id} canEdit={canEdit} closeLabel={closeLabel} onClose={onClose} onDelete={onDelete} />
  </div>, document.body);
}

/** Make a grid in the Library, in a folder when one is given. Returns the new item's id. */
export async function createGrid(api: <T>(path: string, options?: RequestInit) => Promise<T>, parentId?: string | null, projectId?: string | null, title = "Untitled grid") {
  const item = await api<{ id: string }>("/api/library", { method: "POST", body: JSON.stringify({ title, type: "grid", ...(parentId ? { parentId } : {}), ...(projectId ? { projectId } : {}) }) });
  return item.id;
}
