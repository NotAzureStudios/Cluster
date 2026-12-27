import { clusterApiFetch } from "@cluster/api-client";
import type { PictureTextLine } from "@cluster/shared";
import { memo, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import type { ClusterActionMenuItem } from "../../components/ClusterContextActions";
import { openClusterMenu } from "../../components/cluster-menu-service";
import { copyClusterText } from "../../core/clipboard";
import { runtimeStyle } from "../../core/runtime-style";
import { compareSpots, lineWords, spotAt, textBetween, wordSpan, type TextSpot } from "./image-text";

const FONT = 100;
let ruler: CanvasRenderingContext2D | null = null;
function measure(text: string) {
  ruler ||= document.createElement("canvas").getContext("2d");
  if (!ruler) return text.length * FONT / 2;
  ruler.font = `${FONT}px sans-serif`;
  return ruler.measureText(text).width;
}

/** The lines of text in a Library picture. None until it has been read. */
export function usePictureText(itemId: string | null) {
  const [found, setFound] = useState<{ itemId: string; lines: PictureTextLine[] } | null>(null);
  useEffect(() => {
    if (!itemId) return;
    const controller = new AbortController();
    void clusterApiFetch(`/api/library/${encodeURIComponent(itemId)}/picture-text`, { signal: controller.signal, headers: { Accept: "application/json" } })
      .then(async (response) => { if (response.ok) setFound({ itemId, lines: (await response.json()).lines || [] }); })
      // The picture is still there to look at without it.
      .catch(() => undefined);
    return () => controller.abort();
  }, [itemId]);
  return found && found.itemId === itemId ? found.lines : NO_LINES;
}
const NO_LINES: PictureTextLine[] = [];

type PointAt = (clientX: number, clientY: number) => { x: number; y: number } | null;

/** Invisible words over the ones in the picture, so they can be selected and copied like any text. The viewer redraws with every move of the mouse; this only for new lines. */
export const ImageTextLayer = memo(function ImageTextLayer({ lines, width, height, pointAt }: { lines: PictureTextLine[]; width: number; height: number; pointAt: RefObject<PointAt> }) {
  const layer = useRef<HTMLDivElement>(null);
  const range = useRef<[TextSpot, TextSpot] | null>(null);
  const stop = useRef<(() => void) | null>(null);

  // The browser would put every word on a line of its own.
  const selected = () => {
    const selection = window.getSelection();
    return range.current && selection && !selection.isCollapsed && layer.current?.contains(selection.anchorNode) ? textBetween(lines, ...range.current) : "";
  };

  useEffect(() => {
    const copy = (event: ClipboardEvent) => {
      const text = selected();
      if (!text) return;
      event.clipboardData?.setData("text/plain", text);
      event.preventDefault();
    };
    document.addEventListener("copy", copy);
    return () => { document.removeEventListener("copy", copy); stop.current?.(); range.current = null; };
  }, [lines]);

  const node = (spot: TextSpot) => layer.current?.children[spot.line]?.children[spot.word]?.firstChild || null;
  const select = (from: TextSpot, to: TextSpot) => {
    const anchor = node(from); const focus = node(to);
    if (!anchor || !focus) return;
    range.current = compareSpots(from, to) <= 0 ? [from, to] : [to, from];
    window.getSelection()?.setBaseAndExtent(anchor, from.offset, focus, to.offset);
  };

  const start = (event: ReactMouseEvent) => {
    if (event.button !== 0) return;
    const spot = (at: { clientX: number; clientY: number }) => { const point = pointAt.current(at.clientX, at.clientY); return point && spotAt(lines, { width, height }, point, measure); };
    const from = spot(event);
    if (!from) return;
    event.preventDefault();
    const words = lineWords(lines[from.line]);
    if (event.detail === 2) return select({ ...from, offset: 0 }, { ...from, offset: words[from.word].length });
    if (event.detail > 2) return select({ line: from.line, word: 0, offset: 0 }, { line: from.line, word: words.length - 1, offset: words.at(-1)!.length });
    if (event.shiftKey && range.current) return select(compareSpots(from, range.current[0]) < 0 ? range.current[1] : range.current[0], from);
    select(from, from);
    const move = (next: MouseEvent) => { const to = spot(next); if (to) select(from, to); };
    stop.current?.();
    stop.current = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", stop.current!); stop.current = null; };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", stop.current);
  };

  const menu = (event: ReactMouseEvent) => {
    const text = selected(); const end = lines.length - 1; const words = lineWords(lines[end]);
    openClusterMenu(event, "Text in picture", [
      ...(text ? [{ id: "copy-text", label: "Copy", icon: "copy", onSelect: () => void copyClusterText(text) } as ClusterActionMenuItem] : []),
      { id: "copy-all-text", label: "Copy all text", icon: "text", onSelect: () => void copyClusterText(textBetween(lines, { line: 0, word: 0, offset: 0 }, { line: end, word: words.length - 1, offset: words.at(-1)!.length })) } as ClusterActionMenuItem,
    ]);
  };

  return <div ref={layer} className="cluster-image-text" onMouseDown={start} onContextMenu={menu}>
    {lines.map((line, index) => {
      const box = { width: line.width * width, height: line.height * height };
      const long = line.turn ? box.height : box.width; const tall = line.turn ? box.width : box.height;
      const words = lineWords(line);
      return <div key={index} style={runtimeStyle({ left: line.x * width + (box.width - long) / 2, top: line.y * height + (box.height - tall) / 2, width: long, height: tall, "--line": `${tall}px`, transform: line.turn ? `rotate(${line.turn === 90 ? -90 : 90}deg)` : undefined })}>
        {words.map((word, at) => {
          const { start: from, end } = wordSpan(line, at);
          const text = at < words.length - 1 ? `${word} ` : word;
          return <span key={at} style={runtimeStyle({ left: from * long, transform: `scaleX(${(end - from) * long / Math.max(measure(text) * tall * 0.8 / FONT, 0.01)})` })}>{text}</span>;
        })}
      </div>;
    })}
  </div>;
});
