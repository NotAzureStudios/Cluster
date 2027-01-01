import { createRequire } from "node:module";
import path from "node:path";

const PASSIVE = { isEvalSupported: false, enableXfa: false, disableAutoFetch: true, disableStream: true, useSystemFonts: false, maxImageSize: 40_000_000, verbosity: 0 };
let assets: Record<string, string> | null = null;
/** The decoders and fonts that come with pdf.js. Without them, pages scanned as JBIG2, fax or JPEG 2000 come out blank. */
export function pdfParts() {
  if (!assets) {
    const root = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), folder = (name: string) => `${path.join(root, name).replace(/\\/g, "/")}/`;
    assets = { wasmUrl: folder("wasm"), iccUrl: folder("iccs"), cMapUrl: folder("cmaps"), standardFontDataUrl: folder("standard_fonts") };
  }
  return assets;
}

/** Opens a PDF for reading or drawing. Call `close` when done with it. */
export async function openPdf(data: Uint8Array): Promise<{ document: any; close: () => Promise<void> }> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(data), ...PASSIVE, ...pdfParts() } as Parameters<typeof getDocument>[0]);
  const close = () => task.destroy().catch(() => undefined);
  try { return { document: await task.promise, close }; } catch (error) { await close(); throw error; }
}

/** One page drawn on white, its longer side `edge` pixels, or less when that's more than three times its size. */
export async function drawPdfPage(page: any, edge: number) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const size = page.getViewport({ scale: 1 }), viewport = page.getViewport({ scale: Math.min(3, edge / Math.max(size.width, size.height)) });
  const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height))), context = canvas.getContext("2d");
  context.fillStyle = "#ffffff"; context.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: context as any, viewport, canvas: canvas as any, background: "#ffffff" }).promise;
  page.cleanup();
  return { canvas, width: size.width as number, height: size.height as number };
}

/** The words on a page that are kept as words, as opposed to a picture of them. */
export async function pdfPageText(page: any): Promise<string> {
  const content = await page.getTextContent();
  return content.items.map((item: any) => typeof item?.str === "string" ? item.str : "").filter(Boolean).join(" ");
}
