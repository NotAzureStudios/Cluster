import { useEffect, useState } from "react";
import { API_URL } from "../../core/api";

type Kind = "poster-frame" | "thumbnail" | "waveform" | "album-art" | "pdf-preview";

/**
 * A server-built preview for a Library item, by kind. Images come back as an
 * object URL, waveforms as their peaks. `null` while loading or when the item
 * has none (the server starts building missing ones when asked).
 */
export function useLibraryDerivative(itemId: string | null | undefined, kind: Kind, enabled = true, version = "") {
  const [image, setImage] = useState<string | null>(null);
  const [peaks, setPeaks] = useState<number[] | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "none">("idle");
  useEffect(() => {
    if (!itemId || !enabled) return;
    const controller = new AbortController();
    let url = "";
    setState("loading");
    void fetch(`${API_URL}/api/library/${encodeURIComponent(itemId)}/derivative/${kind}${version ? `?v=${encodeURIComponent(version)}` : ""}`, { credentials: "include", signal: controller.signal })
      .then(async (response) => {
        if (response.status === 204 || !response.ok) { setState("none"); return; }
        if (kind === "waveform") {
          const data = await response.json() as { channels?: Array<{ samples?: number[] }> };
          const samples = data.channels?.[0]?.samples || [];
          setPeaks(samples.map((value) => Math.max(0, Math.min(1, Number(value) || 0))));
        } else {
          url = URL.createObjectURL(await response.blob());
          setImage(url);
        }
        setState("ready");
      })
      .catch(() => { if (!controller.signal.aborted) setState("none"); });
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url); };
  }, [itemId, kind, enabled, version]);
  return { image, peaks, state };
}

/** Peaks squeezed into `count` bars (max of each bucket). */
export function barsFromPeaks(peaks: number[], count: number) {
  if (!peaks.length) return [];
  const bars: number[] = [];
  const step = peaks.length / count;
  let top = 0;
  for (let index = 0; index < count; index += 1) {
    let max = 0;
    for (let at = Math.floor(index * step); at < Math.max(Math.floor((index + 1) * step), Math.floor(index * step) + 1) && at < peaks.length; at += 1) max = Math.max(max, peaks[at]);
    bars.push(max); top = Math.max(top, max);
  }
  return top > 0 ? bars.map((value) => value / top) : bars;
}
