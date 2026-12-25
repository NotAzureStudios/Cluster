// Speech captions: whisper.cpp JSON to WebVTT, chapter titles and the description draft.
// The whisper run at the end is skipped unless CLUSTER_WHISPER_PATH (or whisper-cli on PATH)
// and CLUSTER_WHISPER_MODEL_PATH point to a real install.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chapterListText, descriptionDraft, openingLines, parseVtt, parseWhisperJson, phraseTitle, refineChaptersWithTranscript, snapChaptersToSpeech, titleChaptersFromTranscript, transcriptToVtt } from "../../apps/server/src/core/media-transcript.ts";

const exec = promisify(execFile);
// Server sources import siblings as ".js"; load the ".ts" file when no build exists.
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (specifier.startsWith(".") && specifier.endsWith(".js")) return next(`${specifier.slice(0, -3)}.ts`, context); throw error; }
} });

const whisper = JSON.stringify({
  result: { language: "en" },
  transcription: [
    { offsets: { from: 0, to: 4200 }, text: " Hey guys, welcome back to the channel." },
    { offsets: { from: 4200, to: 9000 }, text: " Today we're building a rope bridge in Unreal Engine with physics." },
    { offsets: { from: 9000, to: 9600 }, text: " [Music]" },
    { offsets: { from: 9600, to: 14000 }, text: " The rope bridge uses cable components & <constraints> -->." },
    { offsets: { from: 61000, to: 66000 }, text: " So now let's sculpt the cliff terrain in Blender." },
    { offsets: { from: 66500, to: 72000 }, text: " Blender sculpting brushes make the terrain look rocky." },
    { offsets: { from: 124000, to: 129000 }, text: " Okay, exporting the terrain mesh to Unreal and lighting the scene." },
    { offsets: { from: 129500, to: 136000 }, text: " Lighting with Lumen makes the bridge glow at sunset." },
    { offsets: { from: -5, to: 10 }, text: " bad" },
    { offsets: { from: 3, to: 1 }, text: " bad" },
  ],
});

// Parsing drops non-speech and broken rows, keeps order and language.
const parsed = parseWhisperJson(whisper);
assert.equal(parsed.language, "en");
assert.equal(parsed.segments.length, 7);
assert.ok(parsed.segments.every((segment, index, list) => index === 0 || segment.start >= list[index - 1].start));
assert.ok(!parsed.segments.some((segment) => segment.text.includes("[Music]")));
assert.deepEqual(parseWhisperJson("not json"), { language: null, segments: [] });
assert.equal(parseWhisperJson(JSON.stringify({ result: { language: "../../x" }, transcription: [] })).language, null);

// WebVTT is valid, escaped, and reads back to the same cues.
const vtt = transcriptToVtt(parsed.segments, parsed.language);
assert.ok(vtt.startsWith("WEBVTT\nKind: captions\nLanguage: en\n\n"));
assert.ok(vtt.includes("00:00:04.200 --> 00:00:09.000"));
assert.ok(vtt.includes("&amp;") && vtt.includes("&lt;constraints&gt;") && !/-->\.\s/.test(vtt));
assert.equal(vtt.split("\n").filter((line) => line.includes("-->")).length, parsed.segments.length, "one timing line per cue, no injected ones");
const back = parseVtt(vtt);
assert.equal(back.length, parsed.segments.length);
assert.equal(back[2].text, parsed.segments[2].text);
assert.ok(Math.abs(back[4].start - 66.5) < 0.001);
// Embedded tracks converted by FFmpeg (hours optional, tags) read too.
assert.deepEqual(parseVtt("WEBVTT\n\n1\n01:02.500 --> 01:04.000 align:start\n<i>Hello</i> there\n"), [{ start: 62.5, end: 64, text: "Hello there" }]);

// Titles: filler off, short, no dangling stop word.
assert.equal(phraseTitle("So now let's sculpt the cliff terrain in Blender."), "Sculpt the cliff terrain in Blender");
assert.equal(phraseTitle("Today we're building a rope bridge in Unreal Engine."), "Building a rope bridge in Unreal Engine");
assert.equal(phraseTitle("Okay, um, exporting the terrain mesh to Unreal and the"), "Exporting the terrain mesh to Unreal");
assert.equal(phraseTitle("Yeah."), "");

// Chapters get titles from their own words; distinct titles; Intro kept when nothing is said there.
const chapters = [{ start: 0, title: "Intro" }, { start: 60, title: "Chapter 2" }, { start: 120, title: "Chapter 3" }];
const titled = titleChaptersFromTranscript(chapters, parsed.segments, 140);
assert.match(titled[0].title, /rope bridge/i);
assert.match(titled[1].title, /sculpt|terrain|blender/i);
assert.match(titled[2].title, /terrain|unreal|lighting|lumen/i);
assert.equal(new Set(titled.map((chapter) => chapter.title.toLowerCase())).size, 3);
assert.deepEqual(titleChaptersFromTranscript(chapters, [], 140), chapters);
assert.equal(titleChaptersFromTranscript([{ start: 0, title: "Intro" }, { start: 60, title: "Chapter 2" }, { start: 120, title: "Chapter 3" }], [{ start: 1, end: 2, text: "Hi." }], 140)[0].title, "Intro");

// A chapter start inside a sentence moves to the nearest pause; YouTube's rules still hold.
const snapped = snapChaptersToSpeech([{ start: 0, title: "A" }, { start: 63, title: "B" }, { start: 125, title: "C" }], parsed.segments, 140);
assert.equal(snapped[1].start, 61);
assert.equal(snapped[2].start, 124);
assert.equal(snapped[0].start, 0);
const crowded = snapChaptersToSpeech([{ start: 0, title: "A" }, { start: 12, title: "B" }, { start: 30, title: "C" }], [{ start: 0, end: 13, text: "x" }, { start: 13.5, end: 30.5, text: "y" }, { start: 31, end: 50, text: "z" }], 60);
assert.ok(crowded.every((chapter, index) => index === 0 || chapter.start - crowded[index - 1].start >= 10));
const refined = refineChaptersWithTranscript(chapters, parsed.segments, 140);
assert.equal(refined[0].start, 0);
assert.equal(refined.length, 3);

// Description draft: no greeting, opening sentences, then the chapter list.
const opening = openingLines(parsed.segments);
assert.ok(!/welcome back/i.test(opening));
assert.match(opening, /^Today we're building a rope bridge/);
const draft = descriptionDraft(opening, refined);
assert.ok(draft.includes("\n\nChapters\n0:00 "));
assert.equal(draft.split("\n").filter((line) => /^\d+:\d\d /.test(line)).length, 3);
assert.equal(descriptionDraft("", refined.slice(0, 2)), "");
assert.equal(chapterListText([{ start: 3700, title: "Late" }, { start: 0, title: "Start" }]).split("\n")[1], "0:00:00 Start");

// Real whisper.cpp run when an install is available (GPU machines: the CUDA build).
const whisperPath = process.env.CLUSTER_WHISPER_PATH || "whisper-cli";
const modelPath = process.env.CLUSTER_WHISPER_MODEL_PATH;
const ffmpeg = process.env.CLUSTER_FFMPEG_PATH || "ffmpeg";
const available = modelPath && await exec(whisperPath, ["--help"]).then(() => true, () => false) && await exec(ffmpeg, ["-version"]).then(() => true, () => false);
if (available) {
  const { whisperArgs } = await import("../../apps/server/src/core/transcription-runtime.ts");
  const dir = await mkdtemp(path.join(tmpdir(), "cluster-speech-"));
  try {
    const wav = path.join(dir, "tone.wav");
    await exec(ffmpeg, ["-hide_banner", "-y", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "3", "-c:a", "pcm_s16le", wav]);
    await exec(whisperPath, whisperArgs({ modelPath, audioPath: wav, outputBase: path.join(dir, "out"), language: "en", threads: 2, gpu: process.env.CLUSTER_WHISPER_TEST_GPU === "1" }), { timeout: 10 * 60_000 });
    const result = parseWhisperJson(await readFile(path.join(dir, "out.json"), "utf8"));
    assert.ok(Array.isArray(result.segments));
    console.log(`whisper.cpp run: ${result.segments.length} segment(s) from 3 s of silence`);
  } finally { await rm(dir, { recursive: true, force: true }); }
} else console.log("whisper.cpp run skipped (no CLUSTER_WHISPER_MODEL_PATH or whisper-cli)");

// LFS pointer and model settings parsing.
const { parseLfsPointer, transcriptionSettings, whisperArgs } = await import("../../apps/server/src/core/transcription-runtime.ts");
assert.deepEqual(parseLfsPointer(`version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 574041195\n`), { sha256: "a".repeat(64), size: 574041195 });
assert.equal(parseLfsPointer("<html>"), null);
const saved = { ...process.env };
process.env.CLUSTER_WHISPER_MODEL = "../evil";
process.env.CLUSTER_WHISPER_MODEL_URL = "http://insecure.example";
process.env.CLUSTER_TRANSCRIPTION = "nonsense";
const settings = transcriptionSettings();
assert.equal(settings.modelName, "large-v3-turbo-q5_0");
assert.equal(settings.modelSource, "https://huggingface.co/ggerganov/whisper.cpp");
assert.equal(settings.mode, "on");
process.env = saved;
assert.ok(whisperArgs({ modelPath: "m", audioPath: "a", outputBase: "o", language: "auto", threads: 4, gpu: false }).includes("-ng"));
assert.ok(!whisperArgs({ modelPath: "m", audioPath: "a", outputBase: "o", language: "auto", threads: 4, gpu: true }).includes("-ng"));

console.log("Speech captions tests: PASS");
