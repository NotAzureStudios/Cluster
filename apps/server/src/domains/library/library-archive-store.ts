import fs from "node:fs/promises";
import path from "node:path";
import { libraryFileRoot } from "../../core/data-layout.js";

type Layout = { libraryFilesRoot: string; libraryArchiveRoot: string };

function inside(root: string, candidate: string) {
  const base = path.resolve(root);
  const full = path.resolve(candidate);
  return full === base || full.startsWith(base + path.sep);
}

/** Put a copy of one file in the other root, leaving the original. Same disk:
 *  a hard link (instant). Different disks: copy and check the size. */
async function placeFile(fromRoot: string, toRoot: string, relative: string) {
  const source = path.resolve(fromRoot, relative);
  const target = path.resolve(toRoot, relative);
  if (!inside(fromRoot, source) || !inside(toRoot, target)) throw new Error(`Unsafe Library path: ${relative}`);
  const sourceStat = await fs.stat(source).catch(() => null);
  const targetStat = await fs.stat(target).catch(() => null);
  if (!sourceStat) {
    if (targetStat) return; // An earlier pass already placed it.
    throw new Error(`Missing Library file: ${relative}`);
  }
  if (targetStat?.size === sourceStat.size) return;
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.rm(target, { force: true });
  try {
    await fs.link(source, target);
    return;
  } catch { /* different disk, or links unsupported */ }
  const temporary = `${target}.moving`;
  await fs.copyFile(source, temporary);
  if ((await fs.stat(temporary)).size !== sourceStat.size) {
    await fs.rm(temporary, { force: true });
    throw new Error(`Copy of ${relative} is incomplete`);
  }
  await fs.rename(temporary, target);
}

async function removeFiles(root: string, files: string[]) {
  for (const file of files) {
    const full = path.resolve(root, file);
    if (inside(root, full)) await fs.rm(full, { force: true }).catch(() => undefined);
  }
}

/**
 * Keep archived items' files on the archive disk and everything else in the
 * Library. Archiving and restoring only change status; this moves the bytes
 * afterwards, a few items at a time. Reads follow fileStore, so a file is
 * always readable from wherever the database says it is.
 */
export async function reconcileLibraryArchiveStore(input: { prisma: any; layout: Layout; limit?: number }) {
  const { prisma, layout } = input;
  if (path.resolve(layout.libraryFilesRoot) === path.resolve(layout.libraryArchiveRoot)) return { moved: 0, failed: 0 };
  const limit = Math.max(1, Math.min(200, input.limit || 40));
  const pending = await prisma.libraryItem.findMany({
    where: {
      fileName: { not: null },
      OR: [{ status: "archived", fileStore: "library" }, { status: { not: "archived" }, fileStore: "archive" }],
    },
    select: { id: true, status: true, fileStore: true, fileName: true, versions: { select: { fileName: true } } },
    take: limit,
    orderBy: { updatedAt: "asc" },
  });
  let moved = 0;
  let failed = 0;
  for (const item of pending) {
    const toArchive = item.status === "archived";
    const fromRoot = libraryFileRoot(layout, item);
    const toRoot = toArchive ? layout.libraryArchiveRoot : layout.libraryFilesRoot;
    const files = [...new Set([item.fileName, ...(item.versions || []).map((version: any) => version.fileName)].filter(Boolean))] as string[];
    // Never move bytes another item also points at.
    const shared = await prisma.libraryItem.count({ where: { id: { not: item.id }, fileName: { in: files } } });
    if (shared) continue;
    try {
      // Copy first, switch the record, then drop the old copy, so the file
      // is readable wherever the record points at every moment.
      for (const file of files) await placeFile(fromRoot, toRoot, file);
      const updated = await prisma.libraryItem.updateMany({
        where: { id: item.id, fileStore: item.fileStore, status: toArchive ? "archived" : { not: "archived" } },
        data: { fileStore: toArchive ? "archive" : "library" },
      });
      if (updated.count) {
        await removeFiles(fromRoot, files);
        moved += 1;
      } else {
        // Archived or restored while copying: keep the original, drop the copy.
        await removeFiles(toRoot, files);
      }
    } catch {
      failed += 1;
    }
  }
  return { moved, failed, remaining: pending.length === limit };
}
