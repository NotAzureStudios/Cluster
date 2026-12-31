import type { CSSProperties, ReactNode } from "react";
import type { PacketKind } from "@cluster/shared";
import { LibraryIcon } from "../../components/LibraryIcon";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { useLibraryDerivative } from "../library/library-derivative-client";
import { iconOf } from "../sharing/shared-views";
import { KINDS, type PacketPart } from "./packet-types";

/** A packet's front: its picture or color, with the name on it. */
export function PacketCover({ title, kind, color, image, size, children }: { title: string; kind: PacketKind; color: string | null; image?: string | null; size?: "small"; children?: ReactNode }) {
  return <span className="pkt-cover" data-size={size} data-image={image ? true : undefined} style={{ "--cover": color || KINDS[kind].color } as CSSProperties}>
    {image ? <img src={image} alt="" loading="lazy" /> : <LibraryIcon set="tabler" name={KINDS[kind].icon} />}
    {size === "small" ? null : <><small>{KINDS[kind].label}</small><b>{title}</b></>}
    {children}
  </span>;
}
/** The same, with its picture from the Library. */
export function LibraryPacketCover({ itemId, ...rest }: { itemId: string | null } & Omit<Parameters<typeof PacketCover>[0], "image">) {
  const { image } = useLibraryDerivative(itemId, "thumbnail");
  return <PacketCover {...rest} image={image} />;
}

export function PartIcon({ part }: { part: Pick<PacketPart, "type" | "mimeType" | "extension"> }) {
  return part.type === "policy" ? <LibraryIcon set="tabler" name="shield-check" /> : <ClusterIcon name={(part.type === "form" ? "list" : iconOf(part)) as ClusterIconName} />;
}

/** How far along, as a ring. */
export function Ring({ done, total, children }: { done: number; total: number; children?: ReactNode }) {
  const share = total ? Math.min(1, done / total) : 0;
  return <span className="pkt-ring" data-full={share === 1 || undefined} style={{ "--share": share } as CSSProperties}>
    <svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="16" /><circle cx="18" cy="18" r="16" pathLength={1} strokeDasharray={`${share} 1`} /></svg>
    {children ?? (share === 1 ? <ClusterIcon name="check" /> : <em>{done}/{total}</em>)}
  </span>;
}
