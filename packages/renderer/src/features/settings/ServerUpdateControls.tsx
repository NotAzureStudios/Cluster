import { useEffect, useRef, useState } from "react";
import { api } from "../../core/api";
import { requestSecurityPin, requestSecurityPinSetup } from "../../core/security-pin";
import { ClusterButton } from "../../components/ClusterButton";
import { SettingsStateChip, type SettingsStateTone } from "../../components/SettingsStateChip";
import { runtimeStyle } from "../../core/runtime-style";
import { formatRelativeTime } from "../../core/format";
import { describeInstallTime, refreshServerUpdateNotice } from "../../core/server-update-notice";
import "./server-update-controls.css";

type ServerUpdateStatus = {
  ok: boolean;
  state: string;
  available?: boolean;
  message: string;
  release?: string;
  sequence?: number;
  installSupported?: boolean;
  installBlocker?: string;
  wentBack?: boolean;
  step?: string;
  progress?: number;
  updatedAt?: string;
  installed: string;
  /** What the update feed last said; null until it's been asked. */
  feed: { checkedAt: string; ok: boolean; newer: boolean; release: string | null; sequence: number } | null;
  /** When a downloaded update installs by itself; null when that's off. */
  installsAt: string | null;
};

const ACTIVE = ["staging", "queued", "installing"];

type ReleaseNotes = { version: string; publishedAt: string | null; changes: string[] };

/** What a waiting update brings, or what this version brought. */
function WhatsNew({ to }: { to?: string }) {
  const [releases, setReleases] = useState<ReleaseNotes[]>([]);
  useEffect(() => {
    let live = true;
    void api<{ releases: ReleaseNotes[] }>(`/api/admin/server-updates/notes${to ? `?to=${encodeURIComponent(to)}` : ""}`)
      .then((data) => { if (live) setReleases(data.releases); }).catch(() => undefined);
    return () => { live = false; };
  }, [to]);
  if (!releases.length) return null;
  return <details className="server-update__notes" open={Boolean(to)}>
    <summary>What's new{to ? "" : ` in ${releases[0].version}`}</summary>
    {releases.map((release) => <div key={release.version}>
      {releases.length > 1 ? <h3>{release.version}</h3> : null}
      <ul>{release.changes.map((change) => <li key={change}>{change}</li>)}</ul>
    </div>)}
  </details>;
}

async function authorize(title: string, pinConfigured: boolean) {
  return pinConfigured
    ? requestSecurityPin({ title, description: "Confirm with your security PIN.", purpose: "apply_server_configuration", confirmLabel: "Continue" })
    : requestSecurityPinSetup({ title: "Create security PIN", description: "Server updates need a security PIN.", purpose: "setup_for_apply_server_configuration" });
}

// Where each part of an update sits in the progress the updater reports.
const STAGES = ["Download", "Prepare", "Back up", "Install", "Restart"];
function stageOf(state: string, progress: number, restarting: boolean) {
  if (restarting) return 4;
  if (state === "queued") return 1;
  if (state !== "installing") return state === "verified" ? 1 : 0;
  return progress < 35 ? 1 : progress < 60 ? 2 : progress < 80 ? 3 : 4;
}

const FRESH = 10 * 60_000;

/** Server updates: one action at a time, live progress, plain results.
 *  The Windows updater service verifies, backs up, installs and rolls back. */
export function ServerUpdateControls({ owner, pinConfigured }: { owner: boolean; pinConfigured: boolean }) {
  const [status, setStatus] = useState<ServerUpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [restarting, setRestarting] = useState(false);
  const wasInstalling = useRef(false);

  async function refresh() {
    try {
      const data = await api<ServerUpdateStatus>("/api/admin/server-updates/status");
      setRestarting(false);
      setStatus(data);
      return data;
    } catch (cause) {
      // While an install runs the Server restarts; keep waiting quietly.
      if (wasInstalling.current) setRestarting(true);
      else setError((cause as { status?: number })?.status === 409 ? "This server is updated from the computer it runs on." : cause instanceof Error ? cause.message : "The update status couldn't be read.");
      return null;
    }
  }

  // Opening the page asks the feed itself, so what it says is never old news.
  useEffect(() => { void refresh().then((data) => {
    if (data && !ACTIVE.includes(data.state) && (!data.feed || Date.now() - Date.parse(data.feed.checkedAt) > FRESH)) void check();
  }); }, []);
  useEffect(() => {
    const active = ACTIVE.includes(status?.state || "") || restarting;
    if (status?.state === "installing" || status?.state === "queued") wasInstalling.current = true;
    if (status?.state === "installed" && wasInstalling.current) {
      // New web app ships with the new Server: load it.
      const timer = window.setTimeout(() => window.location.reload(), 2500);
      return () => window.clearTimeout(timer);
    }
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 2_000);
    return () => window.clearInterval(timer);
  }, [status?.state, restarting]);

  async function check() {
    setBusy(true); setError("");
    // The answer, or that there was none, comes back with the status.
    try { await api("/api/admin/server-updates/check"); } catch { /* shown as "Couldn't check" */ }
    await refresh();
    refreshServerUpdateNotice();
    setBusy(false);
  }

  async function download() {
    const pin = await authorize("Download update", pinConfigured);
    if (!pin) return;
    setBusy(true); setError("");
    try {
      await api("/api/admin/server-updates/stage", { method: "POST", body: JSON.stringify({ securityPin: pin, confirmation: "DOWNLOAD SIGNED SERVER UPDATE" }) });
      setStatus((now) => now && { ...now, state: "staging", progress: 0, release: now.feed?.release || now.release });
      refreshServerUpdateNotice();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The download couldn't start."); }
    finally { setBusy(false); }
  }

  async function install() {
    if (!window.confirm(`Install Cluster ${status?.release || ""} now? Cluster will be unavailable for a few minutes while it backs up, installs and restarts.`)) return;
    const pin = await authorize("Install update", pinConfigured);
    if (!pin) return;
    setBusy(true); setError("");
    try {
      const result = await api<ServerUpdateStatus>("/api/admin/server-updates/install", { method: "POST", body: JSON.stringify({ securityPin: pin, confirmation: "INSTALL SIGNED SERVER UPDATE" }) });
      wasInstalling.current = true;
      setStatus((now) => now && { ...now, ...result });
      refreshServerUpdateNotice();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The install couldn't start."); void refresh(); }
    finally { setBusy(false); }
  }

  if (!status) return <section className="panel server-update" aria-label="Server updates">
    <header className="server-update__head"><h2>Server updates</h2></header>
    <p className="server-update__note" role="status">{error || "Loading…"}</p>
  </section>;
  const { state, feed } = status;
  const installing = state === "queued" || state === "installing" || restarting;
  const downloading = state === "staging";
  const wentBack = state === "recovered" && status.wentBack === true;
  const wrong = state === "blocked" || state === "failed" || (state === "recovered" && !wentBack);
  const ready = (state === "verified" || (state === "recovered" && !wentBack)) && status.installSupported;
  // A staged release can be overtaken by a newer one: offer that instead.
  const newer = feed?.newer && (!["verified", "recovered"].includes(state) || feed.sequence > (status.sequence || 0)) ? feed.release : null;
  const percent = restarting ? 85 : status.progress || 0;
  const [label, tone]: [string, SettingsStateTone] = restarting ? ["Restarting", "info"] : installing ? ["Installing", "info"]
    : downloading ? ["Downloading", "info"] : wrong ? [state === "recovered" ? "Rolled back" : state === "failed" ? "Failed" : "Needs attention", "warning"]
    : wentBack ? ["Went back", "neutral"] : state === "verified" ? status.installSupported ? ["Ready to install", "info"] : ["Can't install", "warning"]
    : newer ? ["Update available", "info"] : !feed ? [busy ? "Checking" : "Not checked", "neutral"] : feed.ok ? ["Up to date", "success"] : ["Couldn't check", "warning"];
  const moving = installing || downloading;
  const stage = stageOf(state, percent, restarting);
  const facts: Array<[string, string]> = [
    ["Installed", status.installed],
    ["Newest", feed?.newer && feed.release ? feed.release : feed?.ok ? status.installed : "—"],
    ["Checked", busy && !moving ? "Checking…" : feed ? formatRelativeTime(feed.checkedAt) : "—"],
    [state === "verified" ? `Installs ${status.release}` : "Installs updates", status.installsAt ? describeInstallTime(status.installsAt) : "When you choose"],
  ];

  return (
    <section className="panel server-update" aria-label="Server updates">
      <header className="server-update__head">
        <h2>Server updates</h2>
        <SettingsStateChip tone={tone}>{label}</SettingsStateChip>
      </header>
      <dl className="server-update__facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>

      {moving || state === "verified" ? <ol className="server-update__stages">{STAGES.map((name, index) =>
        <li key={name} data-state={index < stage ? "done" : index === stage && moving ? "now" : undefined}><i><i style={index === stage && moving ? runtimeStyle({ width: `${downloading ? percent : 60}%` }) : undefined} /></i>{name}</li>)}</ol> : null}
      {moving ? <div className="server-update__progress" aria-live="polite">
        <p><strong>{downloading ? `Downloading ${status.release || ""}` : restarting ? "Restarting Cluster" : status.step || "Starting"}</strong> · {percent}%{installing ? ". This page reloads when it's done." : ""}</p>
      </div> : null}
      {(wrong || wentBack) && status.message ? <p className={wrong ? "server-update__note is-warn" : "server-update__note"} aria-live="polite">{status.message}</p> : null}
      {state === "verified" && status.installBlocker ? <p className="server-update__note is-warn">{status.installBlocker}</p> : null}

      {!moving ? <div className="button-row">
        {newer ? <ClusterButton variant="primary" busy={busy} disabled={!owner || busy} onClick={() => void download()}>Download {newer}</ClusterButton>
          : ready ? <ClusterButton variant="primary" busy={busy} disabled={!owner || busy} onClick={() => void install()}>
            {state === "recovered" ? "Try again" : `Install ${status.release || "update"}`}
          </ClusterButton> : null}
        <ClusterButton variant="secondary" disabled={busy} onClick={() => void check()}>Check for updates</ClusterButton>
      </div> : null}
      {error ? <p className="server-update__note is-warn" role="status">{error}</p> : null}
      {!moving ? <WhatsNew to={newer || (state === "verified" ? status.release : undefined)} /> : null}
    </section>
  );
}
