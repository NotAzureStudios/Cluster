/**
 * FFmpeg arguments for video work that can run on an NVIDIA GPU. Pure: no I/O.
 *
 * GPU mode decodes with NVDEC and scales with scale_cuda so full-size frames
 * never reach the CPU. HDR sources come down as small 10-bit frames and are
 * tonemapped to SDR on the CPU, which is cheap at preview sizes.
 */

export type HdrTransfer = "pq" | "hlg";

/** PQ/HLG BT.2020 to BT.709 SDR. Needs FFmpeg built with zimg (the zscale filter). */
export function hdrTonemap(transfer: HdrTransfer) {
  const tin = transfer === "hlg" ? "arib-std-b67" : "smpte2084";
  return `zscale=tin=${tin}:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p`;
}

/** The HDR curve of a probed video stream, or null for SDR. */
export function hdrTransferOf(colorTransfer: string | null | undefined): HdrTransfer | null {
  const value = String(colorTransfer || "").toLowerCase();
  if (/arib-std-b67|hlg/.test(value)) return "hlg";
  if (/smpte2084|pq/.test(value)) return "pq";
  return null;
}

/** HDR to SDR with libplacebo on a Vulkan GPU, resizing in the same pass. */
export function placeboTonemap(width: string, height: string) {
  return `libplacebo=w=${width}:h=${height}:colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv:tonemapping=auto:format=yuv420p`;
}

/** Global options libplacebo needs; empty unless the GPU tonemaps. */
export function vulkanArgs(gpuTonemap: boolean | undefined, tonemap: HdrTransfer | null | undefined) {
  return gpuTonemap && tonemap ? ["-init_hw_device", "vulkan"] : [];
}

/** True when FFmpeg picked a real (not CPU-emulated) Vulkan device, from `-v verbose` output. */
export function vulkanDeviceIsGpu(output: string) {
  return /Device \d+ selected: .*\((?:discrete|integrated|virtual)\)/i.test(output);
}

export type FrameMode = "cuda" | "software";

export function cudaInputArgs(gpuBound = false) {
  return ["-hwaccel", "cuda", ...(gpuBound ? ["-hwaccel_device", "0"] : []), "-hwaccel_output_format", "cuda"];
}

export function supportsHdrTonemap(filters: string) {
  return /\bzscale\b/.test(filters) && /\btonemap\b/.test(filters);
}

/**
 * Scale (and tonemap) to a target size. `width`/`height` are FFmpeg size
 * expressions. With `keepOnGpu` the frames stay in CUDA memory for NVENC.
 */
export function scaleChain(input: { mode: FrameMode; width: string; height: string; tonemap: HdrTransfer | null; keepOnGpu?: boolean; gpuTonemap?: boolean }) {
  const { mode, width, height, tonemap } = input;
  if (tonemap && input.gpuTonemap) {
    // CUDA frames are resized first so only a small 10-bit frame crosses to Vulkan.
    return mode === "cuda" ? `scale_cuda=w=${width}:h=${height}:format=p010,hwdownload,format=p010le,${placeboTonemap("iw", "ih")}` : placeboTonemap(width, height);
  }
  if (mode === "cuda") {
    if (tonemap) return `scale_cuda=w=${width}:h=${height}:format=p010,hwdownload,format=p010le,${hdrTonemap(tonemap)}`;
    const scaled = `scale_cuda=w=${width}:h=${height}:format=nv12`;
    return input.keepOnGpu ? scaled : `${scaled},hwdownload,format=nv12,format=yuv420p`;
  }
  return `scale=${width}:${height}${tonemap ? `,${hdrTonemap(tonemap)}` : ""}`;
}

export type EncodeProfile = "software" | "nvenc" | "amf" | "qsv" | "videotoolbox";

export function encodeCodecArgs(profile: EncodeProfile, input: { crf: string; preset: string; fast: boolean; gpuBound: boolean }) {
  if (profile === "nvenc") return ["-c:v", "h264_nvenc", "-preset", input.fast ? "p4" : "p5", ...(input.gpuBound ? ["-gpu", "0"] : []), "-cq", input.crf];
  if (profile === "amf") return ["-c:v", "h264_amf", "-quality", "balanced", "-qp_i", input.crf, "-qp_p", input.crf];
  if (profile === "qsv") return ["-c:v", "h264_qsv", "-global_quality", input.crf];
  if (profile === "videotoolbox") return ["-c:v", "h264_videotoolbox", "-q:v", input.crf];
  return ["-c:v", "libx264", "-preset", input.preset, "-crf", input.crf];
}

/** H.264 proxy/review copy. `gpuDecode` only applies with NVENC. */
export function encodeArgs(input: {
  sourcePath: string; outputPath: string; maxHeight: number; profile: EncodeProfile;
  crf: string; preset: string; fast: boolean; gpuDecode: boolean; gpuBound: boolean; tonemap: HdrTransfer | null; gpuTonemap?: boolean;
}) {
  const gpu = input.gpuDecode && input.profile === "nvenc";
  const keepOnGpu = gpu && !input.tonemap;
  const filter = scaleChain({ mode: gpu ? "cuda" : "software", width: "-2", height: `'min(${input.maxHeight},ih)'`, tonemap: input.tonemap, keepOnGpu, gpuTonemap: input.gpuTonemap });
  return [
    "-y", ...vulkanArgs(input.gpuTonemap, input.tonemap), ...(gpu ? cudaInputArgs(input.gpuBound) : []), "-i", input.sourcePath,
    "-map", "0:v:0", "-map", "0:a?", "-map_metadata", "-1", "-vf", filter,
    ...encodeCodecArgs(input.profile, input),
    // CUDA frames go straight to NVENC; a CPU pixel format would force a copy back.
    ...(keepOnGpu ? [] : ["-pix_fmt", "yuv420p"]),
    "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", input.outputPath,
  ];
}

/**
 * Contact sheet. When frames are far apart only keyframes are decoded, which
 * skips most of the decode work on long videos.
 */
export function storyboardArgs(input: {
  sourcePath: string; outputPath: string; fps: number; frameWidth: number; frameHeight: number;
  columns: number; rows: number; padding: number; margin: number;
  mode: FrameMode; gpuBound: boolean; keyframesOnly: boolean; tonemap: HdrTransfer | null; gpuTonemap?: boolean;
}) {
  const tile = `tile=${input.columns}x${input.rows}:padding=${input.padding}:margin=${input.margin}`;
  const fps = `fps=${input.fps.toFixed(8)}`;
  const size = { width: String(input.frameWidth), height: String(input.frameHeight), tonemap: input.tonemap, gpuTonemap: input.gpuTonemap };
  const filter = input.mode === "cuda"
    ? `${scaleChain({ mode: "cuda", ...size })},${fps},${tile}`
    : `${fps},${scaleChain({ mode: "software", ...size })},${tile}`;
  return [
    "-y", ...vulkanArgs(input.gpuTonemap, input.tonemap), ...(input.mode === "cuda" ? cudaInputArgs(input.gpuBound) : []), ...(input.keyframesOnly ? ["-skip_frame", "nokey"] : []),
    "-i", input.sourcePath, "-an", "-vf", filter, "-frames:v", "1", "-map_metadata", "-1", "-q:v", "4", input.outputPath,
  ];
}

/** Keyframes are enough once frames are at least this many seconds apart. */
export function storyboardUsesKeyframes(durationSeconds: number, frameCount: number) {
  return durationSeconds / Math.max(1, frameCount) >= 4;
}

/** A path inside a filter option (Windows drive colons and quotes escaped). */
export function filterPath(value: string) {
  return `'${value.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "'\\\\''")}'`;
}

/** Per-frame scene score, brightness, saturation, motion and blur at 2 fps, written to `metadataPath`. */
export function videoAnalysisArgs(input: { sourcePath: string; metadataPath: string; mode: FrameMode; gpuBound: boolean }) {
  const measure = `scdet=threshold=100,signalstats,blurdetect=block_width=32:block_height=32,metadata=mode=print:file=${filterPath(input.metadataPath)}`;
  const filter = input.mode === "cuda"
    ? `scale_cuda=w=320:h=-2:format=nv12,hwdownload,format=nv12,fps=2,format=yuv420p,${measure}`
    : `fps=2,scale=320:-2,format=yuv420p,${measure}`;
  return ["-y", ...(input.mode === "cuda" ? cudaInputArgs(input.gpuBound) : []), "-i", input.sourcePath, "-an", "-vf", filter, "-f", "null", "-"];
}

/** Momentary loudness (LUFS) every audio frame, written to `metadataPath`. */
export function audioLoudnessArgs(input: { sourcePath: string; metadataPath: string }) {
  return ["-y", "-i", input.sourcePath, "-vn", "-af", `aresample=16000,ebur128=metadata=1,ametadata=mode=print:key=lavfi.r128.M:file=${filterPath(input.metadataPath)}`, "-f", "null", "-"];
}

// Single video poster frames.
export type ThumbnailMode = "cuda" | "software";

export function videoThumbnailCommand(sourcePath: string, outputPath: string, seekSeconds: number, mode: ThumbnailMode, gpuBound = false, tonemap: HdrTransfer | null = null, maxWidth = 1280, gpuTonemap = false): string[] {
  const seek = seekSeconds > 0 ? ["-ss", String(seekSeconds)] : [];
  const filter = scaleChain({ mode, width: `'min(${maxWidth},iw)'`, height: "-2", tonemap, gpuTonemap });
  return ["-y", ...vulkanArgs(gpuTonemap, tonemap), ...(mode === "cuda" ? cudaInputArgs(gpuBound) : []), ...seek, "-i", sourcePath,
    "-frames:v", "1", "-vf", filter, "-map_metadata", "-1", "-q:v", "3", outputPath];
}

/** Hardware probe only tests the FFmpeg build. Source codec and installed driver
 * compatibility must still be verified by actual execution with software fallback.
 */
export function supportsCudaThumbnail(hwaccels: string, filters: string): boolean {
  return /\bcuda\b/.test(hwaccels) && /\bscale_cuda\b/.test(filters);
}

export async function renderVideoThumbnail(input: {
  sourcePath: string;
  outputPath: string;
  seekSeconds: number;
  mode: ThumbnailMode;
  run: (args: string[]) => Promise<unknown>;
  removePartial: () => Promise<unknown>;
  cancelled: () => Promise<boolean>;
  onFallback?: (reason: string) => void;
  gpuBound?: boolean;
  tonemap?: HdrTransfer | null;
  /** Tonemap with libplacebo on the GPU; a failure retries with the CPU tonemapper. */
  gpuTonemap?: boolean;
  maxWidth?: number;
  /** Return without software work so the outer GPU lease/gate can be released. */
  deferSoftwareFallback?: boolean;
}): Promise<{ acceleration: ThumbnailMode; fellBack: boolean } | null> {
  if (await input.cancelled()) throw new Error("MEDIA_JOB_CANCELLED: thumbnail was cancelled.");
  if (input.mode === "cuda") {
    try {
      await input.run(videoThumbnailCommand(input.sourcePath, input.outputPath, input.seekSeconds, "cuda", input.gpuBound, input.tonemap, input.maxWidth, input.gpuTonemap));
      return { acceleration: "cuda", fellBack: false };
    } catch (error) {
      if (await input.cancelled()) throw error;
      // Failed GPU decoders can leave partial output; never publish a corrupt JPEG.
      await input.removePartial();
      input.onFallback?.(String(error instanceof Error ? error.message : error).slice(0, 300));
      if (input.deferSoftwareFallback) return null;
    }
  }
  if (await input.cancelled()) throw new Error("MEDIA_JOB_CANCELLED: thumbnail was cancelled.");
  try {
    const software = (gpuTonemap: boolean) => input.run(videoThumbnailCommand(input.sourcePath, input.outputPath, input.seekSeconds, "software", false, input.tonemap, input.maxWidth, gpuTonemap));
    if (input.gpuTonemap && input.tonemap) await software(true).catch(async (error) => { if (await input.cancelled()) throw error; await input.removePartial(); await software(false); });
    else await software(false);
  } catch (error) {
    // CPU failures/cancellation should not leave a corrupt file that can be reused.
    await input.removePartial();
    throw error;
  }
  return { acceleration: "software", fellBack: input.mode === "cuda" };
}

// Convert menu: export copies people keep, not previews. Pure argument builders.

export type ConversionVideoCodec = "h264" | "hevc" | "vp9" | "prores" | "gif" | "frame" | "copy";

export type ConversionVideoOptions = {
  codec: ConversionVideoCodec;
  /** Largest output height; smaller sources keep their size. */
  maxHeight?: number | null;
  /** CRF/CQ-style number: lower is better quality and larger files. */
  quality?: number | null;
  audioBitrate?: string | null;
  audioRate?: number | null;
  /** Center crop to a new shape before scaling. */
  frame?: "vertical" | "square" | null;
  /** GIF width and frame rate. */
  width?: number | null;
  fps?: number | null;
  /** GIFs stop here when no end time was given. */
  maxSeconds?: number | null;
  /** 10-bit HEVC (Main10) for archive copies. */
  bitDepth?: 8 | 10 | null;
  /** Keep HDR as it is instead of converting to SDR (10-bit HEVC only). */
  keepHdr?: boolean | null;
  /** Copy every audio track unchanged instead of re-encoding the first one. */
  copyAudio?: boolean | null;
  /** Also copy subtitle tracks (MKV only). */
  copySubtitles?: boolean | null;
};

/**
 * HEVC (H.265) for export and archive copies. Review and proxy copies stay
 * H.264, which every browser plays. NVENC on Turing (GTX 16 series) and
 * Quick Sync on 8th-gen Intel both encode 8- and 10-bit HEVC.
 */
export function hevcCodecArgs(profile: EncodeProfile, quality: string, tenBit = false) {
  const main = tenBit ? "main10" : "main";
  if (profile === "nvenc") return ["-c:v", "hevc_nvenc", "-preset", "p5", "-tune", "hq", "-rc", "vbr", "-cq", quality, "-b:v", "0", "-profile:v", main];
  if (profile === "qsv") return ["-c:v", "hevc_qsv", "-preset", "medium", "-global_quality", quality, "-profile:v", main];
  if (profile === "amf") return ["-c:v", "hevc_amf", "-quality", "quality", "-rc", "cqp", "-qp_i", quality, "-qp_p", quality, "-profile:v", main];
  if (profile === "videotoolbox") return ["-c:v", "hevc_videotoolbox", "-q:v", String(Math.max(1, Math.min(100, 100 - Number(quality) * 2))), "-profile:v", main];
  return ["-c:v", "libx265", "-preset", "medium", "-crf", quality, "-x265-params", "log-level=error", "-profile:v", main];
}

/** Pixel format each HEVC encoder takes for 8- or 10-bit output. */
export function hevcPixelFormat(profile: EncodeProfile, tenBit: boolean) {
  if (!tenBit) return profile === "qsv" ? "nv12" : "yuv420p";
  return profile === "software" ? "yuv420p10le" : "p010le";
}

/** -ss before -i (fast, frame-accurate when re-encoding) and -t for the length. */
export function conversionTrimArgs(startSeconds: number | null | undefined, endSeconds: number | null | undefined, fallbackSeconds?: number | null) {
  const start = Number(startSeconds) > 0 ? Number(startSeconds) : 0;
  const end = Number(endSeconds) > 0 ? Number(endSeconds) : 0;
  const duration = end > start ? end - start : Number(fallbackSeconds) > 0 ? Number(fallbackSeconds) : 0;
  return {
    seek: start > 0 ? ["-ss", start.toFixed(3)] : [],
    length: duration > 0 ? ["-t", duration.toFixed(3)] : [],
  };
}

function boundedQuality(value: unknown, fallback: number, minimum = 0, maximum = 51) {
  const number = Math.round(Number(value));
  return String(Number.isFinite(number) ? Math.max(minimum, Math.min(maximum, number)) : fallback);
}

function safeBitrate(value: unknown, fallback: string) {
  const text = String(value || "").trim().toLowerCase();
  return /^\d{2,4}k$/.test(text) ? text : fallback;
}

/** Shape and size filters for an export, then HDR to SDR when needed. */
export function conversionVideoFilter(options: ConversionVideoOptions, tonemap: HdrTransfer | null) {
  const parts: string[] = [];
  if (options.frame === "vertical") parts.push("crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)'", "scale=1080:1920");
  else if (options.frame === "square") parts.push("crop=w='min(iw,ih)':h='min(iw,ih)'", "scale=1080:1080");
  else if (Number(options.maxHeight) > 0) parts.push(`scale=-2:'min(${Math.round(Number(options.maxHeight))},ih)'`);
  if (tonemap) parts.push(hdrTonemap(tonemap));
  return parts.join(",");
}

/** The video codec part of an export. Hardware profiles fall back to software in the caller. */
export function conversionVideoCodecArgs(codec: ConversionVideoCodec, profile: EncodeProfile, quality: string, tenBit = false) {
  if (codec === "hevc") return hevcCodecArgs(profile, quality, tenBit);
  if (codec === "h264") return [...encodeCodecArgs(profile, { crf: quality, preset: "medium", fast: false, gpuBound: false }), ...(profile === "software" ? ["-profile:v", "high"] : [])];
  if (codec === "vp9") return ["-c:v", "libvpx-vp9", "-crf", quality, "-b:v", "0", "-row-mt", "1", "-deadline", "good", "-cpu-used", "2"];
  if (codec === "prores") return ["-c:v", "prores_ks", "-profile:v", "2", "-vendor", "apl0"];
  return [];
}

/**
 * FFmpeg arguments for a video export. `profile` only matters for codecs
 * that have a hardware encoder; everything else runs on the CPU.
 */
export function conversionVideoArgs(input: {
  sourcePath: string; outputPath: string; profile: EncodeProfile; options: ConversionVideoOptions;
  startSeconds?: number | null; endSeconds?: number | null; tonemap?: HdrTransfer | null;
}) {
  const { options } = input;
  const tonemap = input.tonemap || null;
  if (options.codec === "copy") {
    const trim = conversionTrimArgs(input.startSeconds, input.endSeconds);
    return ["-y", "-v", "error", ...trim.seek, "-i", input.sourcePath, ...trim.length, "-map", "0:v:0", "-map", "0:a?", "-c", "copy", "-map_metadata", "0", "-movflags", "+faststart", input.outputPath];
  }
  if (options.codec === "frame") {
    const trim = conversionTrimArgs(input.startSeconds && input.startSeconds > 0 ? input.startSeconds : 1, null);
    const filter = conversionVideoFilter({ codec: "frame" }, tonemap);
    return ["-y", "-v", "error", ...trim.seek, "-i", input.sourcePath, "-map", "0:v:0", "-frames:v", "1", ...(filter ? ["-vf", filter] : []), "-map_metadata", "-1", input.outputPath];
  }
  if (options.codec === "gif") {
    const trim = conversionTrimArgs(input.startSeconds, input.endSeconds, options.maxSeconds || 10);
    const width = Math.max(64, Math.min(1920, Math.round(Number(options.width) || 480)));
    const fps = Math.max(1, Math.min(50, Math.round(Number(options.fps) || 15)));
    const base = `fps=${fps},scale=${width}:-1:flags=lanczos${tonemap ? `,${hdrTonemap(tonemap)}` : ""}`;
    return ["-y", "-v", "error", ...trim.seek, "-i", input.sourcePath, ...trim.length, "-an", "-filter_complex", `[0:v:0]${base},split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`, "-loop", "0", "-map_metadata", "-1", input.outputPath];
  }
  const trim = conversionTrimArgs(input.startSeconds, input.endSeconds);
  const hardware = options.codec === "h264" || options.codec === "hevc";
  const profile = hardware ? input.profile : "software";
  const quality = boundedQuality(options.quality, options.codec === "vp9" ? 32 : 20, 0, options.codec === "vp9" ? 63 : 51);
  const tenBit = options.codec === "hevc" && Number(options.bitDepth) === 10;
  // An HDR archive keeps its HDR; every other copy is converted to SDR.
  const filter = conversionVideoFilter(options, tenBit && options.keepHdr ? null : tonemap);
  const pixelFormat = options.codec === "prores" ? "yuv422p10le" : options.codec === "hevc" ? hevcPixelFormat(profile, tenBit) : "yuv420p";
  const mkv = /\.mkv$/i.test(input.outputPath);
  const audio = options.copyAudio
    ? ["-c:a", "copy"]
    : options.codec === "prores"
      ? ["-c:a", "pcm_s16le"]
      : options.codec === "vp9"
        ? ["-c:a", "libopus", "-b:a", safeBitrate(options.audioBitrate, "160k")]
        : ["-c:a", "aac", "-b:a", safeBitrate(options.audioBitrate, "192k"), ...(Number(options.audioRate) > 0 ? ["-ar", String(Math.round(Number(options.audioRate)))] : [])];
  return [
    "-y", "-v", "error", ...trim.seek, "-i", input.sourcePath, ...trim.length,
    "-map", "0:v:0", "-map", options.copyAudio ? "0:a?" : "0:a:0?", ...(options.copySubtitles && mkv ? ["-map", "0:s?", "-c:s", "copy"] : []),
    // Archive copies keep the title, dates and chapters; share copies drop them.
    "-map_metadata", options.copyAudio ? "0" : "-1", ...(options.copyAudio ? ["-map_chapters", "0"] : []),
    ...(filter ? ["-vf", filter] : []),
    ...conversionVideoCodecArgs(options.codec, profile, quality, tenBit),
    "-pix_fmt", pixelFormat,
    // Apple players only open HEVC in MP4 when it is tagged hvc1.
    ...(options.codec === "hevc" && !mkv ? ["-tag:v", "hvc1"] : []),
    ...audio,
    ...((options.codec === "h264" || options.codec === "hevc") && !mkv ? ["-movflags", "+faststart"] : []),
    input.outputPath,
  ];
}

export type ConversionAudioOptions = {
  codec: "pcm_s24le" | "pcm_s16le" | "libmp3lame" | "aac" | "flac" | "libopus";
  bitrate?: string | null;
  sampleRate?: number | null;
  channels?: number | null;
  /** Integrated loudness target in LUFS, e.g. -14 for YouTube. */
  loudness?: number | null;
  truePeak?: number | null;
};

/** Single-pass EBU R128 leveling. */
export function loudnessFilter(loudness: number, truePeak = -1) {
  const target = Math.max(-40, Math.min(-5, loudness));
  const peak = Math.max(-9, Math.min(0, truePeak));
  return `loudnorm=I=${target}:TP=${peak}:LRA=11`;
}

/** FFmpeg arguments for an audio export (from audio, or the first audio track of a video). */
export function conversionAudioArgs(input: { sourcePath: string; outputPath: string; options: ConversionAudioOptions; startSeconds?: number | null; endSeconds?: number | null }) {
  const { options } = input;
  const trim = conversionTrimArgs(input.startSeconds, input.endSeconds);
  const codecs = new Set(["pcm_s24le", "pcm_s16le", "libmp3lame", "aac", "flac", "libopus"]);
  const codec = codecs.has(options.codec) ? options.codec : "pcm_s24le";
  const lossy = codec === "libmp3lame" || codec === "aac" || codec === "libopus";
  const channels = Number(options.channels) === 1 ? 1 : Number(options.channels) === 2 ? 2 : null;
  const filter = Number.isFinite(Number(options.loudness)) && options.loudness != null ? loudnessFilter(Number(options.loudness), Number(options.truePeak ?? -1)) : "";
  // loudnorm works at 192 kHz, so a leveled export always names its rate.
  const rate = codec === "libopus" ? 48000 : Number(options.sampleRate) > 0 ? Math.round(Number(options.sampleRate)) : filter ? 48000 : null;
  return [
    "-y", "-v", "error", ...trim.seek, "-i", input.sourcePath, ...trim.length,
    "-vn", "-map", "0:a:0", "-map_metadata", "0",
    ...(filter ? ["-af", filter] : []),
    "-c:a", codec,
    ...(lossy ? ["-b:a", safeBitrate(options.bitrate, codec === "libopus" ? "160k" : "256k")] : []),
    ...(codec === "flac" ? ["-compression_level", "8"] : []),
    ...(rate ? ["-ar", String(rate)] : []),
    ...(channels ? ["-ac", String(channels)] : []),
    ...(codec === "aac" ? ["-movflags", "+faststart"] : []),
    input.outputPath,
  ];
}
