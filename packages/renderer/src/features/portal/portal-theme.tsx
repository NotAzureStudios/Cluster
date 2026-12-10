import { useState } from "react";
import { readPreferenceStorage, writePreferenceStorage } from "../../core/preference-storage";
import { applySemanticPalette } from "../../core/visual-system";

/** Light or dark for the portal. Shares the studio app's saved choice, so a
 *  person who uses both sees the same one; with nothing saved, the system's. */
const KEY = "cluster-theme-mode";
type Mode = "light" | "dark";

function initialMode(): Mode {
  const saved = readPreferenceStorage(KEY);
  if (saved === "light" || saved === "dark") return saved;
  return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function apply(mode: Mode) {
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.dataset.themeMode = mode;
  root.style.colorScheme = mode;
  applySemanticPalette(root, mode, root.dataset.highContrast === "true");
}

/** Called once when the portal opens. */
export function applyPortalTheme() { apply(initialMode()); }

export function PortalThemeToggle() {
  const [mode, setMode] = useState<Mode>(initialMode);
  const dark = mode === "dark";
  const toggle = () => { const next: Mode = dark ? "light" : "dark"; apply(next); writePreferenceStorage(KEY, next); setMode(next); };
  return <button type="button" className="portal__theme" onClick={toggle} aria-label={dark ? "Switch to light mode" : "Switch to dark mode"} title={dark ? "Light mode" : "Dark mode"}>
    {dark
      ? <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2" /><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6" /></svg>
      : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.6A8.2 8.2 0 0 1 9.4 4a8.2 8.2 0 1 0 10.6 10.6Z" /></svg>}
  </button>;
}
