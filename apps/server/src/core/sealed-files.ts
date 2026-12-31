import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { clusterFileKey } from "./crypto-service.js";

/**
 * Files encrypted on disk with a key of their own, readable from any point so
 * a video can seek. Layout: "CSF1", the key's id, 12 random bytes, the content.
 */
const PURPOSE = "chat-file", MAGIC = "CSF1", HEAD = 4 + 16 + 12, BLOCK = 16;

const counter = (nonce: Buffer, block: number) => { const iv = Buffer.alloc(BLOCK); nonce.copy(iv); iv.writeUInt32BE(block, 12); return iv; };

export async function sealFile(id: string, input: string, output: string) {
  const { key, keyId } = clusterFileKey(PURPOSE, id), nonce = randomBytes(12);
  const out = createWriteStream(output, { mode: 0o600 });
  try {
    out.write(Buffer.concat([Buffer.from(MAGIC + keyId, "latin1"), nonce]));
    await pipeline(createReadStream(input), createCipheriv("aes-256-ctr", key, counter(nonce, 0)), out);
  } catch (error) { await rm(output, { force: true }); throw error; }
}

/** The content from `start` to `end`, both included. */
export async function openSealedFile(id: string, file: string, range: { start: number; end: number }): Promise<Readable> {
  const handle = await open(file, "r"), head = Buffer.alloc(HEAD);
  try { await handle.read(head, 0, HEAD, 0); } finally { await handle.close(); }
  if (head.toString("latin1", 0, 4) !== MAGIC) throw new Error("This file isn't one Cluster encrypted.");
  const { key } = clusterFileKey(PURPOSE, id, head.toString("latin1", 4, 20));
  const block = Math.floor(range.start / BLOCK), extra = range.start - block * BLOCK;
  const source = createReadStream(file, { start: HEAD + block * BLOCK, end: HEAD + range.end });
  const plain = source.pipe(createDecipheriv("aes-256-ctr", key, counter(head.subarray(20), block)));
  source.on("error", (error) => plain.destroy(error));
  if (!extra) return plain;
  let skip = extra;
  return plain.pipe(new Transform({ transform(chunk: Buffer, _encoding, done) { const cut = Math.min(skip, chunk.length); skip -= cut; done(null, chunk.subarray(cut)); } }));
}
