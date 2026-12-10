// The Packets editor: no requests for a remembered Packet that no longer exists,
// one Publish sheet, and a confirmed Withdraw.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const ui = readFileSync(new URL("../../packages/renderer/src/features/packets/PacketsPage.tsx", import.meta.url), "utf8");
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

check("release reads only run for a Packet in the loaded list", ui.includes("if (!activePacketId || !activePacket) return () => { cancelled = true; };"));
check("a stale saved selection falls back to the first Packet", /if \(!loading && packets\.length && activePacketId && !activePacket\) setActivePacketId\(packets\[0\]\.id\)/.test(ui));
check("one Publish sheet replaces the row of Publish buttons", ui.includes("function openPublish()") && !ui.includes("Publish + text notes") && !ui.includes("Publish + PDF text"));
check("notes publish as text or PDF, never both", /publishOptions\.notes === "text", publishOptions\.notes === "pdf"/.test(ui));
check("the watermark only applies to PDFs and images", /publishOptions\.notes === "pdf" \|\| publishOptions\.sourcePdf \|\| publishOptions\.images \?/.test(ui));
check("an already published version gets the next one suggested", ui.includes("function nextVersion(") && ui.includes("PACKET_RELEASE_EXISTS"));
check("withdrawing a release asks for a reason and REVOKE RELEASE", ui.includes('revokeConfirmation !== "REVOKE RELEASE"') && ui.includes("revokeReason.trim().length < 10"));
check("authors get Contents, Releases and People", ui.includes('{ value: "contents"') && ui.includes('{ value: "releases"') && ui.includes('{ value: "people"'));

check("notes open and edit inside the packet", /activeItem\.type === "note" \? <div className="packet-preview-body-v248 pk-note"><NoteDocument/.test(ui));
check("New makes notes, forms and links in the packet's folder, and files drop in", ui.includes("parentId: packetId") && ui.includes("<LibraryDropZone folderId={activePacket.id}"));
check("a form in the packet can become its completion form", ui.includes("function useAsCompletionForm(") && ui.includes('completionMode: "form", completionFormId: item.originRef!'));
console.log(`\n${passed} packets editor checks passed.`);
