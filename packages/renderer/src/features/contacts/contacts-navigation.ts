/** Opening a contact from elsewhere (a chat message or search). */
export const CONTACT_OPEN_EVENT = "cluster:contact-open";
let pending: string | null = null;

export function openContact(id: string) {
  pending = id;
  window.dispatchEvent(new CustomEvent(CONTACT_OPEN_EVENT));
}

export function takePendingContact() {
  const id = pending;
  pending = null;
  return id;
}
