import type { ClusterIconName } from "../../components/ClusterIcon";

export type Person = { id: string; name: string; avatarUrl: string | null; external?: boolean; system?: boolean; via?: string };
export type ChatSettings = { readReceipts: boolean | null; typing: boolean | null; mutedUntil: string | null };
export type ChatKind = "direct" | "group" | "space" | "outside";
export type ChatTicket = { id: string; number: number; code: string; kind: string; title: string; status: string; statusLabel: string; done: boolean; contactName: string | null; contactCompany: string | null; contactId: string | null; assigneeUserId: string | null; assignee: string | null; awaitingStudio: boolean };
export type Conversation = {
  id: string; kind: ChatKind; title: string; named: boolean; iconId: string | null; color: string | null; people: Person[]; count: number; basic: boolean; lastMessageAt: string; unread: number; preview: string; priority: boolean; settings: ChatSettings;
  space: { kind: "project" | "team" | "department"; id: string } | null; ticket: ChatTicket | null; member: boolean; visiting: boolean; expireDays: number | null; discord: { name: string; error: string | null } | null;
};
export const isMuted = (settings?: ChatSettings | null) => Boolean(settings?.mutedUntil && new Date(settings.mutedUntil).getTime() > Date.now());
export type Attachment = { id: string; name: string; type: string; size: number; url: string };
export type ObjectKind = "project" | "board" | "card" | "whiteboard" | "library" | "packet" | "user" | "contact" | "ticket" | "video" | "build" | "event";
export type ChatObject = { kind: ObjectKind; id: string; title: string; detail: string; projectId: string | null; avatarUrl?: string | null; live?: { state: string; tone: string; done?: boolean; boardId?: string; url?: string; version?: number; updatedAt?: string; reviewerId?: string | null } };
export type Reaction = { emoji: string; count: number; mine: boolean; names: string[] };
export type Poll = { options: Array<{ label: string; count: number; mine: boolean; names: string[] }>; multiple: boolean; closed: boolean; voters: number };
export type Message = {
  id: string; conversationId: string; kind: "message" | "note" | "poll" | "checkin" | "event"; body: string; createdAt: string; editedAt: string | null; deleted: boolean; priority: "normal" | "high"; author: Person; threadId: string | null;
  replyTo: { id: string; author: string; body: string; deleted: boolean } | null; reactions: Reaction[]; attachments: Attachment[]; files: Array<{ id: string; name: string; state: string; note: string | null }>; objects: ChatObject[]; pendingAttachments: number;
  thread: { count: number; lastAt: string | null; people: Person[] } | null; pinned: boolean; decided: string | null; poll?: Poll; pending?: boolean; waiting?: boolean;
};
export type Seen = Person & { lastReadAt: string };
export type Outgoing = { body: string; files?: File[]; objects?: ChatObject[]; priority?: "normal" | "high"; note?: boolean; sendAt?: string; poll?: { options: string[]; multiple: boolean } };
/** What can be made from a message, or with a slash command. */
export type MakeKind = "card" | "ticket" | "poll" | "event" | "remind" | "note" | "later";

const OBJECT_ICON: Record<ObjectKind, ClusterIconName> = { project: "project", board: "board", card: "board", whiteboard: "whiteboard", library: "file", packet: "packet", user: "user", contact: "book", ticket: "ticket", video: "video", build: "download", event: "calendar" };
const LIBRARY_ICON: Record<string, ClusterIconName> = { Board: "board", Whiteboard: "whiteboard", Folder: "folder", Note: "note" };
export const iconFor = (item: ChatObject): ClusterIconName => item.kind === "library" ? LIBRARY_ICON[item.detail.split(" · ")[0]!] || "file" : OBJECT_ICON[item.kind];
export const objectKey = (item: { kind: string; id: string }) => `${item.kind}:${item.id}`;
export const clock = (value: string) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const when = (value: string) => new Date(value).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
export const CHAT_FILES = "image/png,image/jpeg,image/gif,image/webp,video/mp4,video/quicktime,video/webm,application/pdf";
export const fileIcon = (type: string): ClusterIconName => type.startsWith("video/") ? "video" : type.startsWith("image/") ? "image" : "pdf";
