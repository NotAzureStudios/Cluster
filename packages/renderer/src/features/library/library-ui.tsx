// Shared Library formatting, folder appearance and link helpers.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { API_URL, queryApi } from "../../core/api";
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
export function LibraryLinkPreview({ item, large = false }: { item: LibraryItem; large?: boolean }) {
  const domain = linkDomain(item.externalUrl);
  const brand = linkBrandIcon(domain);
  const hue = [...domain].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);
  const host = useRef<HTMLSpanElement | null>(null);
  const [visible, setVisible] = useState(large);
  const [preview, setPreview] = useState<{ title: string | null; description: string | null; siteName: string | null; imageUrl: string | null } | null>(null);
  useEffect(() => {
    if (visible) return;
    const node = host.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } }, { rootMargin: "300px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible || !/^https:/i.test(String(item.externalUrl || ""))) return;
    let cancelled = false;
    void queryApi<typeof preview>(`/api/library/${encodeURIComponent(item.id)}/link-preview`, { staleMs: 60_000, maxAgeMs: 30 * 60_000, tags: ["library", `library:${item.id}`] })
      .then((result) => { if (!cancelled && result && typeof result === "object") setPreview(result); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [visible, item.id, item.externalUrl]);
  const embed = large ? linkEmbedUrl(item.externalUrl) : null;
  if (embed) return <span className="lib-link-embed"><iframe src={embed} title={`${item.title} preview`} loading="lazy" allow="autoplay; fullscreen; picture-in-picture; clipboard-write" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" /></span>;
  const card = <span ref={host} className={`lib-link-card${preview?.imageUrl ? " has-image" : ""}`} style={{ "--lib-link-hue": hue } as CSSProperties}>
    {preview?.imageUrl ? <img className="lib-link-card__image" src={`${API_URL}${preview.imageUrl}`} alt="" loading="lazy" /> : <span className="lib-link-card__mark">{brand ? <LibraryGlyph icon={brand} size={30} label={domain} /> : <ClusterIcon name="globe" width={28} height={28} />}</span>}
    <span className="lib-link-card__domain">{preview?.siteName || domain}</span>
    {large && preview?.title ? <span className="lib-link-card__title">{preview.title}</span> : null}
    {(large ? preview?.description : null) || item.body ? <span className="lib-link-card__desc">{(large ? preview?.description : null) || item.body}</span> : null}
  </span>;
  if (!large || !preview?.imageUrl || !(preview.title || preview.description)) return card;
  return <span className="lib-link-unfurl">{card}<span className="lib-link-unfurl__text">{preview.title ? <b>{preview.title}</b> : null}{preview.description ? <span>{preview.description}</span> : null}</span></span>;
}

/** An embeddable player for links that have one (Vimeo, Figma, Sketchfab). */
export function linkEmbedUrl(raw?: string | null) {
  let url: URL;
  try { url = new URL(String(raw || "")); } catch { return null; }
  const host = url.hostname.replace(/^www\./, "");
  const vimeo = host === "vimeo.com" ? url.pathname.match(/^\/(\d+)/)?.[1] : null;
  if (vimeo) return `https://player.vimeo.com/video/${vimeo}`;
  if (host === "figma.com" && /^\/(file|design|proto|board)\//.test(url.pathname)) return `https://www.figma.com/embed?embed_host=cluster&url=${encodeURIComponent(url.toString())}`;
  const sketchfab = host === "sketchfab.com" ? url.pathname.match(/^\/(?:3d-models\/[^/]*-|models\/)([0-9a-f]{32})/i)?.[1] : null;
  if (sketchfab) return `https://sketchfab.com/models/${sketchfab}/embed`;
  return null;
}
