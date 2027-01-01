import { useMemo } from "react";
import { ClusterNativeSelect } from "./ClusterNativeControls";

export function deviceTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; }
}

/** Minutes ahead of UTC today, so a zone in summer time says so. */
function offset(zone: string, now: Date) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" }).formatToParts(now).find((part) => part.type === "timeZoneName")?.value || "";
  const [, sign, hours, minutes] = /GMT([+-])(\d+):(\d+)/.exec(name) || [];
  return sign ? (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) : 0;
}
const clock = (minutes: number) => minutes ? `UTC${minutes < 0 ? "−" : "+"}${Math.floor(Math.abs(minutes) / 60)}${minutes % 60 ? `:${String(Math.abs(minutes) % 60).padStart(2, "0")}` : ""}` : "UTC";
const city = (zone: string) => zone.split("/").slice(1).reverse().join(", ").replace(/_/g, " ");

/** Every time zone, by part of the world. Typing a city's name jumps to it. */
export function TimeZoneSelect({ value, onChange, disabled }: { value: string; onChange: (zone: string) => void; disabled?: boolean }) {
  const regions = useMemo(() => {
    const now = new Date(), found = new Map<string, Array<{ zone: string; label: string }>>();
    for (const zone of new Set([...Intl.supportedValuesOf("timeZone"), ...(value.includes("/") ? [value] : [])])) {
      if (!zone.includes("/") || zone.startsWith("Etc/")) continue;
      const region = zone.split("/")[0]!;
      found.set(region, [...(found.get(region) || []), { zone, label: `${city(zone)} (${clock(offset(zone, now))})` }]);
    }
    return [...found].map(([region, zones]) => ({ region, zones: zones.sort((a, b) => a.label.localeCompare(b.label)) }));
  }, [value]);
  return <ClusterNativeSelect value={value} onChange={(event) => onChange(event.target.value)} disabled={disabled}>
    <option value="">Select…</option><option value="UTC">UTC</option>
    {regions.map(({ region, zones }) => <optgroup key={region} label={region}>{zones.map(({ zone, label }) => <option key={zone} value={zone}>{label}</option>)}</optgroup>)}
  </ClusterNativeSelect>;
}
