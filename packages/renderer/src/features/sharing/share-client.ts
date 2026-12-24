import { useEffect, useRef, useState } from "react";
import { api, API_URL } from "../../core/api";

export type ShareRole = "view" | "comment" | "edit";
export type SharedItem = { id: string; title: string; type: string; mimeType: string | null; extension: string | null; sizeBytes: number | null; hasFile: boolean; externalUrl: string | null; updatedAt: string };
export type OpenShare = { state: "open"; studio: Studio; item: SharedItem; role: ShareRole; canDownload: boolean; canUpload: boolean; visitor: { id: string; name: string; email: string | null } | null; needs: { email: boolean } | null };
export type LockedShare = { state: "locked"; studio: Studio; needs: { password: boolean; email: boolean } };
type Studio = { name: string; logoUrl: string | null; color: string | null };

/** The token in a share link: /s/<token> on a portal address, /portal/s/<token> on the main one. */
export function shareTokenFromPath(pathname = window.location.pathname) {
  return /^(?:\/portal)?\/s\/([A-Za-z0-9_-]{20,100})\/?$/.exec(pathname)?.[1] || null;
}
export const shareApi = (token: string) => `/api/public/shares/${encodeURIComponent(token)}`;
export const shareItemApi = (token: string, itemId: string) => `${shareApi(token)}/items/${encodeURIComponent(itemId)}`;
export const shareFileUrl = (token: string, itemId: string, download = false) => `${API_URL}${shareItemApi(token, itemId)}/file${download ? "?download=1" : ""}`;

/** Follow one shared item: edits to a note, new comments, and access changing. Reconnects on its own. */
export function useShareStream(base: string | null, on: (event: "ready" | "note" | "comments" | "access", payload: any) => void) {
  const [live, setLive] = useState(false);
  const handler = useRef(on);
  handler.current = on;
  useEffect(() => {
    if (!base) return;
    const source = new EventSource(`${API_URL}${base}/stream`, { withCredentials: true });
    const listen = (name: "ready" | "note" | "comments" | "access") => source.addEventListener(name, (event) => {
      if (name === "ready") setLive(true);
      if (name === "access") source.close();
      handler.current(name, JSON.parse((event as MessageEvent).data || "{}"));
    });
    (["ready", "note", "comments", "access"] as const).forEach(listen);
    source.onerror = () => setLive(false);
    return () => { source.close(); setLive(false); };
  }, [base]);
  return live;
}

/** Send a file in pieces, picking up where the server says it left off. */
export async function uploadToShare(base: string, file: File, onProgress?: (share: number) => void) {
  const started = await api<{ id: string; chunkBytes: number }>(`${base}/uploads`, { method: "POST", body: JSON.stringify({ name: file.name || "file", size: file.size }) });
  let offset = 0, failures = 0;
  for (;;) {
    try {
      const response = await fetch(`${API_URL}${base}/uploads/${started.id}?offset=${offset}`, { method: "PUT", credentials: "include", headers: { "Content-Type": "application/octet-stream" }, body: file.slice(offset, offset + started.chunkBytes) });
      const result = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; received?: number; complete?: boolean; ref?: string; kind?: "image" | "video"; item?: SharedItem };
      if (response.status === 409 && typeof result.received === "number") { offset = result.received; if (++failures > 8) throw new Error("The upload kept losing its place."); continue; }
      if (!response.ok) throw Object.assign(new Error(result.error || "The upload failed."), { final: response.status < 500 });
      offset = result.received ?? offset + started.chunkBytes;
      failures = 0;
      onProgress?.(Math.min(1, offset / file.size));
      if (result.complete) return result;
    } catch (reason) {
      if ((reason as { final?: boolean }).final || ++failures > 4) throw reason;
      await new Promise((resolve) => window.setTimeout(resolve, 800 * failures));
    }
  }
}
