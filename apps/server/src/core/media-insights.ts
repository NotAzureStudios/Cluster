/**
 * Chapters, highlights and thumbnail picks from FFmpeg frame measurements.
 * Pure: no I/O. Scene cuts and quiet gaps suggest chapter boundaries; loud,
 * busy stretches suggest highlights; sharp, well-exposed frames away from cuts
 * make thumbnail candidates.
 */

export type FrameSample = { t: number; scene: number; yavg: number; satavg: number; ydif: number; blur: number };
export type LoudnessSample = { t: number; lufs: number };
export type InsightChapter = { start: number; title: string };
export type InsightHighlight = { start: number; end: number; score: number };
export type VideoInsights = { version: 1; durationSeconds: number; sceneCuts: number; chapters: InsightChapter[]; highlights: InsightHighlight[]; pickTimes: number[] };

/** Lines from FFmpeg's `metadata=mode=print` / `ametadata=mode=print`. */
export function parseFrameMetadata(text: string): Array<{ t: number; values: Record<string, number> }> {
  const frames: Array<{ t: number; values: Record<string, number> }> = [];
  for (const line of text.split(/\r?\n/)) {
    const frame = /^frame:\s*\d+\s+pts:\s*-?\d+\s+pts_time:\s*(-?[\d.]+)/.exec(line);
    if (frame) { frames.push({ t: Number(frame[1]), values: {} }); continue; }
    const pair = /^lavfi\.([\w.]+)=(-?[\d.]+(?:e[-+]?\d+)?|-?inf|nan)$/i.exec(line.trim());
    if (pair && frames.length) {
      const value = Number(pair[2]);
      frames[frames.length - 1].values[pair[1]] = Number.isFinite(value) ? value : pair[2].toLowerCase() === "-inf" ? -120 : NaN;
    }
  }
  return frames;
}

export function frameSamples(text: string): FrameSample[] {
  return parseFrameMetadata(text).map(({ t, values }) => ({
    t, scene: values["scd.score"] || 0, yavg: values["signalstats.YAVG"] ?? 128, satavg: values["signalstats.SATAVG"] ?? 0,
    ydif: values["signalstats.YDIF"] || 0, blur: values["blur"] ?? 0,
  })).filter((sample) => Number.isFinite(sample.t) && sample.t >= 0);
}

export function loudnessSamples(text: string): LoudnessSample[] {
  return parseFrameMetadata(text).map(({ t, values }) => ({ t, lufs: Math.max(-70, values["r128.M"] ?? -70) }))
    .filter((sample) => Number.isFinite(sample.t) && sample.t >= 0 && Number.isFinite(sample.lufs));
}

const SCENE_CUT = 12;

function perSecond(duration: number, samples: Array<{ t: number; value: number }>, reduce: (values: number[]) => number, empty: number) {
  const buckets: number[][] = Array.from({ length: Math.max(1, Math.ceil(duration)) }, () => []);
  for (const sample of samples) { const index = Math.min(buckets.length - 1, Math.floor(sample.t)); if (index >= 0) buckets[index].push(sample.value); }
  return buckets.map((values) => values.length ? reduce(values) : empty);
}

function zScores(values: number[]) {
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const sd = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length)) || 1;
  return values.map((value) => (value - mean) / sd);
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
}

/** YouTube needs a 0:00 start, at least three chapters, each at least 10 seconds. */
export function suggestChapters(duration: number, frames: FrameSample[], loudness: LoudnessSample[]): InsightChapter[] {
  if (duration < 30) return [];
  const candidates: Array<{ t: number; score: number }> = frames.filter((frame) => frame.scene >= SCENE_CUT).map((frame) => ({ t: frame.t, score: frame.scene }));
  // Quiet gaps in speech or music are natural topic breaks.
  const loud = perSecond(duration, loudness.map((sample) => ({ t: sample.t, value: sample.lufs })), (values) => Math.max(...values), -70);
  const quiet = Math.min(-45, median(loud) - 18);
  for (let second = 0; second < loud.length;) {
    if (loud[second] > quiet) { second += 1; continue; }
    let end = second; while (end < loud.length && loud[end] <= quiet) end += 1;
    if (end - second >= 1 && end < loud.length) candidates.push({ t: end, score: Math.min(60, 25 + (end - second) * 10) });
    second = end;
  }
  const target = Math.min(15, Math.max(3, Math.round(duration / 120)));
  const spacing = Math.max(10, duration / (target * 2.5));
  const chosen: number[] = [];
  for (const candidate of candidates.sort((a, b) => b.score - a.score)) {
    if (chosen.length >= target - 1) break;
    if (candidate.t < spacing || duration - candidate.t < 10) continue;
    if (chosen.some((t) => Math.abs(t - candidate.t) < spacing)) continue;
    chosen.push(candidate.t);
  }
  // Too few natural breaks: split evenly so YouTube still accepts the list.
  if (chosen.length < 2) {
    chosen.length = 0;
    for (let index = 1; index < 3; index += 1) chosen.push(duration * index / 3);
  }
  return [0, ...chosen.sort((a, b) => a - b)].map((start, index) => ({ start: Math.floor(start), title: index === 0 ? "Intro" : `Chapter ${index + 1}` }));
}

/** The loudest, busiest stretches: candidates for clips and shorts. */
export function suggestHighlights(duration: number, frames: FrameSample[], loudness: LoudnessSample[], count = 5): InsightHighlight[] {
  if (duration < 20) return [];
  const loud = perSecond(duration, loudness.map((sample) => ({ t: sample.t, value: sample.lufs })), (values) => Math.max(...values), -70);
  const motion = perSecond(duration, frames.map((frame) => ({ t: frame.t, value: frame.ydif })), (values) => values.reduce((a, b) => a + b, 0) / values.length, 0);
  const cuts = perSecond(duration, frames.map((frame) => ({ t: frame.t, value: frame.scene >= SCENE_CUT ? 1 : 0 })), (values) => values.reduce((a, b) => a + b, 0), 0);
  const [zLoud, zMotion, zCuts] = [zScores(loud), zScores(motion), zScores(cuts)];
  const energy = loud.map((_, second) => 0.5 * zLoud[second] + 0.3 * zMotion[second] + 0.2 * zCuts[second]);
  const window = Math.max(5, Math.min(20, Math.floor(duration / 4)));
  const windows: Array<{ start: number; score: number }> = [];
  for (let start = Math.min(3, Math.floor(duration / 10)); start + window <= energy.length; start += 1) {
    windows.push({ start, score: energy.slice(start, start + window).reduce((a, b) => a + b, 0) / window });
  }
  const picked: Array<{ start: number; score: number }> = [];
  for (const candidate of windows.sort((a, b) => b.score - a.score)) {
    if (picked.length >= count) break;
    if (picked.some((other) => Math.abs(other.start - candidate.start) < window)) continue;
    picked.push(candidate);
  }
  const best = Math.max(...picked.map((entry) => entry.score), 0.0001);
  const worst = Math.min(...picked.map((entry) => entry.score), 0);
  return picked.sort((a, b) => a.start - b.start).map((entry) => ({
    start: entry.start, end: Math.min(Math.ceil(duration), entry.start + window),
    score: Math.round(100 * (entry.score - worst) / Math.max(0.0001, best - worst)),
  }));
}

/** Sharp, colourful, well-exposed frames away from cuts, spread across the video. */
export function suggestThumbnailTimes(duration: number, frames: FrameSample[], count = 5): number[] {
  const cuts = frames.filter((frame) => frame.scene >= SCENE_CUT).map((frame) => frame.t);
  const usable = frames.filter((frame) => frame.t >= Math.min(1, duration / 10) && duration - frame.t >= 0.5
    && frame.yavg >= 35 && frame.yavg <= 215 && !cuts.some((cut) => Math.abs(cut - frame.t) < 1));
  if (!usable.length) return [];
  const blurs = usable.map((frame) => frame.blur).sort((a, b) => a - b);
  const [blurLow, blurHigh] = [blurs[Math.floor(blurs.length * 0.05)], blurs[Math.floor(blurs.length * 0.95)] || blurs[blurs.length - 1]];
  const maxSaturation = Math.max(1, ...usable.map((frame) => frame.satavg));
  const scored = usable.map((frame) => {
    const sharp = 1 - Math.min(1, Math.max(0, (frame.blur - blurLow) / Math.max(0.0001, blurHigh - blurLow)));
    const colour = frame.satavg / maxSaturation;
    const exposure = 1 - Math.abs(frame.yavg - 120) / 120;
    return { t: frame.t, score: 0.5 * sharp + 0.3 * colour + 0.2 * exposure };
  }).sort((a, b) => b.score - a.score);
  const spacing = Math.max(2, duration / (count * 2));
  const picked: number[] = [];
  for (const candidate of scored) {
    if (picked.length >= count) break;
    if (picked.some((t) => Math.abs(t - candidate.t) < spacing)) continue;
    picked.push(candidate.t);
  }
  return picked;
}

export function analyzeVideo(duration: number, frames: FrameSample[], loudness: LoudnessSample[]): VideoInsights {
  return {
    version: 1, durationSeconds: duration,
    sceneCuts: frames.filter((frame) => frame.scene >= SCENE_CUT).length,
    chapters: suggestChapters(duration, frames, loudness),
    highlights: suggestHighlights(duration, frames, loudness),
    pickTimes: suggestThumbnailTimes(duration, frames),
  };
}

export function timestampLabel(seconds: number, withHours = false) {
  const total = Math.max(0, Math.floor(seconds));
  const [hours, minutes, secs] = [Math.floor(total / 3600), Math.floor((total % 3600) / 60), total % 60];
  return withHours || hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : `${minutes}:${String(secs).padStart(2, "0")}`;
}

/** Chapter list in the format YouTube reads from a video description. */
export function youtubeChapterText(chapters: InsightChapter[]) {
  const long = chapters.some((chapter) => chapter.start >= 3600);
  return chapters.map((chapter) => `${timestampLabel(chapter.start, long)} ${chapter.title}`).join("\n");
}
