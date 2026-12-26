import { ClusterInput } from "../../components/ClusterNativeControls";
import { ClusterTimezoneSelect } from "../../components/ClusterTimezoneSelect";
import { ClusterSelect } from "../../components/ClusterSelect";
import { ClusterSettingsRow } from "../../components/ClusterSettingsPrimitives";
import { ClusterToggle } from "../../components/ClusterToggle";
import type { Settings } from "../application/application-models";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const LENGTHS = [[30, "30 minutes"], [60, "1 hour"], [120, "2 hours"], [180, "3 hours"], [240, "4 hours"]] as const;

/** When updates install. Off a schedule of its own, that's every night at 3 AM studio time. */
export function ServerUpdateSchedule({ settings, patch }: { settings: Settings; patch: (key: keyof Settings, value: unknown) => void }) {
  const auto = settings.serverAutoUpdate !== false, own = settings.maintenanceWindowEnabled === true;
  const picked = new Set((settings.maintenanceWindowDaysCsv || "Sun").split(",").map((day) => day.trim()));
  const length = settings.maintenanceWindowDurationMinutes || 60;
  function toggleDay(day: string) {
    const next = DAYS.filter((item) => item === day ? !picked.has(item) : picked.has(item));
    if (next.length) patch("maintenanceWindowDaysCsv", next.join(", "));
  }
  return <section className="panel server-schedule" aria-label="When updates install">
    <ClusterSettingsRow label="Install updates automatically" description={auto ? "Waits while people are working, for up to three nights." : "Updates still download. You choose when they install."}>
      <ClusterToggle checked={auto} aria-label="Install updates automatically" onCheckedChange={(on) => patch("serverAutoUpdate", on)} />
    </ClusterSettingsRow>
    {auto ? <ClusterSettingsRow label="Choose the time" description={own ? undefined : "Every night at 3:00 AM, studio time."}>
      <ClusterToggle checked={own} aria-label="Choose the time" onCheckedChange={(on) => patch("maintenanceWindowEnabled", on)} />
    </ClusterSettingsRow> : null}
    {auto && own ? <div className="server-schedule__when">
      <div className="server-schedule__days" role="group" aria-label="Days">{DAYS.map((day) => <button key={day} type="button" aria-pressed={picked.has(day)} onClick={() => toggleDay(day)}>{day}</button>)}</div>
      <label><span>From</span><ClusterInput type="time" value={settings.maintenanceWindowStart || "03:00"} onChange={(event) => { if (event.target.value) patch("maintenanceWindowStart", event.target.value); }} /></label>
      <label><span>For</span><ClusterSelect ariaLabel="Length" value={String(length)} onChange={(value) => patch("maintenanceWindowDurationMinutes", Number(value))}
        options={[...LENGTHS.map(([value, label]) => ({ value: String(value), label })), ...(LENGTHS.some(([value]) => value === length) ? [] : [{ value: String(length), label: `${length} minutes` }])]} /></label>
      <label><span>Time zone</span><ClusterTimezoneSelect value={settings.maintenanceWindowTimezone || "America/New_York"} onChange={(value) => patch("maintenanceWindowTimezone", value)} /></label>
    </div> : null}
  </section>;
}
