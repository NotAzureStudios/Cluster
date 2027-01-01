import fs from "node:fs/promises";
import path from "node:path";
import { libraryFileRoot, type LibraryFileRoots } from "./data-layout.js";

const WIDTHS = [96, 480, 960, 1920];
// A drive's own folder ends in a slash already, so names are compared and not glued together.
const inside = (root: string, file: string) => { const way = path.relative(path.resolve(root), file); return Boolean(way) && !way.startsWith("..") && !path.isAbsolute(way); };

/**
 * Library pictures the studio shows to people without an account: made small, and without anything
 * hidden in them. What the picture tools can't open is drawn from the preview the Library made of it.
 */
export function createPublicPictures({ prisma, layout }: { prisma: any; layout: LibraryFileRoots & { runtimeRoot: string } }) {
  const made = new Map<string, { body: Buffer; at: number }>();

  async function draw(file: string, width: number) {
    const sharp = (await import("sharp")).default;
    return sharp(file, { limitInputPixels: 500_000_000 }).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 84 }).toBuffer().catch(() => null);
  }

  /** The picture, or why there is none. */
  async function read(id: string, wanted = 960): Promise<{ body: Buffer; problem?: undefined } | { body?: undefined; problem: string }> {
    const width = WIDTHS.find((size) => size >= wanted) || 1920;
    const item = await prisma.libraryItem.findFirst({ where: { id, deletedAt: null, fileName: { not: null } }, select: { mimeType: true, fileName: true, fileStore: true, checksumSha256: true, updatedAt: true } });
    if (!item) return { problem: "It isn't in the Library anymore." };
    if (!String(item.mimeType || "").startsWith("image/")) return { problem: "It isn't a picture." };
    const key = `${id}:${width}:${item.checksumSha256 || item.updatedAt.getTime()}`, known = made.get(key);
    if (known) { known.at = Date.now(); return { body: known.body }; }
    const root = libraryFileRoot(layout, item), file = path.resolve(root, item.fileName);
    if (!inside(root, file) || !(await fs.stat(file).catch(() => null))?.isFile()) return { problem: "Its file is missing." };
    let body = await draw(file, width);
    if (!body) {
      const preview = await prisma.libraryDerivative.findFirst({ where: { itemId: id, kind: "thumbnail", status: "ready", invalidatedAt: null, storagePath: { not: null }, sourceChecksumSha256: item.checksumSha256 || "" }, select: { storagePath: true } });
      if (preview && inside(path.join(layout.runtimeRoot, "library-derivatives"), path.resolve(preview.storagePath))) body = await draw(preview.storagePath, width);
    }
    if (!body) return { problem: "This kind of picture can't be shown. Use a PNG, JPG or WebP." };
    made.set(key, { body, at: Date.now() });
    if (made.size > 120) made.delete([...made].sort((a, b) => a[1].at - b[1].at)[0]![0]);
    return { body };
  }
  return { read };
}
export type PublicPictures = ReturnType<typeof createPublicPictures>;
