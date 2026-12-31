import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { runMediaProcess } from "./media-process-runtime.js";
import { executableCandidates } from "./media-tool-paths.js";

/**
 * Files from people outside the studio are rebuilt before anyone opens them:
 * pictures are drawn again, videos are encoded again and PDFs become pictures
 * of their pages. Nothing of the original file is kept, so hidden details,
 * scripts and anything tucked inside go with it. The original is scanned first.
 */
const MAX_PIXELS = 80_000_000, MAX_PAGES = 60, PAGE_EDGE = 1700;
export class FileRefused extends Error {}

const ffmpeg = () => executableCandidates("ffmpeg").find((file) => path.isAbsolute(file) && existsSync(file)) || "ffmpeg";
const never = Object.assign(async () => false, {});

const DEFENDER = [process.env.ProgramData && path.join(process.env.ProgramData, "Microsoft", "Windows Defender", "Platform"), process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Windows Defender")];
async function defenderPath() {
  if (process.platform !== "win32") return null;
  const [platform, builtIn] = DEFENDER;
  if (platform) for (const version of (await fs.readdir(platform).catch(() => [] as string[])).sort().reverse()) { const file = path.join(platform, version, "MpCmdRun.exe"); if (existsSync(file)) return file; }
  return builtIn && existsSync(path.join(builtIn, "MpCmdRun.exe")) ? path.join(builtIn, "MpCmdRun.exe") : null;
}

/** Windows' own antivirus. "off" when this server has none. */
export async function scanFile(file: string): Promise<"clean" | "off"> {
  const command = await defenderPath();
  if (!command) return "off";
  const { code, text } = await new Promise<{ code: number; text: string }>((resolve) => execFile(command, ["-Scan", "-ScanType", "3", "-File", path.resolve(file), "-DisableRemediation"], { windowsHide: true, timeout: 180_000 }, (error: any, stdout) => resolve({ code: error ? Number(error.code) || 1 : 0, text: String(stdout) })));
  if (code === 0) return "clean";
  if (code === 2 && !/0x8/i.test(text)) throw new FileRefused("The virus scan found something in it.");
  // Another antivirus is in charge, so Windows' own won't answer.
  if (/0x800106ba|0x80004005|not running|turned off/i.test(text)) return "off";
  throw new FileRefused("The virus scan didn't finish.");
}

async function cleanPicture(input: string, output: string, mimeType: string) {
  const sharp = (await import("sharp")).default;
  const moving = mimeType === "image/gif" || mimeType === "image/webp";
  const picture = sharp(input, { limitInputPixels: MAX_PIXELS, animated: moving }).rotate();
  if (mimeType === "image/png") await picture.png().toFile(output);
  else if (mimeType === "image/gif") await picture.gif().toFile(output);
  else if (mimeType === "image/webp") await picture.webp({ quality: 88 }).toFile(output);
  else await picture.jpeg({ quality: 88 }).toFile(output);
  return mimeType;
}

async function cleanVideo(input: string, output: string) {
  const run = (codec: string[]) => runMediaProcess({ command: ffmpeg(), cancellationRequested: never, timeoutMs: 20 * 60_000, args: ["-y", "-hide_banner", "-i", input, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "-1", "-map_chapters", "-1", "-sn", "-dn",
    "-vf", "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2", ...codec, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-f", "mp4", output] });
  // The bundled FFmpeg may come without x264; its own encoder reads everywhere too.
  await run(["-c:v", "libx264", "-preset", "veryfast", "-crf", "24"]).catch(() => run(["-c:v", "h264_mf", "-b:v", "6M"])).catch(() => run(["-c:v", "libopenh264", "-b:v", "6M"])).catch(() => run(["-c:v", "mpeg4", "-q:v", "4"]));
  return "video/mp4";
}

async function cleanPdf(input: string, output: string) {
  const [{ getDocument }, { createCanvas }, { PDFDocument }] = await Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("@napi-rs/canvas"), import("pdf-lib")]);
  const task = getDocument({ data: new Uint8Array(await fs.readFile(input)), isEvalSupported: false, enableXfa: false, disableAutoFetch: true, disableStream: true, useSystemFonts: false, maxImageSize: 40_000_000 } as Parameters<typeof getDocument>[0]);
  try {
    const source: any = await task.promise;
    if (source.numPages > MAX_PAGES) throw new FileRefused(`It has more than ${MAX_PAGES} pages.`);
    const result = await PDFDocument.create();
    for (let index = 1; index <= source.numPages; index += 1) {
      const page = await source.getPage(index), size = page.getViewport({ scale: 1 });
      const scale = Math.min(3, PAGE_EDGE / Math.max(size.width, size.height)), viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height))), context = canvas.getContext("2d");
      context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: context as any, viewport, canvas: canvas as any, background: "#ffffff" }).promise;
      const picture = await result.embedJpg(await canvas.encode("jpeg", 82));
      result.addPage([size.width, size.height]).drawImage(picture, { x: 0, y: 0, width: size.width, height: size.height });
      page.cleanup();
    }
    await fs.writeFile(output, await result.save());
    return "application/pdf";
  } finally { await task.destroy().catch(() => undefined); }
}

/** Write a clean copy of `input` to `output`. Throws FileRefused with the reason when it can't be kept. */
export async function cleanFile(input: string, output: string, mimeType: string): Promise<{ mimeType: string; scanned: boolean }> {
  const scanned = await scanFile(input) === "clean";
  try {
    const type = mimeType === "application/pdf" ? await cleanPdf(input, output) : mimeType.startsWith("video/") ? await cleanVideo(input, output) : await cleanPicture(input, output, mimeType);
    return { mimeType: type, scanned };
  } catch (error) {
    if (error instanceof FileRefused) throw error;
    throw new FileRefused(mimeType === "application/pdf" ? "This PDF couldn't be read." : mimeType.startsWith("video/") ? "This video couldn't be read." : "This picture couldn't be read.");
  }
}
