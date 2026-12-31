import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { decryptSecuritySecret, encryptSecuritySecret } from "../../core/setting-crypto.js";
import { readPortalSettings } from "../portal/portal-boundary.js";

/** What someone outside may do, in order. */
export const SHARE_ROLES = ["view", "comment", "edit"] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];
export const roleAtLeast = (role: ShareRole, wanted: ShareRole) => SHARE_ROLES.indexOf(role) >= SHARE_ROLES.indexOf(wanted);
const roleOf = (value: unknown): ShareRole | null => SHARE_ROLES.includes(value as ShareRole) ? value as ShareRole : null;

export const SHAREABLE_TYPES = ["note", "file", "folder", "board", "whiteboard", "deck", "grid"];
const PRIVATE_CLASSES = ["confidential", "restricted"];
const HIDDEN_SOURCES = ["packets-root", "fonts-root", "note-media-root"];
export const SHARING_SETTING = "_internal.sharing.outside";
export type SharingPolicy = "everyone" | "admins" | "off";
export async function sharingPolicy(prisma: any): Promise<SharingPolicy> {
  const row = await prisma.appSetting.findUnique({ where: { key: SHARING_SETTING } });
  return row?.value === '"admins"' ? "admins" : row?.value === '"off"' ? "off" : "everyone";
}

export const hashToken = (token: string) => createHash("sha256").update(`cluster-share:${token}`).digest("hex");
export const newToken = () => randomBytes(24).toString("base64url");
export const sealToken = (id: string, token: string) => encryptSecuritySecret(`share-link:${id}`, token);
export const openToken = (id: string, sealed: string) => decryptSecuritySecret(`share-link:${id}`, sealed);
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");
export const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Where share links open: the external portal's own address when it has one, else /portal here. */
export function shareBase(settings: any, origin = "") {
  const portal = readPortalSettings(settings);
  for (const key of ["client", "contractor", "player"] as const) if (portal[key].enabled && portal[key].host) return `https://${portal[key].host}`;
  return `${String(settings.publicWebUrl || origin).replace(/\/+$/, "")}/portal`;
}

/** Why an item can't go outside, or null when it can. */
export async function shareProblem(prisma: any, item: any): Promise<string | null> {
  if (!item || ["trashed", "archived"].includes(String(item.status))) return "That item isn't in the Library anymore.";
  if (!SHAREABLE_TYPES.includes(item.type)) return "This kind of item can't be shared outside the studio.";
  if (HIDDEN_SOURCES.includes(String(item.source || ""))) return "Cluster manages this folder, so it can't be shared.";
  if (PRIVATE_CLASSES.includes(String(item.classification || ""))) return "Confidential items can't be shared outside the studio.";
  if (await prisma.personnelRecordAttachment.findFirst({ where: { libraryItemId: item.id }, select: { id: true } })) return "Personnel records can't be shared outside the studio.";
  return null;
}
/** What of a shared folder's contents shows. */
export const visibleChildren = { status: { notIn: ["trashed", "archived"] }, classification: { notIn: PRIVATE_CLASSES }, type: { in: [...SHAREABLE_TYPES, "link"] } };

export type ShareView = { share: any; root: any; visitor: any | null; role: ShareRole };
export type ShareState = { kind: "open"; view: ShareView } | { kind: "locked"; share: any; needs: { password: boolean; email: boolean } } | { kind: "gone" };

/** Who a request is to a share, and what they get. */
export async function readShare(prisma: any, token: string, visitorToken: string | undefined, now = new Date()): Promise<ShareState> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return { kind: "gone" };
  const share = await prisma.resourceShare.findUnique({ where: { tokenHash: hashToken(token) }, include: { item: true, guests: { select: { id: true } } } });
  if (!share || (share.expiresAt && share.expiresAt <= now) || await sharingPolicy(prisma) === "off" || await shareProblem(prisma, share.item)) return { kind: "gone" };
  const found = visitorToken ? await prisma.resourceShareVisitor.findUnique({ where: { tokenHash: hashToken(visitorToken) }, include: { guest: true } }) : null;
  const visitor = found && found.shareId === share.id && found.expiresAt > now ? found : null;
  // Someone verified by email has the role they were given, or the link's when that's more.
  const personal = visitor?.guest ? roleOf(visitor.guest.role) : null;
  const byLink = !share.passwordHash || visitor?.unlocked ? roleOf(share.linkRole) : null;
  const role = personal && byLink ? (roleAtLeast(byLink, personal) ? byLink : personal) : personal || byLink;
  if (!role) {
    if (!share.linkRole && !share.guests.length) return { kind: "gone" };
    return { kind: "locked", share, needs: { password: Boolean(share.linkRole && share.passwordHash), email: share.guests.length > 0 } };
  }
  return { kind: "open", view: { share, root: share.item, visitor, role } };
}

/** An item reached through a share: the shared item itself, or something inside the shared folder. */
export async function itemInShare(prisma: any, view: ShareView, itemId: string) {
  if (itemId === view.root.id) return view.root;
  // A packet shows what was published, never what's in its folder.
  if (view.root.type !== "folder" || view.root.source === "packet") return null;
  const item = await prisma.libraryItem.findUnique({ where: { id: itemId } });
  if (!item || !item.parentId || !visibleChildren.type.in.includes(item.type)) return null;
  if (item.type !== "link" && await shareProblem(prisma, item)) return null;
  let cursor: string | null = item.parentId;
  for (let depth = 0; cursor && depth < 40; depth += 1) {
    if (cursor === view.root.id) return item;
    // A hidden or archived folder hides everything in it.
    const parent: any = await prisma.libraryItem.findFirst({ where: { id: cursor, ...visibleChildren }, select: { parentId: true } });
    cursor = parent?.parentId || null;
  }
  return null;
}
