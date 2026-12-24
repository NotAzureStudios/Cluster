import { createPortal } from "react-dom";
import { NoteDocument } from "./NoteDocument";

/** A note opened full-window, like a document app, from the Library or a project. */
export function NoteWindow({ id, canEdit, autoFocusTitle = false, closeLabel = "Back", onClose, onDelete }: {
  id: string; canEdit: boolean; autoFocusTitle?: boolean; closeLabel?: string; onClose: () => void; onDelete?: () => void;
}) {
  return createPortal(<div id={`note-window-${id}`} className="library-note-window" role="dialog" aria-modal="true" aria-label="Note">
    <NoteDocument key={id} id={id} canEdit={canEdit} autoFocusTitle={autoFocusTitle} closeIcon="chevron-left" closeLabel={closeLabel} onClose={onClose} onDelete={onDelete} />
  </div>, document.body);
}
