import { useState, type ReactNode } from "react";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { compact, dayLabel, Delta, Kpi, LineChart, Ring, Sparkline, StackedArea } from "../../components/ClusterCharts";
import { hourTick, hoursLabel, PERIOD, trendLines, trendPath, useReading, waitLabel, type HoursTrend, type TicketTrend, type TrendDays, type WorkTrend } from "./trend-data";
import "./trends.css";

const RANGES: Array<{ value: TrendDays; label: string }> = [{ value: "7", label: "7D" }, { value: "28", label: "28D" }, { value: "90", label: "90D" }, { value: "365", label: "1Y" }];

function Panel({ title, total, delta, controls, days, onDays, side, children }: { title: string; total: ReactNode; delta: ReactNode; controls?: ReactNode; days: TrendDays; onDays: (days: TrendDays) => void; side?: ReactNode; children: ReactNode }) {
  return <section className="trend" aria-label={title}>
    <div className="trend__chart">
      <header><div><small>{title}</small><p><b>{total}</b>{delta}</p></div><span>{controls}<ClusterSegmentedControl label="Period" value={days} onChange={onDays} options={RANGES} /></span></header>
      {children}
    </div>
    {side ? <div className="trend__side">{side}</div> : null}
  </section>;
}

/** Work finished, by project (or by board inside one), and how much is still open. */
export function WorkTrendPanel({ projectId }: { projectId?: string }) {
  const [days, setDays] = useState<TrendDays>("28");
  const [show, setShow] = useState<"done" | "open">("done");
  const { data } = useReading<WorkTrend>(trendPath("work", { days, projectId }));
  if (!data || (!data.total && !data.previous && !data.openNow && days === "28")) return null;
  const rate = data.total + data.openNow ? (data.total / (data.total + data.openNow)) * 100 : 0;
  return <Panel title="Finished" total={compact(data.total)} delta={<Delta now={data.total} before={data.previous} suffix={` vs the ${PERIOD[days]} before`} />} days={days} onDays={setDays}
    controls={<ClusterSegmentedControl label="Chart" value={show} onChange={setShow} options={[{ value: "done", label: "Finished" }, { value: "open", label: "Open" }]} />}
    side={<>
      <Kpi label="Open now" value={compact(data.openNow)}><Sparkline values={data.open} /></Kpi>
      <Kpi label="Added" value={compact(data.addedTotal)} detail={data.addedTotal > data.total ? `${compact(data.addedTotal - data.total)} more than finished` : "Keeping up"}><Sparkline values={data.added} /></Kpi>
      <Kpi label="Cleared" value={`${Math.round(rate)}%`} detail={`${compact(data.total)} of ${compact(data.total + data.openNow)}`}><Ring percent={rate} /></Kpi>
    </>}>
    {show === "open" ? <StackedArea key="open" days={data.days} unit={data.unit} label="Open work" lines={[{ key: "open", label: "Open", color: "var(--cl-series-1)", values: data.open }]} />
      : data.total ? <StackedArea key={`done-${days}`} days={data.days} unit={data.unit} label="Work finished" lines={trendLines(data)} /> : <p className="trend__empty">Nothing finished in {PERIOD[days]}.</p>}
  </Panel>;
}

/** Hours logged, by project; managers can see the studio, by project or by person. */
export function HoursTrendPanel({ userId, projectId, quiet = false }: { userId?: string; projectId?: string; quiet?: boolean }) {
  const [days, setDays] = useState<TrendDays>("28");
  const [scope, setScope] = useState<"me" | "studio">(projectId ? "studio" : "me");
  // Inside one project, the split that says something is who.
  const [by, setBy] = useState<"project" | "person">(projectId ? "person" : "project");
  const { data } = useReading<HoursTrend>(trendPath("hours", { days, projectId, userId, scope: userId ? "me" : scope, by }));
  if (!data || (quiet && !data.total && !data.previous && days === "28")) return null;
  const share = data.capacityMinutes ? (data.total / data.capacityMinutes) * 100 : null;
  const active = data.days.length ? data.total / Number(days) * 7 : 0;
  const top = [...data.lines].filter((line) => line.key !== "other").map((line) => ({ ...line, sum: line.values.reduce((all, value) => all + value, 0) })).sort((a, b) => b.sum - a.sum)[0];
  return <Panel title="Hours logged" total={hoursLabel(data.total)} delta={<Delta now={data.total} before={data.previous} good="none" suffix={` vs the ${PERIOD[days]} before`} />} days={days} onDays={setDays}
    controls={!userId && data.canManage ? <>
      {scope === "studio" && !projectId ? <ClusterSegmentedControl label="Split" value={by} onChange={setBy} options={[{ value: "project", label: "By project" }, { value: "person", label: "By person" }]} /> : null}
      <ClusterSegmentedControl label="Whose hours" value={scope} onChange={setScope} options={[{ value: "me", label: "Mine" }, { value: "studio", label: "Studio" }]} />
    </> : null}
    side={<>
      <Kpi label="A week" value={hoursLabel(active)} detail="On average" />
      {share != null ? <Kpi label="Of capacity" value={`${Math.round(share)}%`} detail={`${hoursLabel(data.capacityMinutes!)} available`}><Ring percent={share} /></Kpi> : null}
      {top ? <Kpi label={by === "person" && scope === "studio" ? "Most hours" : "Most time on"} value={<span className="trend__name" title={top.label}>{top.label}</span>} detail={`${hoursLabel(top.sum)}, ${Math.round((top.sum / Math.max(1, data.total)) * 100)}%`}><Sparkline values={top.values} /></Kpi> : null}
    </>}>
    {data.total ? <StackedArea key={`${scope}-${by}-${days}`} days={data.days} unit={data.unit} label="Hours logged" lines={trendLines(data, 60)} format={hourTick} /> : <p className="trend__empty">No hours logged in {PERIOD[days]}.</p>}
  </Panel>;
}

/** Tickets coming in by kind, and how long people wait for a first answer. */
export function TicketTrendPanel({ fallback }: { fallback: ReactNode }) {
  const [days, setDays] = useState<TrendDays>("28");
  const [show, setShow] = useState<"new" | "reply">("new");
  const { data } = useReading<TicketTrend>(trendPath("tickets", { days }));
  if (!data || (!data.total && !data.previous && !data.openNow && days === "28")) return fallback;
  const answered = data.total ? (data.reply.answered / data.total) * 100 : 0;
  return <Panel title="New tickets" total={compact(data.total)} delta={<Delta now={data.total} before={data.previous} good="none" suffix={` vs the ${PERIOD[days]} before`} />} days={days} onDays={setDays}
    controls={<ClusterSegmentedControl label="Chart" value={show} onChange={setShow} options={[{ value: "new", label: "New" }, { value: "reply", label: "Reply time" }]} />}
    side={<>
      <Kpi label="Open now" value={compact(data.openNow)} />
      <Kpi label="First reply" value={data.reply.median == null ? "—" : waitLabel(data.reply.median)} detail={data.reply.median != null && data.reply.previous != null ? <Delta now={data.reply.median} before={data.reply.previous} good="down" /> : "Typical wait"} />
      <Kpi label="Answered" value={data.total ? `${Math.round(answered)}%` : "—"} detail={`${data.reply.answered} of ${data.total}`}>{data.total ? <Ring percent={answered} /> : null}</Kpi>
    </>}>
    {show === "reply" ? data.reply.answered ? <LineChart key={`reply-${days}`} labels={data.days.map((day) => dayLabel(day, data.unit))} label="Typical wait for a first reply" format={waitLabel} lines={[{ key: "reply", label: "First reply", color: "var(--cl-series-1)", values: data.reply.values }]} /> : <p className="trend__empty">No replies in {PERIOD[days]}.</p>
      : data.total ? <StackedArea key={`new-${days}`} days={data.days} unit={data.unit} label="New tickets" lines={trendLines(data)} /> : <p className="trend__empty">No new tickets in {PERIOD[days]}.</p>}
  </Panel>;
}
