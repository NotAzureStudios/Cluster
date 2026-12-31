import type { CSSProperties } from "react";
import { ClusterIcon } from "./ClusterIcon";
import { LibraryIcon } from "./LibraryIcon";
import { STUDIO_BRAND_IMAGES, iconLabel, parseLibraryIconId } from "../core/icon-library";
import "./resource-identity.css";

/** The icon a project gets until someone picks one, from what kind of project it is. */
export function resourceIconDefault(projectType?: string | null): string {
  const type = String(projectType || "").toLowerCase();
  if (/game|unreal|fortnite|ark|minecraft/.test(type)) return "icon:tabler:device-gamepad-2";
  if (/video|film|media/.test(type)) return "icon:tabler:video";
  if (/blender|3d|model/.test(type)) return "icon:tabler:cube";
  if (/code|software|git/.test(type)) return "icon:tabler:code";
  if (/creative|design|\bart\b/.test(type)) return "icon:tabler:palette";
  return "icon:tabler:stack-2";
}

/** Any icon id (library icon, brand, the studio's Git mark or an uploaded project icon) in one shape. */
export function ResourceIdentityMark({ iconId, projectId, projectType, label, className = "", accentColor }: {
  iconId?: string | null;
  projectId?: string;
  projectType?: string | null;
  label: string;
  className?: string;
  accentColor?: string | null;
}) {
  const choice = iconId || resourceIconDefault(projectType);
  const library = parseLibraryIconId(choice);
  const assetName = /^asset:([a-f0-9]{24}-[a-zA-Z0-9._-]{1,100}\.(?:png|jpg|webp))$/.exec(choice)?.[1];
  const image = assetName && projectId ? `/api/projects/${encodeURIComponent(projectId)}/icon/${encodeURIComponent(assetName)}` : STUDIO_BRAND_IMAGES[choice]?.image;
  return <span className={`resource-identity-mark ${className}`} style={{ "--resource-icon-accent": accentColor || "#57c1ff" } as CSSProperties} title={library || STUDIO_BRAND_IMAGES[choice] ? iconLabel(choice) : label} role="img" aria-label={`${label} icon`}>
    {image ? <img src={image} alt="" loading="lazy" decoding="async" /> : library ? <LibraryIcon set={library.set} name={library.name} /> : <ClusterIcon name="project" />}
  </span>;
}
