import { useEffect, useRef, useState, type ReactNode } from "react";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { formatApiError } from "../../core/api";
import type { SourceApi } from "./source-api";

export const fileName = (path: string) => path.split("/").pop() || path;
export const folderOf = (path: string) => path.split("/").slice(0, -1).join("/");
export const extensionOf = (path: string) => /\.([a-z0-9]+)$/i.exec(path)?.[1].toLowerCase() || "";

const IMAGE = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp"]), VIDEO = new Set(["mp4", "webm"]), AUDIO = new Set(["mp3", "wav", "ogg"]), UNREAL = new Set(["uasset", "umap"]);
export function previewKind(path: string): "image" | "video" | "audio" | "unreal" | null {
  const type = extensionOf(path);
  return IMAGE.has(type) ? "image" : VIDEO.has(type) ? "video" : AUDIO.has(type) ? "audio" : UNREAL.has(type) ? "unreal" : null;
}
const CODE = new Set(["c", "cc", "cpp", "h", "hpp", "cs", "js", "ts", "tsx", "jsx", "py", "swift", "go", "rs", "java", "lua", "sh", "usf", "ush", "json", "ini", "yml", "yaml", "xml", "toml", "css", "html", "sql", "uproject", "uplugin"]);
export function fileIcon(path: string): ClusterIconName {
  const type = extensionOf(path);
  return type === "umap" ? "globe" : type === "uasset" ? "model" : IMAGE.has(type) || ["psd", "tga", "exr"].includes(type) ? "image" : VIDEO.has(type) || type === "mov" ? "video" : AUDIO.has(type) ? "audio" : type === "md" || type === "txt" ? "text" : ["fbx", "obj", "blend", "glb"].includes(type) ? "model" : CODE.has(type) || /^\.git/.test(fileName(path)) ? "code" : "file";
}

export function when(value?: string | null) {
  const time = value ? new Date(value).getTime() : NaN;
  if (!Number.isFinite(time)) return "";
  const minutes = Math.round((Date.now() - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h`;
  if (minutes < 60 * 24 * 14) return `${Math.round(minutes / 1440)}d`;
  return new Date(time).toLocaleDateString([], { month: "short", day: "numeric", ...(new Date(time).getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }) });
}
export const fullDate = (value?: string | null) => value ? new Date(value).toLocaleString() : undefined;

/** Loads something and keeps the last answer on screen while it refreshes. */
export function useSourceData<T>(load: (() => Promise<T>) | null, keys: unknown[]) {
  const [state, setState] = useState<{ data: T | null; error: string; loading: boolean }>({ data: null, error: "", loading: true });
  const turn = useRef(0);
  useEffect(() => {
    const mine = ++turn.current;
    if (!load) { setState({ data: null, error: "", loading: false }); return; }
    setState((current) => ({ ...current, loading: true, error: "" }));
    load().then((data) => { if (mine === turn.current) setState({ data, error: "", loading: false }); })
      .catch((error) => { if (mine === turn.current) setState({ data: null, error: formatApiError(error), loading: false }); });
    return () => { turn.current += 1; };
  }, keys);
  return state;
}

export function SourceEmpty({ children, icon }: { children: ReactNode; icon?: ClusterIconName }) {
  return <p className="sx-empty">{icon ? <ClusterIcon name={icon} aria-hidden="true" /> : null}{children}</p>;
}
export function SourceLoading({ rows = 6 }: { rows?: number }) {
  return <div className="cluster-skeleton sx-skeleton" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, index) => <i key={index} className="skeleton-line" style={{ width: `${88 - (index * 17) % 46}%` }} />)}</div>;
}

/** A picture from the repository. Fetched, so it works from the desktop app and other addresses too. */
export function SourcePicture({ source, path, at, alt = "" }: { source: SourceApi; path: string; at: string; alt?: string }) {
  const [state, setState] = useState<{ url: string; failed: boolean }>({ url: "", failed: false });
  const address = previewKind(path) === "unreal" ? source.thumbnail(path, at) : source.raw(path, at);
  useEffect(() => {
    let gone = false, url = "";
    setState({ url: "", failed: false });
    fetch(address, { credentials: "include" }).then((response) => response.ok ? response.blob() : Promise.reject(new Error(String(response.status))))
      .then((blob) => { if (!gone) { url = URL.createObjectURL(blob); setState({ url, failed: false }); } }).catch(() => { if (!gone) setState({ url: "", failed: true }); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [address]);
  return state.url ? <img className="sx-picture" src={state.url} alt={alt} draggable={false} /> : <span className="sx-picture sx-picture--none"><ClusterIcon name={fileIcon(path)} aria-hidden="true" />{state.failed ? "No preview" : ""}</span>;
}

/** Added and removed as five small blocks, the way the numbers split. */
export function ChangeCount({ additions, deletions }: { additions: number | null; deletions: number | null }) {
  if (additions == null && deletions == null) return null;
  return <span className="sx-count"><b data-tone="good">+{additions || 0}</b><b data-tone="danger">−{deletions || 0}</b></span>;
}
