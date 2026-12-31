import { createReadStream } from "node:fs";
import { crc32 } from "node:zlib";

export type ZipEntry = { name: string; filePath?: string; text?: string };
const MAX32 = 0xffffffff;

/** Names a zip can safely hold: no parts that climb out, no two the same. */
export function zipNames() {
  const used = new Set<string>();
  return (raw: string) => {
    const clean = raw.split(/[\\/]+/).map((step) => step.replace(/[\u0000-\u001f<>:"|?*]/g, "-").replace(/^\.+/, "").trim()).filter(Boolean).join("/") || "file";
    const dot = clean.lastIndexOf("."), stem = dot > clean.lastIndexOf("/") + 1 ? clean.slice(0, dot) : clean, end = clean.slice(stem.length);
    let name = clean;
    for (let count = 2; used.has(name.toLowerCase()); count += 1) name = `${stem} (${count})${end}`;
    used.add(name.toLowerCase());
    return name;
  };
}

/** A zip written as it's read, so its size never sits in memory. Files are stored, not squeezed: most are already compressed. */
export async function* zipStream(entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>): AsyncGenerator<Buffer> {
  const central: Buffer[] = [];
  let offset = 0, count = 0;
  const now = new Date(), time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for await (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8"), start = offset;
    // Sizes come after the bytes, in 64-bit so a big video is fine.
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(45, 4); head.writeUInt16LE(0x0808, 6); head.writeUInt16LE(time, 10); head.writeUInt16LE(date, 12);
    head.writeUInt32LE(MAX32, 18); head.writeUInt32LE(MAX32, 22); head.writeUInt16LE(name.length, 26); head.writeUInt16LE(20, 28);
    const extra = Buffer.alloc(20); extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2);
    yield Buffer.concat([head, name, extra]);
    offset += 30 + name.length + 20;
    let crc = 0, size = 0;
    for await (const chunk of entry.filePath ? createReadStream(entry.filePath, { highWaterMark: 256 * 1024 }) : [Buffer.from(entry.text || "", "utf8")]) { crc = crc32(chunk as Buffer, crc); size += (chunk as Buffer).length; yield chunk as Buffer; }
    const tail = Buffer.alloc(24);
    tail.writeUInt32LE(0x08074b50, 0); tail.writeUInt32LE(crc, 4); tail.writeBigUInt64LE(BigInt(size), 8); tail.writeBigUInt64LE(BigInt(size), 16);
    yield tail;
    offset += size + 24; count += 1;
    const row = Buffer.alloc(46), wide = Buffer.alloc(28);
    row.writeUInt32LE(0x02014b50, 0); row.writeUInt16LE(45, 4); row.writeUInt16LE(45, 6); row.writeUInt16LE(0x0808, 8); row.writeUInt16LE(time, 12); row.writeUInt16LE(date, 14);
    row.writeUInt32LE(crc, 16); row.writeUInt32LE(MAX32, 20); row.writeUInt32LE(MAX32, 24); row.writeUInt16LE(name.length, 28); row.writeUInt16LE(28, 30); row.writeUInt32LE(MAX32, 42);
    wide.writeUInt16LE(1, 0); wide.writeUInt16LE(24, 2); wide.writeBigUInt64LE(BigInt(size), 4); wide.writeBigUInt64LE(BigInt(size), 12); wide.writeBigUInt64LE(BigInt(start), 20);
    central.push(row, name, wide);
  }
  const index = Buffer.concat(central), end = Buffer.alloc(98);
  end.writeUInt32LE(0x06064b50, 0); end.writeBigUInt64LE(44n, 4); end.writeUInt16LE(45, 12); end.writeUInt16LE(45, 14); end.writeBigUInt64LE(BigInt(count), 24); end.writeBigUInt64LE(BigInt(count), 32); end.writeBigUInt64LE(BigInt(index.length), 40); end.writeBigUInt64LE(BigInt(offset), 48);
  end.writeUInt32LE(0x07064b50, 56); end.writeBigUInt64LE(BigInt(offset + index.length), 64); end.writeUInt32LE(1, 72);
  end.writeUInt32LE(0x06054b50, 76); end.writeUInt16LE(0xffff, 84); end.writeUInt16LE(0xffff, 86); end.writeUInt32LE(MAX32, 88); end.writeUInt32LE(MAX32, 92);
  yield Buffer.concat([index, end]);
}
