import type { PacketKind, PacketOutside, StudioAudience } from "@cluster/shared";
import { API_URL } from "../../core/api";
import type { StudioFormDocument } from "../studio-systems/StudioFormRunner";

export type PacketCard = {
  id: string; definitionId: string; title: string; description: string; kind: PacketKind; cover: { color: string | null; itemId: string | null }; projectId: string | null;
  live: boolean; version: number | null; publishedAt: string | null; updatedAt: string; partCount: number; done: number; finishedAt: string | null; openedAt: string | null;
  required: boolean; needsMe: boolean; dueAt: string | null; canEdit: boolean;
  /** Only for people who can change it. */
  edited?: boolean; people?: { done: number; total: number }; outside?: boolean; link?: boolean;
};
export type PacketPart = { id: string; kind: "section" | "item" | "link" | "policy"; type: string; title: string; note: string; url: string | null; itemId: string | null; policyId: string | null; mimeType: string | null; extension: string | null; sizeBytes: number | null; hasFile: boolean; done: boolean };
export type DraftPart = PacketPart & { problem?: string };
export type PacketChange = { kind: "added" | "changed" | "removed"; type: string; title: string };
export type PacketReading = {
  packet: { id: string; title: string; description: string; kind: PacketKind; cover: { color: string | null; image: boolean }; projectId: string | null };
  version: number | null; publishedAt: string | null; publishedBy: { id: string; name: string } | null; canEdit: boolean; canDownload: boolean; news: { note: string; changes: PacketChange[] } | null;
  parts: PacketPart[]; ticks: boolean; partId: string | null; finishedAt: string | null; required: boolean; dueAt: string | null;
};
export type PacketDraft = {
  packet: { id: string; title: string; description: string; kind: PacketKind; cover: { color: string | null; itemId: string | null }; projectId: string | null };
  settings: { audience: StudioAudience; outside: PacketOutside; required: boolean; startsFor: "everyone" | "new"; dueDays: number | null; recertifyDays: number | null; recordCompletion: boolean };
  live: boolean; version: number | null; publishedAt: string | null; parts: DraftPart[]; loose: Array<{ id: string; title: string; type: string }>;
};
export type PacketPerson = { id: string; name: string; outside: boolean; asked: boolean; dueAt: string | null; done: string[]; finishedAt: string | null; openedAt: string | null; remindedAt: string | null; state: "done" | "late" | "partway" | "waiting" };
export type PacketFileEntry = { id: string; title: string; path: string; originalName: string | null; mimeType: string | null; extension: string | null; sizeBytes: number | null };
export type PolicyContent = { id: string; title: string; versionId: string; versionLabel: string; text: string; mode: "none" | "acknowledge" | "initials" | "signature" | "form"; accepted: boolean; acceptedAt: string | null; formDocument: StudioFormDocument | null };

export const KINDS: Record<PacketKind, { label: string; many: string; icon: string; color: string }> = {
  onboarding: { label: "Onboarding", many: "Onboarding", icon: "door-enter", color: "#2f7fb8" },
  training: { label: "Training", many: "Training", icon: "school", color: "#7a5bd0" },
  guide: { label: "Guide", many: "Guides", icon: "compass", color: "#c0692a" },
  policy: { label: "Rules", many: "Rules", icon: "shield-check", color: "#b0485b" },
  handoff: { label: "Handoff", many: "Handoffs", icon: "package-export", color: "#1f8f6b" },
};
export const COVER_COLORS = ["#2f7fb8", "#1f8f6b", "#c0692a", "#b0485b", "#7a5bd0", "#3f57c4", "#2b8a96", "#5a6673"];
export const TYPE_NAME: Record<string, string> = { note: "Note", deck: "Deck", grid: "Grid", board: "Board", whiteboard: "Whiteboard", form: "Form", file: "File", folder: "Folder", link: "Link", policy: "Policy", section: "Section" };

export const packetApi = (id: string) => `/api/packets/${encodeURIComponent(id)}`;
export const partUrl = (base: string, partId: string, path = "", query = "") => `${API_URL}${base}/parts/${encodeURIComponent(partId)}${path}${query}`;
const DAY = 86_400_000;
/** Days until something's due, by the calendar. */
export const daysLeft = (at: string) => { const due = new Date(at), now = new Date(); return Math.round((new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / DAY); };
export function dueWords(at: string) {
  const days = daysLeft(at);
  return days < -1 ? `${-days} days late` : days === -1 ? "Due yesterday" : days === 0 ? "Due today" : days === 1 ? "Due tomorrow" : days < 7 ? `Due ${new Date(at).toLocaleDateString([], { weekday: "long" })}` : `Due ${new Date(at).toLocaleDateString([], { month: "short", day: "numeric" })}`;
}
export const dueTone = (at: string) => { const days = daysLeft(at); return days < 0 ? "late" : days < 3 ? "soon" : undefined; };
