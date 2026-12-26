import { ToolPageHeader } from "../../components/ToolPageHeader";
import { DesktopWorkstationPanel } from "./DesktopWorkstationPanel";

/** Git and local tasks through the desktop app's engine. This PC's settings are in Settings → Desktop. */
export default function DesktopWorkspacePage() {
  return <section className="page">
    <ToolPageHeader eyebrow="Desktop" title="Local Git & tasks" />
    <DesktopWorkstationPanel />
  </section>;
}
