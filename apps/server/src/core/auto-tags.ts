import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { PICTURE_SEARCH_MODEL, type PictureEmbeddingRuntime } from "./picture-embedding-runtime.js";

// Tags for what a picture shows. Every tag below has a CLIP text embedding, and
// a picture gets the tags its own embedding is closest to. The list is fixed,
// so tags stay consistent and searchable. It says what's in a picture, never
// who: nothing here describes a person's identity or looks.

/** Raise this when the tags or the rules change, and every picture is tagged again from its stored embedding. */
export const AUTO_TAGS_VERSION = 1;

type TagGroup = { name: string; limit: number; minimum: number; tags: Array<[tag: string, prompt: string]> };
const photo = (names: string): Array<[string, string]> => names.split(",").map((name) => name.trim()).filter(Boolean).map((name) => [name, `a photo of ${/^(food|people|clouds|snow|fire|water|mountains|fireworks|text|jewelry|clothing|furniture|stars|grass|money|shoes|glasses|fruit|vegetables|smoke|lightning|rain)$/.test(name) ? "" : /^[aeiou]/.test(name) ? "an " : "a "}${name}`]);

// "" is an answer too: it wins when none of the group's tags describe the picture.
const GROUPS: TagGroup[] = [
  { name: "kind", limit: 1, minimum: 0.5, tags: [
    ["photo", "a photograph taken with a camera"],
    ["game screenshot", "a screenshot of a video game"],
    ["screenshot", "a screenshot of a computer program or website"],
    ["3D render", "a 3D render of an object on a plain background"],
    ["concept art", "digital concept art, a painted illustration"],
    ["drawing", "a hand drawn pencil sketch"],
    ["pixel art", "pixel art"],
    ["cartoon", "a cartoon"],
    ["logo", "a logo on a plain background"],
    ["icon", "a simple flat app icon"],
    ["diagram", "a diagram or flowchart"],
    ["chart", "a chart or graph of data"],
    ["map", "a map"],
    ["document", "a scanned document or page of text"],
    ["texture", "a seamless surface texture"],
    ["", "a plain solid color"],
    ["", "a blank grey square"],
  ] },
  { name: "light", limit: 1, minimum: 0.7, tags: [
    ["night", "a photo taken outdoors at night"],
    ["sunset", "a photo of a sunset or sunrise"],
    ["", "a photo taken in daylight"],
    ["", "a photo taken indoors"],
    ["", "a plain picture with no scenery"],
  ] },
  { name: "setting", limit: 1, minimum: 0.7, tags: [
    ["indoors", "a photo taken indoors, inside a room"],
    ["outdoors", "a photo taken outdoors"],
    ["", "an object on a plain background"],
    ["", "a picture of text or graphics"],
  ] },
  { name: "content", limit: 5, minimum: 0.2, tags: [
    ...photo(`person, crowd, baby, hand, dog, cat, bird, horse, fish, insect, butterfly, spider, snake, bear, cow, sheep, rabbit, squirrel, wild animal, dinosaur, dragon, monster, robot, skeleton, zombie, alien,
      car, truck, motorcycle, bicycle, bus, train, airplane, helicopter, drone, boat, ship, spaceship, tank, rocket,
      beach, ocean, underwater scene, lake, river, waterfall, island, mountains, forest, desert, field, grass, garden, flower, tree, mushroom, cave, volcano, snow, rain, lightning, clouds, sky, stars, moon, planet, rainbow, fire, smoke, explosion, fireworks,
      city, street, building, skyscraper, house, castle, ruins, bridge, tower, church, farm, factory, park, playground, stadium, parking lot, airport,
      kitchen, bedroom, bathroom, living room, office, desk, classroom, store, restaurant, gym, stage, stairs, door, window, furniture, chair, table, lamp,
      food, fruit, vegetables, pizza, burger, cake, bread, coffee, drink, bottle,
      computer, laptop, phone, keyboard, monitor, game controller, camera, microphone, headphones, circuit board, cables, television, clock, tool,
      sword, gun, shield, armor, treasure chest, coin, gem, key, potion, crate, barrel, sign, flag, book, toy, ball, guitar, piano, drum kit, painting, sculpture, poster, jewelry, watch, clothing, shoes, hat, glasses, bag, box, money, map, balloon, Christmas tree`),
    ["group of people", "a photo of a group of people"],
    ["aerial view", "an aerial photo of the ground from a plane or drone"],
    ["concert", "a photo of a concert"],
    ["party", "a photo of a party"],
    ["wedding", "a photo of a wedding"],
    ["sports", "a photo of people playing sports"],
    ["game menu", "a video game menu screen with buttons"],
    ["code", "a screenshot of programming code"],
    ["website", "a screenshot of a website"],
    ["spreadsheet", "a screenshot of a spreadsheet"],
    ["chat", "a screenshot of a chat conversation"],
    ["text", "a picture of large text"],
    ["character", "a 3D video game character model"],
    ["first-person view", "a first-person shooter game with a weapon in view"],
    ["", "a blurry picture of nothing in particular"],
    ["", "a plain solid color"],
    ["", "an abstract pattern"],
  ] },
];
// CLIP was trained with similarities multiplied by 100 before the softmax.
const SCALE = 100;
// Below this, even the best tag in the list has little to do with the picture.
const MINIMUM_SIMILARITY = 0.2;
const TAG_COUNT = GROUPS.reduce((sum, group) => sum + group.tags.length, 0);

export const AUTO_TAG_NAMES = [...new Set(GROUPS.flatMap((group) => group.tags.map(([tag]) => tag.toLowerCase())).filter(Boolean))];

/** The tags for one picture, most certain first. tagVectors has one row per prompt, in GROUPS order. */
export function pickAutoTags(picture: Float32Array, tagVectors: Float32Array[]) {
  const picked: Array<{ tag: string; score: number }> = [];
  let offset = 0;
  for (const group of GROUPS) {
    const scores = group.tags.map((_, index) => { let sum = 0; const vector = tagVectors[offset + index]; for (let at = 0; at < picture.length; at += 1) sum += picture[at] * vector[at]; return sum; });
    offset += group.tags.length;
    const best = Math.max(...scores);
    const weights = scores.map((score) => Math.exp((score - best) * SCALE));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    group.tags.map(([tag], index) => ({ tag: tag.toLowerCase(), score: weights[index] / total, similarity: scores[index] }))
      .filter((entry) => entry.tag && entry.score >= group.minimum && entry.similarity >= MINIMUM_SIMILARITY)
      .sort((a, b) => b.score - a.score).slice(0, group.limit).forEach(({ tag, score }) => { if (!picked.some((entry) => entry.tag === tag)) picked.push({ tag, score }); });
  }
  return picked;
}

const cached = new WeakMap<PictureEmbeddingRuntime, Promise<Float32Array[]>>();

/** The tag list's own embeddings: worked out once (a few seconds on the CPU), then read from a file beside the model. */
export function autoTagVectors(runtime: PictureEmbeddingRuntime) {
  let vectors = cached.get(runtime);
  if (!vectors) {
    vectors = loadVectors(runtime);
    cached.set(runtime, vectors);
    vectors.catch(() => cached.delete(runtime));
  }
  return vectors;
}

async function loadVectors(runtime: PictureEmbeddingRuntime) {
  const prompts = GROUPS.flatMap((group) => group.tags.map(([, prompt]) => prompt));
  const { dimensions, id } = PICTURE_SEARCH_MODEL;
  const file = path.join(runtime.modelRoot, `auto-tags-${createHash("sha256").update(JSON.stringify([id, prompts])).digest("hex").slice(0, 16)}.bin`);
  const saved = await fs.readFile(file).catch(() => null);
  if (saved?.byteLength === TAG_COUNT * dimensions * 4) {
    const all = new Float32Array(new Uint8Array(saved).buffer);
    return prompts.map((_, index) => all.subarray(index * dimensions, (index + 1) * dimensions));
  }
  const vectors: Float32Array[] = [];
  for (const prompt of prompts) vectors.push(await runtime.embedText(prompt));
  const all = new Float32Array(TAG_COUNT * dimensions);
  vectors.forEach((vector, index) => all.set(vector, index * dimensions));
  // Only saves time after a restart, so failing to save it changes nothing.
  await fs.writeFile(`${file}.partial`, Buffer.from(all.buffer), { mode: 0o640 }).then(() => fs.rename(`${file}.partial`, file)).catch(() => undefined);
  return vectors;
}
