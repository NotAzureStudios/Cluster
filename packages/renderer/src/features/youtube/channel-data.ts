import { useCallback, useEffect, useState } from "react";
import { api, apiErrorPresentation } from "../../core/api";
import type { ClusterPublishTemplate } from "@cluster/shared";
import type { Channel } from "./youtube-types";

export const problem = (cause: unknown) => apiErrorPresentation(cause).message;
export const send = <T = { ok: boolean }>(path: string, method: string, body?: unknown) => api<T>(path, { method, body: JSON.stringify(body ?? {}) });

export type ChannelNumbers = { views: number; before: number | null; subscribers: number; daily: number[]; questions: number; working: number; latest: { videoId: string; title: string; thumbnailUrl: string | null; publishedAt: string; views: number } | null; next: { title: string; publishAt: string } | null };
export type ChannelCard = Channel & { numbers: ChannelNumbers };
export type ChannelsOverview = { configured: boolean; canManage: boolean; canEdit: boolean; setup: { clientId: string; redirectUri: string } | null; channels: ChannelCard[] };

/** The studio's channels, or nothing for someone without access to Channels. */
export function useChannels() {
  const [overview, setOverview] = useState<ChannelsOverview | null>(null), [denied, setDenied] = useState(false);
  const reload = useCallback(() => api<ChannelsOverview>("/api/youtube/overview").then((result) => { setOverview(result); setDenied(false); }).catch(() => setDenied(true)), []);
  useEffect(() => { void reload(); }, [reload]);
  return { overview, denied, reload };
}

export type Series = { id: string; name: string; channelId: string | null; playlistId: string | null; template: Partial<ClusterPublishTemplate>; about: { id: string; name: string } | null; total: number; episodes: Array<{ id: string; name: string; episode: number | null; closed: boolean; plannedAt: string | null }> };
export type LinkBlock = { id: string; name: string; text: string; used: number };
export type Idea = { id: string; title: string; note: string; source: "manual" | "comment" | "keyword"; sourceId: string | null; sourceText: string | null; sourceBy: string | null; projectId: string | null; createdAt: string };
export type Hub = { template: Partial<ClusterPublishTemplate>; series: Series[]; blocks: LinkBlock[]; ideas: Idea[] };
/** A channel's series, link blocks, ideas and template. */
export function useChannelHub(channelId: string) {
  const [hub, setHub] = useState<Hub | null>(null), [error, setError] = useState("");
  const reload = useCallback(() => api<Hub>(`/api/youtube/channels/${channelId}/hub`).then((result) => { setHub(result); setError(""); }).catch((cause) => setError(problem(cause))), [channelId]);
  useEffect(() => { setHub(null); void reload(); }, [reload]);
  return { hub, error, reload };
}

export type Playlist = { id: string; title: string; description: string; privacyStatus: string; thumbnailUrl: string | null; itemCount: number; videoIds: string[]; series: { id: string; name: string } | null };
export type BulkEdit = { id: string; label: string; status: "queued" | "running" | "done" | "stopped"; total: number; done: number; same: number; waiting: number; failed: Array<{ videoId: string; title: string; error?: string }>; canUndo: boolean; createdAt: string };

export const CHANNEL_TABS = ["projects", "analytics", "videos", "playlists", "comments", "research", "sponsors", "setup"] as const;
export type ChannelTab = typeof CHANNEL_TABS[number];

/** What Google sent someone back with after they connected a channel, once. */
export function useConnectNotice() {
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search), connected = params.get("youtube_connected"), failed = params.get("youtube_error");
    if (!connected && !failed) return;
    setNotice(connected ? { tone: "ok", text: `Connected ${connected}. First sync is running.` } : { tone: "error", text: failed || "Couldn't connect." });
    params.delete("youtube_connected"); params.delete("youtube_error");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${params.size ? `?${params}` : ""}${window.location.hash}`);
  }, []);
  return [notice, setNotice] as const;
}

