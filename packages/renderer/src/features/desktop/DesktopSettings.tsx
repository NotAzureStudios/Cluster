import { useEffect, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterSettingsRow } from "../../components/ClusterSettingsPrimitives";
import { ClusterToggle } from "../../components/ClusterToggle";
import { getDesktopSettings, openNativeServerProfiles, setDesktopSettings, type DesktopSettings } from "../../core/desktop";

/** What the desktop app does on this PC. Kept by the app, so each PC has its own. */
export function DesktopSettingsPanel() {
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void getDesktopSettings().then(setSettings).catch(() => setError("Update Cluster Desktop to change these here.")); }, []);

  async function change(next: Parameters<typeof setDesktopSettings>[0]) {
    setError("");
    try { setSettings(await setDesktopSettings(next)); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "That didn't save."); }
  }

  if (!settings) return error ? <p className="muted" role="alert">{error}</p> : null;
  const { shortcuts } = settings;
  return <div className="settings-card-v092 span-2">
    <div className="settings-card-head-v092"><h3>This PC</h3><span>Saved on this PC only</span></div>
    {settings.startWithWindows !== null ? <ClusterSettingsRow label="Start with Windows" description="Opens in the tray.">
      <ClusterToggle checked={settings.startWithWindows} aria-label="Start with Windows" onCheckedChange={(on) => void change({ startWithWindows: on })} />
    </ClusterSettingsRow> : null}
    <ClusterSettingsRow label="Keep running when closed" description="Stays in the tray for notifications, transfers and the Library.">
      <ClusterToggle checked={!settings.quitOnClose} aria-label="Keep running when closed" onCheckedChange={(on) => void change({ quitOnClose: !on })} />
    </ClusterSettingsRow>
    {settings.notifications !== null ? <ClusterSettingsRow label="Windows notifications" description="When Cluster isn't in front.">
      <ClusterToggle checked={settings.notifications} aria-label="Windows notifications" onCheckedChange={(on) => void change({ notifications: on })} />
    </ClusterSettingsRow> : null}
    {shortcuts.supported ? <ClusterSettingsRow label="Shortcuts from anywhere" description={shortcuts.error || `Show Cluster ${shortcuts.showCluster} · Search ${shortcuts.commandPalette} · Create ${shortcuts.quickCreate}`}>
      <ClusterToggle checked={shortcuts.enabled} aria-label="Shortcuts from anywhere" onCheckedChange={(on) => void change({ shortcuts: on })} />
    </ClusterSettingsRow> : null}
    <ClusterSettingsRow label="Servers" description="Switch, add or remove.">
      <ClusterButton type="button" variant="secondary" size="compact" onClick={() => void openNativeServerProfiles()}>Open</ClusterButton>
    </ClusterSettingsRow>
    {error ? <p className="muted" role="alert">{error}</p> : null}
  </div>;
}
