import { mutateApi } from "../../core/api";
import type { LibraryItem, LibraryMetadata } from "./library-types";

export type LibraryDetails = { title: string; body: string; ownerId: string; status: string; visibility: string; tags: string[]; externalUrl: string; metadata: LibraryMetadata };
export type LibraryDetailsResult = { saved: LibraryItem & { reconciled?: boolean; warning?: string }; queued: boolean; message: string; ok: boolean };

/** Saves editable details. Relocation and Project transfer are policy-sensitive
 * lifecycle operations; they go through Move, never through this PATCH. */
export async function saveLibraryDetails(item: LibraryItem, next: LibraryDetails): Promise<LibraryDetailsResult> {
  const patch = { title: next.title.trim(), body: next.body || null, ownerId: next.ownerId || null, status: next.status, visibility: next.visibility, tags: next.tags, externalUrl: next.externalUrl || null, metadata: next.metadata, changelogNote: "Library details updated." };
  const optimistic = { ...item, ...patch, updatedAt: new Date().toISOString() } as LibraryItem;
  const result = await mutateApi<LibraryItem>(`/api/library/${item.id}`, {
    method: "PATCH", body: { ...patch, expectedRevision: item.revision }, label: `Update ${item.title}`,
    dedupeKey: `library:${item.id}:metadata`, entityType: "library", entityId: item.id, resourceKind: "library",
    resourceId: item.parentId || item.id, baseRevision: item.revision, optimisticResult: optimistic, invalidate: ["/api/library"],
  });
  const saved = (result.result || optimistic) as LibraryDetailsResult["saved"];
  const repairNeeded = saved.reconciled === false;
  return {
    saved, queued: result.queued, ok: !repairNeeded,
    message: result.queued ? "Saved on this device; syncs when connected." : repairNeeded ? saved.warning || "Saved, but storage needs repair. Don't repeat the edit." : "Saved",
  };
}
