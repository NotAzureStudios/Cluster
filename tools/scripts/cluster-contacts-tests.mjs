// Contacts: shared or private address book, vCard in and out, and contacts in chat.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const policy = await import("../../apps/server/src/domains/access/request-policy.ts");
const { contactsFromVCard, contactToVCard } = await import("../../apps/server/src/domains/contacts/vcard.ts");
const routes = read("../../apps/server/src/domains/contacts/contacts-routes.ts");
const migration = read("../../apps/server/prisma/migrations/20261210190000_contacts/migration.sql");
const schema = read("../../apps/server/prisma/schema.prisma");
const storage = read("../../apps/server/src/core/storage-migrations.ts");
const manifest = read("../../packages/shared/src/cluster-manifest.ts");
const toolSettings = read("../../packages/shared/src/tool-settings-contract.ts");
const authorization = read("../../apps/server/src/domains/access/authorization.ts");
const chatObjects = read("../../apps/server/src/domains/chat/chat-objects.ts");
const chatUi = read("../../packages/renderer/src/features/chat/ChatComposer.tsx");
const page = read("../../packages/renderer/src/features/contacts/ContactsPage.tsx");
const css = read("../../packages/renderer/src/features/contacts/contacts.css");
const navigation = read("../../packages/renderer/src/features/workflow/resource-navigation.ts");
const sidebar = read("../../packages/renderer/src/features/application/modules/ApplicationSidebar.tsx");
const app = read("../../packages/renderer/src/features/application/ClusterApplication.tsx");

let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("contacts are a table", /CREATE TABLE "Contact"/.test(migration) && /"shared" BOOLEAN NOT NULL DEFAULT false/.test(migration) && /model Contact \{/.test(schema));
check("contacts are their own tool a studio can turn off", /contacts: \{ label: "Contacts"[^\n]*adminConfigurable: true/.test(manifest) && /contacts: \{ enabled: "contactsEnabled", allowShared: "contactsAllowShared" \}/.test(toolSettings));
check("members can add contacts, viewers can read them, externals can't", /DEFAULT_MEMBER_TOOL_PERMISSIONS[^\n]*\n[^\n]*contacts: "edit"/.test(authorization) && /DEFAULT_VIEWER_TOOL_PERMISSIONS[^\n]*\n[^\n]*contacts: "view"/.test(authorization) && /EXTERNAL_COLLABORATOR_TOOL_PERMISSIONS[^\n]*\n[^\n]*contacts: "none"/.test(authorization));
check("contact routes need the Contacts tool, to edit for changes", policy.requestCapabilityForPath("/api/contacts") === "contacts" && policy.requestCapabilityForPath("/api/contacts/abc/vcard") === "contacts");
check("you see your own contacts and shared ones while sharing is on", /\{ OR: \[\{ ownerId: user\.id \}, \{ shared: true \}\] \} : \{ ownerId: user\.id \}/.test(routes));
check("a contact sent to you in a chat opens for you", /objects: \{ contains: JSON\.stringify\(\{ kind: "contact", id \}\) \}, conversation: \{ participants: \{ some: \{ userId: user\.id \} \} \}/.test(routes));
check("only whoever added a contact deletes it or changes who sees it", /canDelete: row\.ownerId === user\.id \|\| manages\(user\)/.test(routes) && /Only the person who added it can change who sees it/.test(routes));
check("a PATCH leaves out what it doesn't change", /const patchSchema = z\.object\(fields\)\.partial\(\);/.test(routes) && !/fields = \{[^}]*\.default\(/.test(routes));
check("contacts can be shared in chat", /"user", "contact", "ticket", "video", "build", "event"\] as const/.test(chatObjects) && /if \(ref\.kind === "contact"\) return deps\.canSeeContact\(ref\.id\)/.test(chatObjects) && chatUi.includes("<ItemPicker ") && read("../../packages/renderer/src/features/picker/pick-data.ts").includes("/api/contacts?"));
check("a shared contact opens in Contacts", /kind === "contact"\) return \{ screen: "contacts", inspectScope: "contact", inspectId: id \}/.test(navigation) && /target\.screen === "contacts" && target\.inspectScope === "contact"/.test(app) && /\["people", "contacts"\]/.test(sidebar) && /canOpenScreen\(user, "contacts"\)/.test(app));
check("someone sent a contact can keep a private copy", page.includes("Add to my contacts") && /\/api\/contacts\/:id\/copy/.test(routes));
check("contacts styles don't collide with toasts (.ct)", !/^\.ct[\s{.:]/m.test(css) && !/className="ct"/.test(page));

const [card, bare] = contactsFromVCard("BEGIN:VCARD\r\nVERSION:3.0\r\nN:Rivera;Sam;;;\r\nFN:Sam Rivera\r\nORG:Northwind Audio\r\nTITLE:Sound designer\r\nitem1.EMAIL;type=INTERNET;type=WORK:sam@northwind.example\r\nTEL;type=CELL;type=VOICE:+1 555 010 2000\r\nADR;TYPE=WORK:;;12 Harbor St;Portland;OR;97201;USA\r\nBDAY:19900412\r\nNOTE:Met at GDC\\, booth 4\r\nPHOTO;ENCODING=b:AAAA\r\n BBBB\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:2.1\r\nN:;Jo;;;\r\nTEL;CELL:555\r\nEND:VCARD\r\n");
check("vCards import name, company, title, labelled phones and emails", card.name === "Sam Rivera" && card.company === "Northwind Audio" && card.role === "Sound designer" && card.phones[0].label === "Mobile" && card.emails[0].label === "Work");
check("vCards import address, birthday and escaped notes", card.address === "12 Harbor St\nPortland OR 97201\nUSA" && card.birthday === "1990-04-12" && card.notes === "Met at GDC, booth 4");
check("a vCard 2.1 card with only a structured name still imports", bare.name === "Jo" && bare.phones[0].label === "Mobile");
const again = contactsFromVCard(contactToVCard(card))[0];
check("export round-trips", again.name === card.name && again.company === card.company && again.phones[0].value === card.phones[0].value && again.notes === card.notes && again.birthday === card.birthday);

console.log(`${passed} contacts checks passed.`);
