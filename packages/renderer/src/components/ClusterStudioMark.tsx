import { API_URL } from "../core/api";
import "./cluster-studio-mark.css";

/** An uploaded logo is a server path; an external one is a full address. */
export function studioLogoSrc(url: string | null | undefined) {
  if (!url) return null;
  return url.startsWith("/api/") ? `${API_URL}${url}` : url;
}

/**
 * Cluster's logo with the studio's beside it, and the studio's name. The
 * studio's logo never replaces Cluster's.
 */
export function ClusterStudioMark({ studioName, studioLogoUrl, label, size = "default", className = "" }: {
  studioName?: string | null;
  studioLogoUrl?: string | null;
  /** Text after the name, such as "Client portal". */
  label?: string;
  size?: "default" | "large";
  className?: string;
}) {
  const studioLogo = studioLogoSrc(studioLogoUrl);
  return <span className={`cl-studio-mark ${className}`.trim()} data-size={size}>
    <img className="cl-studio-mark__cluster" src="/cluster-logo.png" alt="Cluster" />
    {studioLogo ? <><i className="cl-studio-mark__rule" aria-hidden="true" /><img className="cl-studio-mark__studio" src={studioLogo} alt="" /></> : null}
    {studioName ? <strong className="cl-studio-mark__name" title={studioName}>{studioName}</strong> : null}
    {label ? <span className="cl-studio-mark__label">{label}</span> : null}
  </span>;
}
