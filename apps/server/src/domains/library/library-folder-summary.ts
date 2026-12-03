// What a folder holds: totals, space by kind, subfolders, largest and
// duplicate files, and files nobody has touched in a long time. Rows are
// already filtered to what the caller can see.
import { libraryMimeGroup } from "../../core/library.js";

export type FolderSummaryRow = {
  id: string;
  parentId?: string | null;
  type: string;
  title: string;
  sizeBytes?: number | null;
  mimeType?: string | null;
  extension?: string | null;
  checksumSha256?: string | null;
  updatedAt: Date | string;
  metadata?: unknown;
};

export const STALE_AFTER_DAYS = 180;
const LIST_LIMIT = 12;

function folderLook(metadata: unknown) {
  let value: any = metadata;
  if (typeof value === "string") { try { value = JSON.parse(value); } catch { value = null; } }
  return { folderColor: typeof value?.folderColor === "string" ? value.folderColor : null, folderIcon: typeof value?.folderIcon === "string" ? value.folderIcon : null };
}

function time(value: Date | string) {
  const at = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(at) ? at : 0;
}

export function summarizeLibraryFolder(folderId: string, rows: readonly FolderSummaryRow[], now = Date.now()) {
  const children = new Map<string, FolderSummaryRow[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const list = children.get(row.parentId);
    if (list) list.push(row); else children.set(row.parentId, [row]);
  }
  // Walk once, depth-first, with a guard against cyclic parent data.
  const descendants: FolderSummaryRow[] = [];
  const owner = new Map<string, string>(); // descendant id -> direct child folder of the root it lives under
  const seen = new Set<string>([folderId]);
  const walk = (parentId: string, top: string | null) => {
    for (const row of children.get(parentId) || []) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      descendants.push(row);
      const branch = top || (row.type === "folder" ? row.id : null);
      if (branch) owner.set(row.id, branch);
      if (row.type === "folder") walk(row.id, branch);
    }
  };
  walk(folderId, null);

  const files = descendants.filter((row) => row.type !== "folder");
  const bytesOf = (row: FolderSummaryRow) => Math.max(0, Number(row.sizeBytes || 0));
  const kinds = new Map<string, { kind: string; count: number; bytes: number }>();
  for (const row of files) {
    const kind = row.type === "file" ? libraryMimeGroup(row.mimeType, row.extension) : row.type;
    const entry = kinds.get(kind) || { kind, count: 0, bytes: 0 };
    entry.count += 1; entry.bytes += bytesOf(row);
    kinds.set(kind, entry);
  }

  const direct = (children.get(folderId) || []).filter((row) => row.type === "folder");
  const branchTotals = new Map<string, { items: number; files: number; bytes: number; updatedAt: number }>();
  for (const folder of direct) branchTotals.set(folder.id, { items: 0, files: 0, bytes: 0, updatedAt: time(folder.updatedAt) });
  for (const row of descendants) {
    const branch = owner.get(row.id);
    if (!branch || branch === row.id) continue;
    const totals = branchTotals.get(branch);
    if (!totals) continue;
    totals.items += 1;
    if (row.type !== "folder") { totals.files += 1; totals.bytes += bytesOf(row); }
    totals.updatedAt = Math.max(totals.updatedAt, time(row.updatedAt));
  }

  const brief = (row: FolderSummaryRow) => ({ id: row.id, title: row.title, parentId: row.parentId || null, sizeBytes: bytesOf(row), kind: row.type === "file" ? libraryMimeGroup(row.mimeType, row.extension) : row.type, updatedAt: new Date(time(row.updatedAt)).toISOString() });

  const byChecksum = new Map<string, FolderSummaryRow[]>();
  for (const row of files) {
    if (!row.checksumSha256 || !bytesOf(row)) continue;
    const list = byChecksum.get(row.checksumSha256);
    if (list) list.push(row); else byChecksum.set(row.checksumSha256, [row]);
  }
  const duplicates = [...byChecksum.values()].filter((list) => list.length > 1)
    .map((list) => ({ sizeBytes: bytesOf(list[0]), copies: list.length, wastedBytes: bytesOf(list[0]) * (list.length - 1), items: list.map(brief) }))
    .sort((a, b) => b.wastedBytes - a.wastedBytes);

  const staleBefore = now - STALE_AFTER_DAYS * 86_400_000;
  const stale = files.filter((row) => time(row.updatedAt) < staleBefore).sort((a, b) => time(a.updatedAt) - time(b.updatedAt));

  return {
    folderId,
    totals: { items: descendants.length, files: files.length, folders: descendants.length - files.length, bytes: files.reduce((sum, row) => sum + bytesOf(row), 0) },
    byKind: [...kinds.values()].sort((a, b) => b.bytes - a.bytes || b.count - a.count),
    subfolders: direct.map((folder) => ({ id: folder.id, title: folder.title, ...folderLook(folder.metadata), ...branchTotals.get(folder.id)!, updatedAt: new Date(branchTotals.get(folder.id)!.updatedAt).toISOString() }))
      .sort((a, b) => b.bytes - a.bytes || a.title.localeCompare(b.title)),
    largest: files.slice().sort((a, b) => bytesOf(b) - bytesOf(a)).filter((row) => bytesOf(row) > 0).slice(0, LIST_LIMIT).map(brief),
    recent: files.slice().sort((a, b) => time(b.updatedAt) - time(a.updatedAt)).slice(0, 8).map(brief),
    duplicates: { groups: duplicates.length, wastedBytes: duplicates.reduce((sum, group) => sum + group.wastedBytes, 0), top: duplicates.slice(0, LIST_LIMIT) },
    stale: { afterDays: STALE_AFTER_DAYS, count: stale.length, bytes: stale.reduce((sum, row) => sum + bytesOf(row), 0), oldest: stale.slice(0, LIST_LIMIT).map(brief) },
  };
}

export type LibraryFolderSummary = ReturnType<typeof summarizeLibraryFolder>;
