import { Icon } from "@iconify/react";
import type { CSSProperties } from "react";
import generatedIcons from "./icon-catalog.generated.json";

/**
 * The app's icon boundary. Workspaces request semantic icons, not vendor
 * names. Every glyph is Tabler, the same family the icon picker offers, built
 * OFFLINE by `npm run icons:generate`; a missing glyph fails the build.
 */
export type ClusterIconName =
  | "activity"
  | "archive"
  | "audio"
  | "bell"
  | "calendar"
  | "check"
  | "chevron-down"
  | "chevron-left"
  | "chevron-right"
  | "chevron-up"
  | "clock"
  | "close"
  | "cloud"
  | "cloud-off"
  | "code"
  | "copy"
  | "comment"
  | "download"
  | "drag"
  | "eyedropper"
  | "file"
  | "folder"
  | "forward"
  | "fullscreen"
  | "game"
  | "grid"
  | "home"
  | "image"
  | "inventory"
  | "keyboard"
  | "library"
  | "link"
  | "list"
  | "lock"
  | "menu"
  | "minus"
  | "minimize"
  | "model"
  | "more"
  | "mute"
  | "next"
  | "note"
  | "operations"
  | "packet"
  | "pages"
  | "palette"
  | "panel-close"
  | "panel-open"
  | "pause"
  | "pdf"
  | "pin"
  | "play"
  | "playlist"
  | "plus"
  | "previous"
  | "print"
  | "project"
  | "refresh"
  | "reset"
  | "rewind"
  | "rotate"
  | "search"
  | "settings"
  | "spark"
  | "speed"
  | "star"
  | "star-filled"
  | "sync"
  | "text"
  | "ticket"
  | "timeline"
  | "tools"
  | "trash"
  | "upload"
  | "user"
  | "users"
  | "video"
  | "volume"
  | "warning"
  | "work"
  | "zoom-in"
  | "zoom-out"
  | "pointer"
  | "pen"
  | "eraser"
  | "square"
  | "circle"
  | "diamond"
  | "sticky"
  | "arrow"
  | "line"
  | "chart"
  | "type"
  | "undo"
  | "book"
  | "board"
  | "records"
  | "whiteboard"
  | "redo"
  | "info"
  | "shapes"
  | "frame"
  | "mail"
  | "phone"
  | "globe"
  | "discord";


export type ClusterIconTreatment = "duotone" | "navigation" | "action";
export type ClusterIconVisualProps = {
  className?: string;
  style?: CSSProperties;
  width?: string | number;
  height?: string | number;
  "aria-hidden"?: boolean | "true" | "false";
};
type OfflineGlyph = { body: string; width?: number; height?: number };
const offlineGlyphs: Readonly<Record<string, OfflineGlyph>> = generatedIcons as Record<string, OfflineGlyph>;

// Identity icons (tools, places, kinds of things) vs. controls: one family, two weights of styling.
const identityNames = new Set<ClusterIconName>([
  "activity", "archive", "audio", "board", "calendar", "cloud", "code", "folder", "game", "grid",
  "home", "image", "inventory", "library", "model", "note", "operations", "packet", "pages", "palette",
  "pdf", "project", "records", "settings", "ticket", "timeline", "tools", "user", "users", "video", "whiteboard", "work",
]);

export function resolveIcon(name: ClusterIconName) {
  const icon = offlineGlyphs[`tabler:${name}`];
  return icon ? { pack: "tabler", icon } : undefined;
}

export function ClusterIcon({name, treatment, className, style, width, height}: ClusterIconVisualProps & {name: ClusterIconName; treatment?: ClusterIconTreatment}) {
  const effectiveTreatment = treatment ?? (identityNames.has(name) ? "duotone" : "action");
  const result = resolveIcon(name);
  // The release generator enforces complete coverage. A broken or unbuilt
  // catalog remains visibly diagnosable instead of rendering a random icon.
  const iconClassName = ["cluster-icon-svg", "cluster-icon--unified", `cluster-icon--${effectiveTreatment}`, className].filter(Boolean).join(" ");
  if (!result) return <span role="img" aria-label={`Missing icon: ${name}`} className={`${iconClassName} cluster-icon--missing`} />;
  return <Icon
    icon={result.icon}
    data-icon-pack={result.pack}
    data-icon-name={name}
    data-icon-treatment={effectiveTreatment}
    aria-hidden="true"
    focusable="false"
    className={iconClassName}
    style={style}
    width={width ?? "1em"}
    height={height ?? "1em"}
  />;
}
