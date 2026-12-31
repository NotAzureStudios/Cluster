import { createHash } from "node:crypto";
import path from "node:path";
import { deckMediaRefs, parseDeckDocument, parseGridDocument, rejectNoteSuggestions } from "@cluster/shared";
import { libraryFileRoot } from "../../core/data-layout.js";
import { readableContent, readableDeck } from "../library/readable-content.js";
import { validateManagedDerivativePath } from "../library/library-derivative-file-safety.js";

export type PacketFile = { id: string; title: string; path: string; fileName: string; fileStore: string; originalName: string | null; mimeType: string | null; extension: string | null; sizeBytes: number | null; checksum: string | null };
/** A part as readers get it. Published ones come from the database, drafts are built on the spot. */
export type FrozenPart = {
  partId: string; position: number; kind: string; type: string; title: string; note: string; hash: string; content: string | null; look: string | null; url: string | null;
  libraryItemId: string | null; policyId: string | null; fileName: string | null; fileStore: string | null; originalName: string | null; mimeType: string | null; extension: string | null; sizeBytes: number | null; checksum: string | null;
};
export type PartProblem = { partId: string; title: string; reason: string };
type Deps = { prisma: any; noteLive: any; gridLive: any };

const TEXTY = ["note", "deck", "grid"];
export const PACKET_ITEM_TYPES = ["note", "deck", "grid", "board", "whiteboard", "form", "file", "folder", "link", "youtube-video", "youtube-playlist"];
const HIDDEN = ["confidential", "restricted"];
const gone = (status: unknown) => ["trashed", "archived", "destroyed"].includes(String(status));
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
/** The migration writes the same thing in SQL, so it can't change shape. */
const hashOf = (type: string, checksum: unknown, url: unknown, id: unknown, content: string) => sha([type, checksum || "", url || "", id || "", content].join("\n"));
const fileOf = (item: any) => ({ fileName: item.fileName || null, fileStore: item.fileStore || null, originalName: item.originalName || null, mimeType: item.mimeType || null, extension: item.extension || null, sizeBytes: item.sizeBytes ?? null, checksum: item.checksumSha256 || null });

/** Uploads keep their file name; on a page it reads better with spaces. */
const shownTitle = (item: any) => item?.type === "file" ? String(item.title || "").replace(/_+/g, " ").trim() : item?.title;

/** Why an item can't be read through a packet, or null when it can. */
export async function packetItemProblem(prisma: any, item: any): Promise<string | null> {
  if (!item || gone(item.status)) return "It's in the trash.";
  if (!PACKET_ITEM_TYPES.includes(item.type)) return "Packets can't show this kind of item.";
  if (HIDDEN.includes(String(item.classification || ""))) return "It's confidential.";
  if (["data-export", "data-export-root", "packets-root", "packet"].includes(String(item.source || ""))) return "Packets can't show this kind of item.";
  if (item.type === "file" && !item.fileName) return "Its file is missing.";
  if (item.type === "form" && !(item.originRef && await prisma.studioFormVersion.findFirst({ where: { formId: item.originRef, status: "published", form: { status: "active" } }, select: { id: true } }))) return "The form isn't published.";
  if (await prisma.personnelRecordAttachment.findFirst({ where: { libraryItemId: item.id }, select: { id: true } })) return "It belongs to someone's personnel record.";
  return null;
}

/** What's in a folder, with folders inside it, as a flat list of files. */
async function folderFiles(prisma: any, rootId: string): Promise<PacketFile[]> {
  const files: PacketFile[] = [];
  let level = [{ id: rootId, path: "" }];
  for (let depth = 0; level.length && depth < 12 && files.length < 1000; depth += 1) {
    const paths = new Map(level.map((folder) => [folder.id, folder.path]));
    const rows = await prisma.libraryItem.findMany({ where: { parentId: { in: [...paths.keys()] }, type: { in: ["file", "folder"] }, status: { notIn: ["trashed", "archived", "destroyed"] }, classification: { notIn: HIDDEN }, personnelRecordAttachments: { none: {} } }, orderBy: { title: "asc" }, take: 2000 });
    level = [];
    for (const row of rows) {
      const at = paths.get(row.parentId) || "";
      if (row.type === "folder") level.push({ id: row.id, path: `${at}${row.title}/` });
      else if (row.fileName && files.length < 1000) files.push({ id: row.id, title: row.title, path: at, ...fileOf(row), fileName: row.fileName, fileStore: row.fileStore || "library" });
    }
  }
  return files;
}

/** One part as it is right now, or why it can't be shown. */
export async function freezePart(deps: Deps, part: any): Promise<FrozenPart | PartProblem> {
  const { prisma } = deps;
  const none = { content: null, look: null, url: null, libraryItemId: null, policyId: null, fileName: null, fileStore: null, originalName: null, mimeType: null, extension: null, sizeBytes: null, checksum: null };
  const base = { partId: part.id, position: part.position, kind: part.kind, title: part.title, note: part.note };
  if (part.kind === "section") return { ...base, ...none, type: "section", hash: "" };
  if (part.kind === "link") return { ...base, ...none, type: "link", title: part.title || String(part.url).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""), url: part.url, hash: hashOf("link", "", part.url, "", "") };
  if (part.kind === "policy") {
    const policy = await prisma.studioPolicy.findUnique({ where: { id: part.policyId || "" }, select: { id: true, title: true, status: true, versions: { where: { status: "published" }, take: 1, select: { id: true } } } });
    if (!policy || policy.status !== "active" || !policy.versions.length) return { partId: part.id, title: part.title || policy?.title || "Policy", reason: "The policy isn't published." };
    return { ...base, ...none, type: "policy", title: part.title || policy.title, policyId: policy.id, hash: hashOf("policy", "", "", policy.id, "") };
  }
  const item = part.item || await prisma.libraryItem.findUnique({ where: { id: part.libraryItemId || "" } });
  const title = part.title || shownTitle(item) || "Item", problem = await packetItemProblem(prisma, item);
  if (problem) return { partId: part.id, title, reason: problem };
  const type = item.type.startsWith("youtube-") ? "link" : item.type;
  let content = "", look: string | null = null, live = title;
  // Boards, whiteboards and folders are drawn from what they hold right now; notes, decks and grids from their text.
  if (type === "note") { const note = await deps.noteLive.open(item.id); content = rejectNoteSuggestions(note?.text ?? item.body ?? ""); look = note ? JSON.stringify(note.style) : null; live = part.title || note?.title || title; }
  else if (type === "deck") content = item.body || "";
  else if (type === "grid") content = JSON.stringify((await deps.gridLive.read(item.id))?.doc || null);
  else if (type === "folder") content = JSON.stringify(await folderFiles(prisma, item.id));
  else if (type === "board" || type === "whiteboard") content = JSON.stringify(await readableContent(deps, item));
  // A grid is compared by what it was saved as, the same text the migration had.
  const compared = type === "grid" ? item.body || "" : content;
  return { ...base, ...none, type, title: live, hash: hashOf(item.type, item.checksumSha256, item.externalUrl, item.id, compared), content: TEXTY.includes(type) || content ? content : null, look, url: item.externalUrl || null, libraryItemId: item.id, ...fileOf(item) };
}
export const isProblem = (value: FrozenPart | PartProblem): value is PartProblem => "reason" in value;

/** What a reader's page draws for a part. */
export async function partContent(deps: Deps, part: FrozenPart) {
  const read = () => { try { return JSON.parse(part.content || "null"); } catch { return null; } };
  if (part.type === "note") return { text: part.content || "", look: part.look ? JSON.parse(part.look) : null };
  if (part.type === "deck") return { deck: readableDeck(parseDeckDocument(part.content || "")) };
  if (part.type === "grid") return { grid: parseGridDocument(part.content || "") };
  if (part.type === "board" || part.type === "whiteboard") return read() || {};
  if (part.type === "folder") return { files: ((read() || []) as PacketFile[]).map(({ fileName: _name, fileStore: _store, checksum: _sum, ...file }) => file) };
  return {};
}

/** Pictures and videos placed in a note or on a slide: only those, by id. */
export function partMediaIds(part: FrozenPart): string[] {
  if (part.type === "note") return [...(part.content || "").matchAll(/\(library:([A-Za-z0-9_-]{8,128})\)/g)].map((match) => match[1]!);
  if (part.type === "deck") return deckMediaRefs(readableDeck(parseDeckDocument(part.content || ""))).map((ref) => ref.replace(/^library:/, ""));
  return [];
}

/** Where a published file is on disk. Replacing a file in the Library keeps the old one as a version, so the copy people were given still opens. */
export async function packetFilePath(prisma: any, layout: any, file: { fileName: string | null; fileStore: string | null; checksum: string | null }, itemId: string | null) {
  const places: Array<{ fileName: string; fileStore: string | null }> = [];
  const item = itemId ? await prisma.libraryItem.findUnique({ where: { id: itemId }, select: { fileName: true, fileStore: true, checksumSha256: true } }) : null;
  if (item?.fileName && item.checksumSha256 === file.checksum) places.push(item);
  if (file.fileName) places.push({ fileName: file.fileName, fileStore: file.fileStore });
  for (const place of places) {
    const root = libraryFileRoot(layout, place), found = await validateManagedDerivativePath(root, path.resolve(root, place.fileName)).catch(() => null);
    if (found) return found;
  }
  return null;
}
