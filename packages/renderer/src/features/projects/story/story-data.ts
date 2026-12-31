import { useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../../core/api";
import { queueDesktopWorkNavigation } from "../../workflow/work-navigation";
import type { ClusterActionMenuItem } from "../../../components/ClusterContextActions";
import type { LibraryItem } from "../../library/library-types";

export type StoryLink = { id: string; targetType: "card" | "library"; targetId: string };
export type StoryScript = {
  id: string; projectId: string; kind: "scene" | "video"; noteId: string; title: string; chapterId: string | null; summary: string | null; status: "draft" | "review" | "locked";
  words: number; updatedAt: string; entryIds: string[]; lines: Record<string, number>; links: StoryLink[];
};
export type StoryKind = "character" | "place" | "faction" | "item" | "lore";
export type StoryEntry = {
  id: string; projectId: string; from: string | null; kind: StoryKind; name: string; aliases: string[]; summary: string | null; details: Record<string, string>;
  pictureItemId: string | null; color: string | null; revision: number; links: StoryLink[];
};
export type LinkTitles = Record<string, { title: string; detail?: string; done?: boolean; boardId?: string; image?: boolean; type?: string }>;
export type Story = { chapters: Array<{ id: string; title: string }>; scenes: StoryScript[]; entries: StoryEntry[]; titles: LinkTitles };

export const KINDS: Record<StoryKind, { one: string; many: string; icon: string }> = {
  character: { one: "Character", many: "Characters", icon: "user" },
  place: { one: "Place", many: "Places", icon: "map-pin" },
  faction: { one: "Faction", many: "Factions", icon: "flag" },
  item: { one: "Item", many: "Items", icon: "diamond" },
  lore: { one: "Lore", many: "Lore", icon: "book-2" },
};

export function useStory(projectId: string) {
  const [story, setStory] = useState<Story | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => api<Story>(`/api/projects/${encodeURIComponent(projectId)}/story`).then((next) => { setStory(next); setError(""); }).catch((reason) => setError(apiErrorPresentation(reason).message)), [projectId]);
  useEffect(() => { void load(); }, [load]);
  /** Every change answers with the whole story. When one doesn't take, what's shown goes back to what's saved. */
  const run = useCallback(async <T extends Story>(path: string, method: "POST" | "PUT" | "PATCH" | "DELETE", body?: unknown): Promise<T | null> => {
    setError("");
    try { const next = await api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); setStory(next); return next; }
    catch (reason) { await load(); setError(apiErrorPresentation(reason).message); return null; }
  }, [load]);
  return { story, setStory, error, setError, load, run };
}
export type StoryControl = ReturnType<typeof useStory>;

export const openCard = (projectId: string, boardId: string | undefined, cardId: string) => queueDesktopWorkNavigation({ screen: "board", projectId, boardId, inspectScope: "card", inspectId: cardId });

export async function trashNote(noteId: string) {
  const item = await api<LibraryItem>(`/api/library/${noteId}`);
  await api("/api/library/bulk", { method: "POST", body: JSON.stringify({ ids: [noteId], action: "trash", expectedRevisions: { [noteId]: Number(item.revision || 0) } }) });
}
/** A review asked for elsewhere on the project opens the script it's about. */
export function takeOpenScript(projectId: string) {
  const key = `cluster:open-script:${projectId}`;
  try { const id = sessionStorage.getItem(key); if (id) sessionStorage.removeItem(key); return id; } catch { return null; }
}
export function remembered(key: string, value?: string) {
  try { if (value !== undefined) localStorage.setItem(key, value); return localStorage.getItem(key) || ""; } catch { return ""; }
}
export type MenuItems = ClusterActionMenuItem[];
