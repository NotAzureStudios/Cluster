// Shared Library formatting, folder appearance and link helpers.
import type { CSSProperties } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ColorField } from "../../components/ColorField";
import { ResourceIconPicker } from "../../components/ResourceIconPicker";
import { LibraryGlyph, LibraryIcon, isLibraryIconId, linkBrandIcon, linkDomain, projectFolderIdentity } from "./LibraryIcons";
import type { LibraryItem, LibraryMetadata, User } from "./library-types";

export const FOLDER_COLORS = ["#7aa8ff", "#67d7b0", "#e7b45c", "#d18cff", "#ff8585", "#69c7e8", "#a7b0c2"];
export const FOLDER_ICONS = ["folder", "game", "image", "video", "model", "code", "note", "archive", "star", "palette"] as const;
export const FOLDER_ICON_LABELS: Record<(typeof FOLDER_ICONS)[number], string> = { folder: "Folder", game: "Game", image: "Images", video: "Video", model: "Models", code: "Code", note: "Notes", archive: "Archive", star: "Favorite", palette: "Creative" };
export type LibraryVersionRow = { id: string; versionNumber: number; actorId?: string | null; note?: string | null; title: string; originalName?: string | null; mimeType?: string | null; sizeBytes?: number | null; checksumSha256?: string | null; createdAt: string; downloadUrl?: string | null };
export type LibraryVersionsPayload = { ok: boolean; itemId: string; versions: LibraryVersionRow[] };
export function formatBytes(value?: number | null) {
  const bytes = Number(value || 0);
  if (!bytes) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / (1024 ** index)).toFixed(index ? 1 : 0)} ${units[index]}`;
}
export function formatDate(value?: string | null) {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: date.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined, hour: "numeric", minute: "2-digit" }).format(date);
}
export function userName(user?: User | null) { return user?.displayName || user?.username || "Unassigned"; }
export function metadataToText(metadata?: LibraryMetadata) { return JSON.stringify(metadata || {}, null, 2); }
export function parseMetadataText(value: string) {
  const parsed = value.trim() ? JSON.parse(value) : {};
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Custom metadata must be a JSON object.");
  return parsed as LibraryMetadata;
}
export function folderStyle(item: LibraryItem): CSSProperties { return { "--library-folder-color": projectFolderIdentity(item)?.color || item.folderColor || "#7aa8ff" } as CSSProperties; }
export function isProtectedLibraryFolder(item?: LibraryItem | null) { return Boolean(item?.type === "folder" && ["packets-root", "fonts-root", "project-folder"].includes(String(item.source || ""))); }
export function FolderAppearancePicker({ color, icon, onColor, onIcon, compact = false }: { color: string; icon: string; onColor: (value: string) => void; onIcon: (value: string) => void; compact?: boolean }) {
  return <div className={`library-folder-style-v217 library-folder-style-v224${compact ? " compact" : ""}`}>
    <ColorField value={color} onChange={onColor} label="Folder color" swatches={FOLDER_COLORS} />
    <fieldset className="library-folder-icon-field-v227"><legend>Folder icon</legend>
      <div className="library-folder-icons-v224">
        {FOLDER_ICONS.map((value) => <ClusterButton unstyled type="button" key={value} className={icon === value ? "active" : ""} onClick={() => onIcon(value)} aria-label={`Use ${FOLDER_ICON_LABELS[value]} folder icon`}><LibraryIcon name={value} size={18} /><small>{FOLDER_ICON_LABELS[value]}</small></ClusterButton>)}
      </div>
      {/* Any icon from the shared library, including brand marks. */}
      <ResourceIconPicker label="Folder" value={isLibraryIconId(icon) ? icon : null} onChange={(id) => onIcon(id || "folder")} />
    </fieldset>
  </div>;
}
export function isWebLink(item: LibraryItem) { return (item.type === "link" || item.type === "reference") && Boolean(linkDomain(item.externalUrl)); }
// A link card: the site's brand mark (or a globe), its domain and the note.
export function LibraryLinkPreview({ item }: { item: LibraryItem }) {
  const domain = linkDomain(item.externalUrl);
  const brand = linkBrandIcon(domain);
  const hue = [...domain].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  return <span className="lib-link-card" style={{ "--lib-link-hue": hue } as CSSProperties}>
    <span className="lib-link-card__mark">{brand ? <LibraryGlyph icon={brand} size={30} label={domain} /> : <ClusterIcon name="globe" width={28} height={28} />}</span>
    <span className="lib-link-card__domain">{domain}</span>
    {item.body ? <span className="lib-link-card__desc">{item.body}</span> : null}
  </span>;
}
