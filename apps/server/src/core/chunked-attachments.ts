import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { cleanFile, FileRefused } from "./file-cleaning.js";
import { openSealedFile, sealFile } from "./sealed-files.js";

/**
 * Files sent in chats and with tickets. A file is announced first (name, type,
 * size), then arrives in chunks of up to 4 MB at the offset the server
 * expects. The first chunk must look like the type it claims. Once it's all
 * here it's checked (files from outside are rebuilt, see file-cleaning.ts) and
 * encrypted; only then can anyone open it.
 */
const ftyp = (head: Buffer, names: string[]) => names.includes(head.subarray(4, 8).toString("latin1"));
export const ATTACHMENT_TYPES: Record<string, { sniff: (head: Buffer) => boolean }> = {
  "image/png": { sniff: (head) => head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  "image/jpeg": { sniff: (head) => head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff },
  "image/gif": { sniff: (head) => head.subarray(0, 4).toString("latin1") === "GIF8" },
  "image/webp": { sniff: (head) => head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP" },
  "video/mp4": { sniff: (head) => ftyp(head, ["ftyp"]) },
  "video/quicktime": { sniff: (head) => ftyp(head, ["ftyp", "moov", "wide", "mdat", "free"]) },
  "video/webm": { sniff: (head) => head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) },
  "application/pdf": { sniff: (head) => head.subarray(0, 1024).includes("%PDF-") },
};
const MB = 1024 * 1024;
export const ATTACHMENT_CHUNK_BYTES = 4 * MB;
export const ATTACHMENT_LIMITS = { image: 20 * MB, pdf: 25 * MB, video: 300 * MB, outsideVideo: 50 * MB };
const limitFor = (type: string, outside: boolean) => type === "application/pdf" ? ATTACHMENT_LIMITS.pdf : type.startsWith("video/") ? outside ? ATTACHMENT_LIMITS.outsideVideo : ATTACHMENT_LIMITS.video : ATTACHMENT_LIMITS.image;

export const attachmentSchema = z.object({ name: z.string().trim().min(1).max(200), type: z.string().trim().toLowerCase().max(100), size: z.number().int().positive() });
export type AnnouncedAttachment = z.infer<typeof attachmentSchema>;
/** `outside`: from someone without a studio account, with smaller limits. */
export const attachmentsSchema = (max: number, options: { outside?: boolean } = {}) => z.array(attachmentSchema).max(max).default([]).superRefine((list, context) => {
  for (const file of list) {
    if (!ATTACHMENT_TYPES[file.type]) context.addIssue({ code: "custom", message: `${file.name}: send pictures (PNG, JPEG, GIF, WebP), videos (MP4, MOV, WebM) or PDFs.` });
    else if (file.size > limitFor(file.type, Boolean(options.outside))) context.addIssue({ code: "custom", message: `${file.name} is too large (up to ${limitFor(file.type, Boolean(options.outside)) / MB} MB).` });
  }
});

export type StoredAttachment = { id: string; messageId: string; fileName: string; mimeType: string; sizeBytes: number; receivedBytes: number; storagePath: string; state: string; note?: string | null; sealed: boolean };

const incoming = (ownerId: string, id: string) => path.join(ownerId, `${id}.part`);
export const newAttachment = (messageId: string, id: string, file: AnnouncedAttachment) => ({ id, fileName: file.name, mimeType: file.type, sizeBytes: file.size, storagePath: incoming(messageId, id) });
export const attachmentView = (rows: StoredAttachment[], base: string) => rows.filter((row) => row.state === "ready").map((row) => ({ id: row.id, name: row.fileName, type: row.mimeType, size: row.sizeBytes, url: `${base}/${row.id}` }));
/** Files that aren't there (yet): on their way, being checked, or refused with the reason. */
export const attachmentsWaiting = (rows: StoredAttachment[]) => rows.filter((row) => row.state !== "ready").map((row) => ({ id: row.id, name: row.fileName, state: row.state, note: row.note || null }));

type Rows = { findMany: (input: any) => Promise<any[]>; findFirst: (input: any) => Promise<any>; update: (input: any) => Promise<any>; delete: (input: any) => Promise<any>; deleteMany: (input: any) => Promise<any> };

export function createAttachmentStore({ root, portalRoot, rows, isOutside, changed, warn }: {
  root: string;
  /** Where ticket files were kept before they moved in with chats. */
  portalRoot: string;
  rows: Rows;
  /** Whether a message's files came from outside the studio. */
  isOutside: (messageId: string) => Promise<boolean>;
  /** A file became ready, or was refused. */
  changed: (attachment: StoredAttachment) => Promise<unknown>;
  warn: (error: unknown, message: string) => void;
}) {
  function fileAt(storagePath: string) {
    const old = storagePath.startsWith("portal:"), base = path.resolve(old ? portalRoot : root), target = path.resolve(base, old ? storagePath.slice(7) : storagePath);
    return target.startsWith(base + path.sep) ? target : null;
  }

  /** Append one chunk. */
  async function receive(attachment: StoredAttachment, offset: number, chunk: unknown, reply: any) {
    if (!Buffer.isBuffer(chunk) || !chunk.length || chunk.length > ATTACHMENT_CHUNK_BYTES) return reply.code(400).send({ ok: false, error: "Send the file in chunks of up to 4 MB." });
    if (attachment.state !== "uploading") return { ok: true, received: attachment.receivedBytes, complete: true };
    if (offset !== attachment.receivedBytes) return reply.code(409).send({ ok: false, error: "Resume from the server's offset.", received: attachment.receivedBytes });
    if (offset + chunk.length > attachment.sizeBytes) return reply.code(400).send({ ok: false, error: "That's more than the file's size." });
    const target = fileAt(attachment.storagePath);
    if (offset === 0 && !ATTACHMENT_TYPES[attachment.mimeType]?.sniff(chunk)) {
      await rows.delete({ where: { id: attachment.id } }).catch(() => undefined);
      return reply.code(415).send({ ok: false, error: `${attachment.fileName} isn't the kind of file it says it is.` });
    }
    if (!target) return reply.code(404).send({ ok: false, error: "Not found." });
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (offset === 0) await fs.rm(target, { force: true });
    await fs.appendFile(target, chunk);
    const received = offset + chunk.length, complete = received === attachment.sizeBytes;
    await rows.update({ where: { id: attachment.id }, data: { receivedBytes: received, ...(complete ? { state: "checking" } : {}) } });
    if (complete) check(attachment.id);
    return { ok: true, received, complete };
  }

  // One at a time: encoding a video keeps the server busy enough.
  let line: Promise<unknown> = Promise.resolve();
  const waiting = new Set<string>();
  function check(id: string) {
    if (waiting.has(id)) return;
    waiting.add(id);
    line = line.then(() => finish(id)).catch((error) => warn(error, "a file couldn't be checked")).finally(() => waiting.delete(id));
  }
  async function finish(id: string) {
    const row: StoredAttachment | null = await rows.findFirst({ where: { id, state: "checking" } });
    const source = row && fileAt(row.storagePath);
    if (!row || !source) return;
    const folder = path.join(root, row.messageId), clean = path.join(folder, `${id}.clean`), stored = path.join(row.messageId, `${id}.sealed`);
    try {
      await fs.mkdir(folder, { recursive: true });
      const outside = await isOutside(row.messageId);
      const cleaned = outside ? await cleanFile(source, clean, row.mimeType) : null;
      const from = cleaned ? clean : source, { size } = await fs.stat(from);
      await sealFile(id, from, path.join(root, stored));
      const saved = await rows.update({ where: { id }, data: { state: "ready", sealed: true, storagePath: stored, sizeBytes: size, receivedBytes: size, mimeType: cleaned?.mimeType || row.mimeType, note: cleaned && !cleaned.scanned ? "unscanned" : null } });
      await fs.rm(source, { force: true });
      await changed(saved);
    } catch (error) {
      if (!(error instanceof FileRefused)) warn(error, "a file couldn't be checked");
      const saved = await rows.update({ where: { id }, data: { state: "blocked", note: error instanceof FileRefused ? error.message : "It couldn't be checked." } }).catch(() => null);
      await fs.rm(source, { force: true });
      if (saved) await changed(saved);
    } finally { await fs.rm(clean, { force: true }); }
  }

  async function send(attachment: StoredAttachment, request: any, reply: any) {
    const target = fileAt(attachment.storagePath);
    if (!target || attachment.state !== "ready") return reply.code(404).send({ ok: false, error: "Not found." });
    const size = attachment.sizeBytes, range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || ""));
    reply.header("Content-Type", attachment.mimeType);
    reply.header("Accept-Ranges", "bytes");
    reply.header("Cache-Control", "private, max-age=3600");
    reply.header("X-Content-Type-Options", "nosniff");
    // Headers are Latin-1: an ASCII fallback, and the real name (emoji, any script) UTF-8 encoded.
    const ascii = attachment.fileName.replace(/[^\x20-\x7e]+/g, "_").replace(/["\\]/g, "") || "file";
    reply.header("Content-Disposition", `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`);
    let start = 0, end = size - 1;
    if (range && (range[1] || range[2])) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) return reply.code(416).header("Content-Range", `bytes */${size}`).send();
      reply.code(206).header("Content-Range", `bytes ${start}-${end}/${size}`);
    }
    reply.header("Content-Length", end - start + 1);
    return reply.send(attachment.sealed ? await openSealedFile(attachment.id, target, { start, end }) : createReadStream(target, { start, end }));
  }

  return {
    receive, send,
    async removeMessage(messageId: string, attachments: StoredAttachment[] = []) {
      await fs.rm(path.join(root, messageId), { recursive: true, force: true }).catch(() => undefined);
      for (const row of attachments) if (row.storagePath.startsWith("portal:")) { const file = fileAt(row.storagePath); if (file) await fs.rm(file, { force: true }).catch(() => undefined); }
    },
    /** Pick up where a restart left off, drop uploads nobody finished, and encrypt files from before. */
    async tidy() {
      for (const row of await rows.findMany({ where: { state: "checking" }, select: { id: true }, take: 200 })) check(row.id);
      for (const row of await rows.findMany({ where: { state: "uploading", createdAt: { lt: new Date(Date.now() - 86_400_000) } }, take: 200 })) {
        const file = fileAt(row.storagePath);
        if (file) await fs.rm(file, { force: true });
        await rows.deleteMany({ where: { id: row.id } });
      }
      let moved = 0;
      for (const row of await rows.findMany({ where: { state: "ready", sealed: false }, take: 25 })) {
        const file = fileAt(row.storagePath), stored = path.join(row.messageId, `${row.id}.sealed`);
        try {
          if (!file) throw new Error("its path is outside the chat folder");
          await fs.mkdir(path.join(root, row.messageId), { recursive: true });
          await sealFile(row.id, file, path.join(root, stored));
          await rows.update({ where: { id: row.id }, data: { sealed: true, storagePath: stored } });
          await fs.rm(file, { force: true });
          moved += 1;
        } catch (error: any) {
          warn(error, `chat file ${row.id} couldn't be encrypted`);
          if (error?.code === "ENOENT") await rows.update({ where: { id: row.id }, data: { state: "blocked", note: "The file is missing." } }).catch(() => undefined);
        }
      }
      return moved;
    },
    /** Resolves once everything handed in so far has been checked. */
    settled: () => line,
  };
}
export type AttachmentStore = ReturnType<typeof createAttachmentStore>;
