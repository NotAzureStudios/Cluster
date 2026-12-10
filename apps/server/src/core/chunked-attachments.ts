import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { z } from "zod";

/**
 * Pictures and videos sent with portal tickets and chat messages. A file is
 * announced first (name, type, size), then arrives in chunks of up to 4 MB at
 * the offset the server expects. The first chunk must look like the type it
 * claims. Served back with Range support so videos can seek.
 */
export const ATTACHMENT_TYPES: Record<string, { video: boolean; sniff: (head: Buffer) => boolean }> = {
  "image/png": { video: false, sniff: (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/jpeg": { video: false, sniff: (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff },
  "image/gif": { video: false, sniff: (head) => head.subarray(0, 4).toString("latin1") === "GIF8" },
  "image/webp": { video: false, sniff: (head) => head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP" },
  "video/mp4": { video: true, sniff: (head) => head.subarray(4, 8).toString("latin1") === "ftyp" },
  "video/quicktime": { video: true, sniff: (head) => ["ftyp", "moov", "wide", "mdat", "free"].includes(head.subarray(4, 8).toString("latin1")) },
  "video/webm": { video: true, sniff: (head) => head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
};
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 300 * 1024 * 1024;
export const ATTACHMENT_CHUNK_BYTES = 4 * 1024 * 1024;

export const attachmentSchema = z.object({ name: z.string().trim().min(1).max(200), type: z.string().trim().toLowerCase().max(100), size: z.number().int().positive() });
export type AnnouncedAttachment = z.infer<typeof attachmentSchema>;
/** `totalBytes` caps everything in one announcement together (anonymous senders). */
export const attachmentsSchema = (max: number, totalBytes = Infinity) => z.array(attachmentSchema).max(max).default([]).superRefine((list, context) => {
  if (list.reduce((sum, file) => sum + file.size, 0) > totalBytes) context.addIssue({ code: "custom", message: `Attachments can add up to ${Math.round(totalBytes / 1024 / 1024)} MB.` });
  for (const file of list) {
    const kind = ATTACHMENT_TYPES[file.type];
    if (!kind) context.addIssue({ code: "custom", message: `${file.name}: only pictures (PNG, JPEG, GIF, WebP) and videos (MP4, MOV, WebM) can be attached.` });
    else if (file.size > (kind.video ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES)) context.addIssue({ code: "custom", message: `${file.name} is too large (pictures up to 20 MB, videos up to 300 MB).` });
  }
});

export type StoredAttachment = { id: string; fileName: string; mimeType: string; sizeBytes: number; receivedBytes: number; storagePath: string; complete: boolean };

export function storagePathFor(ownerId: string, id: string, name: string) {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(-80) || "file";
  return path.join(ownerId, `${id}-${safe}`);
}

function inside(root: string, storagePath: string) {
  const target = path.join(root, storagePath);
  return target.startsWith(path.resolve(root) + path.sep) ? target : null;
}

/** Append one chunk. `save` records progress; `discard` drops a file whose first chunk lied about its type. */
export async function receiveAttachmentChunk(input: {
  root: string; attachment: StoredAttachment; offset: number; chunk: unknown; reply: any;
  save: (received: number, complete: boolean) => Promise<unknown>; discard: () => Promise<unknown>;
}) {
  const { root, attachment, offset, chunk, reply } = input;
  if (!Buffer.isBuffer(chunk) || !chunk.length || chunk.length > ATTACHMENT_CHUNK_BYTES) return reply.code(400).send({ ok: false, error: "Send the file in chunks of up to 4 MB." });
  if (attachment.complete) return { ok: true, received: attachment.receivedBytes, complete: true };
  if (offset !== attachment.receivedBytes) return reply.code(409).send({ ok: false, error: "Resume from the server's offset.", received: attachment.receivedBytes });
  if (offset + chunk.length > attachment.sizeBytes) return reply.code(400).send({ ok: false, error: "That's more than the file's size." });
  if (offset === 0 && !ATTACHMENT_TYPES[attachment.mimeType]?.sniff(chunk)) {
    await input.discard().catch(() => undefined);
    return reply.code(415).send({ ok: false, error: `${attachment.fileName} isn't a picture or video Cluster can take.` });
  }
  const target = inside(root, attachment.storagePath);
  if (!target) return reply.code(404).send({ ok: false, error: "Not found." });
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.appendFile(target, chunk);
  const received = offset + chunk.length;
  await input.save(received, received === attachment.sizeBytes);
  return { ok: true, received, complete: received === attachment.sizeBytes };
}

export async function sendAttachmentFile(root: string, attachment: StoredAttachment, request: any, reply: any) {
  const target = inside(root, attachment.storagePath);
  if (!target || !attachment.complete) return reply.code(404).send({ ok: false, error: "Not found." });
  const size = attachment.sizeBytes;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || ""));
  reply.header("Content-Type", attachment.mimeType);
  reply.header("Accept-Ranges", "bytes");
  reply.header("Cache-Control", "private, max-age=3600");
  reply.header("X-Content-Type-Options", "nosniff");
  // Headers are Latin-1: an ASCII fallback, and the real name (emoji, any script) UTF-8 encoded.
  const ascii = attachment.fileName.replace(/[^\x20-\x7e]+/g, "_").replace(/["\\]/g, "") || "file";
  reply.header("Content-Disposition", `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`);
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start > end || start >= size) return reply.code(416).header("Content-Range", `bytes */${size}`).send();
    reply.code(206).header("Content-Range", `bytes ${start}-${end}/${size}`).header("Content-Length", end - start + 1);
    return reply.send(createReadStream(target, { start, end }));
  }
  reply.header("Content-Length", size);
  return reply.send(createReadStream(target));
}

export const attachmentView = (rows: StoredAttachment[], base: string) => rows.filter((row) => row.complete).map((row) => ({ id: row.id, name: row.fileName, type: row.mimeType, size: row.sizeBytes, url: `${base}/${row.id}` }));
