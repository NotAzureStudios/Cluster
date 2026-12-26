import { useEffect, useState } from "react";
import { describeInstallTime, useServerUpdateNotice, type ServerUpdateNotice } from "../core/server-update-notice";
import { APP_VERSION } from "../core/version";
import { ClusterButton } from "./ClusterButton";
import { ClusterIcon } from "./ClusterIcon";
import "./server-update-indicators.css";

/** Re-render every 30 s so "in 12 min" counts down. */
function useNow() {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(id); }, []);
  return now;
}

const versionOf = (notice: ServerUpdateNotice) => notice.release ? ` ${notice.release}` : "";

/** One line under the sidebar version: what the update is doing. Admins open the update page from it. */
export function ServerUpdateLine({ onOpenUpdates }: { onOpenUpdates?: () => void }) {
  const { notice, updating } = useServerUpdateNotice();
  const now = useNow();
  if (!notice || notice.state === "none") return null;
  const text = updating || notice.state === "installing" ? `Updating to${versionOf(notice)}${notice.progress ? ` · ${notice.progress}%` : ""}`
    : notice.state === "downloading" ? `Downloading${versionOf(notice)}${notice.progress ? ` · ${notice.progress}%` : ""}`
    : notice.state === "scheduled" && notice.installAt ? `${notice.release || "Update"} installs ${describeInstallTime(notice.installAt, now)}`
    : notice.state === "ready" ? `${notice.release || "Update"} ready to install`
    : notice.state === "available" ? `${notice.release || "Update"} available`
    : notice.state === "current" ? "Up to date"
    : "Check the update";
  const icon = notice.state === "attention" ? "warning" : notice.state === "current" ? "check" : notice.state === "scheduled" || notice.state === "ready" ? "clock" : "download";
  const body = <><ClusterIcon name={icon} /><span>{text}</span></>;
  return onOpenUpdates && notice.admin
    ? <button type="button" className="cl-update-line" data-state={updating ? "installing" : notice.state} title={notice.message || text} onClick={onOpenUpdates}>{body}</button>
    : <span className="cl-update-line" data-state={updating ? "installing" : notice.state} role="status">{body}</span>;
}

const SEEN_VERSION = "cluster.server.seenVersion";

/** True once per browser after the version changes, for admins to see what's new. */
function useJustUpdated() {
  const [updated, setUpdated] = useState(() => {
    try {
      const seen = localStorage.getItem(SEEN_VERSION);
      if (!seen) localStorage.setItem(SEEN_VERSION, APP_VERSION);
      return Boolean(seen && seen !== APP_VERSION);
    } catch { return false; }
  });
  const dismiss = () => { try { localStorage.setItem(SEEN_VERSION, APP_VERSION); } catch { /* private window */ } setUpdated(false); };
  return [updated, dismiss] as const;
}

/** Across the top when Cluster is about to go offline, or is installing. */
export function ServerUpdateStrip({ onOpenUpdates }: { onOpenUpdates?: () => void }) {
  const { notice, updating } = useServerUpdateNotice();
  const now = useNow();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [justUpdated, dismissUpdated] = useJustUpdated();
  if (!notice || updating) return null;
  if (notice.state === "installing") return <div className="cl-update-strip" data-state="installing" role="status">
    <span className="cl-update-strip__spin" aria-hidden="true" />
    <span><strong>Updating to{versionOf(notice)}</strong>{notice.step ? ` · ${notice.step}` : ""}. Cluster goes offline for a few minutes and comes back on its own.</span>
  </div>;
  const soon = notice.state === "scheduled" && notice.installAt != null && Date.parse(notice.installAt) - now < 30 * 60_000;
  if (soon && dismissed !== notice.installAt) return <div className="cl-update-strip" data-state="scheduled" role="status">
    <ClusterIcon name="clock" />
    <span><strong>Cluster restarts {describeInstallTime(notice.installAt!, now)}</strong> to install{versionOf(notice)}. Save your work; it's back a few minutes later.</span>
    <ClusterButton variant="quiet" size="compact" onClick={() => setDismissed(notice.installAt)}>Got it</ClusterButton>
  </div>;
  if (notice.admin && notice.state === "attention" && onOpenUpdates && dismissed !== "attention") return <div className="cl-update-strip" data-state="attention" role="status">
    <ClusterIcon name="warning" />
    <span><strong>The Server update needs attention.</strong> {notice.message || ""}</span>
    <ClusterButton variant="secondary" size="compact" onClick={onOpenUpdates}>Open updates</ClusterButton>
    <ClusterButton variant="quiet" size="compact" onClick={() => setDismissed("attention")}>Later</ClusterButton>
  </div>;
  if (justUpdated && notice.admin && onOpenUpdates) return <div className="cl-update-strip" data-state="updated" role="status">
    <ClusterIcon name="check" />
    <span><strong>Cluster is now {APP_VERSION}.</strong></span>
    <ClusterButton variant="secondary" size="compact" onClick={() => { dismissUpdated(); onOpenUpdates(); }}>What's new</ClusterButton>
    <ClusterButton variant="quiet" size="compact" onClick={dismissUpdated}>Got it</ClusterButton>
  </div>;
  return null;
}

/** While the Server is down for its update: a calm screen that reloads when it's back. */
export function ServerUpdatingScreen() {
  const { notice, updating } = useServerUpdateNotice();
  if (!updating) return null;
  return <div className="cl-updating" role="alertdialog" aria-modal="true" aria-labelledby="cl-updating-title">
    <div className="cl-updating__card">
      <span className="cl-update-strip__spin cl-updating__spin" aria-hidden="true" />
      <h2 id="cl-updating-title">Cluster is updating{notice?.release ? ` to ${notice.release}` : ""}</h2>
      <p>It's usually back within a few minutes. This page reloads by itself.</p>
    </div>
  </div>;
}
