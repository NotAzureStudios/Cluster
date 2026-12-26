import { useEffect, useMemo, useState } from "react";
import { api } from "../../core/api";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { LineChart } from "../../components/ClusterCharts";
import { SettingsStateChip } from "../../components/SettingsStateChip";
import { formatBytes, SpaceMeter } from "../../components/SpaceMeter";
import { formatRelativeTime } from "../../core/format";
import "./storage-locations.css";

type Point = { at: number; cpu: number; memory: number; disk: number | null; people: number };
type Range = "day" | "week" | "month";
type Work = { running: Array<{ key: string; label: string; progress: number | null; startedAt: string | null }>; queued: number; pausedUntil: string | null };
type Drive = { name: string; state: "ok" | "warn" | "bad"; problem?: string; sizeBytes?: number; temperatureC?: number; wearPercent?: number };
type Pc = { state: string; drives: Drive[]; restartSince: string | null; power: { onBattery: boolean; percent: number } | null };

const percent = (value: number) => `${Math.round(value)}%`;
const time = (value: string) => new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const stamp = (at: number, range: Range) => range === "day" ? new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : new Date(at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
const STEP: Record<Range, number> = { day: 5 * 60_000, week: 3_600_000, month: 3_600_000 };

/** Points at an even pace, with a hole where Cluster wasn't running. */
function evenly(points: Point[], range: Range) {
  if (points.length < 2) return points.map((point) => ({ at: point.at, point: point as Point | null }));
  const step = STEP[range], first = points[0].at, last = points[points.length - 1].at;
  const known = new Map(points.map((point) => [Math.round((point.at - first) / step), point]));
  return Array.from({ length: Math.round((last - first) / step) + 1 }, (_, index) => ({ at: first + index * step, point: known.get(index) ?? null }));
}

/** What the server is doing, how the PC is, and how busy it's been. */
export function ServerNowPanel() {
  const [range, setRange] = useState<Range>("day");
  const [points, setPoints] = useState<Point[] | null>(null);
  const [work, setWork] = useState<Work | null>(null);
  const [pc, setPc] = useState<Pc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let gone = false;
    const load = () => api<{ points: Point[] }>(`/api/admin/server-history?range=${range}`).then((value) => { if (!gone) setPoints(value.points); }).catch(() => { if (!gone) setPoints([]); });
    void load();
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 5 * 60_000);
    return () => { gone = true; window.clearInterval(timer); };
  }, [range]);
  useEffect(() => {
    let gone = false;
    const load = () => api<{ work: Work }>("/api/admin/server-work").then((value) => { if (!gone) setWork(value.work); }).catch(() => undefined);
    void load();
    void api<{ overview: { pc: Pc } }>("/api/admin/server-overview").then((value) => { if (!gone) setPc(value.overview.pc); }).catch(() => undefined);
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => { gone = true; window.clearInterval(timer); };
  }, []);

  async function pause(minutes: number) {
    setBusy(true); setError("");
    try { setWork((await api<{ work: Work }>(minutes ? "/api/admin/server-work/pause" : "/api/admin/server-work/resume", { method: "POST", body: JSON.stringify(minutes ? { minutes } : {}) })).work); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "That didn't work."); }
    finally { setBusy(false); }
  }

  const even = useMemo(() => evenly(points ?? [], range), [points, range]);
  const labels = even.map(({ at }) => stamp(at, range));
  const series = (read: (point: Point) => number | null) => even.map(({ point }) => point ? read(point) : null);
  const latest = points?.[points.length - 1];

  return <div className="sl-stack">
    <div className="sl-stack sl-pair">
      <section className="panel server-config-group-v238 sl" aria-label="Working on">
        <div className="server-config-group-head-v238">
          <h2>Working on</h2>
          {work?.pausedUntil ? <SettingsStateChip tone="warning">Paused until {time(work.pausedUntil)}</SettingsStateChip> : work?.queued ? <span>{work.queued} waiting</span> : null}
        </div>
        {work?.running.length ? <ul className="sl-locations">{work.running.map((item) => <li key={item.key}>
          <div className="sl-row-head"><strong>{item.label}</strong><span>{[item.progress != null ? `${item.progress}%` : "", item.startedAt ? formatRelativeTime(item.startedAt) : ""].filter(Boolean).join(" · ")}</span></div>
          {item.progress != null ? <SpaceMeter usedBytes={item.progress} totalBytes={100} tone="accent" /> : null}
        </li>)}</ul> : <p className="sl-muted">{work ? "Nothing in the background." : "Checking…"}</p>}
        <div className="button-row compact">
          {work?.pausedUntil ? <ClusterButton size="compact" variant="primary" disabled={busy} onClick={() => void pause(0)}>Resume</ClusterButton>
            : <><ClusterButton size="compact" variant="secondary" disabled={busy || !work} title="Conversions, previews and syncing wait. What's running finishes." onClick={() => void pause(60)}>Pause for an hour</ClusterButton>
              <ClusterButton size="compact" variant="quiet" disabled={busy || !work} onClick={() => void pause(240)}>4 hours</ClusterButton></>}
        </div>
        {error ? <p className="sl-error" role="alert">{error}</p> : null}
      </section>

      <section className="panel server-config-group-v238 sl" aria-label="This PC">
        <div className="server-config-group-head-v238">
          <h2>This PC</h2>
          {pc ? <SettingsStateChip tone={pc.state === "ok" ? "success" : pc.state === "warn" ? "warning" : "neutral"}>{pc.state === "ok" ? "Healthy" : pc.state === "warn" ? "Needs a look" : "Not checked"}</SettingsStateChip> : null}
        </div>
        {pc?.drives.length ? <ul className="sl-locations">{pc.drives.map((drive) => <li key={drive.name}>
          <div className="sl-row-head"><strong>{drive.name}</strong><span>{[drive.sizeBytes ? formatBytes(drive.sizeBytes) : "", drive.temperatureC ? `${drive.temperatureC} °C` : "", drive.wearPercent ? `${drive.wearPercent}% worn` : ""].filter(Boolean).join(" · ")}</span></div>
          {drive.state !== "ok" ? <p className={drive.state === "bad" ? "sl-error" : "sl-warn"}>This drive {drive.problem}.</p> : null}
        </li>)}</ul> : <p className="sl-muted">Drives are checked every hour on an installed Windows server.</p>}
        {pc?.restartSince ? <p className="sl-warn">Windows is waiting to restart, since {formatRelativeTime(pc.restartSince)}.</p> : null}
        {pc?.power ? <p className={pc.power.onBattery ? "sl-warn" : "sl-muted"}>{pc.power.onBattery ? "Power is out. " : ""}Battery {pc.power.percent}%. Cluster stops itself at 20%.</p> : null}
      </section>
    </div>

    <section className="panel server-config-group-v238 sl" aria-label="How busy it's been">
      <div className="server-config-group-head-v238">
        <h2>How busy it's been</h2>
        <ClusterSegmentedControl label="Range" value={range} onChange={(value) => setRange(value as Range)} options={[{ value: "day", label: "Day" }, { value: "week", label: "Week" }, { value: "month", label: "Month" }]} />
      </div>
      {even.length < 2 ? <p className="sl-muted">{points ? "The graphs fill in as Cluster runs." : "Loading…"}</p> : <div className="sl-charts">
        {([["Processor", "cpu", percent, (point: Point) => point.cpu], ["Memory", "memory", percent, (point: Point) => point.memory], ["Drive used", "disk", percent, (point: Point) => point.disk], ["People online", "people", (value: number) => String(Math.round(value)), (point: Point) => point.people]] as const).map(([label, key, format, read], index) => {
          const now = latest ? read(latest) : null;
          return <figure key={key}><figcaption><span>{label}</span><b>{now == null ? "—" : format(now)}</b></figcaption>
            <LineChart size="small" labels={labels} lines={[{ key, label, color: `var(--cl-series-${index + 1})`, values: series(read) }]} format={format} label={label} /></figure>;
        })}
      </div>}
    </section>
  </div>;
}
