// End-to-end check of Library picture search with the real CLIP model:
// downloads it, embeds two solid-colour pictures and two descriptions, and
// expects each picture to sit closest to its own description.
// Then tags real photographs, finds a picture from a small, cropped copy, reads
// the text in a scan and a screenshot, and finds a moment in a storyboard.
// Run with: npx tsx tools/scripts/cluster-library-picture-search-model-smoke.ts
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { autoTagVectors, pickAutoTags } from "../../apps/server/src/core/auto-tags.ts";
import { readPictureText } from "../../apps/server/src/core/picture-text.ts";
import { videoFrames } from "../../apps/server/src/core/video-frames.ts";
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

const SCIKIT = "https://raw.githubusercontent.com/scikit-image/scikit-image/v0.24.0/skimage/data/";
const OPENCV = "https://raw.githubusercontent.com/opencv/opencv/4.10.0/samples/data/";
const PHOTOS: Array<[url: string, expected: string[]]> = [
  [`${SCIKIT}chelsea.png`, ["cat"]], [`${SCIKIT}coffee.png`, ["coffee"]], [`${SCIKIT}rocket.jpg`, ["rocket"]], [`${SCIKIT}page.png`, ["document", "text", "book"]],
  [`${SCIKIT}astronaut.png`, []], [`${OPENCV}fruits.jpg`, ["fruit"]], [`${OPENCV}board.jpg`, ["circuit board"]], [`${OPENCV}butterfly.jpg`, ["butterfly"]],
  [`${OPENCV}building.jpg`, ["building"]], [`${OPENCV}home.jpg`, []], [`${OPENCV}aero1.jpg`, ["aerial view", "city"]], [`${OPENCV}squirrel_cls.jpg`, ["squirrel"]],
];
const tagStarted = Date.now();
const tagVectors = await autoTagVectors(runtime);
console.log("tag list ready", tagVectors.length, `${Date.now() - tagStarted} ms`);
const photos: Array<{ name: string; vector: Float32Array; bytes: Buffer }> = [];
const missed: string[] = [];
for (const [url, expected] of PHOTOS) {
  const name = path.basename(url);
  let response = await fetch(url);
  for (let attempt = 1; !response.ok && attempt < 5; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
    response = await fetch(url);
  }
  assert.ok(response.ok, `${url} answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const { vector } = await runtime.embedImage(bytes);
  const tags = pickAutoTags(vector, tagVectors);
  console.log("tags", name, tags.map(({ tag, score }) => `${tag} ${score.toFixed(2)}`).join(", "));
  if (expected.length && !tags.some(({ tag }) => expected.includes(tag))) missed.push(name);
  photos.push({ name, vector, bytes });
}

// Words for something in a picture have to clear the floor that pictures under an
// ordinary search use, and words for nothing in any of them must not.
const SURE_FLOOR = 0.235;
const bestFor = async (words: string) => {
  const vector = await runtime.embedText(words);
  const [best] = photos.map((photo) => ({ name: photo.name, score: dot(vector, photo.vector) })).sort((a, b) => b.score - a.score);
  console.log("words", words, "|", best.name, best.score.toFixed(3));
  return best;
};
for (const [words, name] of [["cat", "chelsea.png"], ["coffee", "coffee.png"], ["rocket launch", "rocket.jpg"], ["green circuit board", "board.jpg"], ["old church", "home.jpg"], ["orange fruit", "fruits.jpg"], ["squirrel eating", "squirrel_cls.jpg"]]) {
  const best = await bestFor(words);
  assert.ok(best.name === name && best.score > SURE_FLOOR, `"${words}" finds ${name}`);
}
for (const words of ["invoice", "meeting notes", "trailer", "environment art", "budget 2026", "patch notes"]) assert.ok((await bestFor(words)).score < SURE_FLOOR, `"${words}" adds no pictures`);

const drawing = async (name: string, svg: string) => {
  const { vector } = await runtime.embedImage(await sharp(Buffer.from(svg)).png().toBuffer());
  console.log("tags", name, pickAutoTags(vector, tagVectors).map(({ tag, score }) => `${tag} ${score.toFixed(2)}`).join(", "));
};
await drawing("grey square", `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#888"/></svg>`);
await drawing("app window", `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" font-family="sans-serif"><rect width="800" height="500" fill="#1b1e24"/><rect width="180" height="500" fill="#14161a"/>${["Home", "Projects", "Library", "Chat", "Calendar", "Settings"].map((label, index) => `<text x="24" y="${50 + index * 40}" fill="#ccc" font-size="16">${label}</text>`).join("")}<text x="210" y="50" fill="#fff" font-size="24">Projects</text>${[0, 1, 2, 3, 4, 5].map((index) => `<rect x="${210 + index % 3 * 190}" y="${80 + Math.floor(index / 3) * 160}" width="170" height="140" rx="10" fill="#2a2f38"/><text x="${224 + index % 3 * 190}" y="${110 + Math.floor(index / 3) * 160}" fill="#ddd" font-size="14">Project ${index + 1}</text>`).join("")}</svg>`);
assert.deepEqual(missed, [], "each of these photos has an obvious tag");

// Reverse picture search: a small, cropped, recompressed copy is closest to the original.
const nearest: string[] = [];
for (const photo of photos) {
  const { width, height } = await sharp(photo.bytes).metadata();
  const copy = await sharp(photo.bytes).extract({ left: Math.round(width * 0.1), top: Math.round(height * 0.1), width: Math.round(width * 0.8), height: Math.round(height * 0.8) }).resize(160).jpeg({ quality: 50 }).toBuffer();
  const { vector } = await runtime.embedImage(copy);
  const ranked = photos.map((entry) => ({ name: entry.name, score: dot(vector, entry.vector) })).sort((a, b) => b.score - a.score);
  nearest.push(`${photo.name}: ${ranked[0].name} ${ranked[0].score.toFixed(3)}, then ${ranked[1].name} ${ranked[1].score.toFixed(3)}, median ${ranked[Math.floor(ranked.length / 2)].score.toFixed(3)}`);
  assert.equal(ranked[0].name, photo.name);
  assert.ok(ranked[0].score > 0.65, `${photo.name} is above the reverse search floor`);
}
console.log(`reverse search\n  ${nearest.join("\n  ")}`);

// Reading text. The models ship with Cluster, so this part downloads nothing.
const readStarted = Date.now();
const scan = await readPictureText(photos.find((photo) => photo.name === "page.png")!.bytes);
console.log("read", scan.device, `${Date.now() - readStarted} ms`, JSON.stringify(scan.text));
assert.match(scan.text, /Region-based segmentation/);
const crash = await readPictureText(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="200"><rect width="100%" height="100%" fill="#101418"/><text x="30" y="60" fill="#ff5555" font-family="monospace" font-size="22">Fatal error in Renderer.cpp</text><text x="30" y="120" fill="#dddddd" font-family="sans-serif" font-size="22">Out of video memory</text></svg>`)).png().toBuffer());
console.log("read", JSON.stringify(crash.text));
assert.match(crash.text, /Renderer\.cpp/);
// Where the words are: the first line of two starts at the left, and its words go left to right.
const [first] = crash.lines;
assert.ok(first.turn === 0 && Math.abs(first.x - 0.03) < 0.02 && first.y < 0.3 && first.y + first.height > 0.2, "the line sits where it was drawn");
assert.ok(first.at.length === first.text.split(" ").length + 1 && first.at.every((at, index) => at >= 0 && at <= 1 && (!index || at > first.at[index - 1])), JSON.stringify(first));
assert.match(crash.text.replace(/\s+/g, ""), /Outofvideomemory/i);
for (const turn of [90, -90]) {
  const side = await readPictureText(await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="700"><rect width="100%" height="100%" fill="#fff"/><g transform="translate(200 350) rotate(${turn})"><text text-anchor="middle" font-family="sans-serif" font-size="44" fill="#111">HARBOR ENTRANCE</text></g></svg>`)).png().toBuffer());
  console.log("read", turn, JSON.stringify(side.text));
  // Words far enough apart are lines of their own, so only the words are certain, not their order.
  assert.ok(side.lines.every((line) => line.turn === (turn === 90 ? 270 : 90)), "and which way it runs is known");
  for (const word of ["HARBOR", "ENTRANCE"]) assert.ok(side.text.includes(word), `${word} turned ${turn} degrees is read`);
}
for (const name of ["chelsea.png", "butterfly.jpg", "rocket.jpg"]) assert.equal((await readPictureText(photos.find((photo) => photo.name === name)!.bytes)).text, "", `${name} has no text`);

// Moments in a video, from the storyboard sheet the scrubber uses.
const scenes = ["rocket.jpg", "chelsea.png", "coffee.png"];
const tiles = await Promise.all(scenes.map((name) => sharp(photos.find((photo) => photo.name === name)!.bytes).removeAlpha().resize(240, 136, { fit: "cover" }).png().toBuffer()));
const sheet = path.join(work, "storyboard.jpg");
await sharp({ create: { width: 4 * 240, height: 136, channels: 3, background: "#000000" } }).composite(tiles.map((input, index) => ({ input, left: index * 240, top: 0 }))).jpeg().toFile(sheet);
const storyboard = { frames: [0, 1, 2, 3].map((index) => ({ index, timeSeconds: index * 10, x: index * 240, y: 0, width: 240, height: 136 })) };
const moments: Array<{ seconds: number; vector: Float32Array }> = [];
for await (const frame of videoFrames(sheet, JSON.stringify({ manifest: storyboard }))) moments.push({ seconds: frame.seconds, vector: (await runtime.embedImage(frame.picture)).vector });
assert.deepEqual(moments.map((moment) => moment.seconds), [0, 10, 20], "the blank tile at the end is left out");
for (const [words, seconds] of [["rocket launch", 0], ["cat", 10], ["coffee", 20]] as const) {
  const vector = await runtime.embedText(words);
  const ranked = moments.map((moment) => ({ seconds: moment.seconds, score: dot(vector, moment.vector) })).sort((a, b) => b.score - a.score);
  console.log("moment", words, JSON.stringify(ranked.map(({ seconds: at, score }) => [at, Number(score.toFixed(3))])));
  assert.equal(ranked[0].seconds, seconds);
  assert.ok(ranked[0].score > SURE_FLOOR, `"${words}" is a sure match in the video`);
}
console.log("scene to scene", moments.slice(1).map((moment, index) => dot(moment.vector, moments[index].vector).toFixed(3)).join(", "));
await fs.rm(work, { recursive: true, force: true });
console.log("PASS Library picture search model smoke");
