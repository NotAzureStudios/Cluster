/** vCard 3.0/4.0 in and out: the fields Contacts keeps, nothing more. */
type Entry = { label: string; value: string };
export type VCardContact = { name: string; company: string; role: string; emails: Entry[]; phones: Entry[]; website: string; address: string; birthday: string; notes: string };

const escape = (value: string) => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
const unescape = (value: string) => value.replace(/\\([nN,;\\])/g, (_, char: string) => (char === "n" || char === "N" ? "\n" : char));
/** Splits on separators that aren't escaped. */
const split = (value: string, separator: string) => value.split(new RegExp(`(?<!\\\\)${separator === ";" ? ";" : ","}`));
const LABELS: Record<string, string> = { cell: "Mobile", mobile: "Mobile", iphone: "Mobile", work: "Work", home: "Home", main: "Main", fax: "Fax", pager: "Pager", other: "Other", internet: "" };

function labelFrom(params: string[]) {
  // TYPE=CELL, TYPE="work,voice", or a bare CELL from vCard 2.1.
  for (const param of params) {
    for (const type of param.slice(param.indexOf("=") + 1).replace(/"/g, "").split(",")) {
      const label = LABELS[type.toLowerCase()];
      if (label) return label;
    }
  }
  return "";
}

function birthdayFrom(value: string) {
  const compact = value.trim().replace(/T.*$/, "");
  let match = compact.match(/^(\d{4})-?(\d{2})-?(\d{2})$/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  match = compact.match(/^--(\d{2})-?(\d{2})$/);
  return match ? `--${match[1]}-${match[2]}` : "";
}

export function contactsFromVCard(text: string): VCardContact[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const contacts: VCardContact[] = [];
  let card: (VCardContact & { structured: string }) | null = null;
  for (const line of lines) {
    if (/^BEGIN:VCARD$/i.test(line.trim())) { card = { name: "", company: "", role: "", emails: [], phones: [], website: "", address: "", birthday: "", notes: "", structured: "" }; continue; }
    if (/^END:VCARD$/i.test(line.trim())) {
      if (card) {
        const { structured, ...rest } = card;
        const name = rest.name || structured || rest.company || rest.emails[0]?.value || "";
        if (name) contacts.push({ ...rest, name: name.slice(0, 160) });
      }
      card = null;
      continue;
    }
    if (!card) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const [rawKey, ...params] = line.slice(0, colon).split(";");
    const key = rawKey.replace(/^item\d+\./i, "").toUpperCase();
    const value = line.slice(colon + 1);
    if (key === "FN") card.name = unescape(value).trim();
    else if (key === "N") {
      const [family = "", given = "", middle = "", prefix = "", suffix = ""] = split(value, ";").map(unescape);
      card.structured = [prefix, given, middle, family, suffix].map((part) => part.trim()).filter(Boolean).join(" ");
    } else if (key === "ORG") card.company = split(value, ";").map(unescape).filter(Boolean).join(", ").trim();
    else if (key === "TITLE") card.role = unescape(value).trim();
    else if (key === "EMAIL" && value.trim() && card.emails.length < 8) card.emails.push({ label: labelFrom(params), value: unescape(value).trim().slice(0, 200) });
    else if (key === "TEL" && value.trim() && card.phones.length < 8) card.phones.push({ label: labelFrom(params), value: unescape(value).replace(/^tel:/i, "").trim().slice(0, 200) });
    else if (key === "URL" && !card.website) card.website = unescape(value).trim().slice(0, 400);
    else if (key === "ADR" && !card.address) {
      const [, , street = "", city = "", region = "", postal = "", country = ""] = split(value, ";").map(unescape);
      card.address = [street, [city, region, postal].map((part) => part.trim()).filter(Boolean).join(" "), country].map((part) => part.trim()).filter(Boolean).join("\n").slice(0, 600);
    } else if (key === "BDAY") card.birthday = birthdayFrom(value);
    else if (key === "NOTE") card.notes = unescape(value).slice(0, 10_000);
  }
  return contacts;
}

const TYPES: Record<string, string> = { Mobile: "CELL", Work: "WORK", Home: "HOME", Main: "MAIN", Fax: "FAX", Pager: "PAGER", Other: "OTHER" };
const typed = (label: string) => (TYPES[label] ? `;TYPE=${TYPES[label]}` : "");

export function contactToVCard(contact: VCardContact) {
  const parts = contact.name.trim().split(/\s+/);
  const family = parts.length > 1 ? parts.pop()! : "";
  const lines = [
    "BEGIN:VCARD", "VERSION:3.0",
    `FN:${escape(contact.name)}`,
    `N:${escape(family)};${escape(parts.join(" "))};;;`,
    contact.company && `ORG:${escape(contact.company)}`,
    contact.role && `TITLE:${escape(contact.role)}`,
    ...contact.emails.map((entry) => `EMAIL;TYPE=INTERNET${typed(entry.label)}:${escape(entry.value)}`),
    ...contact.phones.map((entry) => `TEL${typed(entry.label)}:${escape(entry.value)}`),
    contact.website && `URL:${escape(contact.website)}`,
    contact.address && `ADR:;;${escape(contact.address.replace(/\n/g, ", "))};;;;`,
    contact.birthday && `BDAY:${contact.birthday}`,
    contact.notes && `NOTE:${escape(contact.notes)}`,
    "END:VCARD",
  ].filter(Boolean) as string[];
  return `${lines.join("\r\n")}\r\n`;
}
