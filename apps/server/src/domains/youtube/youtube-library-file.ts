import path from "node:path";
import { lstat } from "node:fs/promises";
import { libraryFileRoot, type ClusterDataLayout } from "../../core/data-layout.js";
import { validateManagedDerivativePath } from "../library/library-derivative-file-safety.js";

/** A Library video's stored file, only from inside the managed Library folder. */
export async function storedLibraryVideo(prisma: any, layout: ClusterDataLayout, itemId: string) {
  const item = await prisma.libraryItem.findUnique({ where: { id: itemId }, select: { fileName: true, fileStore: true, status: true, mimeType: true } });
  if (!item?.fileName || item.status === "trashed" || !String(item.mimeType).startsWith("video/")) return null;
  const root = libraryFileRoot(layout, item);
  const verified = await validateManagedDerivativePath(root, path.resolve(root, item.fileName));
  if (!verified) return null;
  const file = await lstat(verified).catch(() => null);
  return file?.isFile() && !file.isSymbolicLink() ? { path: verified, mimeType: String(item.mimeType) } : null;
}
