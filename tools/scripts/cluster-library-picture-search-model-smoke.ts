// End-to-end check of Library picture search with the real CLIP model:
// downloads it, embeds two solid-colour pictures and two descriptions, and
// expects each picture to sit closest to its own description.
// Run with: npx tsx tools/scripts/cluster-library-picture-search-model-smoke.ts
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { PICTURE_SEARCH_MODEL, PictureEmbeddingRuntime } from "../../apps/server/src/core/picture-embedding-runtime.ts";

const modelRoot = process.env.PICTURE_SEARCH_SMOKE_MODEL_DIR || path.join(os.tmpdir(), "cluster-picture-search-model");
const work = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-picture-search-"));
const runtime = new PictureEmbeddingRuntime(modelRoot);
const dot = (a: Float32Array, b: Float32Array) => a.reduce((sum, value, index) => sum + value * b[index], 0);

const started = Date.now();
await runtime.ensureModel();
const status = await runtime.currentStatus();
console.log("model ready", JSON.stringify({ state: status.state, downloadedBytes: status.downloadedBytes, seconds: Math.round((Date.now() - started) / 1000) }));
const manifest = await runtime.readManifest();
console.log("manifest", JSON.stringify(manifest?.files));

const picture = async (name: string, rgb: { r: number; g: number; b: number }) => {
  const file = path.join(work, `${name}.png`);
  await sharp({ create: { width: 320, height: 240, channels: 3, background: rgb } }).png().toFile(file);
  return file;
};
const red = await runtime.embedImage(await picture("red", { r: 220, g: 20, b: 20 }));
const blue = await runtime.embedImage(await picture("blue", { r: 20, g: 40, b: 220 }));
const redText = await runtime.embedText("a plain red square");
const blueText = await runtime.embedText("a plain blue square");
for (const vector of [red.vector, blue.vector, redText, blueText]) {
  assert.equal(vector.length, PICTURE_SEARCH_MODEL.dimensions);
  assert.ok(Math.abs(dot(vector, vector) - 1) < 1e-3, "embeddings are unit length");
}
const scores = { redPicture: { red: dot(red.vector, redText), blue: dot(red.vector, blueText) }, bluePicture: { red: dot(blue.vector, redText), blue: dot(blue.vector, blueText) } };
console.log("device", red.device, "scores", JSON.stringify(scores));
assert.ok(scores.redPicture.red > scores.redPicture.blue, "the red picture is closest to the red description");
assert.ok(scores.bluePicture.blue > scores.bluePicture.red, "the blue picture is closest to the blue description");
await fs.rm(work, { recursive: true, force: true });
console.log("PASS Library picture search model smoke");
