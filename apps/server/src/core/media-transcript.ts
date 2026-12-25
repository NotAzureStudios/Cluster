/**
 * Speech transcripts: whisper.cpp output to WebVTT, and what chapters and the
 * description draft can learn from the words. Pure: no I/O.
 */

export type TranscriptSegment = { start: number; end: number; text: string };
export type TranscriptChapter = { start: number; title: string };

const MAX_SEGMENTS = 20_000;
const MAX_SEGMENT_CHARS = 500;

function cleanText(value: unknown) {
  return String(value ?? "")
    // whisper.cpp marks non-speech as [Music], (applause), ♪ etc.
    .replace(/\[[^\]]{0,40}\]|\([^)]{0,40}\)|[♪♫]+/g, " ")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_SEGMENT_CHARS);
}

/** Segments from `whisper-cli -oj` (offsets are milliseconds). */
export function parseWhisperJson(text: string): { language: string | null; segments: TranscriptSegment[] } {
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { return { language: null, segments: [] }; }
  const rows = Array.isArray(parsed?.transcription) ? parsed.transcription.slice(0, MAX_SEGMENTS) : [];
  const segments: TranscriptSegment[] = [];
  for (const row of rows) {
    const start = Number(row?.offsets?.from) / 1000;
    const end = Number(row?.offsets?.to) / 1000;
    const words = cleanText(row?.text);
    if (!words || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start) continue;
    segments.push({ start, end: Math.max(end, start + 0.2), text: words });
  }
  const language = typeof parsed?.result?.language === "string" && /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/i.test(parsed.result.language) ? parsed.result.language.toLowerCase() : null;
  return { language, segments: segments.sort((a, b) => a.start - b.start) };
}

function vttTime(seconds: number) {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const [h, m, s, rest] = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60, ms % 1000];
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${String(rest).padStart(3, "0")}`;
}

function escapeCue(text: string) {
  // "-->" would end the timing line; < and & start tags and entities.
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Lines of at most ~42 characters, two lines per cue, as subtitle guides advise. */
function wrapCue(text: string, width = 42) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  if (lines.length <= 2) return lines.join("\n");
  const half = Math.ceil(text.length / 2);
  const split = text.lastIndexOf(" ", half);
  return split > 0 ? `${text.slice(0, split)}\n${text.slice(split + 1)}` : text;
}

export function transcriptToVtt(segments: TranscriptSegment[], language: string | null = null) {
  const cues = segments.map((segment, index) => {
    const next = segments[index + 1];
    const end = next ? Math.min(segment.end, Math.max(segment.start + 0.2, next.start)) : segment.end;
    return `${vttTime(segment.start)} --> ${vttTime(end)}\n${escapeCue(wrapCue(segment.text))}`;
  });
  const header = language ? `WEBVTT\nKind: captions\nLanguage: ${language}` : "WEBVTT";
  return `${header}\n\n${cues.join("\n\n")}\n`;
}

function parseVttTime(value: string) {
  const match = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(value.trim());
  if (!match) return NaN;
  return Number(match[1] || 0) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4].padEnd(3, "0")) / 1000;
}

/** Cues back out of a WebVTT file (ours or an embedded track converted by FFmpeg). */
export function parseVtt(text: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (const block of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    if (segments.length >= MAX_SEGMENTS) break;
    const lines = block.split("\n");
    const timing = lines.findIndex((line) => line.includes("-->"));
    if (timing < 0) continue;
    const [from, to] = lines[timing].split("-->");
    const start = parseVttTime(from);
    const end = parseVttTime(String(to || "").trim().split(/\s+/)[0] || "");
    const words = cleanText(lines.slice(timing + 1).join(" ").replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"));
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start && words) segments.push({ start, end, text: words });
  }
  return segments;
}

const STOP_WORDS = new Set(("a about above after again all also am an and any are aren't as at be because been before being below between both but by can can't "
  + "could couldn't did didn't do does doesn't doing don't down during each even ever every few for from get gets getting go goes going gonna got gotta had has "
  + "have having he her here hers him his how i i'd i'll i'm i've if in into is isn't it it's its just kind kinda know let let's like little lot make "
  + "me might more most much must my need no nor not now of off oh ok okay on once one only or other our ours out over own pretty quite "
  + "really right said say says see so some something stuff such sure take than thank thanks that that's the their them then there there's these they "
  + "they're thing things think this those through to too uh um under until up us very want wanna was wasn't way we we're we've well were what what's "
  + "when where which while who why will with won't would wouldn't yeah yes yet you you'd you'll you're you've your yours going actually basically "
  + "literally maybe guys hey hi hello welcome today video back alright mean look looks").split(" "));

/** Spoken filler at the start of a sentence, removed before it becomes a title. */
const LEADING_FILLER = /^(?:(?:so|and|but|okay|ok|alright|all right|right|um+|uh+|well|now|yeah|like|anyway|then|also|oh|hey|guys)[,.!]?\s+)+/i;
/** "Let's sculpt the cliff" reads better as a title as "Sculpt the cliff". */
const LEADING_FRAME = /^(?:(?:today|first|next|first of all|finally)[,]?\s+)?(?:let's|let us|we're going to|we are going to|i'm going to|i am going to|we're gonna|i'm gonna|we'll|we will|we need to|you need to|we can|you can|we're|we are|i'm|i am)\s+/i;

function words(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter((word) => word.length > 2 && !STOP_WORDS.has(word) && !/^\d+$/.test(word));
}

function sentences(segments: TranscriptSegment[]) {
  const out: Array<{ start: number; text: string }> = [];
  let current = "", start = 0;
  for (const segment of segments) {
    if (!current) start = segment.start;
    current = current ? `${current} ${segment.text}` : segment.text;
    const parts = current.split(/(?<=[.!?。！？])\s+/);
    while (parts.length > 1) { out.push({ start, text: parts.shift()!.trim() }); start = segment.start; }
    current = parts[0] || "";
    if (current.length > 400) { out.push({ start, text: current.trim() }); current = ""; }
  }
  if (current.trim()) out.push({ start, text: current.trim() });
  return out;
}

function titleCase(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A short phrase from a sentence: filler off the front, at most seven words, no dangling "the". */
export function phraseTitle(sentence: string, maxWords = 7) {
  let text = sentence.replace(LEADING_FILLER, "").replace(LEADING_FRAME, "").replace(/^[^\p{L}\p{N}]+/u, "").replace(/[.!?。！？]+$/, "").trim();
  text = text.split(/[,;:–—]\s+/)[0] || text;
  const list = text.split(/\s+/).slice(0, maxWords);
  while (list.length > 1 && STOP_WORDS.has(list[list.length - 1].toLowerCase().replace(/[^\p{L}']/gu, ""))) list.pop();
  const title = list.join(" ").replace(/[,.;:]+$/, "").slice(0, 100).trim();
  return title.split(/\s+/).length >= 2 ? titleCase(title) : "";
}

/**
 * Chapter starts move to the nearest pause between spoken segments (within a
 * few seconds), so a chapter never opens mid-sentence. YouTube's rules still
 * hold afterwards: 0:00 first, every chapter at least ten seconds.
 */
export function snapChaptersToSpeech(chapters: TranscriptChapter[], segments: TranscriptSegment[], duration: number, window = 4): TranscriptChapter[] {
  if (!segments.length) return chapters;
  const gaps: number[] = [];
  for (let index = 1; index < segments.length; index += 1) if (segments[index].start - segments[index - 1].end >= 0.25) gaps.push(segments[index].start);
  const out: TranscriptChapter[] = [];
  for (const chapter of [...chapters].sort((a, b) => a.start - b.start)) {
    if (chapter.start === 0) { out.push(chapter); continue; }
    const inside = segments.some((segment) => segment.start < chapter.start && segment.end > chapter.start);
    const nearest = inside ? gaps.filter((t) => Math.abs(t - chapter.start) <= window).sort((a, b) => Math.abs(a - chapter.start) - Math.abs(b - chapter.start))[0] : undefined;
    const start = Math.floor(nearest ?? chapter.start);
    const previous = out[out.length - 1];
    if (previous && start - previous.start < 10) { out.push(chapter); continue; }
    if (duration && duration - start < 10) { out.push(chapter); continue; }
    out.push({ ...chapter, start });
  }
  // A snapped chapter could now sit too close to the next unsnapped one.
  const spaced = out.filter((chapter, index) => index === 0 || chapter.start - out[index - 1].start >= 10);
  return spaced.length === out.length ? spaced : chapters;
}

/**
 * Titles from what is said in each chapter. Words that are common in one
 * chapter and rare in the others say what the chapter is about; the first
 * sentence that uses them becomes the title. Chapters with too little speech
 * keep the title they had.
 */
export function titleChaptersFromTranscript(chapters: TranscriptChapter[], segments: TranscriptSegment[], duration: number): TranscriptChapter[] {
  const sorted = [...chapters].sort((a, b) => a.start - b.start);
  if (!segments.length || !sorted.length) return sorted;
  const spans = sorted.map((chapter, index) => ({ start: chapter.start, end: sorted[index + 1]?.start ?? Math.max(duration, chapter.start + 1) }));
  const chapterSentences = spans.map((span) => sentences(segments.filter((segment) => segment.start >= span.start - 0.5 && segment.start < span.end)));
  const counts = chapterSentences.map((list) => {
    const map = new Map<string, number>();
    for (const sentence of list) for (const word of words(sentence.text)) map.set(word, (map.get(word) || 0) + 1);
    return map;
  });
  const documentFrequency = new Map<string, number>();
  for (const map of counts) for (const word of map.keys()) documentFrequency.set(word, (documentFrequency.get(word) || 0) + 1);
  const used = new Set<string>();
  return sorted.map((chapter, index) => {
    const list = chapterSentences[index];
    const totalWords = list.reduce((sum, sentence) => sum + words(sentence.text).length, 0);
    if (totalWords < 6) return chapter;
    const weight = (word: string) => (counts[index].get(word) || 0) * Math.log(1 + sorted.length / (documentFrequency.get(word) || 1));
    let best: { score: number; title: string } | null = null;
    for (const [position, sentence] of list.slice(0, 40).entries()) {
      const title = phraseTitle(sentence.text);
      if (!title || used.has(title.toLowerCase())) continue;
      const keywords = [...new Set(words(title))];
      if (!keywords.length) continue;
      // Early sentences usually introduce the topic; later ones elaborate.
      const score = keywords.reduce((sum, word) => sum + weight(word), 0) / Math.sqrt(keywords.length) * (1 / (1 + position * 0.15));
      if (!best || score > best.score) best = { score, title };
    }
    if (!best) return chapter;
    used.add(best.title.toLowerCase());
    return { ...chapter, title: best.title };
  });
}

/** Chapters improved by the transcript: starts at pauses, titles from the words. */
export function refineChaptersWithTranscript(chapters: TranscriptChapter[], segments: TranscriptSegment[], duration: number) {
  return titleChaptersFromTranscript(snapChaptersToSpeech(chapters, segments, duration), segments, duration);
}

export function chapterListText(chapters: TranscriptChapter[]) {
  const long = chapters.some((chapter) => chapter.start >= 3600);
  const label = (seconds: number) => {
    const total = Math.max(0, Math.floor(seconds));
    const [h, m, s] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
    return long || h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
  };
  return chapters.map((chapter) => `${label(chapter.start)} ${chapter.title}`).join("\n");
}

/**
 * The opening lines of what is said (greetings and filler skipped): a
 * starting point for the YouTube description.
 */
export function openingLines(segments: TranscriptSegment[], maxChars = 400) {
  const opening: string[] = [];
  let length = 0;
  for (const sentence of sentences(segments.filter((segment) => segment.start < 60))) {
    const text = sentence.text.replace(LEADING_FILLER, "").trim();
    if (words(text).length < 3) continue;
    if (/^(hi|hello|hey|what's up|welcome)\b/i.test(sentence.text) && /\b(channel|video|guys|everyone|back)\b/i.test(sentence.text)) continue;
    if (length + text.length > maxChars && opening.length) break;
    opening.push(titleCase(text));
    length += text.length + 1;
    if (opening.length >= 3) break;
  }
  return opening.join(" ").slice(0, maxChars).trim();
}

/** Description draft: the opening lines, then the chapter list. A person edits it; nothing publishes it. */
export function descriptionDraft(opening: string | null | undefined, chapters: TranscriptChapter[]) {
  const parts = [String(opening || "").trim()];
  if (chapters.length >= 3) parts.push(`Chapters\n${chapterListText(chapters)}`);
  return parts.filter(Boolean).join("\n\n");
}
