import { useEffect, useSyncExternalStore } from "react";
import { api } from "../../core/api";
import { formatColor, type ColorFormat } from "../../core/color";
import { showToast } from "../../core/toasts";
import type { LibraryItem } from "../library/library-types";

export type PaletteColor = { hex: string; name: string };
export type ColorPalette = LibraryItem & {
  palette: { colors: PaletteColor[]; projectIds: string[]; studio: boolean; personal?: boolean };
  assigned?: boolean;
  canEdit?: boolean;
};

// ----- The project the person is working in -----
// ClusterApplication publishes it; palette pickers use it to put that
// project's palettes first.
let currentProjectId: string | null = null;
const projectListeners = new Set<() => void>();

export function setPaletteProject(projectId: string | null) {
  if (projectId === currentProjectId) return;
  currentProjectId = projectId;
  projectListeners.forEach((listener) => listener());
}

export function usePaletteProject() {
  return useSyncExternalStore((listener) => { projectListeners.add(listener); return () => projectListeners.delete(listener); }, () => currentProjectId, () => null);
}

// ----- Palettes, shared by every picker on screen -----
type Snapshot = { projectId: string | null; palettes: ColorPalette[] | null; loadedAt: number };
let snapshot: Snapshot = { projectId: null, palettes: null, loadedAt: 0 };
let loading: { projectId: string | null; promise: Promise<void> } | null = null;
const listeners = new Set<() => void>();
const FRESH_MS = 30_000;

function publish(next: Snapshot) {
  snapshot = next;
  listeners.forEach((listener) => listener());
}

export function loadPalettes(projectId: string | null, force = false) {
  if (!force && snapshot.palettes && snapshot.projectId === projectId && Date.now() - snapshot.loadedAt < FRESH_MS) return Promise.resolve();
  if (loading && loading.projectId === projectId && !force) return loading.promise;
  const query = projectId ? `?${new URLSearchParams({ projectId })}` : "";
  const promise = api<{ palettes: ColorPalette[] }>(`/api/library/palettes${query}`)
    .then((result) => publish({ projectId, palettes: result.palettes || [], loadedAt: Date.now() }))
    .catch(() => { if (!snapshot.palettes) publish({ projectId, palettes: [], loadedAt: Date.now() }); })
    .finally(() => { if (loading?.promise === promise) loading = null; });
  loading = { projectId, promise };
  return promise;
}

/** Palettes changed somewhere; every picker reloads. */
export function invalidatePalettes() {
  void loadPalettes(currentProjectId, true);
}

/** Every palette the person can use, the studio palette first and the current project's next. */
export function usePalettes(enabled = true, projectOverride?: string | null) {
  const project = usePaletteProject();
  const projectId = projectOverride === undefined ? project : projectOverride;
  const value = useSyncExternalStore((listener) => { listeners.add(listener); return () => listeners.delete(listener); }, () => snapshot, () => snapshot);
  useEffect(() => { if (enabled) void loadPalettes(projectId); }, [enabled, projectId]);
  return value.palettes;
}

/** Save a color to the person's own palette, and say so. */
export async function savePersonalColor(hex: string, name = "") {
  try {
    const result = await api<{ added: boolean; palette: ColorPalette }>("/api/library/palettes/mine/colors", { method: "POST", body: JSON.stringify({ hex, name }) });
    const where = result.palette?.title || "My palette";
    showToast(result.added
      ? { tone: "success", title: `Saved to ${where}`, message: hex.toUpperCase(), icon: "palette", duration: 1800 }
      : { tone: "info", title: `Already in ${where}`, message: hex.toUpperCase(), duration: 1800 });
    invalidatePalettes();
    return true;
  } catch (reason) {
    showToast({ tone: "warning", title: "Couldn't save the color", message: reason instanceof Error ? reason.message : undefined, duration: 4000 });
    return false;
  }
}

const FORMAT_KEY = "cluster.palette-copy-format";
export function readCopyFormat(): ColorFormat {
  try { const value = window.localStorage.getItem(FORMAT_KEY); return value === "rgb" || value === "hsl" ? value : "hex"; } catch { return "hex"; }
}
export function saveCopyFormat(format: ColorFormat) {
  try { window.localStorage.setItem(FORMAT_KEY, format); } catch {}
}

/** Copy a color code, and say so. */
export async function copyColor(hex: string, format: ColorFormat = readCopyFormat()) {
  const text = formatColor(hex, format);
  try {
    await navigator.clipboard.writeText(text);
    showToast({ tone: "success", title: `Copied ${text}`, icon: "copy", duration: 1600 });
    return true;
  } catch {
    showToast({ tone: "warning", title: "Couldn't copy", message: text, duration: 4000 });
    return false;
  }
}
