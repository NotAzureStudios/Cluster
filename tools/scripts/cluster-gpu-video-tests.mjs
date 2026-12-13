// GPU video work: the Admin status line, libplacebo HDR tonemapping, Library
// playback copies and scrub storyboards. Real FFmpeg runs when it is installed;
// the GPU paths are checked by the commands they build.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { tsImport } = await import("tsx/esm/api");
const pipeline = await tsImport("../../apps/server/src/core/media-gpu-pipeline.ts", import.meta.url);
const status = await tsImport("../../apps/server/src/core/video-acceleration-status.ts", import.meta.url);
const library = await tsImport("../../apps/server/src/domains/library/library-video-derivatives.ts", import.meta.url);
const plan = await tsImport("../../apps/server/src/domains/library/library-platform-9e2.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

// Admin status
const tools = (profiles, extra = {}) => ({ ffmpegPath: "ffmpeg", ffprobePath: "ffprobe", ffmpegVersion: "7", ffprobeVersion: "7", accelerationProfiles: ["software", ...profiles], capabilities: [], toolVersions: {}, ready: true, ...extra });
const gpu = status.videoAccelerationStatus({ server: tools(["nvenc"], { thumbnailAcceleration: "cuda", gpuTonemap: true }), workers: [], gpuDevices: 1 });
check("NVENC on the server reads as GPU", gpu.mode === "gpu" && gpu.encode === "NVENC" && gpu.gpuDecode && gpu.gpuTonemap && gpu.reason === null);
check("tested NVENC counts even without GPU telemetry", status.videoAccelerationStatus({ server: tools(["nvenc"], { thumbnailAcceleration: "cuda" }), workers: [], gpuDevices: 0 }).gpuDecode);
check("CUDA in FFmpeg alone isn't GPU decode", !status.videoAccelerationStatus({ server: tools([], { thumbnailAcceleration: "cuda" }), workers: [], gpuDevices: 0 }).gpuDecode);
const noNvenc = status.videoAccelerationStatus({ server: tools([]), workers: [], gpuDevices: 1 });
check("a GPU with a CPU-only FFmpeg says what to fix", noNvenc.mode === "cpu" && /no NVENC/.test(noNvenc.reason));
check("no GPU at all says so", status.videoAccelerationStatus({ server: tools([]), workers: [], gpuDevices: 0 }).reason.startsWith("No GPU"));
check("no FFmpeg is off", status.videoAccelerationStatus({ server: null, workers: [], gpuDevices: 0 }).mode === "none");
check("a GPU media worker counts", status.videoAccelerationStatus({ server: tools([]), gpuDevices: 0, workers: [{ hostname: "render-1", selectedAcceleration: "nvenc", online: true }] }).mode === "gpu");
const offline = status.videoAccelerationStatus({ server: tools([]), gpuDevices: 0, workers: [{ hostname: "render-1", selectedAcceleration: "nvenc", online: false }] });
check("an offline worker doesn't count, or show", offline.mode === "cpu" && offline.workers.length === 0);

// libplacebo
check("a real Vulkan GPU is recognised", pipeline.vulkanDeviceIsGpu("Device 0 selected: NVIDIA GeForce RTX 3060 Ti (discrete) (0x2489)"));
check("CPU-emulated Vulkan isn't", !pipeline.vulkanDeviceIsGpu("Device 0 selected: llvmpipe (LLVM 20.1.2, 256 bits) (software) (0x0)"));
const hdrGpu = pipeline.encodeArgs({ sourcePath: "in", outputPath: "out", maxHeight: 1080, profile: "nvenc", crf: "23", preset: "veryfast", fast: true, gpuDecode: true, gpuBound: false, tonemap: "pq", gpuTonemap: true });
check("HDR on GPU: CUDA decode and resize, then libplacebo, then NVENC", hdrGpu.slice(0, 3).join(" ") === "-y -init_hw_device vulkan" && /scale_cuda=.*format=p010,hwdownload,format=p010le,libplacebo=/.test(hdrGpu[hdrGpu.indexOf("-vf") + 1]) && hdrGpu.includes("h264_nvenc"));
const sdr = pipeline.encodeArgs({ sourcePath: "in", outputPath: "out", maxHeight: 1080, profile: "nvenc", crf: "23", preset: "veryfast", fast: true, gpuDecode: true, gpuBound: false, tonemap: null, gpuTonemap: true });
check("SDR never starts Vulkan and stays on the GPU end to end", !sdr.includes("vulkan") && !sdr.join(" ").includes("hwdownload"));
const cpuHdr = pipeline.encodeArgs({ sourcePath: "in", outputPath: "out", maxHeight: 1080, profile: "software", crf: "23", preset: "veryfast", fast: true, gpuDecode: false, gpuBound: false, tonemap: "hlg", gpuTonemap: false });
check("without libplacebo HDR uses zscale on the CPU", cpuHdr[cpuHdr.indexOf("-vf") + 1].includes("zscale=tin=arib-std-b67") && !cpuHdr.includes("vulkan"));

// When a playback copy is needed
const probe = (video, audio = { codec_type: "audio", codec_name: "aac" }, format = "mov,mp4,m4a,3gp,3g2,mj2", bitrate = "8000000") => ({ streams: [video, audio].filter(Boolean), format: { format_name: format, duration: "60", bit_rate: bitrate } });
const h264 = { codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p", width: 1920, height: 1080 };
check("1080p H.264 MP4 plays as is", library.playbackCopyReason(probe(h264), "mp4") === null);
check("HEVC gets a copy", library.playbackCopyReason(probe({ ...h264, codec_name: "hevc" }), "mp4") === "codec:hevc");
check("ProRes gets a copy", library.playbackCopyReason(probe({ ...h264, codec_name: "prores", pix_fmt: "yuv422p10le" }), "mov") === "codec:prores");
check("HDR gets a copy", library.playbackCopyReason(probe({ ...h264, color_transfer: "smpte2084" }), "mp4") === "hdr");
check("10-bit H.264 gets a copy", library.playbackCopyReason(probe({ ...h264, pix_fmt: "yuv420p10le" }), "mp4") === "pixel-format:yuv420p10le");
check("MKV recordings get a copy", library.playbackCopyReason(probe(h264, undefined, "matroska,webm"), "mkv") === "container:mkv");
check("PCM audio gets a copy", library.playbackCopyReason(probe(h264, { codec_type: "audio", codec_name: "pcm_s16le" }), "mov") === "audio:pcm_s16le");
check("4K gets a copy", library.playbackCopyReason(probe({ ...h264, width: 3840, height: 2160 }), "mp4") === "resolution");
check("very high bitrate gets a copy", library.playbackCopyReason(probe(h264, undefined, undefined, "60000000"), "mp4") === "bitrate");
check("audio-only files need none", library.playbackCopyReason(probe(null), "mp4") === null);
check("NVENC with CUDA tries GPU decode first", JSON.stringify(library.playbackAttempts(tools(["nvenc"], { thumbnailAcceleration: "cuda" }))) === JSON.stringify([{ profile: "nvenc", gpuDecode: true }, { profile: "nvenc", gpuDecode: false }]));
check("CPU-only FFmpeg has no hardware attempts", library.playbackAttempts(tools([])).length === 0);
check("Library videos plan a storyboard and a playback copy, last", JSON.stringify(plan.libraryDerivativePlan({ type: "file", mimeType: "video/mp4", extension: "mp4" }).slice(-2)) === JSON.stringify(["storyboard", "proxy"]));

// Fallbacks, without FFmpeg
const failing = (pattern) => { const runs = []; return { runs, run: async (args) => { runs.push(args.join(" ")); if (pattern.test(args.join(" "))) throw new Error("device failed"); } }; };
const hdrProbe = probe({ ...h264, codec_name: "hevc", pix_fmt: "yuv420p10le", color_transfer: "smpte2084" });
const noGpu = failing(/h264_nvenc|libplacebo/);
const made = await library.buildPlaybackCopy({ tools: tools(["nvenc"], { thumbnailAcceleration: "cuda", gpuTonemap: true }), sourcePath: "in", outputPath: "out", probe: hdrProbe, run: noGpu.run, removePartial: async () => {}, cancelled: () => false });
check("a broken GPU falls back through every step to the CPU", made.acceleration === "software" && !made.gpuTonemap && noGpu.runs.length === 4 && /zscale/.test(noGpu.runs.at(-1)));
const placeboOnly = failing(/h264_nvenc/);
const placebo = await library.buildPlaybackCopy({ tools: tools(["nvenc"], { thumbnailAcceleration: "cuda", gpuTonemap: true }), sourcePath: "in", outputPath: "out", probe: hdrProbe, run: placeboOnly.run, removePartial: async () => {}, cancelled: () => false });
check("no NVENC still tonemaps on the GPU", placebo.acceleration === "software" && placebo.gpuTonemap);

// Real FFmpeg
const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
if (ffmpeg) {
  const media = await tsImport("../../apps/server/src/core/media-processing.ts", import.meta.url);
  const encoders = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
  const hasCard = spawnSync("nvidia-smi", ["-L"]).status === 0;
  const inspected = await media.inspectMediaTools();
  check("encoders FFmpeg merely includes are tested before they're listed", hasCard || (!/h264_nvenc/.test(encoders) && !/h264_qsv/.test(encoders)) || (!inspected.accelerationProfiles.includes("nvenc") && !inspected.accelerationProfiles.includes("qsv")));
  check("a CPU-emulated Vulkan device isn't GPU tonemapping", hasCard || inspected.gpuTonemap === false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cluster-gpu-video-"));
  const source = path.join(dir, "capture.mkv");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:d=3:r=30", "-f", "lavfi", "-i", "sine=d=3", "-vf", "format=yuv420p10le", "-c:v", "libx265", "-x265-params", "log-level=none:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc", "-color_trc", "smpte2084", "-color_primaries", "bt2020", "-colorspace", "bt2020nc", "-c:a", "pcm_s16le", source]);
  const realProbe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", source], { encoding: "utf8" }));
  check("an HDR HEVC MKV capture needs a copy", library.playbackCopyReason(realProbe, "mkv") === "codec:hevc");
  const run = async (args) => execFileSync("ffmpeg", ["-v", "error", ...args], { stdio: ["ignore", "ignore", "pipe"] });
  const vulkan = spawnSync("ffmpeg", ["-v", "error", "-init_hw_device", "vulkan", "-f", "lavfi", "-i", "nullsrc=s=16x16:d=0.04", "-vf", "libplacebo=format=yuv420p", "-f", "null", "-"]).status === 0;
  for (const gpuTonemap of vulkan ? [true, false] : [false]) {
    const output = path.join(dir, `playback-${gpuTonemap}.mp4`);
    const result = await library.buildPlaybackCopy({ tools: tools([], { hdrTonemap: true, gpuTonemap }), sourcePath: source, outputPath: output, probe: realProbe, run, removePartial: async () => fs.rmSync(output, { force: true }), cancelled: () => false });
    const out = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-of", "json", output], { encoding: "utf8" })).streams;
    const video = out.find((stream) => stream.codec_type === "video"), audio = out.find((stream) => stream.codec_type === "audio");
    check(`the copy is 8-bit SDR H.264 with AAC (${gpuTonemap ? "libplacebo" : "zscale"})`, result.gpuTonemap === gpuTonemap && video.codec_name === "h264" && video.pix_fmt === "yuv420p" && video.color_transfer !== "smpte2084" && audio.codec_name === "aac");
    check(`and it plays in browsers (${gpuTonemap ? "libplacebo" : "zscale"})`, library.playbackCopyReason(JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", output], { encoding: "utf8" })), "mp4") === null);
  }
  const sheet = path.join(dir, "storyboard.jpg");
  const board = await library.buildStoryboard({ tools: tools([], { hdrTonemap: true }), sourcePath: source, outputPath: sheet, probe: realProbe, maxFrames: 120, run, removePartial: async () => fs.rmSync(sheet, { force: true }), cancelled: () => false });
  const [width, height] = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0", sheet], { encoding: "utf8" }).trim().split(",").map(Number);
  check("the storyboard sheet matches its manifest", board.manifest.frames.length === 24 && width === board.manifest.sheetWidth && height === board.manifest.sheetHeight);
  fs.rmSync(dir, { recursive: true, force: true });
} else console.log("SKIP real FFmpeg runs (ffmpeg not installed)");

console.log(`\n${passed} GPU video checks passed`);
