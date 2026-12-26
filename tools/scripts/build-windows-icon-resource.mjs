// Turns the Cluster icon into Windows resources that Go links into every server
// program by itself, so the icon can't go missing from an install. Run this
// again after changing apps/desktop/Assets/cluster.ico.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RT_ICON = 3, RT_GROUP_ICON = 14, ENGLISH = 0x409;
export const ICON_RESOURCES = ["apps/server-launcher-go", "tools/server-entry-go", "tools/installer"].map((folder) => `${folder}/icon_windows_amd64.syso`);

export function iconResource(ico) {
  const count = ico.readUInt16LE(4);
  const icons = [], group = Buffer.alloc(6 + count * 14);
  ico.copy(group, 0, 0, 6);
  for (let i = 0; i < count; i++) {
    const at = 6 + i * 16, size = ico.readUInt32LE(at + 8), offset = ico.readUInt32LE(at + 12);
    icons.push(ico.subarray(offset, offset + size));
    ico.copy(group, 6 + i * 14, at, at + 12);
    group.writeUInt16LE(i + 1, 6 + i * 14 + 12);
  }
  const types = [[RT_ICON, icons.map((data, i) => [i + 1, data])], [RT_GROUP_ICON, [[1, group]]]];
  const total = icons.length + 1;
  // Directory tree (type, name, language), then one data entry each, then the data.
  const typesEnd = 16 + types.length * 8;
  const namesEnd = typesEnd + types.reduce((sum, [, names]) => sum + 16 + names.length * 8, 0);
  const entriesAt = namesEnd + total * 24, dataAt = entriesAt + total * 16;
  const head = Buffer.alloc(dataAt), body = [], relocations = [];
  const directory = (at, entries) => { head.writeUInt16LE(entries, at + 14); return at + 16; };
  let typeAt = directory(0, types.length), nameTable = typesEnd, language = namesEnd, entry = entriesAt, data = dataAt;
  for (const [type, names] of types) {
    head.writeUInt32LE(type, typeAt); head.writeUInt32LE((0x80000000 | nameTable) >>> 0, typeAt + 4); typeAt += 8;
    let nameAt = directory(nameTable, names.length);
    for (const [id, bytes] of names) {
      head.writeUInt32LE(id, nameAt); head.writeUInt32LE((0x80000000 | language) >>> 0, nameAt + 4); nameAt += 8;
      const languageAt = directory(language, 1);
      head.writeUInt32LE(ENGLISH, languageAt); head.writeUInt32LE(entry, languageAt + 4); language += 24;
      head.writeUInt32LE(data, entry); head.writeUInt32LE(bytes.length, entry + 4);
      relocations.push(entry); entry += 16;
      const padded = Buffer.alloc(Math.ceil(bytes.length / 8) * 8); bytes.copy(padded); body.push(padded); data += padded.length;
    }
    nameTable = nameAt;
  }
  const section = Buffer.concat([head, ...body]);
  const file = Buffer.alloc(60), relocationsAt = 60 + section.length, symbolsAt = relocationsAt + relocations.length * 10;
  file.writeUInt16LE(0x8664, 0); file.writeUInt16LE(1, 2); file.writeUInt32LE(symbolsAt, 8); file.writeUInt32LE(1, 12);
  file.write(".rsrc", 20, "latin1");
  file.writeUInt32LE(section.length, 36); file.writeUInt32LE(60, 40); file.writeUInt32LE(relocationsAt, 44);
  file.writeUInt16LE(relocations.length, 52); file.writeUInt32LE(0x40000040, 56);
  const links = Buffer.concat(relocations.map((at) => { const link = Buffer.alloc(10); link.writeUInt32LE(at, 0); link.writeUInt16LE(3, 8); return link; }));
  const symbol = Buffer.alloc(18 + 4);
  symbol.write(".rsrc", 0, "latin1"); symbol.writeInt16LE(1, 12); symbol.writeUInt8(3, 16); symbol.writeUInt32LE(4, 18);
  return Buffer.concat([file, section, links, symbol]);
}

export const clusterIcon = () => readFileSync(path.join(root, "apps/desktop/Assets/cluster.ico"));
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const resource = iconResource(clusterIcon());
  for (const file of ICON_RESOURCES) writeFileSync(path.join(root, file), resource);
  console.log(`Icon resource: ${resource.length} bytes in ${ICON_RESOURCES.length} programs`);
}
