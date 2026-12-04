// GPU video pipeline arguments and video insights (chapters, highlights, thumbnail picks).
// The FFmpeg run at the end is skipped when ffmpeg isn't installed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { audioLoudnessArgs, encodeArgs, filterPath, hdrTransferOf, scaleChain, storyboardArgs, storyboardUsesKeyframes, videoAnalysisArgs, videoThumbnailCommand } from "../../apps/server/src/core/media-gpu-pipeline.ts";
import { analyzeVideo, frameSamples, loudnessSamples, parseFrameMetadata, suggestChapters, suggestHighlights, suggestThumbnailTimes, youtubeChapterText } from "../../apps/server/src/core/media-insights.ts";

const exec = promisify(execFile);

// Full GPU encode keeps frames in CUDA memory: no download, no CPU pixel format.
const gpu = encodeArgs({ sourcePath: "a.mov", outputPath: "o.mp4", maxHeight: 720, profile: "nvenc", crf: "28", preset: "veryfast", fast: true, gpuDecode: true, gpuBound: true, tonemap: null });
assert.ok(gpu.includes("-hwaccel") && gpu.includes("h264_nvenc") && gpu.includes("-hwaccel_device"));
assert.match(gpu[gpu.indexOf("-vf") + 1], /^scale_cuda=w=-2:h='min\(720,ih\)':format=nv12$/);
assert.ok(!gpu.includes("-pix_fmt"));
// HDR on the GPU: decode/scale to 10-bit, download small frames, tonemap on CPU.
const hdr = encodeArgs({ sourcePath: "a.mov", outputPath: "o.mp4", maxHeight: 1080, profile: "nvenc", crf: "20", preset: "medium", fast: false, gpuDecode: true, gpuBound: false, tonemap: "pq" });
assert.match(hdr[hdr.indexOf("-vf") + 1], /format=p010,hwdownload,format=p010le,zscale=tin=smpte2084/);
assert.ok(hdr.includes("-pix_fmt"));
// GPU decode is NVENC-only; software encodes never ask for CUDA.
const software = encodeArgs({ sourcePath: "a.mov", outputPath: "o.mp4", maxHeight: 720, profile: "software", crf: "28", preset: "veryfast", fast: true, gpuDecode: true, gpuBound: false, tonemap: null });
assert.ok(!software.includes("-hwaccel") && software.includes("libx264"));
assert.equal(scaleChain({ mode: "software", width: "320", height: "180", tonemap: null }), "scale=320:180");
assert.match(scaleChain({ mode: "software", width: "320", height: "180", tonemap: "hlg" }), /tin=arib-std-b67/);
assert.equal(hdrTransferOf("smpte2084"), "pq");
assert.equal(hdrTransferOf("arib-std-b67"), "hlg");
assert.equal(hdrTransferOf("bt709"), null);
assert.match(videoThumbnailCommand("a.mp4", "p.jpg", 2, "cuda", false, "pq").join(" "), /p010le,zscale/);

// Long videos decode keyframes only for the storyboard.
assert.ok(storyboardUsesKeyframes(1800, 24));
assert.ok(!storyboardUsesKeyframes(30, 24));
const board = storyboardArgs({ sourcePath: "a.mp4", outputPath: "s.jpg", fps: 0.01, frameWidth: 320, frameHeight: 180, columns: 6, rows: 4, padding: 0, margin: 0, mode: "cuda", gpuBound: false, keyframesOnly: true, tonemap: null });
assert.ok(board.indexOf("-skip_frame") < board.indexOf("-i"));
assert.match(board[board.indexOf("-vf") + 1], /^scale_cuda=.*hwdownload.*fps=.*tile=6x4/);

// Filter-option paths survive Windows drive letters.
assert.equal(filterPath("C:\\Cluster\\x.txt"), "'C\\:/Cluster/x.txt'");
assert.match(videoAnalysisArgs({ sourcePath: "a", metadataPath: "C:\\m.txt", mode: "software", gpuBound: false }).join(" "), /file='C\\:\/m.txt'/);
assert.match(audioLoudnessArgs({ sourcePath: "a", metadataPath: "/t/a.txt" }).join(" "), /ebur128=metadata=1/);

// Metadata parsing.
const parsed = parseFrameMetadata("frame:0    pts:0       pts_time:0\nlavfi.scd.score=0.000\nlavfi.blur=4.2\nframe:1    pts:1    pts_time:0.5\nlavfi.r128.M=-inf\n");
assert.equal(parsed.length, 2);
assert.equal(parsed[0].values["blur"], 4.2);
assert.equal(parsed[1].values["r128.M"], -120);

// Synthetic 10 minute video: cuts every 2 minutes, a quiet gap at 5:00, loud from 8:00.
const frames = []; const loudness = [];
for (let t = 0; t < 600; t += 0.5) frames.push({ t, scene: t > 0 && t % 120 === 0 ? 40 : 1, yavg: 120, satavg: 60 + (t % 37), ydif: t >= 480 ? 12 : 3, blur: 3 + (t % 7) / 7 });
for (let t = 0; t < 600; t += 0.1) loudness.push({ t, lufs: t >= 298 && t < 300 ? -70 : t >= 480 ? -12 : -24 });
const chapters = suggestChapters(600, frames, loudness);
assert.equal(chapters[0].start, 0);
assert.ok(chapters.length >= 3);
for (let index = 1; index < chapters.length; index += 1) assert.ok(chapters[index].start - chapters[index - 1].start >= 10);
assert.ok(chapters.some((chapter) => Math.abs(chapter.start - 240) <= 1), "a scene cut becomes a chapter");
assert.equal(suggestChapters(25, frames, loudness).length, 0, "YouTube needs videos long enough for 3 chapters");
const highlights = suggestHighlights(600, frames, loudness);
assert.ok(highlights.length >= 3);
assert.ok(highlights.some((highlight) => highlight.start >= 470), "the loud ending is a highlight");
for (let index = 1; index < highlights.length; index += 1) assert.ok(highlights[index].start >= highlights[index - 1].end);
const picks = suggestThumbnailTimes(600, frames);
assert.equal(picks.length, 5);
assert.ok(picks.every((t) => frames.filter((frame) => frame.scene >= 12).every((cut) => Math.abs(cut.t - t) >= 1)), "picks avoid cuts");
assert.equal(youtubeChapterText([{ start: 0, title: "Intro" }, { start: 75, title: "Build" }, { start: 3725, title: "End" }]), "0:00:00 Intro\n0:01:15 Build\n1:02:05 End");
assert.equal(analyzeVideo(600, frames, loudness).sceneCuts, 4);

// Real FFmpeg: CPU analysis of a short clip with a cut at 4s.
try { await exec("ffmpeg", ["-version"], { timeout: 5000 }); }
catch { console.log("GPU pipeline + insights tests: PASS (ffmpeg missing, smoke skipped)"); process.exit(0); }
const directory = await mkdtemp(path.join(tmpdir(), "cluster-insights-"));
try {
  const input = path.join(directory, "in.mp4");
  await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=15:d=4", "-f", "lavfi", "-i", "smptebars=s=320x180:r=15:d=4", "-f", "lavfi", "-i", "sine=d=8",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0,format=yuv420p[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", input], { timeout: 30000 });
  const framesPath = path.join(directory, "frames.txt");
  const loudPath = path.join(directory, "loud.txt");
  await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", ...videoAnalysisArgs({ sourcePath: input, metadataPath: framesPath, mode: "software", gpuBound: false })], { timeout: 30000 });
  await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", ...audioLoudnessArgs({ sourcePath: input, metadataPath: loudPath })], { timeout: 30000 });
  const measured = frameSamples(await readFile(framesPath, "utf8"));
  assert.ok(measured.length >= 14);
  assert.ok(measured.some((frame) => frame.t >= 3.5 && frame.t <= 4.5 && frame.scene >= 12), "the cut at 4s is detected");
  assert.ok(loudnessSamples(await readFile(loudPath, "utf8")).length > 10);
  console.log("GPU pipeline + insights tests: PASS");
} finally { await rm(directory, { force: true, recursive: true }); }
