import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { runtimeStyle } from "../core/runtime-style";
import { ClusterIcon } from "./ClusterIcon";
import { ClusterTextInput } from "./ClusterTextInput";
import { ClusterButton } from "./ClusterButton";
import { ClusterFloatingSurface } from "./ClusterFloatingSurface";
import { ClusterSlider } from "./ClusterSlider";
import { contrastRatio, hexToHsl, hslToHex, normalizeHex, parseColorsFromText, VALID_HEX, type HslColor } from "../core/color";
import { savePersonalColor, usePalettes } from "../features/palettes/palette-store";
import "../features/palettes/palettes.css";

const DEFAULT_SWATCHES = ["#2563eb", "#7c3aed", "#db2777", "#dc2626", "#ea580c", "#ca8a04", "#16a34a", "#0891b2", "#475569"];
const RECENT_KEY = "cluster.recent-colors";

function readRecentColors() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.map(String).filter((value) => VALID_HEX.test(value)).slice(0, 8) : [];
  } catch {
    return [];
  }
}

function rememberColor(value: string) {
  const color = normalizeHex(value);
  try {
    const next = [color, ...readRecentColors().filter((entry) => entry.toLowerCase() !== color)].slice(0, 8);
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {}
}

function studioColor() {
  if (typeof window === "undefined") return "#2563eb";
  const value = getComputedStyle(document.documentElement).getPropertyValue("--studio-primary").trim();
  return normalizeHex(value, "#2563eb");
}

function ColorPickerPanel({ value, onChange, swatches, label, onDone }: { value: string; onChange: (value: string) => void; swatches: string[]; label: string; onDone: () => void }) {
  const safeValue = normalizeHex(value);
  const [draft, setDraft] = useState(safeValue.toUpperCase());
  const [hsl, setHsl] = useState<HslColor>(() => hexToHsl(safeValue));
  const [recent, setRecent] = useState<string[]>(() => readRecentColors());
  const [view, setView] = useState<"palette" | "custom">("palette");
  const planeRef = useRef<HTMLDivElement | null>(null);
  const studio = studioColor();
  // Studio colour leads the palette; no separate row for it.
  const palette = useMemo(() => Array.from(new Set([studio, ...swatches.map((color) => normalizeHex(color))])), [swatches, studio]);
  const palettes = usePalettes();
  // Your own palette always shows, so there's somewhere to save a color.
  const paletteGroups = useMemo(() => (palettes || []).filter((entry) => entry.palette.colors.length || entry.palette.personal).slice(0, 8), [palettes]);
  const whiteContrast = contrastRatio(safeValue, "#ffffff");
  const blackContrast = contrastRatio(safeValue, "#000000");
  const bestContrast = Math.max(whiteContrast, blackContrast);

  useEffect(() => {
    setDraft(safeValue.toUpperCase());
    setHsl(hexToHsl(safeValue));
  }, [safeValue]);

  function apply(next: string, remember = false) {
    const normalized = normalizeHex(next, safeValue);
    onChange(normalized);
    setDraft(normalized.toUpperCase());
    setHsl(hexToHsl(normalized));
    if (remember) {
      rememberColor(normalized);
      setRecent(readRecentColors());
    }
  }

  function applyHsl(next: HslColor) {
    const normalized = { h: Math.max(0, Math.min(359, next.h)), s: Math.max(0, Math.min(100, next.s)), l: Math.max(4, Math.min(96, next.l)) };
    setHsl(normalized);
    const hex = hslToHex(normalized);
    setDraft(hex.toUpperCase());
    onChange(hex);
  }

  function commitDraft() {
    const [parsed] = parseColorsFromText(/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(draft) ? `#${draft}` : draft, 1);
    if (parsed) apply(parsed, true);
    else setDraft(safeValue.toUpperCase());
  }

  function updatePlane(clientX: number, clientY: number) {
    const bounds = planeRef.current?.getBoundingClientRect();
    if (!bounds) return;
    const saturation = Math.round(Math.max(0, Math.min(1, (clientX - bounds.left) / bounds.width)) * 100);
    const lightness = Math.round((1 - Math.max(0, Math.min(1, (clientY - bounds.top) / bounds.height))) * 92 + 4);
    applyHsl({ ...hsl, s: saturation, l: lightness });
  }

  function onPlanePointer(event: ReactPointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    updatePlane(event.clientX, event.clientY);
  }

  function onPlaneKeyboard(event: ReactKeyboardEvent<HTMLDivElement>) {
    const amount = event.shiftKey ? 10 : 2;
    if (event.key === "ArrowLeft") applyHsl({ ...hsl, s: hsl.s - amount });
    else if (event.key === "ArrowRight") applyHsl({ ...hsl, s: hsl.s + amount });
    else if (event.key === "ArrowUp") applyHsl({ ...hsl, l: hsl.l + amount });
    else if (event.key === "ArrowDown") applyHsl({ ...hsl, l: hsl.l - amount });
    else return;
    event.preventDefault();
  }

  const swatchButton = (color: string, recentColor = false) => {
    const active = safeValue === color;
    return <ClusterButton unstyled key={`${recentColor ? "recent" : "palette"}-${color}`} type="button" className={active ? "active" : ""} style={runtimeStyle({ "--cluster-swatch": color })} onClick={() => apply(color, true)} aria-label={`Use ${recentColor ? "recent " : color === studio ? "studio " : ""}color ${color}`} title={color === studio && !recentColor ? `Studio color ${color.toUpperCase()}` : color.toUpperCase()} aria-pressed={active} data-studio={color === studio && !recentColor ? true : undefined}><span aria-hidden="true" />{active ? <ClusterIcon name="check" /> : null}</ClusterButton>;
  };

  return <div className="cluster-color-popover-v455 cluster-color-popover-v457 cluster-color-popover-v458 cluster-color-popover-v467">
    <header className="cluster-color-preview-v455 cluster-color-preview-v457 cluster-color-preview-v458 cluster-color-preview-v467">
      <span className="cluster-color-preview-swatch-v455" style={runtimeStyle({ "--cluster-swatch": safeValue })} aria-hidden="true" />
      <span className="cluster-color-preview-copy-v458"><strong>{label}</strong><code>{safeValue.toUpperCase()} · <span title={bestContrast >= 4.5 ? "Readable text pairing" : "Low contrast for text"} data-tone={bestContrast >= 4.5 ? undefined : "warning"}>{bestContrast.toFixed(1)}:1</span></code></span>
      <ClusterButton type="button" className="" onClick={() => { rememberColor(safeValue); onDone(); }} variant="quiet" size="compact">Done</ClusterButton>
    </header>

    <div className="cluster-color-mode-v458" role="tablist" aria-label="Color picker mode">
      <ClusterButton unstyled type="button" role="tab" aria-selected={view === "palette"} className={view === "palette" ? "active" : ""} onClick={() => setView("palette")}><ClusterIcon name="palette" />Palette</ClusterButton>
      <ClusterButton unstyled type="button" role="tab" aria-selected={view === "custom"} className={view === "custom" ? "active" : ""} onClick={() => setView("custom")}><ClusterIcon name="settings" />Custom</ClusterButton>
    </div>

    {view === "palette" ? <div className="cluster-color-palette-view-v458">
      {paletteGroups.length ? <div className="palette-picker">{paletteGroups.map((entry) => <section key={entry.id} className="palette-picker__group" aria-label={`${entry.title} palette`}>
        <small>{entry.title || "Untitled palette"}{entry.palette.studio ? <em>Studio</em> : entry.palette.personal ? <em>Yours</em> : entry.assigned ? <em>This project</em> : null}</small>
        <div className="palette-picker__swatches">{entry.palette.colors.map((color, index) => <button key={`${color.hex}-${index}`} type="button" style={{ background: color.hex }} title={`${color.name ? `${color.name} · ` : ""}${color.hex.toUpperCase()}`} aria-label={`Use ${color.name || color.hex} from ${entry.title}`} aria-pressed={safeValue === color.hex} onClick={() => apply(color.hex, true)} />)}
          {entry.palette.personal && entry.canEdit !== false ? <button type="button" className="palette-picker__save" title={`Save ${safeValue.toUpperCase()} to your palette`} aria-label={`Save ${safeValue.toUpperCase()} to your palette`} disabled={entry.palette.colors.some((color) => color.hex === safeValue)} onClick={() => void savePersonalColor(safeValue)}><ClusterIcon name="plus" /></button> : null}
          {entry.palette.personal && !entry.palette.colors.length ? <span className="palette-picker__hint">Save colors you use often</span> : null}</div>
      </section>)}</div> : null}
      <section className="cluster-color-section-v455 cluster-color-section-v458" aria-label="Suggested colors">
        {paletteGroups.length ? <span className="cluster-color-section-label-v455">Suggested</span> : null}
        <div className="cluster-color-grid-v455 cluster-color-grid-v458">{palette.map((color) => swatchButton(color))}</div>
      </section>
      {recent.length > 0 ? <section className="cluster-color-section-v455 cluster-color-section-v458" aria-label="Recent colors">
        <span className="cluster-color-section-label-v455">Recent</span>
        <div className="cluster-color-grid-v455 cluster-color-grid-v458 compact">{recent.map((color) => swatchButton(color, true))}</div>
      </section> : null}
    </div> : <div className="cluster-color-custom-view-v458">
      <div className="cluster-color-workbench-v457 cluster-color-workbench-v458">
        <div ref={planeRef} className="cluster-color-plane-v457 cluster-color-plane-v458" style={runtimeStyle({ "--cluster-picker-hue": `hsl(${hsl.h} 100% 50%)`, "--cluster-picker-x": `${hsl.s}%`, "--cluster-picker-y": `${100 - ((hsl.l - 4) / 92) * 100}%` })} role="slider" tabIndex={0} aria-label="Saturation and lightness" aria-valuetext={`${hsl.s}% saturation, ${hsl.l}% lightness`} onPointerDown={onPlanePointer} onPointerMove={(event) => { if (event.buttons) updatePlane(event.clientX, event.clientY); }} onKeyDown={onPlaneKeyboard}>
          <span className="cluster-color-plane-thumb-v457" aria-hidden="true" />
        </div>
        <label className="cluster-color-slider-v455 hue cluster-color-hue-v457"><span>Hue</span><ClusterSlider min="0" max="359" value={hsl.h} onChange={(event) => applyHsl({ ...hsl, h: Number(event.target.value) })} aria-label="Hue" /><output>{hsl.h}°</output></label>
      </div>
      <label className="cluster-color-hex-v455 cluster-color-hex-v458"><span>Hex</span><ClusterTextInput value={draft} onChange={(event) => setDraft(event.target.value.length > 24 ? event.target.value.slice(0, 24) : event.target.value)} onBlur={commitDraft} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitDraft(); } }} maxLength={24} spellCheck={false} aria-label="Color code (HEX, RGB or HSL)" /></label>
      <div className="cluster-color-custom-meta-v458">
        <span>H {hsl.h}°</span><span>S {hsl.s}%</span><span>L {hsl.l}%</span>
      </div>
    </div>}

  </div>;
}

export function ColorField({ value, onChange, label = "Color", swatches = DEFAULT_SWATCHES }: { value: string; onChange: (value: string) => void; label?: string; swatches?: string[] }) {
  const safeValue = normalizeHex(value);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return <fieldset className="cluster-color-field-v227 cluster-color-field-v455">
    <legend>{label}</legend>
    <ClusterButton ref={triggerRef} unstyled type="button" className="cluster-color-trigger-v455" onClick={() => setOpen((current) => !current)} aria-haspopup="dialog" aria-expanded={open}>
      <span className="cluster-color-trigger-swatch-v455" style={runtimeStyle({ "--cluster-swatch": safeValue })} aria-hidden="true" />
      <span><strong>{label}</strong><code>{safeValue.toUpperCase()}</code></span>
      <ClusterIcon name="chevron-down" />
    </ClusterButton>
    <ClusterFloatingSurface open={open} anchorRef={triggerRef} label={`${label} picker`} role="dialog" placement="bottom-start" mobileMode="sheet" autoFocus="first" onDismiss={() => setOpen(false)} className="cluster-color-floating-v504">
      <ColorPickerPanel value={safeValue} onChange={onChange} swatches={swatches} label={label} onDone={() => setOpen(false)} />
    </ClusterFloatingSurface>
  </fieldset>;
}

export function CompactColorField({ value, onChange, label = "Color", disabled = false, showValue = true, showLabel = true, ariaLabel }: { value: string; onChange: (value: string) => void; label?: string; disabled?: boolean; showValue?: boolean; showLabel?: boolean; ariaLabel?: string }) {
  const safeValue = normalizeHex(value);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  return <div className={`cluster-compact-color ${showLabel ? "" : "label-hidden"} ${disabled ? "is-disabled" : ""}`}>
    {showLabel ? <span className="cluster-compact-color-label">{label}</span> : null}
    <ClusterButton ref={triggerRef} unstyled type="button" className="cluster-compact-color-control" style={runtimeStyle({ "--cluster-swatch": safeValue })} onClick={() => !disabled && setOpen((current) => !current)} aria-label={ariaLabel || `${label} color`} aria-haspopup="dialog" aria-expanded={open} disabled={disabled}>
      <i aria-hidden="true" />{showValue ? <code>{safeValue.toUpperCase()}</code> : null}<ClusterIcon name="chevron-down" />
    </ClusterButton>
    <ClusterFloatingSurface open={open && !disabled} anchorRef={triggerRef} label={`${label} picker`} role="dialog" placement="bottom-end" mobileMode="sheet" autoFocus="first" onDismiss={() => setOpen(false)} className="cluster-color-floating-v504 compact">
      <ColorPickerPanel value={safeValue} onChange={onChange} swatches={DEFAULT_SWATCHES} label={label} onDone={() => setOpen(false)} />
    </ClusterFloatingSurface>
  </div>;
}
