// KTX2 texture compression for optimized 3D models (core/model-texture-compression.ts).
// Runs the real encoder when CLUSTER_BASISU_PATH points at basisu; set
// CLUSTER_KTX2_TEST_REQUIRE_TOOL=1 to fail when it is missing (CI does).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const modulePath = path.join(root, 'apps/server/src/core/model-texture-compression.ts');
const textures = await import(pathToFileURL(modulePath).href);
let passed = 0;
function check(condition, label) {
  if (!condition) { console.error('FAIL ' + label); process.exit(1); }
  passed += 1; console.log('PASS ' + label);
}

const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let x = 0xffffffff; for (const b of buf) x = table[(x ^ b) & 255] ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
function chunk(type, data) { const l = Buffer.alloc(4); l.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]); }
function png(w, h, pixel) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 4 + 1) + 1 + x * 4; const [r, g, b, a] = pixel(x, y); raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const positions = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
const uvs = Buffer.from(new Float32Array([0, 0, 1, 0, 0, 1]).buffer);
const indices = Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer);
function sampleGlb(extra = {}) {
  const parts = [positions, uvs, indices,
    png(256, 256, (x, y) => [(x * 7) & 255, (y * 3) & 255, ((x ^ y) * 5) & 255, 255]),
    png(128, 128, (x, y) => [128 + Math.round(40 * Math.sin(x / 8)), 128 + Math.round(40 * Math.cos(y / 8)), 255, 255]),
    png(30, 30, () => [255, 0, 0, 255])];
  let offset = 0; const views = []; const bins = [];
  for (const part of parts) { const pad = (4 - offset % 4) % 4; if (pad) { bins.push(Buffer.alloc(pad)); offset += pad; } views.push({ buffer: 0, byteOffset: offset, byteLength: part.length }); bins.push(part); offset += part.length; }
  const bin = Buffer.concat(bins);
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 2 } }, normalTexture: { index: 1 } }],
    textures: [{ source: 0, sampler: 0 }, { source: 1 }, { source: 2 }], samplers: [{ magFilter: 9729 }],
    images: [{ bufferView: 3, mimeType: 'image/png' }, { bufferView: 4, mimeType: 'image/png' }, { bufferView: 5, mimeType: 'image/png' }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }, { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' }, { bufferView: 2, componentType: 5123, count: 3, type: 'SCALAR' }],
    bufferViews: views, buffers: [{ byteLength: bin.length }], ...extra,
  };
  return textures.writeGlb(json, bin);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-ktx2-test-'));
try {
  const plain = sampleGlb();
  const roundTrip = textures.readGlb(plain);
  check(roundTrip.json.images.length === 3 && roundTrip.bin.length >= positions.length, 'GLB reader and writer round-trip');
  const pngSize = textures.imageDimensions(roundTrip.bin.subarray(roundTrip.json.bufferViews[3].byteOffset));
  check(pngSize?.width === 256 && pngSize?.height === 256 && pngSize?.format === 'png', 'PNG size read from header');
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x40, 0x02, 0x00, 0x01, 0x01, 0x11, 0x00]);
  const jpegSize = textures.imageDimensions(jpeg);
  check(jpegSize?.width === 512 && jpegSize?.height === 320 && jpegSize?.format === 'jpg', 'JPEG size read from SOF header');
  const uses = textures.imageUses(roundTrip.json);
  check(uses.get(0).has('color') && uses.get(1).has('normal') && uses.get(2).has('data'), 'texture slots classified as colour, normal and data');
  check(textures.repackBlocker(textures.readGlb(sampleGlb({ extensionsUsed: ['KHR_draco_mesh_compression'] })).json, roundTrip.bin) === 'extension:KHR_draco_mesh_compression', 'Draco models are left alone');
  check(textures.repackBlocker(roundTrip.json, roundTrip.bin) === null, 'plain GLB can be repacked');

  const untouched = path.join(work, 'no-tool.glb');
  fs.writeFileSync(untouched, plain);
  const skipped = await textures.compressGlbTextures({ inputPath: untouched, outputPath: untouched, tool: null });
  check(skipped.status === 'skipped' && skipped.reason === 'tool_unavailable' && fs.readFileSync(untouched).equals(plain), 'missing encoder keeps the plain GLB');
  check(!textures.textureCompressionEnabled({ CLUSTER_MODEL_TEXTURE_COMPRESSION: 'off' }) && textures.textureCompressionEnabled({}), 'compression can be switched off');
  check(textures.basisuCandidates('/srv/cluster', 'win32', {})[0] === path.join('/srv/cluster', 'bin', 'runtime', 'basisu', 'basisu.exe'), 'installer copy is looked for first');

  const tool = await textures.resolveBasisuTool(work, process.env);
  if (!tool) {
    if (process.env.CLUSTER_KTX2_TEST_REQUIRE_TOOL === '1') check(false, 'basisu is available (CLUSTER_BASISU_PATH)');
    console.log('SKIP encoder cases: set CLUSTER_BASISU_PATH to run them');
  } else {
    const target = path.join(work, 'model.glb');
    fs.writeFileSync(target, plain);
    const result = await textures.compressGlbTextures({ inputPath: target, outputPath: target, tool });
    check(result.status === 'compressed' && result.imagesCompressed === 2 && result.imagesKept === 1, 'colour and normal maps compressed, 30px texture kept');
    check(result.bytesAfter < result.bytesBefore, 'compressed GLB is smaller');
    const { json, bin } = textures.readGlb(fs.readFileSync(target));
    check(json.images[0].mimeType === 'image/ktx2' && json.images[1].mimeType === 'image/ktx2' && json.images[2].mimeType === 'image/png', 'image types updated');
    check(json.textures[0].extensions.KHR_texture_basisu.source === 0 && json.textures[0].source === undefined && json.textures[0].sampler === 0 && json.textures[2].source === 2, 'textures point at KTX2 through KHR_texture_basisu');
    check(json.extensionsUsed.includes('KHR_texture_basisu') && json.extensionsRequired.includes('KHR_texture_basisu'), 'extension declared as used and required');
    check(json.bufferViews.every((view) => view.byteOffset % 4 === 0) && json.buffers[0].byteLength <= bin.length, 'buffer views aligned and inside the binary chunk');
    const viewBytes = (index) => bin.subarray(json.bufferViews[index].byteOffset, json.bufferViews[index].byteOffset + json.bufferViews[index].byteLength);
    check(viewBytes(0).equals(positions) && viewBytes(1).equals(uvs) && viewBytes(2).equals(indices), 'geometry bytes unchanged');
    check(viewBytes(3).toString('latin1', 1, 7) === 'KTX 20' && viewBytes(4).toString('latin1', 1, 7) === 'KTX 20', 'KTX2 containers written');
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
console.log(`KTX2 model textures: ${passed} checks passed`);
