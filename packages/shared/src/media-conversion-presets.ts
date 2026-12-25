/**
 * Conversion presets for the Convert menu. Pure data and lookups, no I/O.
 *
 * A preset names an engine (the server-side executor that runs it) and the
 * options that engine reads. Other features (upscaling, texture conversion)
 * add their presets with registerMediaConversionPreset and register a matching
 * executor on the server, so they appear in the same menu.
 */

export const MEDIA_CONVERSION_GROUPS = ["video", "audio", "image", "3d"] as const;
export type MediaConversionGroup = typeof MEDIA_CONVERSION_GROUPS[number];

/** The source kinds a conversion can read: Library files and project files. */
export const MEDIA_CONVERSION_SOURCE_KINDS = ["library", "file"] as const;
export type MediaConversionSourceKind = typeof MEDIA_CONVERSION_SOURCE_KINDS[number];

export type MediaConversionPreset = {
  id: string;
  label: string;
  description: string;
  group: MediaConversionGroup;
  /** Server executor id, e.g. "ffmpeg.video", "ffmpeg.audio", "image", "model". */
  engine: string;
  /** Source media this preset accepts ("video" | "audio" | "image" | "pdf" | "3d"). */
  inputMedia: readonly string[];
  /** Optional narrower list of source extensions (lower case, no dot). */
  inputExtensions?: readonly string[];
  outputExtension: string;
  outputMimeType: string;
  /** True when the preset can use the GPU (it still falls back to the CPU). */
  usesGpu: boolean;
  /** True when Start/End trim times apply. */
  supportsRange?: boolean;
  /** Engine-specific options, read only by that engine's executor. */
  options: Record<string, string | number | boolean | null>;
  /** Registered by another feature rather than built in. */
  external?: boolean;
};

const AUDIO_AND_VIDEO = ["audio", "video"] as const;
// .blend needs Blender itself, which the built-in converter does not include.
const MODEL_INPUTS = ["glb", "gltf", "fbx", "obj", "dae", "stl", "ply", "3ds"] as const;

export const BUILTIN_MEDIA_CONVERSION_PRESETS: readonly MediaConversionPreset[] = [
  // Video. H.264 runs on NVENC (or Quick Sync / AMF) when the server has it.
  { id: "video.mp4-1080", label: "MP4 · 1080p", description: "H.264 video with AAC audio, up to 1080p. Plays almost everywhere.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "h264", maxHeight: 1080, quality: 21, audioBitrate: "192k" } },
  { id: "video.mp4-2160", label: "MP4 · up to 4K", description: "H.264 at the original size, up to 2160p.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "h264", maxHeight: 2160, quality: 20, audioBitrate: "256k" } },
  { id: "video.mp4-720", label: "MP4 · 720p small copy", description: "A light H.264 copy for sharing or slow connections.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "h264", maxHeight: 720, quality: 25, audioBitrate: "128k" } },
  { id: "video.youtube-upload", label: "YouTube upload copy", description: "High-bitrate H.264 at the original size (up to 4K), 384 kbps AAC at 48 kHz, ready to upload.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "h264", maxHeight: 2160, quality: 17, audioBitrate: "384k", audioRate: 48000 } },
  { id: "video.shorts-vertical", label: "Vertical Shorts copy · 1080×1920", description: "Crops the center to 9:16 and scales to 1080×1920 for Shorts, Reels and TikTok.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "h264", frame: "vertical", quality: 19, audioBitrate: "256k", audioRate: 48000 } },
  { id: "video.square", label: "Square copy · 1080×1080", description: "Crops the center to 1:1 for feeds that prefer square video.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "h264", frame: "square", quality: 20, audioBitrate: "192k" } },
  // HEVC (H.265): about half the size of H.264 at the same quality. Export and archive only.
  { id: "video.hevc-2160", label: "MP4 · HEVC up to 4K", description: "H.265 at the original size, up to 2160p. About half the size of H.264 at the same quality.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "hevc", maxHeight: 2160, quality: 24, audioBitrate: "256k" } },
  { id: "video.hevc-1080", label: "MP4 · HEVC 1080p", description: "H.265 up to 1080p for small, sharp copies.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "hevc", maxHeight: 1080, quality: 25, audioBitrate: "192k" } },
  { id: "video.youtube-upload-hevc", label: "YouTube upload copy · HEVC", description: "High-quality H.265 at the original size (up to 4K) for YouTube, smaller than the H.264 upload copy.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: true, supportsRange: true, options: { codec: "hevc", maxHeight: 2160, quality: 20, audioBitrate: "384k", audioRate: 48000 } },
  { id: "video.hevc-archive", label: "Archive copy · HEVC 10-bit MKV", description: "Full size 10-bit H.265 that keeps HDR, every audio track and chapters (and subtitles from MKV files). For long-term storage.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mkv", outputMimeType: "video/x-matroska", usesGpu: true, options: { codec: "hevc", quality: 21, bitDepth: 10, keepHdr: true, copyAudio: true, copySubtitles: true } },
  { id: "video.mp4-remux", label: "MP4 · same streams, no re-encode", description: "Moves the video and audio into an MP4 without changing them. Fast, but only works when the streams fit MP4.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mp4", outputMimeType: "video/mp4", usesGpu: false, supportsRange: true, options: { codec: "copy" } },
  { id: "video.webm-vp9", label: "WebM · VP9", description: "VP9 video with Opus audio for the web. Runs on the CPU.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "webm", outputMimeType: "video/webm", usesGpu: false, supportsRange: true, options: { codec: "vp9", maxHeight: 1080, quality: 32, audioBitrate: "160k" } },
  { id: "video.prores-422", label: "MOV · ProRes 422 for editing", description: "Large, edit-friendly ProRes 422 with uncompressed audio. Runs on the CPU.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "mov", outputMimeType: "video/quicktime", usesGpu: false, supportsRange: true, options: { codec: "prores" } },
  { id: "video.gif", label: "GIF · 480 px", description: "An animated GIF of the first 10 seconds (or the range you pick), 480 px wide at 15 fps.", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "gif", outputMimeType: "image/gif", usesGpu: false, supportsRange: true, options: { codec: "gif", width: 480, fps: 15, maxSeconds: 10 } },
  { id: "video.poster-png", label: "Still frame · PNG", description: "One full-size frame as a PNG (from the start time you pick, or 1 second in).", group: "video", engine: "ffmpeg.video", inputMedia: ["video"], outputExtension: "png", outputMimeType: "image/png", usesGpu: false, supportsRange: true, options: { codec: "frame" } },

  // Audio, from audio files or the audio track of a video.
  { id: "audio.wav", label: "WAV · 48 kHz 24-bit", description: "Uncompressed audio for editing.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "wav", outputMimeType: "audio/wav", usesGpu: false, supportsRange: true, options: { codec: "pcm_s24le", sampleRate: 48000 } },
  { id: "audio.mp3-320", label: "MP3 · 320 kbps", description: "High-quality MP3.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "mp3", outputMimeType: "audio/mpeg", usesGpu: false, supportsRange: true, options: { codec: "libmp3lame", bitrate: "320k" } },
  { id: "audio.m4a-256", label: "M4A · AAC 256 kbps", description: "AAC audio in an M4A file.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "m4a", outputMimeType: "audio/mp4", usesGpu: false, supportsRange: true, options: { codec: "aac", bitrate: "256k" } },
  { id: "audio.flac", label: "FLAC · lossless", description: "Lossless and about half the size of WAV.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "flac", outputMimeType: "audio/flac", usesGpu: false, supportsRange: true, options: { codec: "flac" } },
  { id: "audio.ogg-opus", label: "OGG · Opus 160 kbps", description: "Small, good-sounding Opus audio for the web and games.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "ogg", outputMimeType: "audio/ogg", usesGpu: false, supportsRange: true, options: { codec: "libopus", bitrate: "160k", sampleRate: 48000 } },
  { id: "audio.youtube-loudness", label: "Level to YouTube loudness · WAV", description: "Evens the volume to −14 LUFS with peaks under −1 dB, the level YouTube plays at.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "wav", outputMimeType: "audio/wav", usesGpu: false, supportsRange: true, options: { codec: "pcm_s24le", sampleRate: 48000, loudness: -14, truePeak: -1 } },
  { id: "audio.podcast-mp3", label: "Podcast MP3 · −16 LUFS mono", description: "Mono 128 kbps MP3 leveled to −16 LUFS, the usual podcast level.", group: "audio", engine: "ffmpeg.audio", inputMedia: AUDIO_AND_VIDEO, outputExtension: "mp3", outputMimeType: "audio/mpeg", usesGpu: false, supportsRange: true, options: { codec: "libmp3lame", bitrate: "128k", channels: 1, loudness: -16, truePeak: -1.5 } },

  // Images.
  { id: "image.png", label: "PNG", description: "Lossless PNG at the original size.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "png", outputMimeType: "image/png", usesGpu: false, options: { format: "png" } },
  { id: "image.jpeg", label: "JPEG", description: "JPEG at quality 90, original size.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "jpg", outputMimeType: "image/jpeg", usesGpu: false, options: { format: "jpeg", quality: 90 } },
  { id: "image.webp", label: "WebP", description: "Smaller WebP at quality 85, original size.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "webp", outputMimeType: "image/webp", usesGpu: false, options: { format: "webp", quality: 85 } },
  { id: "image.avif", label: "AVIF", description: "Very small AVIF at quality 55, original size.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "avif", outputMimeType: "image/avif", usesGpu: false, options: { format: "avif", quality: 55 } },
  { id: "image.tiff", label: "TIFF", description: "TIFF with lossless compression for print and archive.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "tif", outputMimeType: "image/tiff", usesGpu: false, options: { format: "tiff" } },
  { id: "image.jpeg-1920", label: "JPEG · max 1920 px", description: "Fits inside 1920×1920 for sharing.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "jpg", outputMimeType: "image/jpeg", usesGpu: false, options: { format: "jpeg", quality: 88, maxSize: 1920 } },
  { id: "image.png-3840", label: "PNG · max 3840 px", description: "Fits inside 3840×3840 (4K).", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "png", outputMimeType: "image/png", usesGpu: false, options: { format: "png", maxSize: 3840 } },
  { id: "image.webp-512", label: "WebP · 512 px thumbnail", description: "A small thumbnail that fits inside 512×512.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "webp", outputMimeType: "image/webp", usesGpu: false, options: { format: "webp", quality: 80, maxSize: 512 } },
  { id: "image.youtube-thumbnail", label: "YouTube thumbnail · 1280×720", description: "Crops to 16:9 and scales to 1280×720 as a JPEG under YouTube's 2 MB limit.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "jpg", outputMimeType: "image/jpeg", usesGpu: false, options: { format: "jpeg", quality: 88, coverWidth: 1280, coverHeight: 720, maxBytes: 2_000_000 } },
  { id: "image.icon-png-1024", label: "Square icon PNG · 1024×1024", description: "Crops the center to a square and scales to 1024×1024.", group: "image", engine: "image", inputMedia: ["image"], outputExtension: "png", outputMimeType: "image/png", usesGpu: false, options: { format: "png", coverWidth: 1024, coverHeight: 1024 } },

  // 3D models, with their linked texture files when the Library has them.
  { id: "model.glb", label: "GLB · binary glTF", description: "One-file glTF with textures packed in. Opens in Unreal, Blender, Unity and the web.", group: "3d", engine: "model", inputMedia: ["3d"], inputExtensions: MODEL_INPUTS.filter((extension) => extension !== "glb"), outputExtension: "glb", outputMimeType: "model/gltf-binary", usesGpu: false, options: { format: "glb2" } },
  { id: "model.stl", label: "STL · for 3D printing", description: "Binary STL mesh (no textures or colors).", group: "3d", engine: "model", inputMedia: ["3d"], inputExtensions: MODEL_INPUTS.filter((extension) => extension !== "stl"), outputExtension: "stl", outputMimeType: "model/stl", usesGpu: false, options: { format: "stlb" } },
  { id: "model.fbx", label: "FBX", description: "Binary FBX for tools that prefer it.", group: "3d", engine: "model", inputMedia: ["3d"], inputExtensions: MODEL_INPUTS.filter((extension) => extension !== "fbx"), outputExtension: "fbx", outputMimeType: "application/octet-stream", usesGpu: false, options: { format: "fbx" } },
  { id: "model.ply", label: "PLY", description: "Binary PLY mesh, common for scans.", group: "3d", engine: "model", inputMedia: ["3d"], inputExtensions: MODEL_INPUTS.filter((extension) => extension !== "ply"), outputExtension: "ply", outputMimeType: "application/octet-stream", usesGpu: false, options: { format: "plyb" } },
];

const registered = new Map<string, MediaConversionPreset>();

/**
 * Add a preset from another feature. Ids must be new; the built-in list can't
 * be replaced. Returns the stored preset.
 */
export function registerMediaConversionPreset(preset: MediaConversionPreset): MediaConversionPreset {
  const id = String(preset?.id || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,79}$/.test(id)) throw new Error(`Conversion preset id "${id}" is not valid.`);
  if (BUILTIN_MEDIA_CONVERSION_PRESETS.some((entry) => entry.id === id) || registered.has(id)) throw new Error(`Conversion preset ${id} is already registered.`);
  if (!(MEDIA_CONVERSION_GROUPS as readonly string[]).includes(preset.group)) throw new Error(`Conversion preset ${id} has an unknown group.`);
  if (!/^[a-z0-9]{1,12}$/.test(String(preset.outputExtension || ""))) throw new Error(`Conversion preset ${id} has an invalid output extension.`);
  const stored = { ...preset, id, external: true } as MediaConversionPreset;
  registered.set(id, stored);
  return stored;
}

export function mediaConversionPresets(): MediaConversionPreset[] {
  return [...BUILTIN_MEDIA_CONVERSION_PRESETS, ...registered.values()];
}

export function mediaConversionPreset(id: string): MediaConversionPreset | null {
  return mediaConversionPresets().find((preset) => preset.id === id) || null;
}

/**
 * Presets that can read a file of this medium and extension. A preset whose
 * output is the same format as the input is left out (it would change nothing),
 * except resizing and leveling presets, which do change the file.
 */
export function mediaConversionPresetsFor(medium: string | null | undefined, extension: string | null | undefined): MediaConversionPreset[] {
  const kind = String(medium || "").toLowerCase();
  const ext = String(extension || "").toLowerCase().replace(/^\./, "");
  if (!kind) return [];
  return mediaConversionPresets().filter((preset) => {
    if (!preset.inputMedia.includes(kind)) return false;
    if (preset.inputExtensions && !preset.inputExtensions.includes(ext)) return false;
    return !sameFormatNoChange(preset, ext);
  });
}

const SAME_FORMAT: Record<string, readonly string[]> = { jpg: ["jpg", "jpeg"], tif: ["tif", "tiff"], ogg: ["ogg", "oga"] };

function sameFormatNoChange(preset: MediaConversionPreset, extension: string) {
  const outputs = SAME_FORMAT[preset.outputExtension] || [preset.outputExtension];
  if (!outputs.includes(extension)) return false;
  // A stream copy into the same container does nothing.
  if (preset.options.codec === "copy") return true;
  // Video presets re-encode, so the same container can still mean a new codec or size.
  if (preset.group === "video") return false;
  const changes = ["maxSize", "coverWidth", "loudness", "channels", "scale"].some((key) => preset.options[key] != null);
  return !changes;
}

/** "clip.mov" + preset -> "clip (YouTube upload copy).mp4" style names. */
export function mediaConversionOutputName(originalName: string, preset: Pick<MediaConversionPreset, "label" | "outputExtension">, inPlace = false) {
  const base = String(originalName || "file").split(/[\\/]/).pop() || "file";
  const dot = base.lastIndexOf(".");
  const stem = (dot > 0 ? base.slice(0, dot) : base).slice(0, 180) || "file";
  if (inPlace) return `${stem}.${preset.outputExtension}`;
  const tag = String(preset.label || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return `${stem}${tag ? ` (${tag})` : ""}.${preset.outputExtension}`;
}

export type MediaConversionRange = { startSeconds?: number | null; endSeconds?: number | null };

/** Clamp a requested trim range. Returns null fields when not trimming. */
export function normalizeMediaConversionRange(range: MediaConversionRange | null | undefined) {
  const start = Number(range?.startSeconds);
  const end = Number(range?.endSeconds);
  const startSeconds = Number.isFinite(start) && start > 0 ? Math.min(start, 24 * 3600) : null;
  let endSeconds = Number.isFinite(end) && end > 0 ? Math.min(end, 24 * 3600) : null;
  if (startSeconds != null && endSeconds != null && endSeconds <= startSeconds) endSeconds = null;
  return { startSeconds, endSeconds };
}
