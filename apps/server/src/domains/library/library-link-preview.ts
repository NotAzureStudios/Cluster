import fs from "node:fs/promises";
import path from "node:path";
import { secureOutboundFetch } from "../../core/outbound-http.js";
import { parseLinkHead } from "./library-link-head.js";

// Link items unfurl like a chat app: title, description, site name and a
// picture, fetched once through the guarded outbound client (public
// addresses only, size and redirect limits) and kept with the item.
export type LinkPreview = { url: string; title?: string; description?: string; siteName?: string; image?: string | null; fetchedAt: string; failed?: boolean };

const POLICY = { purpose: "Library link preview", allowPrivateNetwork: false, maxRedirects: 4 } as const;
const IMAGE_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const inflight = new Map<string, Promise<LinkPreview>>();

export function linkPreviewDirectory(runtimeRoot: string) { return path.join(runtimeRoot, "library-link-previews"); }

/** Fetch and store a preview for one link item; concurrent calls share the work. */
export function buildLinkPreview(itemId: string, url: string, runtimeRoot: string): Promise<LinkPreview> {
  const key = `${itemId}:${url}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const work = (async (): Promise<LinkPreview> => {
    const fetchedAt = new Date().toISOString();
    try {
      const response = await secureOutboundFetch(url, { headers: { Accept: "text/html,application/xhtml+xml", "User-Agent": "Mozilla/5.0 (compatible; ClusterLinkPreview/1.0)" } }, 8_000, { ...POLICY, maxResponseBytes: 1_500_000 });
      if (!response.ok || !/html/i.test(response.headers.get("content-type") || "")) return { url, fetchedAt, failed: true };
      const { title, description, siteName, imageRef } = parseLinkHead((await response.text()).slice(0, 600_000));
      let image: string | null = null;
      if (imageRef) {
        const imageUrl = new URL(imageRef, response.url || url).toString();
        const picture = await secureOutboundFetch(imageUrl, { headers: { Accept: "image/*" } }, 8_000, { ...POLICY, maxResponseBytes: 6_000_000 }).catch(() => null);
        const type = (picture?.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
        if (picture?.ok && IMAGE_TYPES[type]) {
          const bytes = Buffer.from(await picture.arrayBuffer());
          if (bytes.length > 64 && sniffImage(bytes) === type) {
            const directory = linkPreviewDirectory(runtimeRoot);
            await fs.mkdir(directory, { recursive: true });
            for (const extension of Object.values(IMAGE_TYPES)) await fs.rm(path.join(directory, `${itemId}.${extension}`), { force: true });
            await fs.writeFile(path.join(directory, `${itemId}.${IMAGE_TYPES[type]}`), bytes);
            image = IMAGE_TYPES[type];
          }
        }
      }
      return { url, title, description, siteName, image, fetchedAt };
    } catch {
      return { url, fetchedAt, failed: true };
    }
  })().finally(() => inflight.delete(key));
  inflight.set(key, work);
  return work;
}

function sniffImage(bytes: Buffer) {
  if (bytes[0] === 0x89 && bytes.toString("ascii", 1, 4) === "PNG") return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (bytes.toString("ascii", 0, 3) === "GIF") return "image/gif";
  return "";
}
