// Color math shared by the color picker, palettes and Notes.

export type HslColor = { h: number; s: number; l: number };
export type ColorFormat = "hex" | "rgb" | "hsl";

export const VALID_HEX = /^#[0-9a-f]{6}$/i;

export function normalizeHex(value: string, fallback = "#2563eb") {
  const text = String(value || "").trim();
  if (VALID_HEX.test(text)) return text.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(text)) return `#${text[1]}${text[1]}${text[2]}${text[2]}${text[3]}${text[3]}`.toLowerCase();
  return fallback;
}

export function hexRgb(hex: string): [number, number, number] {
  const normalized = normalizeHex(hex).slice(1);
  return [0, 2, 4].map((offset) => parseInt(normalized.slice(offset, offset + 2), 16)) as [number, number, number];
}

export function rgbToHex(r: number, g: number, b: number) {
  const channel = (value: number) => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, "0");
  return `#${channel(r)}${channel(g)}${channel(b)}`;
}

export function hexToHsl(hex: string): HslColor {
  const [r, g, b] = hexRgb(hex).map((value) => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta) {
    if (max === r) h = 60 * (((g - b) / delta) % 6);
    else if (max === g) h = 60 * ((b - r) / delta + 2);
    else h = 60 * ((r - g) / delta + 4);
  }
  if (h < 0) h += 360;
  const l = (max + min) / 2;
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1));
  return { h: Math.round(h), s: Math.round(s * 100), l: Math.round(l * 100) };
}

export function hslToHex({ h, s, l }: HslColor) {
  const hue = ((h % 360) + 360) % 360;
  const saturation = Math.max(0, Math.min(100, s)) / 100;
  const lightness = Math.max(0, Math.min(100, l)) / 100;
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

export function relativeLuminance(hex: string) {
  const channels = hexRgb(hex).map((value) => {
    const channel = value / 255;
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

export function contrastRatio(a: string, b: string) {
  const first = relativeLuminance(a);
  const second = relativeLuminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
}

/** Black or white, whichever reads better on this color. */
export function readableTextColor(hex: string) {
  return contrastRatio(hex, "#000000") >= contrastRatio(hex, "#ffffff") ? "#000000" : "#ffffff";
}

function mix(a: string, b: string, amount: number) {
  const first = hexRgb(a);
  const second = hexRgb(b);
  return rgbToHex(...first.map((value, index) => value + (second[index] - value) * amount) as [number, number, number]);
}

export const SHADE_STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
export type ColorShade = { step: number; hex: string; base: boolean };

/**
 * Tints and shades around a color, named like design-system scales (50 is
 * lightest, 950 darkest). The color itself takes the step its lightness
 * fits best, so the scale always contains it exactly.
 */
export function colorShades(hex: string): ColorShade[] {
  const base = normalizeHex(hex);
  const lightness = hexToHsl(base).l;
  // Where each step sits on a 0 (white) to 1 (black) scale.
  const targets = SHADE_STEPS.map((_, index) => (index + 0.5) / SHADE_STEPS.length);
  const position = 1 - lightness / 100;
  let baseIndex = 0;
  targets.forEach((target, index) => { if (Math.abs(target - position) < Math.abs(targets[baseIndex] - position)) baseIndex = index; });
  return SHADE_STEPS.map((step, index) => {
    if (index === baseIndex) return { step, hex: base, base: true };
    if (index < baseIndex) return { step, hex: mix(base, "#ffffff", (baseIndex - index) / (baseIndex + 1) * 0.92), base: false };
    return { step, hex: mix(base, "#000000", (index - baseIndex) / (SHADE_STEPS.length - baseIndex) * 0.85), base: false };
  });
}

export function formatColor(hex: string, format: ColorFormat) {
  const value = normalizeHex(hex);
  if (format === "rgb") return `rgb(${hexRgb(value).join(", ")})`;
  if (format === "hsl") { const { h, s, l } = hexToHsl(value); return `hsl(${h}, ${s}%, ${l}%)`; }
  return value.toUpperCase();
}

const HEX_IN_TEXT = /#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])|(?<![0-9a-z#])([0-9a-f]{6})(?![0-9a-z])/gi;
const RGB_IN_TEXT = /rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/gi;
const HSL_IN_TEXT = /hsla?\(\s*(\d{1,3}(?:\.\d+)?)(?:deg)?\s*[, ]\s*(\d{1,3}(?:\.\d+)?)%\s*[, ]\s*(\d{1,3}(?:\.\d+)?)%/gi;

/**
 * Colors found in pasted text, in order: "#3366ff", "#36f", "rgb(…)",
 * "hsl(…)", and six-character codes without "#". Three-character codes need
 * the "#", and a bare six-character code must contain a digit, so words like
 * "decade" or "facade" aren't read as colors.
 */
export function parseColorsFromText(text: string, limit = 48) {
  const found: Array<{ index: number; hex: string }> = [];
  const source = String(text || "").slice(0, 20_000);
  for (const match of source.matchAll(HEX_IN_TEXT)) {
    const code = match[1] || match[2];
    if (!match[1] && !/\d/.test(code)) continue;
    found.push({ index: match.index || 0, hex: normalizeHex(`#${code}`) });
  }
  for (const match of source.matchAll(RGB_IN_TEXT)) {
    const channels = [match[1], match[2], match[3]].map(Number);
    if (channels.every((value) => value <= 255)) found.push({ index: match.index || 0, hex: rgbToHex(channels[0], channels[1], channels[2]) });
  }
  for (const match of source.matchAll(HSL_IN_TEXT)) {
    const [h, s, l] = [match[1], match[2], match[3]].map(Number);
    if (s <= 100 && l <= 100) found.push({ index: match.index || 0, hex: hslToHex({ h, s, l }) });
  }
  const seen = new Set<string>();
  return found.sort((a, b) => a.index - b.index).map((entry) => entry.hex).filter((hex) => !seen.has(hex) && Boolean(seen.add(hex))).slice(0, limit);
}

/** A short name for a color, for when a palette color has none. */
export function describeColor(hex: string) {
  const { h, s, l } = hexToHsl(hex);
  if (s < 10) return l > 92 ? "White" : l < 10 ? "Black" : l > 60 ? "Light gray" : l < 30 ? "Dark gray" : "Gray";
  const names: Array<[number, string]> = [[15, "Red"], [40, "Orange"], [65, "Yellow"], [160, "Green"], [195, "Teal"], [255, "Blue"], [290, "Purple"], [335, "Pink"], [360, "Red"]];
  const name = names.find(([limit]) => h < limit)?.[1] || "Red";
  return l > 75 ? `Light ${name.toLowerCase()}` : l < 28 ? `Dark ${name.toLowerCase()}` : name;
}
