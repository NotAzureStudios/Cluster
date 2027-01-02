/**
 * Lining a script up with what was really said. Captions say when; the words
 * say where in the script. Without captions, the script is stretched over the
 * video by how many words each line has, which is only about right.
 */
export type ScriptLine = { text: string; heading: boolean; at: number; end: number; matched: boolean; watching: number | null; lost: number | null };
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];

/** What's said, line by line, with its headings. */
export function scriptLines(body: string) {
  const lines: Array<{ text: string; heading: boolean }> = [];
  for (const raw of body.replace(/\u200b/g, "").split(/\r?\n/)) {
    const heading = /^#{1,6}\s+(.+)$/.exec(raw.trim());
    if (heading) { lines.push({ text: heading[1]!.trim(), heading: true }); continue; }
    // Quotes are what's on screen, and media isn't said either.
    const said = raw.trim();
    if (said && !/^(>|#|!\[|---|```)/.test(said)) lines.push({ text: said, heading: false });
  }
  return lines;
}

/** The longest run of script and caption words in the same order, by where each pair starts. */
function anchors(script: string[], said: string[]) {
  const places = new Map<string, number[]>();
  // Three words in a row are rare enough to trust; single words aren't.
  for (let index = 0; index + 2 < said.length; index += 1) { const key = said.slice(index, index + 3).join(" "); places.set(key, [...(places.get(key) || []), index]); }
  const pairs: Array<[number, number]> = [];
  for (let index = 0; index + 2 < script.length; index += 1) { const found = places.get(script.slice(index, index + 3).join(" ")); if (found && found.length <= 3) for (const place of [...found].reverse()) pairs.push([index, place]); }
  const tails: number[] = [], before = new Array<number>(pairs.length).fill(-1);
  for (let index = 0; index < pairs.length; index += 1) {
    let low = 0, high = tails.length;
    while (low < high) { const middle = (low + high) >> 1; if (pairs[tails[middle]!]![1] < pairs[index]![1]) low = middle + 1; else high = middle; }
    if (low > 0) before[index] = tails[low - 1]!;
    tails[low] = index;
  }
  const out: Array<[number, number]> = [];
  for (let index = tails.length ? tails[tails.length - 1]! : -1; index >= 0; index = before[index]!) out.push(pairs[index]!);
  return out.reverse();
}

export function matchScript(body: string, duration: number, captions: Array<{ at: number; text: string }> | null, retention: Array<{ at: number; watching: number }>) {
  const lines = scriptLines(body), script: string[] = [], starts: number[] = [];
  for (const line of lines) { starts.push(script.length); if (!line.heading) script.push(...words(line.text)); }
  const said: string[] = [], saidAt: number[] = [];
  (captions || []).forEach((caption, index, all) => { const list = words(caption.text), until = all[index + 1]?.at ?? caption.at + list.length / 2.5; list.forEach((word, place) => { said.push(word); saidAt.push(caption.at + Math.min(until - caption.at, 8) * (place / list.length)); }); });
  const found = anchors(script, said), known = new Map(found.map(([from, to]) => [from, saidAt[to]!]));
  // Fewer than one line in ten recognised means it isn't this script, or barely.
  const matched = found.length >= 6 && found.length >= script.length / 10;
  const points: Array<[number, number]> = matched ? [[0, Math.min(known.get(0) ?? 0, saidAt[0] ?? 0)], ...found.map(([from, to]) => [from, saidAt[to]!] as [number, number]), [script.length, duration]] : [[0, 0], [script.length, duration]];
  const when = (word: number) => { let index = 1; while (index < points.length - 1 && points[index]![0] < word) index += 1; const [a, from] = points[index - 1]!, [b, to] = points[index]!; return b === a ? to : from + (to - from) * Math.max(0, Math.min(1, (word - a) / (b - a))); };
  const watching = (at: number) => { if (!retention.length || !duration) return null; const share = at / duration; let best = retention[0]!; for (const point of retention) { if (Math.abs(point.at - share) < Math.abs(best.at - share)) best = point; } return best.watching; };
  const rows: ScriptLine[] = lines.map((line, index) => {
    const at = when(starts[index]!), end = when(starts[index + 1] ?? script.length), before = watching(at), after = watching(end);
    return { ...line, at: Math.round(at), end: Math.round(end), matched: matched && !line.heading && found.some(([from]) => from >= starts[index]! && from < (starts[index + 1] ?? script.length)), watching: before, lost: line.heading || before == null || after == null ? null : Math.round((before - after) * 1000) / 1000 };
  });
  return { matched, lines: rows };
}

/** Chapters from the script's headings, by YouTube's own rules. */
export function scriptChapters(lines: Array<Pick<ScriptLine, "heading" | "text" | "at">>) {
  const heads = lines.filter((line) => line.heading).map((line, index) => ({ at: index ? line.at : 0, text: line.text })), kept: typeof heads = [];
  for (const head of heads) if (!kept.length || head.at - kept[kept.length - 1]!.at >= 10) kept.push(head);
  const clock = (at: number) => { const hours = Math.floor(at / 3600), minutes = Math.floor((at % 3600) / 60), seconds = String(Math.floor(at % 60)).padStart(2, "0"); return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}` : `${minutes}:${seconds}`; };
  return kept.length >= 3 ? kept.map((head) => `${clock(head.at)} ${head.text}`).join("\n") : "";
}
