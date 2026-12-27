import { api } from "../../core/api";
import { acceptsLibraryFile, libraryGroupFor } from "../../core/upload-source";
import type { ClusterIconName } from "../../components/ClusterIcon";
import type { ToolPermissionKey } from "../../core/permissions";
import type { LibraryItem } from "../library/library-types";
import { openItemUrl } from "../library/open-item";
import { clusterResourceNavigation } from "../workflow/resource-navigation";
import { clusterWorkPermalink } from "../workflow/work-actions";

export type PickedKind = "project" | "board" | "card" | "whiteboard" | "library" | "packet" | "user" | "contact";
export type PickProject = { id: string; name: string; iconId: string | null; projectType: string | null; color: string | null };
export type PickedItem = { kind: PickedKind; id: string; title: string; detail: string; projectId: string | null; boardId?: string; avatarUrl?: string | null; project?: PickProject | null; library?: LibraryItem };
export type PickPlace = "recent" | "project" | "board" | "whiteboard" | "card" | "note" | "deck" | "grid" | "form" | "packet" | "user" | "contact" | "files" | "projectFiles" | "favorites";
export type PickGroup = { key: string; label: string; project?: PickProject | null; rows: PickedItem[] };
export type PickSort = "updated-desc" | "title-asc" | "size-desc";

export const PLACES: Record<PickPlace, { label: string; one: string; icon: ClusterIconName; tool: ToolPermissionKey }> = {
  recent: { label: "Recent", one: "Recent", icon: "clock", tool: "library" },
  project: { label: "Projects", one: "Project", icon: "project", tool: "projects" },
  board: { label: "Boards", one: "Board", icon: "board", tool: "boards" },
  whiteboard: { label: "Whiteboards", one: "Whiteboard", icon: "whiteboard", tool: "whiteboards" },
  card: { label: "Cards", one: "Card", icon: "ticket", tool: "boards" },
  note: { label: "Notes", one: "Note", icon: "note", tool: "library" },
  deck: { label: "Decks", one: "Deck", icon: "pages", tool: "library" },
  grid: { label: "Grids", one: "Grid", icon: "grid", tool: "library" },
  form: { label: "Forms", one: "Form", icon: "list", tool: "library" },
  packet: { label: "Packets", one: "Packet", icon: "packet", tool: "packets" },
  user: { label: "People", one: "Person", icon: "users", tool: "inbox" },
  contact: { label: "Contacts", one: "Contact", icon: "book", tool: "contacts" },
  files: { label: "Library", one: "File", icon: "library", tool: "library" },
  projectFiles: { label: "Project files", one: "File", icon: "folder", tool: "library" },
  favorites: { label: "Favorites", one: "File", icon: "star", tool: "library" },
};
/** The address of a picked thing, for a link in a note. */
export function pickedItemUrl(item: PickedItem) {
  if (item.kind === "library") return openItemUrl(item.id);
  const target = clusterResourceNavigation({ kind: item.kind, id: item.id, projectId: item.projectId } as never);
  return target ? clusterWorkPermalink(item.boardId ? { ...target, boardId: item.boardId } : target) : window.location.origin;
}
/** The rail, in order. File places are the only ones when picking files. */
export const ITEM_SECTIONS: PickPlace[][] = [["recent"], ["project", "board", "whiteboard", "card"], ["note", "deck", "grid", "form", "packet"], ["user", "contact"], ["files", "projectFiles", "favorites"]];
export const FILE_SECTIONS: PickPlace[][] = [["recent", "files", "projectFiles", "favorites"]];
export const isFilePlace = (place: PickPlace) => place === "files" || place === "projectFiles" || place === "favorites";

export const pickKey = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;

const TYPE_LABEL: Record<string, string> = { board: "Board", whiteboard: "Whiteboard", note: "Note", deck: "Deck", grid: "Grid", form: "Form", folder: "Folder", palette: "Palette", link: "Link", reference: "Link", spec: "Note", decision: "Note" };

/** Boards and whiteboards in the Library are pointers; pick the real thing. */
export function pickFromLibrary(item: LibraryItem): PickedItem {
  const linked = (item.type === "board" || item.type === "whiteboard") && item.originRef;
  return {
    kind: linked ? item.type as "board" | "whiteboard" : "library", id: linked ? item.originRef! : item.id, title: item.title, projectId: item.projectId || null, library: item,
    detail: [item.type === "file" ? item.extension?.replace(/^\./, "").toUpperCase() || "File" : TYPE_LABEL[item.type] || "File", item.type === "file" ? fileSize(item.sizeBytes) : "", item.project?.name].filter(Boolean).join(" · "),
  };
}

export function fileSize(bytes?: number | null) {
  const value = Number(bytes || 0);
  if (!value) return "";
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

type Page = { items: LibraryItem[]; next: string | null };
async function library(params: Record<string, string>, signal?: AbortSignal): Promise<Page> {
  const result = await api<{ items: LibraryItem[]; pagination?: { cursor: string | null; hasMore: boolean } }>(`/api/library/workspace?${new URLSearchParams({ includeContext: "0", limit: "100", sort: "updated-desc", ...params })}`, { signal });
  return { items: result.items || [], next: result.pagination?.hasMore ? result.pagination.cursor : null };
}

export type FileQuery = { place: PickPlace; folderId: string | null; query: string; sort: PickSort; patterns: string[]; filesOnly: boolean; cursor?: string | null };

/** One folder (or a search inside it), folders first. */
export async function loadFiles({ place, folderId, query, sort, patterns, filesOnly, cursor }: FileQuery, signal?: AbortSignal): Promise<Page> {
  const where: Record<string, string> = query
    ? { q: query, section: "folder", ...(folderId ? { scope: "descendants", parentId: folderId } : { scope: "all" }), ...(filesOnly ? { type: "file", mimeGroup: libraryGroupFor(patterns) } : {}) }
    : folderId ? { section: "folder", scope: "folder", parentId: folderId }
      : place === "projectFiles" ? { section: "projects" }
        : place === "favorites" ? { section: "favorites" }
          : place === "recent" ? { section: "folder", scope: "all", ...(filesOnly ? { type: "file", mimeGroup: libraryGroupFor(patterns) } : {}) }
            : { section: "folder", scope: "folder", parentId: "root" };
  const page = await library({ ...where, sort, ...(cursor ? { cursor } : {}) }, signal);
  const items = page.items.filter((item) => item.type === "folder" ? place !== "recent" : !filesOnly || (item.type === "file" && Boolean(item.fileUrl) && acceptsLibraryFile(item, patterns)));
  return { ...page, items: [...items.filter((item) => item.type === "folder"), ...items.filter((item) => item.type !== "folder")] };
}

async function loadKind(place: PickPlace, query: string, signal?: AbortSignal): Promise<PickedItem[]> {
  const needle = query.toLowerCase();
  if (place === "project" || place === "board" || place === "whiteboard" || place === "card") {
    const { items } = await api<{ items: Array<{ kind: PickedKind; id: string; title: string; detail: string; boardId?: string; project: PickProject | null }> }>(`/api/pick?${new URLSearchParams({ kind: place, q: query })}`, { signal });
    return items.map((item) => ({ ...item, projectId: item.project?.id || null }));
  }
  if (place === "note" || place === "deck" || place === "grid" || place === "form") return (await library({ section: "folder", scope: "all", type: place, q: query }, signal)).items.map(pickFromLibrary).map((item) => ({ ...item, detail: item.library?.project?.name || "" }));
  if (place === "packet") return (await api<{ packets: LibraryItem[] }>("/api/packets", { signal })).packets.filter((item) => item.title.toLowerCase().includes(needle)).map((item) => ({ kind: "packet", id: item.id, title: item.title, detail: "", projectId: null, library: item }));
  if (place === "user") return (await api<{ people: Array<{ id: string; name: string; username: string; avatarUrl: string | null; type: string | null }> }>("/api/chat/people", { signal })).people
    .filter((person) => `${person.name} ${person.username}`.toLowerCase().includes(needle))
    .map((person) => ({ kind: "user", id: person.id, title: person.name, detail: person.type ? person.type.charAt(0).toUpperCase() + person.type.slice(1) : `@${person.username}`, projectId: null, avatarUrl: person.avatarUrl }));
  if (place === "contact") return (await api<{ contacts: Array<{ id: string; name: string; company: string; role: string }> }>(`/api/contacts?${new URLSearchParams({ q: query, limit: "100" })}`, { signal })).contacts
    .map((contact) => ({ kind: "contact", id: contact.id, title: contact.name, detail: [contact.role, contact.company].filter(Boolean).join(" · "), projectId: null }));
  return [];
}

/** Rows under the project they belong to, projects in the order they first appear. */
export function groupByProject(rows: PickedItem[]): PickGroup[] {
  const groups = new Map<string, PickGroup>();
  for (const row of rows) {
    const key = row.project?.id || "none";
    if (!groups.has(key)) groups.set(key, { key, label: row.project?.name || "No project", project: row.project, rows: [] });
    groups.get(key)!.rows.push(row);
  }
  return [...groups.values()].sort((a, b) => Number(a.key === "none") - Number(b.key === "none"));
}

/** What a place shows. Recent with a search looks everywhere, a few of each. */
export async function loadPlace(place: PickPlace, query: string, available: PickPlace[], signal?: AbortSignal): Promise<PickGroup[]> {
  if (place === "recent" && !query) {
    const page = await loadFiles({ place, folderId: null, query: "", sort: "updated-desc", patterns: [], filesOnly: false }, signal);
    return [{ key: "recent", label: "", rows: page.items.slice(0, 60).map(pickFromLibrary) }];
  }
  if (place === "recent") {
    const kinds = available.filter((entry) => entry !== "recent" && !isFilePlace(entry));
    const [files, ...lists] = await Promise.all([
      loadFiles({ place: "files", folderId: null, query, sort: "updated-desc", patterns: [], filesOnly: true }, signal).then((page) => page.items.map(pickFromLibrary)).catch(() => []),
      ...kinds.map((kind) => loadKind(kind, query, signal).catch(() => [] as PickedItem[])),
    ]);
    const groups = kinds.map((kind, index) => ({ key: kind, label: PLACES[kind].label, rows: lists[index].slice(0, 6).map((row) => ({ ...row, detail: [row.detail, row.project && kind !== "project" ? row.project.name : ""].filter(Boolean).join(" · ") })) }));
    return [...groups, { key: "files", label: "Files", rows: files.slice(0, 12) }].filter((group) => group.rows.length);
  }
  const rows = await loadKind(place, query, signal);
  return place === "board" || place === "whiteboard" || place === "card" ? groupByProject(rows) : [{ key: place, label: "", rows }];
}
