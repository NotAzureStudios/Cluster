/**
 * The one list of item statuses. The server's validation and the web app's
 * pickers both read from here, so a status only has to be added in one place.
 *
 * A Library item's `status` is also the only record of whether it is in Trash:
 * an item is in Trash exactly when its status is "trashed". `deletedAt` and
 * `deletedById` only say when and by whom it was moved there.
 */
export const CLUSTER_LIFECYCLE_STATUSES = ["active", "draft", "in-review", "approved", "needs-update", "deprecated", "archived"] as const;
export type ClusterLifecycleStatus = (typeof CLUSTER_LIFECYCLE_STATUSES)[number];

export const LIBRARY_TRASHED_STATUS = "trashed" as const;
export const LIBRARY_ITEM_STATUSES = [...CLUSTER_LIFECYCLE_STATUSES, LIBRARY_TRASHED_STATUS] as const;
export type LibraryItemStatus = (typeof LIBRARY_ITEM_STATUSES)[number];

/** Statuses a person can pick directly. Trash has its own Move to Trash and Restore actions. */
export const LIBRARY_EDITABLE_STATUSES = CLUSTER_LIFECYCLE_STATUSES;
export type LibraryEditableStatus = ClusterLifecycleStatus;

export const LIBRARY_ITEM_STATUS_LABELS: Readonly<Record<LibraryItemStatus, string>> = {
  draft: "Draft",
  active: "Active",
  "in-review": "In review",
  approved: "Approved",
  "needs-update": "Needs update",
  deprecated: "Deprecated",
  archived: "Archived",
  trashed: "In Trash",
};

export function isLibraryItemStatus(value: unknown): value is LibraryItemStatus {
  return typeof value === "string" && (LIBRARY_ITEM_STATUSES as readonly string[]).includes(value);
}

export function normalizeLibraryItemStatus(value: unknown, fallback: LibraryItemStatus = "active"): LibraryItemStatus {
  const normalized = String(value ?? "").trim().toLowerCase();
  return isLibraryItemStatus(normalized) ? normalized : fallback;
}

export function isLibraryItemTrashed(item: { status?: unknown } | null | undefined): boolean {
  return item?.status === LIBRARY_TRASHED_STATUS;
}
