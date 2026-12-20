import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import qrcode from "qrcode-generator";
import { api, formatApiError } from "../../core/api";
import {
  checkNativeAppUpdate, getClusterRuntimeInfo, getNativeAppStatus, installNativeAppUpdate, installNativeUnrealPlugin, listNativeUnrealProjects,
  removeNativeUnrealPlugin, revealNativeUnrealPlugin, revealNativeApp, setNativeUnrealAutoUpdate,
  type ClusterDesktopAppStatus, type ClusterUnrealProject,
} from "../../core/desktop";
import { ToolPageHeader } from "../../components/ToolPageHeader";
import { ClusterButton, ClusterLinkButton } from "../../components/ClusterButton";
import { ClusterIcon } from "../../components/ClusterIcon";
import { ClusterTextInput } from "../../components/ClusterTextInput";
import { ClusterToggle } from "../../components/ClusterToggle";
import { ResourceIdentityMark } from "../../components/ResourceIdentityMark";
import { confirmCluster } from "../../components/cluster-dialog-service";
import "./downloads.css";

type Expected = { exists: boolean; value?: unknown };
type Downloads = {
  serverVersion: string;
  desktop: { version: string; installerUrl: string; portableUrl: string; releaseUrl: string } | null;
  ios: { testflightUrl: string | null };
  canManage: boolean;
  expectedSettings?: { iosTestflightUrl: Expected };
};
type Tone = "ok" | "accent" | "warn" | "muted";
const TESTFLIGHT_LINK = /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9]{4,32}$/;

function Status({ tone, children, title }: { tone: Tone; children: ReactNode; title?: string }) {
  return <span className="dl-status" data-tone={tone} title={title}><i aria-hidden="true" />{children}</span>;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function Row({ art, name, tag, facts, status, actions, children }: { art: ReactNode; name: string; tag?: string; facts?: ReactNode; status?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return <li className="dl-item">
    <div className="dl-item__head">
      <span className="dl-item__art" aria-hidden="true">{art}</span>
      <div className="dl-item__main">
        <div className="dl-item__title"><strong>{name}</strong>{tag ? <span className="dl-tag">{tag}</span> : null}</div>
        {facts ? <dl className="dl-facts">{facts}</dl> : null}
      </div>
      {status ? <div className="dl-item__status">{status}</div> : null}
      {actions ? <div className="dl-item__actions">{actions}</div> : null}
    </div>
    {children}
  </li>;
}

function qrMarkup(text: string) {
  const code = qrcode(0, "M");
  code.addData(text);
  code.make();
  return code.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
}

const pluginStatus: Record<ClusterUnrealProject["plugin"]["state"], [Tone, string]> = {
  "not-installed": ["muted", "Not installed"],
  current: ["ok", "Up to date"],
  "update-available": ["accent", "Update ready"],
  unmanaged: ["muted", "Added by your team"],
};

/** Library → Downloads: Cluster's apps and plugins, their versions, where they live and whether they're current. */
export function DownloadsPage() {
  const desktopHost = useMemo(() => getClusterRuntimeInfo().kind === "desktop", []);
  const [data, setData] = useState<Downloads | null>(null);
  const [error, setError] = useState("");
  const [app, setApp] = useState<ClusterDesktopAppStatus | null>(null);
  const [unreal, setUnreal] = useState<{ projects: ClusterUnrealProject[]; bundled: string } | null>(null);
  const [unrealError, setUnrealError] = useState("");
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState("");
  const [linkError, setLinkError] = useState("");
  const poll = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadServer = useCallback(async () => {
    try {
      const next = await api<Downloads>("/api/downloads");
      setData(next);
      setLink(next.ios.testflightUrl || "");
      setError("");
    } catch (err) { setError(formatApiError(err)); }
  }, []);
  const loadUnreal = useCallback(async () => {
    try { setUnreal(await listNativeUnrealProjects()); setUnrealError(""); }
    catch (err) { setUnrealError(err instanceof Error ? err.message : String(err)); }
  }, []);
  useEffect(() => {
    void loadServer();
    if (!desktopHost) return;
    void getNativeAppStatus().then(setApp).catch(() => undefined);
    void loadUnreal();
  }, [desktopHost, loadServer, loadUnreal]);
  // Installs and removals run in the background; follow them until they finish.
  const working = Boolean(unreal?.projects.some((project) => project.operationId));
  useEffect(() => {
    if (!working) return;
    poll.current = setTimeout(() => void loadUnreal(), 1500);
    return () => { if (poll.current) clearTimeout(poll.current); };
  }, [working, unreal, loadUnreal]);

  async function run(key: string, action: () => Promise<unknown>) {
    setBusy(key);
    try { await action(); } catch (err) { setUnrealError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(""); }
  }

  async function checkForUpdates() {
    setBusy("check");
    try { setApp(await checkNativeAppUpdate()); } catch { /* the status keeps the last answer */ }
    finally { setBusy(""); }
  }

  async function saveLink(next: string | null) {
    if (!data?.expectedSettings) return;
    if (next && !TESTFLIGHT_LINK.test(next)) { setLinkError("Use a public TestFlight link: https://testflight.apple.com/join/…"); return; }
    setBusy("ios");
    try {
      await api("/api/downloads/ios", { method: "PUT", body: JSON.stringify({ testflightUrl: next, expectedSettings: data.expectedSettings }) });
      setLinkError("");
      await loadServer();
    } catch (err) { setLinkError(formatApiError(err)); }
    finally { setBusy(""); }
  }

  const latest = app?.update?.version || data?.desktop?.version || null;
  const desktopStatus = !desktopHost ? null
    : !app ? null
    : app.kind === "development" ? <Status tone="muted">Development build</Status>
    : app.update ? <Status tone="accent">Update ready</Status>
    : app.checking || busy === "check" ? <Status tone="muted">Checking…</Status>
    : app.error ? <Status tone="warn" title={app.error}>Can't check</Status>
    : <Status tone="ok" title={app.checkedAt ? `Checked ${new Date(app.checkedAt).toLocaleString()}` : undefined}>Up to date</Status>;

  return <main className="dl" aria-label="Downloads">
    <ToolPageHeader title="Downloads" icon="download" actions={desktopHost && app?.updates
      ? <ClusterButton size="compact" variant="secondary" onClick={() => void checkForUpdates()} busy={busy === "check"} busyLabel="Checking…"><ClusterIcon name="refresh" />Check for updates</ClusterButton>
      : null} />
    {error ? <p className="dl-error" role="alert">{error}</p> : null}
    <ul className="dl-list">
      <Row
        art={<ResourceIdentityMark iconId="icon:tabler:device-desktop" label="Cluster Desktop" />}
        name="Cluster Desktop"
        tag="Windows"
        facts={<>
          {desktopHost && app?.version ? <Fact label="Installed">{app.version}</Fact> : null}
          {latest ? <Fact label="Latest">{latest}</Fact> : null}
          {desktopHost && app ? <Fact label="Location">
            <button type="button" className="dl-path" onClick={() => void revealNativeApp()} title="Show in Explorer"><ClusterIcon name="folder" />{app.location}</button>
          </Fact> : null}
        </>}
        status={desktopStatus}
        actions={desktopHost
          ? app?.update ? <ClusterButton size="compact" variant="primary" onClick={() => void installNativeAppUpdate()}>Restart to update</ClusterButton> : null
          : data?.desktop ? <>
            <ClusterLinkButton size="compact" variant="primary" href={data.desktop.installerUrl}><ClusterIcon name="download" />Installer</ClusterLinkButton>
            <ClusterLinkButton size="compact" variant="secondary" href={data.desktop.portableUrl}>Portable ZIP</ClusterLinkButton>
          </> : data ? <Status tone="muted">No release for {data.serverVersion}</Status> : null}
      />

      <Row
        art={<ResourceIdentityMark iconId="icon:simple-icons:unrealengine" label="Unreal Engine" />}
        name="Unreal plugin"
        tag="Comes with Desktop"
        facts={unreal?.bundled ? <Fact label="Version">{unreal.bundled}</Fact> : null}
        status={desktopHost ? null : <Status tone="muted">Needs Cluster Desktop</Status>}
      >
        {desktopHost ? <div className="dl-sub">
          {unrealError ? <p className="dl-error" role="alert">{unrealError}</p> : null}
          {unreal && !unreal.projects.length ? <p className="dl-empty">No Unreal projects in your trusted repositories.</p> : null}
          {unreal?.projects.length ? <table className="dl-table">
            <thead><tr><th>Project</th><th>Engine</th><th>Installed</th><th>Location</th><th>Status</th><th>Auto-update</th><th aria-label="Actions" /></tr></thead>
            <tbody>{unreal.projects.map((project) => {
              const key = `${project.repositoryId}|${project.project}`;
              const [tone, label] = pluginStatus[project.plugin.state];
              const installed = Boolean(project.plugin.installed);
              const managed = project.plugin.managed;
              return <tr key={key}>
                <td><strong>{project.name}</strong><small>{project.repositoryName || project.repositoryId}</small></td>
                <td>{project.engine.version || project.engine.association || "—"}{project.engine.found ? null : <small>Not found here</small>}</td>
                <td>{project.plugin.installed || "—"}</td>
                <td>{installed
                  ? <button type="button" className="dl-path" onClick={() => void revealNativeUnrealPlugin(project)} title="Show in Explorer"><ClusterIcon name="folder" />{project.pluginFolder}</button>
                  : <span className="dl-muted">{project.pluginFolder}</span>}</td>
                <td>{project.operationId
                  ? <Status tone="muted" title={project.editorOpen ? "Close Unreal Editor to finish." : undefined}>{project.editorOpen ? "Waiting for Unreal" : "Working…"}</Status>
                  : project.plugin.autoInstallError ? <Status tone="warn" title={project.plugin.autoInstallError}>Install failed</Status>
                  : <Status tone={tone}>{label}</Status>}</td>
                <td>{managed ? <ClusterToggle checked={project.plugin.autoUpdate} aria-label={`Keep the plugin in ${project.name} up to date`}
                  disabled={busy === key} onCheckedChange={(on) => void run(key, async () => { await setNativeUnrealAutoUpdate(project, on); await loadUnreal(); })} /> : <span className="dl-muted">—</span>}</td>
                <td className="dl-table__actions">
                  {!project.operationId && (project.plugin.state === "not-installed" || project.plugin.state === "update-available")
                    ? <ClusterButton size="compact" variant={project.plugin.state === "update-available" ? "primary" : "secondary"} busy={busy === key}
                      onClick={() => void run(key, async () => { await installNativeUnrealPlugin(project); await loadUnreal(); })}>{project.plugin.state === "update-available" ? "Update" : "Install"}</ClusterButton>
                    : null}
                  {!project.operationId && managed && installed
                    ? <ClusterButton size="compact" variant="quiet" busy={busy === key} onClick={() => void run(key, async () => {
                      if (!await confirmCluster({ title: `Remove the plugin from ${project.name}?`, message: "Cluster won't add it back on its own.", confirmLabel: "Remove", tone: "danger" })) return;
                      await removeNativeUnrealPlugin(project);
                      await loadUnreal();
                    })}>Remove</ClusterButton>
                    : null}
                </td>
              </tr>;
            })}</tbody>
          </table> : null}
        </div> : null}
      </Row>

      <Row
        art={<ResourceIdentityMark iconId="icon:simple-icons:apple" label="iPhone" />}
        name="Cluster for iPhone"
        tag="TestFlight"
        status={data && !data.ios.testflightUrl && !data.canManage ? <Status tone="muted">Not available yet</Status> : null}
        actions={data?.ios.testflightUrl ? <ClusterLinkButton size="compact" variant="primary" href={data.ios.testflightUrl} target="_blank" rel="noreferrer">Open TestFlight</ClusterLinkButton> : null}
      >
        {data?.ios.testflightUrl || data?.canManage ? <div className="dl-sub dl-ios">
          {data.ios.testflightUrl ? <span className="dl-qr" role="img" aria-label="QR code for the TestFlight link" dangerouslySetInnerHTML={{ __html: qrMarkup(data.ios.testflightUrl) }} /> : null}
          {data.canManage ? <form className="dl-ios__form" onSubmit={(event) => { event.preventDefault(); void saveLink(link.trim() || null); }}>
            <ClusterTextInput value={link} onChange={(event) => setLink(event.target.value)} placeholder="https://testflight.apple.com/join/…" aria-label="Public TestFlight link" />
            <ClusterButton size="compact" type="submit" variant="secondary" busy={busy === "ios"} disabled={(link.trim() || null) === data.ios.testflightUrl}>Save</ClusterButton>
            {linkError ? <p className="dl-error" role="alert">{linkError}</p> : null}
          </form> : null}
        </div> : null}
      </Row>
    </ul>
  </main>;
}
