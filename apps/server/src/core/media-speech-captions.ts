/**
 * The speech part of the captions job: when a video has no caption track of
 * its own, whisper.cpp writes one from what is said. The result is an
 * ordinary captions_vtt artifact (variant "speech"), so the viewer, downloads
 * and the cache treat it like any embedded track.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { mediaArtifactFilePath, mediaDataLayout, pruneProjectCache, reusableArtifact, upsertArtifact } from "./media-artifact-cache.js";
import { runMediaProcess, type MediaCancellationCheck } from "./media-process-runtime.js";
import { openingLines, parseVtt, parseWhisperJson, refineChaptersWithTranscript, transcriptToVtt, type TranscriptSegment } from "./media-transcript.js";
import { ensureWhisperGpuBuild, ensureWhisperModel, resolveWhisperBinaries, speechAudioArgs, transcriptionSettings, whisperArgs } from "./transcription-runtime.js";

type PrismaLike = any;
export const SPEECH_CAPTIONS_VARIANT = "speech";

export type SpeechCaptionsOutcome =
  | { status: "made" | "reused"; artifact: any; language: string | null; segments: TranscriptSegment[]; acceleration: "cuda" | "cpu" | "reused" }
  | { status: "skipped"; reason: string };

export async function makeSpeechCaptions(input: {
  prisma: PrismaLike;
  asset: { id: string; projectId: string };
  sourcePath: string;
  durationSeconds: number | null;
  audioStreamIndex: number | null;
  ffmpegPath: string;
  /** The job's recipe-key builder, so tool versions are part of the key. */
  recipeKey: (kind: string, variantKey: string, options: Record<string, unknown>) => string;
  artifactContext: { sourceChecksumSha256: string; generatedByJobId?: string | null; toolchain?: Record<string, unknown> };
  /** True when the worker holds a GPU lease for this job. */
  gpu: boolean;
  nvidiaGpuUuid?: string;
  /** With a GPU lease: hand CPU fallback back to the worker instead of running it here. */
  deferSoftwareFallback?: boolean;
  onGpuFallback?: (message: string) => void;
  cancellationRequested: MediaCancellationCheck;
  update: (progress: number, message: string) => Promise<void>;
}): Promise<SpeechCaptionsOutcome | null> {
  const settings = transcriptionSettings();
  if (settings.mode === "off") return { status: "skipped", reason: "speech-captions-off" };
  if (input.audioStreamIndex === null) return { status: "skipped", reason: "no-audio-stream" };
  if (input.durationSeconds && input.durationSeconds > settings.maxSeconds) return { status: "skipped", reason: "longer-than-transcription-limit" };
  if (settings.mode === "gpu" && !input.gpu) return { status: "skipped", reason: "no-free-gpu" };
  const { runtimeRoot } = mediaDataLayout();
  let binaries = await resolveWhisperBinaries(runtimeRoot);
  if (input.gpu && !binaries.gpu) {
    try {
      if (await ensureWhisperGpuBuild(runtimeRoot, settings, (message, fraction) => input.update(20 + (fraction ?? 0) * 6, message), input.cancellationRequested.signal)) binaries = await resolveWhisperBinaries(runtimeRoot);
    } catch (error) {
      if (await input.cancellationRequested()) throw error;
      input.onGpuFallback?.(String(error instanceof Error ? error.message : error).slice(0, 300));
    }
  }
  const useGpu = input.gpu && Boolean(binaries.gpu);
  const command = useGpu ? binaries.gpu! : binaries.cpu || binaries.gpu;
  if (!command) return { status: "skipped", reason: "whisper-not-installed" };
  if (!useGpu && settings.mode === "gpu") return { status: "skipped", reason: "no-gpu-build" };

  const outputPath = await mediaArtifactFilePath(input.prisma, input.asset, "captions_vtt", SPEECH_CAPTIONS_VARIANT, "vtt");
  const recipe = input.recipeKey("captions_vtt", SPEECH_CAPTIONS_VARIANT, { speech: true, model: settings.modelPath ? path.basename(settings.modelPath) : settings.modelName, language: settings.language, whisper: binaries.version });
  const trackFor = (language: string | null) => ({
    id: "speech", index: -1, label: language ? `Speech (${language}, automatic)` : "Speech (automatic)", language, codec: "whisper",
    default: true, forced: false, generated: true, model: settings.modelPath ? path.basename(settings.modelPath) : settings.modelName,
  });
  const reused = await reusableArtifact(input.prisma, {
    reviewAssetId: input.asset.id, kind: "captions_vtt", variantKey: SPEECH_CAPTIONS_VARIANT, recipeKey: recipe, outputPath,
    mimeType: "text/vtt", metadataPolicy: "strip_all", metadata: { captionTrack: trackFor(null) }, ...input.artifactContext,
  });
  if (reused) {
    const text = await fs.readFile(reused.fileName, "utf8").catch(() => "");
    const language = /^Language: ([a-z]{2,3}(?:-[a-z0-9]{2,8})?)$/im.exec(text.slice(0, 200))?.[1]?.toLowerCase() || null;
    let metadata: Record<string, unknown> = {};
    try { metadata = JSON.parse(String(reused.metadata || "{}")); } catch { /* rewritten below */ }
    const artifact = await input.prisma.assetArtifact.update({ where: { id: reused.id }, data: { metadata: JSON.stringify({ ...metadata, captionTrack: trackFor(language) }) } }).catch(() => reused);
    return { status: "reused", artifact, language, segments: parseVtt(text), acceleration: "reused" };
  }

  await input.update(26, "Getting the speech model ready");
  const modelPath = await ensureWhisperModel(runtimeRoot, settings, (message, fraction) => input.update(26 + (fraction ?? 0) * 14, message), input.cancellationRequested.signal);

  // 16 kHz mono PCM is 32 KB a second.
  await pruneProjectCache(input.prisma, input.asset.projectId, Math.max(8 * 1024 * 1024, Math.ceil((input.durationSeconds || 600) * 32_000) + 4 * 1024 * 1024));
  const audioPath = `${outputPath}.speech.wav`;
  const outputBase = `${outputPath}.speech`;
  const jsonPath = `${outputBase}.json`;
  try {
    await input.update(42, "Preparing the audio for speech captions");
    await runMediaProcess({ command: input.ffmpegPath, args: speechAudioArgs(input.sourcePath, audioPath, input.audioStreamIndex), cancellationRequested: input.cancellationRequested, timeoutMs: 30 * 60 * 1000 });
    const transcribe = (gpu: boolean) => runMediaProcess({
      command: gpu ? binaries.gpu! : (binaries.cpu || binaries.gpu)!,
      args: whisperArgs({ modelPath, audioPath, outputBase, language: settings.language, threads: settings.threads, gpu }),
      cancellationRequested: input.cancellationRequested,
      // Generous: CPU transcription of a long video can take longer than the video.
      timeoutMs: Math.max(30 * 60 * 1000, (input.durationSeconds || 3600) * (gpu ? 1000 : 4000)),
      nvidiaGpuUuid: gpu ? input.nvidiaGpuUuid : undefined,
    });
    let acceleration: "cuda" | "cpu" = useGpu ? "cuda" : "cpu";
    await input.update(50, useGpu ? "Writing captions from speech on the GPU" : "Writing captions from speech on the CPU");
    try { await transcribe(useGpu); }
    catch (error) {
      if (!useGpu || await input.cancellationRequested()) throw error;
      input.onGpuFallback?.(String(error instanceof Error ? error.message : error).slice(0, 300));
      if (input.deferSoftwareFallback) return null;
      if (settings.mode === "gpu") throw error;
      await fs.rm(jsonPath, { force: true }).catch(() => undefined);
      await input.update(50, "GPU unavailable; writing captions from speech on the CPU");
      await transcribe(false);
      acceleration = "cpu";
    }
    const { language, segments } = parseWhisperJson(await fs.readFile(jsonPath, "utf8"));
    if (!segments.length) return { status: "skipped", reason: "no-speech-found" };
    await fs.writeFile(outputPath, transcriptToVtt(segments, language), { mode: 0o640 });
    const artifact = await upsertArtifact(input.prisma, {
      reviewAssetId: input.asset.id, kind: "captions_vtt", variantKey: SPEECH_CAPTIONS_VARIANT, fileName: outputPath, mimeType: "text/vtt",
      metadataPolicy: "strip_all", recipeKey: recipe, metadata: { captionTrack: trackFor(language), segments: segments.length, acceleration }, ...input.artifactContext,
    });
    return { status: "made", artifact, language, segments, acceleration };
  } finally {
    await Promise.all([fs.rm(audioPath, { force: true }), fs.rm(jsonPath, { force: true })]).catch(() => undefined);
  }
}

/** The speech captions of an asset, if the captions job has made them. */
export async function speechSegmentsForAsset(prisma: PrismaLike, assetId: string): Promise<TranscriptSegment[]> {
  const artifact = await prisma.assetArtifact.findUnique({ where: { reviewAssetId_kind_variantKey: { reviewAssetId: assetId, kind: "captions_vtt", variantKey: SPEECH_CAPTIONS_VARIANT } } }).catch(() => null);
  if (!artifact?.fileName) return [];
  return parseVtt(await fs.readFile(artifact.fileName, "utf8").catch(() => ""));
}

/**
 * What the insights manifest gains from speech: chapter starts at pauses,
 * titles from the words, and the opening lines for the description draft.
 * `chaptersAuto` keeps the measured chapters so this can be rerun safely.
 */
export function insightsWithSpeech(manifest: Record<string, any>, segments: TranscriptSegment[]) {
  if (!segments.length) return manifest;
  const duration = Number(manifest.durationSeconds) || 0;
  const measured = Array.isArray(manifest.chaptersAuto) ? manifest.chaptersAuto : Array.isArray(manifest.chapters) ? manifest.chapters : [];
  const next: Record<string, any> = { ...manifest, chaptersAuto: measured, speechOpening: openingLines(segments) || null, chapterSource: "speech" };
  // A person's edits always win over suggestions.
  if (!manifest.chaptersEdited) next.chapters = refineChaptersWithTranscript(measured, segments, duration);
  return next;
}

/** After new speech captions: update an existing insights manifest in place. */
export async function refreshInsightsWithSpeech(prisma: PrismaLike, assetId: string, segments: TranscriptSegment[]) {
  const artifact = await prisma.assetArtifact.findUnique({ where: { reviewAssetId_kind_variantKey: { reviewAssetId: assetId, kind: "insights", variantKey: "default" } } }).catch(() => null);
  if (!artifact) return false;
  let metadata: Record<string, any> = {};
  try { metadata = JSON.parse(String(artifact.metadata || "{}")); } catch { return false; }
  // Only the stored metadata changes; the JSON file stays as the job wrote it,
  // so its checksum (used for cache reuse) still matches.
  await prisma.assetArtifact.update({ where: { id: artifact.id }, data: { metadata: JSON.stringify(insightsWithSpeech(metadata, segments)) } });
  return true;
}
