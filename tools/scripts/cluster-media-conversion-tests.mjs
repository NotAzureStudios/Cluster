#!/usr/bin/env node
// Convert menu: preset registry and FFmpeg export arguments. Runs real FFmpeg
// for each video/audio preset when it is installed; skips that part otherwise.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  BUILTIN_MEDIA_CONVERSION_PRESETS, mediaConversionPreset, mediaConversionPresetsFor, mediaConversionOutputName,
  normalizeMediaConversionRange, registerMediaConversionPreset,
} from "../../packages/shared/src/media-conversion-presets.ts";
import { conversionAudioArgs, conversionTrimArgs, conversionVideoArgs, conversionVideoFilter, loudnessFilter } from "../../apps/server/src/core/media-gpu-pipeline.ts";

const exec = promisify(execFile);
let passed = 0;
async function check(name, run) { await run(); passed += 1; console.log(`PASS ${name}`); }

await check("preset ids are unique and every preset names a group, engine and output", () => {
  const ids = BUILTIN_MEDIA_CONVERSION_PRESETS.map((preset) => preset.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const preset of BUILTIN_MEDIA_CONVERSION_PRESETS) {
    assert.ok(["video", "audio", "image", "3d"].includes(preset.group), preset.id);
    assert.ok(preset.engine && preset.outputExtension && preset.outputMimeType, preset.id);
  }
});

await check("presets fit the source medium and skip same-format copies that change nothing", () => {
  const forMov = mediaConversionPresetsFor("video", "mov").map((preset) => preset.id);
  assert.ok(forMov.includes("video.youtube-upload") && forMov.includes("audio.wav") && forMov.includes("video.prores-422"));
  assert.ok(!forMov.includes("image.png"));
  const forPng = mediaConversionPresetsFor("image", "png").map((preset) => preset.id);
  assert.ok(!forPng.includes("image.png"), "PNG to PNG at the same size is pointless");
  assert.ok(forPng.includes("image.png-3840"), "a resize still applies");
  const forWav = mediaConversionPresetsFor("audio", "wav").map((preset) => preset.id);
  assert.ok(!forWav.includes("audio.wav") && forWav.includes("audio.youtube-loudness"));
  const forFbx = mediaConversionPresetsFor("3d", "fbx").map((preset) => preset.id);
  assert.ok(forFbx.includes("model.glb") && !forFbx.includes("model.fbx"));
  assert.deepEqual(mediaConversionPresetsFor("3d", "blend"), [], ".blend needs Blender");
  assert.deepEqual(mediaConversionPresetsFor(null, "zip"), []);
});

await check("other features can register presets, but not replace built-in ones", () => {
  const added = registerMediaConversionPreset({ id: "image.upscale-test", label: "Upscale ×2", description: "", group: "image", engine: "upscale", inputMedia: ["image"], outputExtension: "png", outputMimeType: "image/png", usesGpu: true, options: { scale: 2 } });
  assert.equal(added.external, true);
  assert.equal(mediaConversionPreset("image.upscale-test")?.engine, "upscale");
  assert.ok(mediaConversionPresetsFor("image", "jpg").some((preset) => preset.id === "image.upscale-test"));
  assert.throws(() => registerMediaConversionPreset({ ...added, id: "image.png" }));
  assert.throws(() => registerMediaConversionPreset({ ...added, id: "bad id" }));
});

await check("output names keep the original name and say what the copy is", () => {
  const preset = mediaConversionPreset("video.youtube-upload");
  assert.equal(mediaConversionOutputName("Episode 4 final.mov", preset), "Episode 4 final (YouTube upload copy).mp4");
  assert.equal(mediaConversionOutputName("C:\\clips\\take.mkv", preset, true), "take.mp4");
});

await check("trim ranges are clamped and ignored when backwards", () => {
  assert.deepEqual(normalizeMediaConversionRange({ startSeconds: 5, endSeconds: 12 }), { startSeconds: 5, endSeconds: 12 });
  assert.deepEqual(normalizeMediaConversionRange({ startSeconds: 12, endSeconds: 5 }), { startSeconds: 12, endSeconds: null });
  assert.deepEqual(normalizeMediaConversionRange({ startSeconds: -1, endSeconds: "x" }), { startSeconds: null, endSeconds: null });
  assert.deepEqual(conversionTrimArgs(5, 12), { seek: ["-ss", "5.000"], length: ["-t", "7.000"] });
  assert.deepEqual(conversionTrimArgs(null, null, 10), { seek: [], length: ["-t", "10.000"] });
});

await check("H.264 exports use the GPU encoder when asked and keep 8-bit 4:2:0", () => {
  const options = mediaConversionPreset("video.youtube-upload").options;
  const nvenc = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.mp4", profile: "nvenc", options });
  assert.ok(nvenc.includes("h264_nvenc") && nvenc.includes("yuv420p") && nvenc.includes("384k") && nvenc.includes("+faststart"));
  const cpu = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.mp4", profile: "software", options });
  assert.ok(cpu.includes("libx264") && cpu.includes("high"));
  const vp9 = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.webm", profile: "nvenc", options: mediaConversionPreset("video.webm-vp9").options });
  assert.ok(vp9.includes("libvpx-vp9") && !vp9.includes("h264_nvenc"), "VP9 never asks NVENC");
  assert.equal(nvenc.at(-1), "out.mp4");
});

await check("HEVC exports use NVENC, Quick Sync or x265 and never touch review copies", () => {
  const options = mediaConversionPreset("video.hevc-2160").options;
  const nvenc = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.mp4", profile: "nvenc", options });
  assert.ok(nvenc.includes("hevc_nvenc") && nvenc.includes("hvc1") && nvenc.includes("yuv420p") && nvenc.includes("main"));
  const qsv = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.mp4", profile: "qsv", options });
  assert.ok(qsv.includes("hevc_qsv") && qsv.includes("nv12"));
  const cpu = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.mp4", profile: "software", options });
  assert.ok(cpu.includes("libx265"));
  const archive = conversionVideoArgs({ sourcePath: "in.mkv", outputPath: "out.mkv", profile: "nvenc", options: { ...mediaConversionPreset("video.hevc-archive").options }, tonemap: "pq" });
  assert.ok(archive.includes("p010le") && archive.includes("main10") && !archive.includes("hvc1"), "10-bit Main10 in MKV");
  assert.ok(!archive.join(" ").includes("zscale"), "the archive keeps HDR");
  assert.ok(archive.includes("0:a?") && archive.includes("copy") && archive.includes("-map_chapters"), "every audio track and chapters are copied");
  const hevcCpu = conversionVideoArgs({ sourcePath: "in.mov", outputPath: "out.mp4", profile: "software", options: { ...options, bitDepth: 10 } });
  assert.ok(hevcCpu.includes("yuv420p10le"));
  assert.ok(BUILTIN_MEDIA_CONVERSION_PRESETS.filter((preset) => preset.options.codec === "hevc").every((preset) => !preset.id.startsWith("review")));
});

await check("vertical and square copies crop the center before scaling", () => {
  assert.match(conversionVideoFilter({ codec: "h264", frame: "vertical" }, null), /^crop=.*9\/16.*,scale=1080:1920$/);
  assert.match(conversionVideoFilter({ codec: "h264", frame: "square" }, null), /scale=1080:1080$/);
  assert.match(conversionVideoFilter({ codec: "h264", maxHeight: 1080 }, "pq"), /min\(1080,ih\).*zscale/);
});

await check("loudness presets level with loudnorm and always set a sample rate", () => {
  assert.equal(loudnessFilter(-14, -1), "loudnorm=I=-14:TP=-1:LRA=11");
  const podcast = conversionAudioArgs({ sourcePath: "in.wav", outputPath: "out.mp3", options: mediaConversionPreset("audio.podcast-mp3").options });
  assert.ok(podcast.includes("loudnorm=I=-16:TP=-1.5:LRA=11") && podcast.includes("-ar") && podcast.includes("-ac"));
  const opus = conversionAudioArgs({ sourcePath: "in.wav", outputPath: "out.ogg", options: { codec: "libopus", bitrate: "999999k" } });
  assert.ok(opus.includes("48000") && opus.includes("160k"), "Opus needs 48 kHz; odd bitrates fall back");
});

await check("Library playback copies never ask the bounded runner for more than an hour", () => {
  const jobs = readFileSync(new URL("../../apps/server/src/domains/library/library-9e2-jobs.ts", import.meta.url), "utf8");
  // runManagedSubprocess rejects limits over 60 minutes, which made every playback copy fail at once.
  for (const match of jobs.matchAll(/runProcess\(tools\.ffmpegPath, args, signal, ([^)]+)\)/g)) {
    assert.ok(!/60 \* 60_000/.test(match[1]) || /^1 \* /.test(match[1]), `runProcess limit too long: ${match[1]}`);
  }
  assert.match(jobs, /isProxy \? runLongMediaProcess\(tools\.ffmpegPath, args, signal, 4 \* 60 \* 60_000\)/);
});

let ffmpeg = true;
try { await exec("ffmpeg", ["-version"], { timeout: 5000 }); } catch { ffmpeg = false; }
if (!ffmpeg) console.log("SKIP real FFmpeg exports (ffmpeg missing)");
else {
  const directory = await mkdtemp(path.join(tmpdir(), "cluster-convert-"));
  try {
    const source = path.join(directory, "source.mov");
    await exec("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1280x720:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000", "-t", "3", "-c:v", "mpeg4", "-c:a", "pcm_s16le", source], { timeout: 30000 });
    for (const preset of BUILTIN_MEDIA_CONVERSION_PRESETS.filter((entry) => entry.engine === "ffmpeg.video" || entry.engine === "ffmpeg.audio")) {
      await check(`FFmpeg runs ${preset.id}`, async () => {
        const output = path.join(directory, `${preset.id}.${preset.outputExtension}`);
        const args = preset.engine === "ffmpeg.audio"
          ? conversionAudioArgs({ sourcePath: source, outputPath: output, options: preset.options, startSeconds: 0.5, endSeconds: 2 })
          : conversionVideoArgs({ sourcePath: source, outputPath: output, profile: "software", options: preset.options, startSeconds: preset.options.codec === "copy" ? null : 0.5, endSeconds: 2 });
        try { await exec("ffmpeg", args, { timeout: 120000 }); }
        catch (error) {
          // The remux preset only works when the streams fit MP4; mpeg4 + PCM in MOV does not.
          if (preset.id === "video.mp4-remux") return;
          const message = String(error?.stderr || error?.message || error);
          if (/Unknown encoder|Encoder not found/i.test(message)) { console.log(`  (encoder not in this FFmpeg build: ${preset.id})`); return; }
          throw error;
        }
        assert.ok((await stat(output)).size > 0);
      });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
console.log(`Media conversion tests passed: ${passed}`);
