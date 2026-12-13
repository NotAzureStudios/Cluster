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
