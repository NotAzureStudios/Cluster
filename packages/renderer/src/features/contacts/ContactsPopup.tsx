import { useRef } from "react";
import { ClusterFloatingSurface } from "../../components/ClusterFloatingSurface";
import { ClusterIcon } from "../../components/ClusterIcon";
import { useToolAccess } from "../../core/use-tool-access";
import { openClusterWorkNavigation } from "../workflow/work-navigation";
import { ContactsPage, type Contact } from "./ContactsPage";

/** The Contacts button in a chat, and the pop-up it opens. */
export function ContactsButton({ open, openId, onOpenChange, onSend }: { open: boolean; openId?: string | null; onOpenChange: (open: boolean) => void; onSend?: (contact: Contact) => void }) {
  const button = useRef<HTMLButtonElement | null>(null);
  if (!useToolAccess("contacts")) return null;
  return <>
    <button ref={button} type="button" className="chat__head-btn" aria-label="Contacts" title="Contacts" aria-haspopup="dialog" aria-expanded={open} onClick={() => onOpenChange(!open)}><ClusterIcon name="book" /></button>
    <ClusterFloatingSurface open={open} anchorRef={button} label="Contacts" placement="bottom-end" autoFocus="first" onDismiss={() => onOpenChange(false)} className="contacts-popup">
      <ContactsPage popup={{ openId, onSend: onSend ? (contact) => { onSend(contact); onOpenChange(false); } : undefined, onExpand: () => { onOpenChange(false); openClusterWorkNavigation({ screen: "contacts" }); } }} />
    </ClusterFloatingSurface>
  </>;
}
