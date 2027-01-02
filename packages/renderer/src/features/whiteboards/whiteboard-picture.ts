import type { WhiteboardElement } from "../application/application-models";
import { api, uploadApi } from "../../core/api";
import { whiteboardElementBounds } from "./whiteboard-elements";

type Area = { x: number; y: number; width: number; height: number };
const WIDE = 16 / 9;

/** What becomes the picture: the selected frame, else what's selected, else the first frame, else everything. Always 16:9. */
export function thumbnailArea(elements: WhiteboardElement[], selected: WhiteboardElement[], content: Area): { area: Area; frameId: string | null } {
  const frame = selected.find((element) => element.type === "frame") || (selected.length ? null : elements.find((element) => element.type === "frame"));
  if (frame) return { area: widen(whiteboardElementBounds(frame), false), frameId: frame.id };
  const boxes = selected.map((element) => whiteboardElementBounds(element));
  if (!boxes.length) return { area: widen(content, true), frameId: null };
  const x = Math.min(...boxes.map((box) => box.x)), y = Math.min(...boxes.map((box) => box.y));
  return { area: widen({ x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y }, true), frameId: null };
}
/** Grown to fit, or cut for a frame, which says exactly where the edges are. */
function widen(box: Area, grow: boolean): Area {
  const wide = box.width / box.height > WIDE, width = wide === grow ? box.width : box.height * WIDE, height = wide === grow ? box.width / WIDE : box.height;
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height };
}

/** Draws part of the board at 1920 × 1080, without the grid, the frame, captions on pictures or anything selected. */
export async function drawWhiteboardArea(source: SVGSVGElement, area: Area, options: { frameId: string | null; background: string }): Promise<Blob> {
  const svg = source.cloneNode(true) as SVGSVGElement;
  svg.setAttribute("viewBox", `${area.x} ${area.y} ${area.width} ${area.height}`); svg.setAttribute("width", "1920"); svg.setAttribute("height", "1080"); svg.setAttribute("xmlns", "http://www.w3.org/2000/svg"); svg.removeAttribute("class"); svg.removeAttribute("style");
  for (const child of [...svg.children]) if (child.tagName !== "defs" && !child.classList.contains("whiteboard-element")) child.remove();
  if (options.frameId) svg.querySelector(`[data-element-id="${CSS.escape(options.frameId)}"]`)?.remove();
  for (const group of svg.querySelectorAll('[data-element-type="image"]')) for (const extra of group.querySelectorAll("rect, text")) extra.remove();
  const originals = [...source.querySelectorAll<SVGTextElement>(".whiteboard-element text, text.whiteboard-element")], font = getComputedStyle(originals[0] || source).fontFamily;
  for (const text of svg.querySelectorAll("text")) text.setAttribute("font-family", font);
  // Pictures have to travel inside the drawing: a browser won't fetch anything for it.
  await Promise.all([...svg.querySelectorAll("image")].map(async (image) => {
    const href = image.getAttribute("href") || "";
    if (!href || href.startsWith("data:")) return;
    const blob = await fetch(href, { credentials: "include" }).then((response) => response.ok ? response.blob() : null).catch(() => null);
    if (blob) image.setAttribute("href", await dataUrl(blob)); else image.remove();
  }));
  const fonts = await fontRules(font);
  if (fonts) { const style = document.createElementNS("http://www.w3.org/2000/svg", "style"); style.textContent = fonts; svg.prepend(style); }
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const picture = new Image();
    await new Promise<void>((resolve, reject) => { picture.onload = () => resolve(); picture.onerror = () => reject(new Error("That part of the board couldn't be drawn.")); picture.src = url; });
    const canvas = document.createElement("canvas"); canvas.width = 1920; canvas.height = 1080;
    const context = canvas.getContext("2d")!; context.fillStyle = options.background; context.fillRect(0, 0, 1920, 1080); context.drawImage(picture, 0, 0, 1920, 1080);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("That part of the board couldn't be drawn.")), "image/png"));
  } finally { URL.revokeObjectURL(url); }
}
const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(reader.error); reader.readAsDataURL(blob); });

/** The page's own font, so the letters in the picture are the ones on the board. */
async function fontRules(family: string) {
  const first = family.split(",")[0]!.replace(/["']/g, "").trim().toLowerCase(), rules: string[] = [];
  for (const sheet of document.styleSheets) {
    let list: CSSRuleList; try { list = sheet.cssRules; } catch { continue; }
    for (const rule of list) if (rule instanceof CSSFontFaceRule && rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim().toLowerCase() === first) {
      const file = /url\(["']?([^"')]+)["']?\)/.exec(rule.cssText)?.[1];
      const blob = file ? await fetch(new URL(file, sheet.href || location.href)).then((response) => response.ok ? response.blob() : null).catch(() => null) : null;
      if (blob) rules.push(rule.cssText.replace(/url\([^)]*\)/, `url("${await dataUrl(blob)}")`));
    }
  }
  return rules.join("\n");
}

type Operation = { id: string; status: string; error?: string | null; lastError?: string | null; result?: { receipt?: { itemId?: string } } | null };
/** Into the Library, next to the project's other files. */
export async function saveLibraryPicture(blob: Blob, name: string, projectId: string | null): Promise<string | null> {
  const upload = await uploadApi<{ operation: Operation }>("/api/library/transfers/finalize", { file: new File([blob], name, { type: "image/png" }), label: `Transfer ${name}`, body: { parentId: null, projectId, originalName: name, relativePath: name, mimeType: "image/png", conflictPolicy: "rename", classification: "internal", tags: [], metadata: {} }, invalidate: ["/api/library"] });
  let operation = upload.result?.operation;
  for (let poll = 0; operation && poll < 120 && !operation.result?.receipt?.itemId; poll += 1) {
    if (["failed", "dead-letter", "cancelled", "FAILED"].includes(operation.status)) throw new Error("The picture didn't reach the Library. Try again.");
    await new Promise((resolve) => window.setTimeout(resolve, poll < 5 ? 300 : 900));
    operation = (await api<{ operation: Operation }>(`/api/library/transfers/${operation.id}`)).operation;
  }
  return operation?.result?.receipt?.itemId || null;
}
