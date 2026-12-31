import { ContactOutside } from "../portal/ContactOutside";
import { openClusterMenu } from "../../components/cluster-menu-service";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { copyClusterText } from "../../core/clipboard";
import { useEffect, useMemo, useRef, useState } from "react";
import { API_URL, api } from "../../core/api";
import { showToast } from "../../core/toasts";
import { downloadAuthenticatedClusterFile } from "../../core/browser-download-transfers";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterModal } from "../../components/ClusterModal";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { ClusterToggle } from "../../components/ClusterToggle";
import { CONTACT_OPEN_EVENT, takePendingContact } from "./contacts-navigation";
import "./contacts.css";

type Entry = { label: string; value: string };
export type Contact = {
  id: string; name: string; company: string; role: string; emails: Entry[]; phones: Entry[];
  website: string; address: string; birthday: string; notes: string;
  shared: boolean; owner: { id: string; name: string }; mine: boolean; canEdit: boolean; canDelete: boolean;
};
type Draft = Omit<Contact, "id" | "owner" | "mine" | "canEdit" | "canDelete">;
type Scope = "all" | "shared" | "mine";

const PHONE_LABELS = ["Mobile", "Work", "Home", "Main", "Other"];
const EMAIL_LABELS = ["Work", "Home", "Other"];
const EMPTY: Draft = { name: "", company: "", role: "", emails: [], phones: [], website: "", address: "", birthday: "", notes: "", shared: false };
const failed = (error: unknown) => (error instanceof Error ? error.message : "Request failed.");
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]!.toUpperCase()).join("") || "?";
const subtitle = (contact: Pick<Contact, "role" | "company">) => [contact.role, contact.company].filter(Boolean).join(" · ");
const websiteHref = (value: string) => (/^https?:\/\//i.test(value) ? value : `https://${value}`);

function birthdayText(value: string) {
  const match = value.match(/^(\d{4}|-)-(\d{2})-(\d{2})$/);
  if (!match) return "";
  const date = new Date(Date.UTC(match[1] === "-" ? 2000 : Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return date.toLocaleDateString(undefined, { month: "long", day: "numeric", ...(match[1] === "-" ? {} : { year: "numeric" }), timeZone: "UTC" });
}

/** Contacts in a pop-up: one narrow column, the list or one card. */
export type ContactsPopup = { openId?: string | null; onSend?: (contact: Contact) => void; onExpand: () => void };

/** Contacts: people outside the studio. Private to whoever adds them, or shared with the studio. */
export function ContactsPage({ popup }: { popup?: ContactsPopup }) {
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [sharing, setSharing] = useState(true);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [selected, setSelected] = useState<Contact | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; draft: Draft } | null>(null);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  async function load() {
    try {
      const value = await api<{ contacts: Contact[]; sharing: boolean }>(`/api/contacts?${new URLSearchParams({ q: query.trim(), scope })}`);
      setContacts(value.contacts);
      setSharing(value.sharing);
      setError("");
    } catch (reason) { setError(failed(reason)); setContacts([]); }
  }
  useEffect(() => { const timer = window.setTimeout(() => void load(), query ? 180 : 0); return () => window.clearTimeout(timer); }, [query, scope]);

  /** Open one contact: from the list, or one sent in a chat that isn't in the list. */
  async function open(id: string) {
    try { setSelected((await api<{ contact: Contact }>(`/api/contacts/${encodeURIComponent(id)}`)).contact); }
    catch (reason) { showToast({ tone: "warning", title: "Contact unavailable", message: failed(reason) }); }
  }
  useEffect(() => { if (popup?.openId) void open(popup.openId); }, [popup?.openId]);
  useEffect(() => {
    if (popup) return;
    // From elsewhere in Cluster, or from a link.
    const take = () => { const id = takePendingContact() || /^contact:(.+)$/.exec(new URLSearchParams(window.location.search).get("inspect") || "")?.[1]; if (id) void open(id); };
    take();
    window.addEventListener(CONTACT_OPEN_EVENT, take);
    return () => window.removeEventListener(CONTACT_OPEN_EVENT, take);
  }, []);

  const groups = useMemo(() => {
    const map = new Map<string, Contact[]>();
    for (const contact of contacts || []) {
      const letter = /^[a-z]/i.test(contact.name) ? contact.name[0]!.toUpperCase() : "#";
      map.set(letter, [...(map.get(letter) || []), contact]);
    }
    return [...map.entries()].sort(([a], [b]) => (a === "#" ? 1 : b === "#" ? -1 : a.localeCompare(b)));
  }, [contacts]);

  async function save() {
    if (!editing) return;
    const { id, draft } = editing;
    const body = { ...draft, phones: draft.phones.filter((entry) => entry.value.trim()), emails: draft.emails.filter((entry) => entry.value.trim()) };
    try {
      const { contact } = await api<{ contact: Contact }>(id ? `/api/contacts/${encodeURIComponent(id)}` : "/api/contacts", { method: id ? "PATCH" : "POST", body: JSON.stringify(body) });
      setEditing(null);
      setSelected(contact);
      await load();
    } catch (reason) { showToast({ tone: "danger", title: "Couldn't save the contact", message: failed(reason) }); }
  }

  async function remove(contact: Contact) {
    if (!window.confirm(`Delete ${contact.name}?${contact.shared ? " It's shared, so it goes for everyone." : ""}`)) return;
    try {
      await api(`/api/contacts/${encodeURIComponent(contact.id)}`, { method: "DELETE" });
      setSelected(null);
      await load();
    } catch (reason) { showToast({ tone: "danger", title: "Couldn't delete the contact", message: failed(reason) }); }
  }

  async function setShared(contact: Contact, shared: boolean) {
    try {
      setSelected((await api<{ contact: Contact }>(`/api/contacts/${encodeURIComponent(contact.id)}`, { method: "PATCH", body: JSON.stringify({ shared }) })).contact);
      await load();
    } catch (reason) { showToast({ tone: "danger", title: "Couldn't change who sees it", message: failed(reason) }); }
  }

  async function keepCopy(contact: Contact) {
    try {
      const { contact: copy } = await api<{ contact: Contact }>(`/api/contacts/${encodeURIComponent(contact.id)}/copy`, { method: "POST", body: "{}" });
      setSelected(copy);
      await load();
      showToast({ tone: "success", title: "Added to your contacts", message: copy.name });
    } catch (reason) { showToast({ tone: "danger", title: "Couldn't add the contact", message: failed(reason) }); }
  }

  async function importFile(file: File) {
    try {
      const { imported } = await api<{ imported: number }>("/api/contacts/import", { method: "POST", body: JSON.stringify({ text: await file.text() }) });
      showToast({ tone: "success", title: `Imported ${imported} contact${imported === 1 ? "" : "s"}`, message: "Private to you. Share any of them from its card." });
      await load();
    } catch (reason) { showToast({ tone: "danger", title: "Couldn't import that file", message: failed(reason) }); }
  }

  const edit = (contact: Contact) => { const { id, owner: _owner, mine: _mine, canEdit: _canEdit, canDelete: _canDelete, ...draft } = contact; setSelected(contact); setEditing({ id, draft }); };
  const contactMenu = (contact: Contact): ClusterActionMenuItem[] => {
    const phone = contact.phones[0]?.value, email = contact.emails[0]?.value;
    return [
      ...(email ? [{ id: "email", label: "Email", icon: "mail", quick: true, onSelect: () => { window.location.href = `mailto:${email}`; } } as ClusterActionMenuItem] : []),
      ...(phone ? [{ id: "call", label: "Call", icon: "phone", quick: true, onSelect: () => { window.location.href = `tel:${phone.replace(/[^\d+]/g, "")}`; } } as ClusterActionMenuItem] : []),
      ...(contact.canEdit ? [{ id: "edit", label: "Edit", icon: "pen", quick: true, onSelect: () => edit(contact) } as ClusterActionMenuItem] : []),
      { id: "export", label: "Export", icon: "download", quick: true, onSelect: () => exportCard(contact) },
      ...(contact.canDelete ? [{ id: "delete", label: "Delete", icon: "trash", quick: true, danger: true, onSelect: () => remove(contact) } as ClusterActionMenuItem] : []),
      ...(popup?.onSend ? [{ id: "send", label: "Send in this chat", icon: "comment", onSelect: () => popup.onSend!(contact) } as ClusterActionMenuItem] : []),
      { id: "open", label: "Open", icon: "chevron-right", onSelect: () => setSelected(contact) },
      ...(email ? [{ id: "copy-email", label: "Copy email", icon: "copy", onSelect: () => copyClusterText(email).then(() => undefined) } as ClusterActionMenuItem] : []),
      ...(phone ? [{ id: "copy-phone", label: "Copy phone", icon: "copy", onSelect: () => copyClusterText(phone).then(() => undefined) } as ClusterActionMenuItem] : []),
      ...(contact.website ? [{ id: "website", label: "Open website", icon: "globe", onSelect: () => void window.open(websiteHref(contact.website), "_blank", "noopener,noreferrer") } as ClusterActionMenuItem] : []),
      ...(contact.mine && sharing ? [{ id: "share", label: contact.shared ? "Make private" : "Share with the studio", icon: contact.shared ? "lock" : "users", separatorBefore: true, onSelect: () => setShared(contact, !contact.shared) } as ClusterActionMenuItem] : []),
    ];
  };
  const exportCard = (contact: Contact) => void downloadAuthenticatedClusterFile({ url: `${API_URL}/api/contacts/${encodeURIComponent(contact.id)}/vcard`, fileName: `${contact.name}.vcf` })
    .catch((reason) => showToast({ tone: "danger", title: "Download failed", message: failed(reason) }));

  return <div className={`contacts${popup ? " contacts--popup" : ""}`}>
    <aside className="contacts__list" aria-label="Contacts">
      <header className="contacts__list-head">
        <h1>Contacts</h1>
        {popup ? <ClusterButton variant="quiet" size="compact" aria-label="Open in People" title="Open in People" onClick={popup.onExpand}><ClusterIcon name="fullscreen" /></ClusterButton>
          : <ClusterButton variant="quiet" size="compact" aria-label="Import a .vcf file" title="Import .vcf" onClick={() => fileInput.current?.click()}><ClusterIcon name="upload" /></ClusterButton>}
        <ClusterButton variant="quiet" size="compact" aria-label="New contact" title="New contact" onClick={() => setEditing({ id: null, draft: { ...EMPTY, phones: [{ label: "Mobile", value: "" }], emails: [{ label: "Work", value: "" }] } })}><ClusterIcon name="plus" /></ClusterButton>
        <input ref={fileInput} type="file" accept=".vcf,text/vcard,text/x-vcard" hidden onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ""; if (file) void importFile(file); }} />
      </header>
      <ClusterSearchField value={query} placeholder="Search" aria-label="Search contacts" onChange={(event) => setQuery(event.target.value)} onClear={() => setQuery("")} />
      {sharing ? <ClusterSegmentedControl label="Show" value={scope} onChange={setScope} options={[{ value: "all", label: "All" }, { value: "shared", label: "Shared" }, { value: "mine", label: "Mine" }]} /> : null}
      <div className="contacts__rows">
        {contacts === null ? <p className="contacts__note">Loading…</p>
          : error ? <p className="contacts__note">{error}</p>
          : !contacts.length ? <p className="contacts__note">{query ? "No matches" : "No contacts yet"}</p>
          : groups.map(([letter, rows]) => <section key={letter}>
            <h2>{letter}</h2>
            {rows.map((contact) => <button key={contact.id} type="button" className={`contacts__row${selected?.id === contact.id ? " is-active" : ""}`} onClick={() => setSelected(contact)} onContextMenu={(event) => openClusterMenu(event, contact.name, contactMenu(contact))}>
              <span className="contacts__avatar" aria-hidden="true">{initials(contact.name)}</span>
              <span><strong>{contact.name}</strong>{subtitle(contact) ? <small>{subtitle(contact)}</small> : null}</span>
              {!contact.shared ? <ClusterIcon name="lock" aria-label="Private" /> : null}
            </button>)}
          </section>)}
      </div>
    </aside>

    <main className="contacts__card">
      {!selected ? <p className="contacts__empty">{contacts?.length ? "Select a contact" : "Add people outside the studio: clients, vendors, talent, press."}</p> : <ContactCard
        contact={selected} sharing={sharing} onBack={() => setSelected(null)}
        onEdit={() => edit(selected)}
        onDelete={() => void remove(selected)} onShare={(shared) => void setShared(selected, shared)}
        onExport={() => exportCard(selected)} onSend={popup?.onSend ? () => popup.onSend!(selected) : undefined} onKeep={() => void keepCopy(selected)} />}
    </main>

    {editing ? <ContactEditor value={editing.draft} isNew={!editing.id} sharing={sharing} canShare={!editing.id || Boolean(selected?.canDelete)}
      onChange={(draft) => setEditing({ ...editing, draft })} onCancel={() => setEditing(null)} onSave={() => void save()} /> : null}
  </div>;
}

function ContactCard({ contact, sharing, onBack, onEdit, onDelete, onShare, onExport, onSend, onKeep }: { contact: Contact; sharing: boolean; onBack: () => void; onEdit: () => void; onDelete: () => void; onShare: (shared: boolean) => void; onExport: () => void; onSend?: () => void; onKeep: () => void }) {
  const phone = contact.phones[0]?.value;
  const email = contact.emails[0]?.value;
  // Sent in a chat: not yours and not in the shared list.
  const sentToYou = !contact.mine && !(contact.shared && sharing);
  return <article className="contacts__detail">
    <header>
      <button type="button" className="contacts__back" onClick={onBack}><ClusterIcon name="chevron-left" />Contacts</button>
      <span className="contacts__avatar contacts__avatar--large" aria-hidden="true">{initials(contact.name)}</span>
      <h2>{contact.name}</h2>
      {subtitle(contact) ? <p>{subtitle(contact)}</p> : null}
      <nav className="contacts__quick" aria-label="Contact">
        {phone ? <a href={`tel:${phone.replace(/[^\d+]/g, "")}`}><ClusterIcon name="phone" /><span>Call</span></a> : null}
        {email ? <a href={`mailto:${email}`}><ClusterIcon name="mail" /><span>Email</span></a> : null}
        {contact.website ? <a href={websiteHref(contact.website)} target="_blank" rel="noreferrer"><ClusterIcon name="globe" /><span>Website</span></a> : null}
        {onSend ? <button type="button" onClick={onSend}><ClusterIcon name="comment" /><span>Send</span></button> : null}
        <button type="button" onClick={onExport}><ClusterIcon name="download" /><span>Export</span></button>
      </nav>
    </header>
    <dl className="contacts__fields">
      {contact.phones.map((entry, index) => <div key={`p${index}`}><dt>{entry.label || "Phone"}</dt><dd><a href={`tel:${entry.value.replace(/[^\d+]/g, "")}`}>{entry.value}</a></dd></div>)}
      {contact.emails.map((entry, index) => <div key={`e${index}`}><dt>{entry.label || "Email"}</dt><dd><a href={`mailto:${entry.value}`}>{entry.value}</a></dd></div>)}
      {contact.website ? <div><dt>Website</dt><dd><a href={websiteHref(contact.website)} target="_blank" rel="noreferrer">{contact.website}</a></dd></div> : null}
      {contact.address ? <div><dt>Address</dt><dd className="contacts__pre">{contact.address}</dd></div> : null}
      {birthdayText(contact.birthday) ? <div><dt>Birthday</dt><dd>{birthdayText(contact.birthday)}</dd></div> : null}
      {contact.notes ? <div><dt>Notes</dt><dd className="contacts__pre">{contact.notes}</dd></div> : null}
    </dl>
    {sentToYou ? null : <ContactOutside contactId={contact.id} />}
    <footer className="contacts__foot">
      {sentToYou ? <span>Sent to you by chat · added by {contact.owner.name}</span>
        : contact.mine && sharing ? <ClusterToggle checked={contact.shared} onCheckedChange={onShare} label="Shared with the studio" description={contact.shared ? "Everyone can see and edit it." : "Only you can see it."} />
        : <span>{contact.shared ? `Shared · added by ${contact.owner.name}` : "Private · only you can see it"}</span>}
      <div>
        {sentToYou ? <ClusterButton variant="primary" size="compact" onClick={onKeep}><ClusterIcon name="plus" />Add to my contacts</ClusterButton> : null}
        {contact.canEdit && !sentToYou ? <ClusterButton size="compact" onClick={onEdit}>Edit</ClusterButton> : null}
        {contact.canDelete ? <ClusterButton variant="quiet" size="compact" aria-label={`Delete ${contact.name}`} title="Delete" onClick={onDelete}><ClusterIcon name="trash" /></ClusterButton> : null}
      </div>
    </footer>
  </article>;
}

function EntryList({ title, labels, entries, type, onChange }: { title: string; labels: string[]; entries: Entry[]; type: "tel" | "email"; onChange: (entries: Entry[]) => void }) {
  const set = (index: number, patch: Partial<Entry>) => onChange(entries.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
  return <fieldset className="contacts__entries">
    <legend>{title}</legend>
    {entries.map((entry, index) => <div key={index}>
      <select aria-label={`${title} label`} value={entry.label} onChange={(event) => set(index, { label: event.target.value })}>
        {[...new Set([...labels, entry.label].filter(Boolean))].map((label) => <option key={label} value={label}>{label}</option>)}
        <option value="">None</option>
      </select>
      <input type={type} value={entry.value} aria-label={title} placeholder={type === "tel" ? "Phone" : "Email"} onChange={(event) => set(index, { value: event.target.value })} />
      <button type="button" aria-label={`Remove ${entry.value || title}`} onClick={() => onChange(entries.filter((_, at) => at !== index))}><ClusterIcon name="minus" /></button>
    </div>)}
    {entries.length < 8 ? <button type="button" className="contacts__add" onClick={() => onChange([...entries, { label: labels[0]!, value: "" }])}><ClusterIcon name="plus" />Add {type === "tel" ? "phone" : "email"}</button> : null}
  </fieldset>;
}

function ContactEditor({ value, isNew, sharing, canShare, onChange, onCancel, onSave }: { value: Draft; isNew: boolean; sharing: boolean; canShare: boolean; onChange: (draft: Draft) => void; onCancel: () => void; onSave: () => void }) {
  const set = (patch: Partial<Draft>) => onChange({ ...value, ...patch });
  const yearless = value.birthday.startsWith("--");
  return <ClusterModal open onClose={onCancel} className="modal-card contacts__editor" ariaLabel={isNew ? "New contact" : `Edit ${value.name}`}>
    <form onSubmit={(event) => { event.preventDefault(); if (value.name.trim()) onSave(); }}>
      <header><h2>{isNew ? "New contact" : "Edit contact"}</h2></header>
      <div className="contacts__form">
        <label><span>Name</span><input autoFocus required value={value.name} onChange={(event) => set({ name: event.target.value })} /></label>
        <label><span>Company</span><input value={value.company} onChange={(event) => set({ company: event.target.value })} /></label>
        <label><span>Job title</span><input value={value.role} onChange={(event) => set({ role: event.target.value })} /></label>
        <EntryList title="Phone" labels={PHONE_LABELS} type="tel" entries={value.phones} onChange={(phones) => set({ phones })} />
        <EntryList title="Email" labels={EMAIL_LABELS} type="email" entries={value.emails} onChange={(emails) => set({ emails })} />
        <label><span>Website</span><input value={value.website} inputMode="url" onChange={(event) => set({ website: event.target.value })} /></label>
        <label><span>Address</span><textarea rows={3} value={value.address} onChange={(event) => set({ address: event.target.value })} /></label>
        <label><span>Birthday</span>{yearless
          ? <input value={value.birthday} pattern="--\d{2}-\d{2}" onChange={(event) => set({ birthday: event.target.value })} />
          : <input type="date" value={value.birthday} onChange={(event) => set({ birthday: event.target.value })} />}</label>
        <label><span>Notes</span><textarea rows={4} value={value.notes} onChange={(event) => set({ notes: event.target.value })} /></label>
        {sharing && canShare ? <ClusterToggle checked={value.shared} onCheckedChange={(shared) => set({ shared })} label="Share with the studio" description={value.shared ? "Everyone can see and edit it." : "Only you can see it."} /> : null}
      </div>
      <footer>
        <ClusterButton onClick={onCancel}>Cancel</ClusterButton>
        <ClusterButton variant="primary" type="submit" disabled={!value.name.trim()}>{isNew ? "Add" : "Save"}</ClusterButton>
      </footer>
    </form>
  </ClusterModal>;
}
