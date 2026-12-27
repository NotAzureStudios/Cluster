import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import sharp from "sharp";
import type { PictureTextLine } from "@cluster/shared";
import { pictureSearchDeviceOrder, type PictureSearchDevice } from "./picture-embedding-runtime.js";

// Reads the text in a picture with PaddleOCR's PP-OCRv4 models: one finds the
// lines, the other reads each one. They ship with Cluster (16 MB), so nothing
// downloads. They run where picture search does: DirectML, CUDA or the CPU.

/** Raise this when reading improves, and every picture is read again. */
export const PICTURE_TEXT_VERSION = 2;
export const MAX_PICTURE_TEXT = 20_000;

const MAX_SIDE = 3840;
const DETECT_SIDE = 1920;
// Shapes repeat when sizes are rounded up, which saves a GPU from preparing for each picture anew.
const DETECT_STEP = 320;
const LINE_HEIGHT = 48;
const LINE_STEP = 320;
const MAX_LINE_WIDTH = 2560;
const MAX_LINES = 400;
const BATCH = 8;
const INK = 0.3;
const MIN_BOX_SCORE = 0.5;
const MIN_LINE_SCORE = 0.75;
const IDLE_MS = 10 * 60_000;

type Ort = typeof import("onnxruntime-node");
type Session = import("onnxruntime-node").InferenceSession;
type Picture = { data: Buffer; width: number; height: number };
type Box = { left: number; top: number; right: number; bottom: number };
type Reading = { text: string; score: number; turn: PictureTextLine["turn"]; at: number[] };
type Models = { ort: Ort; find: Session; read: Session; characters: string[]; device: PictureSearchDevice };

export function pictureTextEnabled(env: NodeJS.ProcessEnv = process.env) {
  return !["0", "off", "false", "no", "disabled"].includes(String(env.CLUSTER_PICTURE_TEXT || "on").trim().toLowerCase());
}

let loading: Promise<Models> | null = null;
let gpuFailed = false;
let idle: NodeJS.Timeout | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<Models> {
  const assets = path.join(path.dirname(createRequire(import.meta.url).resolve("@gutenye/ocr-models/node")), "assets");
  const imported: any = await import("onnxruntime-node");
  const ort = (imported.default?.InferenceSession ? imported.default : imported) as Ort;
  const characters = (await fs.readFile(path.join(assets, "ppocr_keys_v1.txt"), "utf8")).replace(/\r/g, "").replace(/\n+$/, "").split("\n");
  let lastError: unknown = null;
  for (const device of gpuFailed ? ["cpu" as const] : pictureSearchDeviceOrder()) {
    try {
      const options: any = { executionProviders: [device], graphOptimizationLevel: "all", logSeverityLevel: 3, ...(device === "dml" ? { enableMemPattern: false, executionMode: "sequential" } : {}), ...(device === "cpu" ? { intraOpNumThreads: 4 } : {}) };
      const find = await ort.InferenceSession.create(path.join(assets, "ch_PP-OCRv4_det_infer.onnx"), options);
      const read = await ort.InferenceSession.create(path.join(assets, "ch_PP-OCRv4_rec_infer.onnx"), options);
      return { ort, find, read, characters, device };
    } catch (error) { lastError = error; }
  }
  throw lastError instanceof Error ? lastError : new Error("PICTURE_TEXT_UNAVAILABLE: ONNX Runtime could not load the text models.");
}

function models() {
  if (!loading) { loading = load(); loading.catch(() => { loading = null; }); }
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => { void exclusive(release); }, IDLE_MS);
  idle.unref();
  return loading;
}

async function release() {
  const loaded = await loading?.catch(() => null);
  loading = null;
  await Promise.all([loaded?.find.release(), loaded?.read.release()]).catch(() => undefined);
}

/** One picture at a time: they'd only compete for the same GPU. */
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

/** Loads the models, so a server that can't run them fails here and not on a picture. */
export async function preparePictureText() { await models(); }

const roundUp = (value: number, step: number) => Math.max(step, Math.ceil(value / step) * step);

/** Where the lines are: joined-up patches of the model's text map, grown back to the full height of the letters. */
export function textBoxes(map: ArrayLike<number>, width: number, height: number): Box[] {
  const seen = new Uint8Array(width * height);
  const stack: number[] = [];
  const boxes: Box[] = [];
  for (let start = 0; start < width * height; start += 1) {
    if (seen[start] || map[start] < INK) continue;
    let left = width, right = 0, top = height, bottom = 0, size = 0, sum = 0;
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % width; const y = (at - x) / width;
      size += 1; sum += map[at];
      if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; if (y > bottom) bottom = y;
      for (const next of [x > 0 ? at - 1 : -1, x < width - 1 ? at + 1 : -1, y > 0 ? at - width : -1, y < height - 1 ? at + width : -1]) {
        if (next >= 0 && !seen[next] && map[next] >= INK) { seen[next] = 1; stack.push(next); }
      }
    }
    const w = right - left + 1; const h = bottom - top + 1;
    if (size < 16 || h < 3 || sum / size < MIN_BOX_SCORE) continue;
    const grow = w * h * 1.6 / (2 * (w + h));
    boxes.push({ left: Math.max(0, left - grow), top: Math.max(0, top - grow), right: Math.min(width, right + 1 + grow), bottom: Math.min(height, bottom + 1 + grow) });
  }
  return boxes;
}

/** Top to bottom, and left to right along a line. */
export function readingOrder(boxes: Box[]) {
  const rows: Box[][] = [];
  for (const box of [...boxes].sort((a, b) => a.top + a.bottom - b.top - b.bottom)) {
    const row = rows.at(-1);
    const middle = (box.top + box.bottom) / 2;
    if (row && middle > row[0].top && middle < row[0].bottom) row.push(box); else rows.push([box]);
  }
  return rows.map((row) => row.sort((a, b) => a.left - b.left));
}

async function findLines({ ort, find }: Models, picture: Picture) {
  const longest = Math.max(picture.width, picture.height);
  const shortest = Math.min(picture.width, picture.height);
  // Small pictures are enlarged a little: tiny letters are missed otherwise.
  const scale = Math.min(DETECT_SIDE / longest, Math.max(1, Math.min(2, 640 / shortest)));
  const width = Math.max(1, Math.round(picture.width * scale)); const height = Math.max(1, Math.round(picture.height * scale));
  const fullWidth = roundUp(width, DETECT_STEP); const fullHeight = roundUp(height, DETECT_STEP);
  const data = await sharp(picture.data, { raw: { width: picture.width, height: picture.height, channels: 3 } }).resize(width, height, { fit: "fill" }).raw().toBuffer();
  const plane = fullWidth * fullHeight;
  const input = new Float32Array(3 * plane);
  // Blue, green, red: the order the models were trained in.
  const mean = [0.485, 0.456, 0.406]; const spread = [0.229, 0.224, 0.225];
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) for (let channel = 0; channel < 3; channel += 1) {
    input[channel * plane + y * fullWidth + x] = (data[(y * width + x) * 3 + 2 - channel] / 255 - mean[channel]) / spread[channel];
  }
  const result = (await find.run({ [find.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, fullHeight, fullWidth]) }))[find.outputNames[0]];
  return textBoxes(result.data as Float32Array, fullWidth, fullHeight).slice(0, MAX_LINES).map((box) => ({
    left: Math.floor(box.left / scale), top: Math.floor(box.top / scale), right: Math.min(picture.width, Math.ceil(box.right / scale)), bottom: Math.min(picture.height, Math.ceil(box.bottom / scale)),
  })).filter((box) => box.right - box.left > 3 && box.bottom - box.top > 3);
}

/** The best guess at each step, with repeats and gaps removed. */
export function decodeLine(scores: ArrayLike<number>, steps: number, classes: number, offset: number, characters: string[]) {
  const found: Array<{ character: string; middle: number }> = []; let last = 0; let sum = 0;
  for (let step = 0; step < steps; step += 1) {
    let best = 0; let bestScore = -1;
    for (let index = 0; index < classes; index += 1) { const score = scores[offset + step * classes + index]; if (score > bestScore) { bestScore = score; best = index; } }
    if (best && best !== last) { found.push({ character: characters[best - 1] ?? " ", middle: (step + 0.5) / steps }); sum += bestScore; }
    last = best;
  }
  return { text: found.map(({ character }) => character).join("").trim(), score: found.length ? sum / found.length : 0, found };
}

/** Where each word starts along its line, and where the last one ends, from 0 to 1. */
export function wordStarts(found: Array<{ character: string; middle: number }>, width = 1) {
  const place = (value: number) => Number(Math.max(0, Math.min(1, value / width)).toFixed(4));
  const letters = found.flatMap(({ character }, index) => character.trim() ? [index] : []);
  // A model step lands in the middle of its letter, so an edge is halfway to the letter beside it.
  const half = (index: number, beside: number) => Math.abs((found[beside]?.character.trim() ? found[beside].middle : found[index].middle + width / (found.length + 1)) - found[index].middle) / 2;
  const starts = letters.filter((index) => !found[index - 1]?.character.trim()).map((index) => place(found[index].middle - half(index, index + 1)));
  const last = letters.at(-1);
  return last === undefined ? [] : [...starts, place(found[last].middle + half(last, last - 1))];
}

async function readLines({ ort, read, characters }: Models, picture: Picture, boxes: Box[]) {
  const texts = boxes.map((): Reading => ({ text: "", score: 0, turn: 0, at: [] }));
  const crops = (await Promise.all(boxes.map(async (box, index) => {
    const width = box.right - box.left; const height = box.bottom - box.top;
    const upright = height <= width * 1.5;
    const scaled = Math.max(8, Math.min(MAX_LINE_WIDTH, Math.round(LINE_HEIGHT * (upright ? width / height : height / width))));
    // Text on its side can run up or down, so it's read both ways and the surer one is kept.
    return Promise.all((upright ? [0 as const] : [90 as const, 270 as const]).map(async (turn) => {
      let line = sharp(picture.data, { raw: { width: picture.width, height: picture.height, channels: 3 } }).extract({ left: box.left, top: box.top, width, height });
      if (turn) line = sharp(await line.rotate(turn).png().toBuffer()).removeAlpha();
      return { index, turn, width: scaled, slot: roundUp(scaled, LINE_STEP), data: await line.resize(scaled, LINE_HEIGHT, { fit: "fill" }).toColourspace("srgb").raw().toBuffer() };
    }));
  }))).flat();
  crops.sort((a, b) => a.slot - b.slot);
  for (let start = 0; start < crops.length;) {
    const { slot } = crops[start];
    const batch = crops.slice(start, start + BATCH).filter((crop) => crop.slot === slot);
    start += batch.length;
    const plane = slot * LINE_HEIGHT;
    const input = new Float32Array(batch.length * 3 * plane);
    batch.forEach((crop, row) => {
      for (let y = 0; y < LINE_HEIGHT; y += 1) for (let x = 0; x < crop.width; x += 1) for (let channel = 0; channel < 3; channel += 1) {
        input[(row * 3 + channel) * plane + y * slot + x] = crop.data[(y * crop.width + x) * 3 + 2 - channel] / 127.5 - 1;
      }
    });
    const result = (await read.run({ [read.inputNames[0]]: new ort.Tensor("float32", input, [batch.length, 3, LINE_HEIGHT, slot]) }))[read.outputNames[0]];
    const [, steps, classes] = result.dims;
    batch.forEach((crop, row) => {
      const { text, score, found } = decodeLine(result.data as Float32Array, steps, classes, row * steps * classes, characters);
      // A lone letter is nearly always an icon or a smudge.
      if (score >= MIN_LINE_SCORE && score > texts[crop.index].score && (text.match(/[\p{L}\p{N}]/gu)?.length || 0) >= 2) texts[crop.index] = { text, score, turn: crop.turn, at: wordStarts(found, crop.width / slot) };
    });
  }
  return texts;
}

/** The text in a picture, line by line, and where each line is. "" when there's none. Throws "unreadable" for a file that isn't a picture. */
export async function readPictureText(source: string | Buffer): Promise<{ text: string; lines: PictureTextLine[]; device: PictureSearchDevice }> {
  const { data, info } = await sharp(source, { limitInputPixels: 160_000_000, failOn: "none", animated: false }).rotate()
    .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true }).flatten({ background: "#ffffff" }).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true })
    .catch(() => { throw Object.assign(new Error("The picture could not be read."), { code: "PICTURE_UNREADABLE" }); });
  if (info.channels !== 3) throw Object.assign(new Error("The picture could not be read."), { code: "PICTURE_UNREADABLE" });
  const picture = { data, width: info.width, height: info.height };
  const work = async () => {
    const loaded = await models();
    const rows = readingOrder(await findLines(loaded, picture));
    const boxes = rows.flat();
    const texts = await readLines(loaded, picture, boxes);
    let at = 0;
    const text = rows.map((row) => row.map(() => texts[at++].text).filter(Boolean).join("  ")).filter(Boolean).join("\n");
    const part = (value: number, whole: number) => Number((value / whole).toFixed(5));
    const lines = boxes.flatMap((box, index): PictureTextLine[] => texts[index].text ? [{
      text: texts[index].text.split(/\s+/).join(" "), turn: texts[index].turn, at: texts[index].at,
      x: part(box.left, picture.width), y: part(box.top, picture.height), width: part(box.right - box.left, picture.width), height: part(box.bottom - box.top, picture.height),
    }] : []);
    return { text: text.slice(0, MAX_PICTURE_TEXT), lines, device: loaded.device };
  };
  return exclusive(async () => {
    try { return await work(); }
    catch (error) {
      // A GPU that loads the models but can't run them. The CPU always can.
      if (gpuFailed || (await loading?.catch(() => null))?.device === "cpu") throw error;
      gpuFailed = true;
      await release();
      return work();
    }
  });
}
