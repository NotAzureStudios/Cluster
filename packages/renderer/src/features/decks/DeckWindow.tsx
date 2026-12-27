import { createPortal } from "react-dom";
import { DeckEditor } from "./DeckEditor";

/** A deck opened full-window, from the Library, a packet or its own tab. */
export function DeckWindow({ id, canEdit, autoFocusTitle = false, closeLabel = "Back", onClose, onDelete }: {
  id: string; canEdit: boolean; autoFocusTitle?: boolean; closeLabel?: string; onClose: () => void; onDelete?: () => void;
}) {
  return createPortal(<div id={`deck-window-${id}`} className="library-deck-window" role="dialog" aria-modal="true" aria-label="Deck">
    <DeckEditor key={id} id={id} canEdit={canEdit} autoFocusTitle={autoFocusTitle} closeLabel={closeLabel} onClose={onClose} onDelete={onDelete} />
  </div>, document.body);
}
