import sharp from "sharp";
import type { StoryboardManifest } from "@cluster/shared";

/**
 * The moments on a video's storyboard, one picture each. The sheet is already
 * made for scrubbing, so looking through a video never decodes it again.
 */
export async function* videoFrames(sheetPath: string, metadata: string): AsyncGenerator<{ seconds: number; picture: Buffer }> {
  let manifest: StoryboardManifest | null = null;
  try { manifest = JSON.parse(metadata)?.manifest || null; } catch { manifest = null; }
  if (!Array.isArray(manifest?.frames)) return;
  const { data, info } = await sharp(sheetPath, { failOn: "none" }).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  for (const frame of manifest.frames) {
    if (frame.x + frame.width > info.width || frame.y + frame.height > info.height) continue;
    const tile = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }).extract({ left: frame.x, top: frame.y, width: frame.width, height: frame.height });
    // Fades, and tiles past the end of a short video, are a single flat color.
    if ((await sharp(await tile.clone().png().toBuffer()).stats()).channels.every((channel) => channel.stdev < 4)) continue;
    yield { seconds: frame.timeSeconds, picture: await tile.png().toBuffer() };
  }
}
