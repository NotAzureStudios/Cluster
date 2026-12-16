import type { CSSProperties } from "react";

import "./palettes.css";

/** A palette's colors as a strip, for Library cards, list rows and projects. */
export function PaletteStrip({ colors, variant = "card", className = "", style }: { colors: readonly string[] | undefined; variant?: "card" | "row" | "glyph"; className?: string; style?: CSSProperties }) {
  const shown = (colors || []).slice(0, variant === "card" ? 12 : 6);
  return <span className={`palette-strip palette-strip--${variant}${className ? ` ${className}` : ""}`} style={style} aria-hidden="true">
    {shown.length ? shown.map((hex, index) => <span key={`${hex}-${index}`} style={{ background: hex }} />) : <span className="palette-strip__empty" />}
  </span>;
}
