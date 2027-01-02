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

/** A Library picture as YouTube wants a thumbnail: 16:9, as large as it's worth, and a JPEG. */
export async function libraryThumbnail(prisma: any, layout: ClusterDataLayout, itemId: string): Promise<Buffer | null> {
  const item = await prisma.libraryItem.findUnique({ where: { id: itemId }, select: { fileName: true, fileStore: true, status: true, mimeType: true } });
  if (!item?.fileName || item.status === "trashed" || !String(item.mimeType).startsWith("image/")) return null;
  const root = libraryFileRoot(layout, item), verified = await validateManagedDerivativePath(root, path.resolve(root, item.fileName));
  if (!verified) return null;
  const sharp = (await import("sharp")).default, size = await sharp(verified).metadata().catch(() => null);
  if (!size?.width || !size.height) return null;
  const width = Math.max(1280, Math.min(3840, Math.round(Math.min(size.width, size.height * 16 / 9))));
  return sharp(verified).rotate().resize(width, Math.round(width * 9 / 16), { fit: "cover" }).flatten({ background: "#000000" }).jpeg({ quality: 92 }).toBuffer().catch(() => null);
}
