import type { PictureTextLine } from "@cluster/shared";

// Finding and copying the text in a picture. Points are in picture pixels.

export type TextSpot = { line: number; word: number; offset: number };
type Size = { width: number; height: number };
type Point = { x: number; y: number };

export const lineWords = (line: PictureTextLine) => line.text.split(" ");
/** How far along the line a word runs: from its start to the next one's. */
export const wordSpan = (line: PictureTextLine, word: number) => ({ start: line.at[word] ?? 0, end: line.at[word + 1] ?? 1 });
export const compareSpots = (a: TextSpot, b: TextSpot) => a.line - b.line || a.word - b.word || a.offset - b.offset;

function distance(line: PictureTextLine, size: Size, point: Point) {
  const left = line.x * size.width; const top = line.y * size.height;
  const x = Math.max(left - point.x, 0, point.x - left - line.width * size.width);
  const y = Math.max(top - point.y, 0, point.y - top - line.height * size.height);
  return Math.hypot(x, y);
}

/** The letter nearest a point, wherever it is. `measure` gives the width of some text. */
export function spotAt(lines: PictureTextLine[], size: Size, point: Point, measure: (text: string) => number): TextSpot | null {
  let line = -1; let nearest = Infinity;
  lines.forEach((entry, index) => { const away = distance(entry, size, point); if (away < nearest) { nearest = away; line = index; } });
  if (line < 0) return null;
  const entry = lines[line];
  const across = (point.x / size.width - entry.x) / entry.width;
  const down = (point.y / size.height - entry.y) / entry.height;
  const along = Math.max(0, Math.min(1, entry.turn === 90 ? 1 - down : entry.turn === 270 ? down : across));
  const words = lineWords(entry);
  let word = 0;
  while (word < words.length - 1 && along >= wordSpan(entry, word + 1).start) word += 1;
  const { start, end } = wordSpan(entry, word);
  const letters = words[word];
  const target = (along - start) / Math.max(end - start, 1e-6) * measure(word < words.length - 1 ? `${letters} ` : letters);
  let offset = 0;
  while (offset < letters.length && (measure(letters.slice(0, offset)) + measure(letters.slice(0, offset + 1))) / 2 < target) offset += 1;
  return { line, word, offset };
}

/** The text between two spots. Pieces side by side in the picture stay on one line. */
export function textBetween(lines: PictureTextLine[], from: TextSpot, to: TextSpot) {
  let text = "";
  for (let index = from.line; index <= to.line; index += 1) {
    const words = lineWords(lines[index]);
    const first = index === from.line ? from : { word: 0, offset: 0 };
    const last = index === to.line ? to : { word: words.length - 1, offset: words.at(-1)!.length };
    const piece = words.slice(first.word, last.word + 1).map((word, at) => word.slice(at === 0 ? first.offset : 0, first.word + at === last.word ? last.offset : undefined)).join(" ");
    if (index > from.line) {
      const before = lines[index - 1]; const middle = lines[index].y + lines[index].height / 2;
      text += middle > before.y && middle < before.y + before.height && lines[index].x > before.x ? "  " : "\n";
    }
    text += piece;
  }
  return text;
}
