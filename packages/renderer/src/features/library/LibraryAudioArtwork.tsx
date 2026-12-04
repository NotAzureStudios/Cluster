import { useEffect, useRef, useState } from "react";
import { runtimeStyle } from "../../core/runtime-style";
import { LibraryIcon } from "./LibraryIcons";
import { barsFromPeaks, useLibraryDerivative } from "./library-derivative-client";
import type { LibraryItem } from "./library-types";

/** Audio card art: embedded cover art if the file has one, else its real waveform. */
export function LibraryAudioArtwork({ item, compact = false }: { item: LibraryItem; compact?: boolean }) {
  const host = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = host.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: "400px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const version = item.checksumSha256 || "";
  const art = useLibraryDerivative(item.id, "album-art", visible, version);
  const wave = useLibraryDerivative(item.id, "waveform", visible && art.state === "none", version);
  const bars = wave.peaks ? barsFromPeaks(wave.peaks, compact ? 36 : 64) : [];
  return <div ref={host} className={`library-audio-artwork-v219${compact ? " compact" : ""}${art.image ? "" : " waveform"}`} aria-label={art.image ? `Album art for ${item.title}` : `Waveform for ${item.title}`}>
    {art.image ? <img src={art.image} alt="" loading="lazy" />
      : bars.length ? <div>{bars.map((value, index) => <i key={index} style={runtimeStyle({ height: `${Math.round(6 + value * 88)}%` })} />)}</div>
      : <LibraryIcon name="audio" size={compact ? 30 : 40} />}
    {!compact && !art.image ? <strong>{item.title}</strong> : null}
  </div>;
}
