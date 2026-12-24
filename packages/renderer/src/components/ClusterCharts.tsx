import { useMemo, useState, type PointerEvent, type ReactNode } from "react";
import "./cluster-charts.css";

/* Cluster's charts. The same thing keeps its color on every chart it's on, a
   chart draws at most eight colors, and anything past that is "Other". */
export const compact = (value: number) => Intl.NumberFormat(undefined, { notation: value >= 10_000 ? "compact" : "standard", maximumFractionDigits: 1 }).format(value);
export const seriesColor = (index: number) => `var(--cl-series-${(index % 8) + 1})`;
export const OTHER_COLOR = "var(--cl-series-other)";
/** Percent change, or null when there's nothing to compare with. */
export const change = (now: number, before: number | null | undefined) => before ? Math.round(((now - before) / Math.abs(before)) * 100) : null;

export type Line = { key: string; label: string; color: string; values: number[] };
/** A line with holes where nothing was measured. */
export type GappedLine = Omit<Line, "values"> & { values: Array<number | null> };
type Unit = "day" | "week" | "month";
export const dayLabel = (day: string, unit: Unit = "day") => {
  const date = new Date(`${day}T12:00:00`);
  if (unit === "month") return date.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  return `${unit === "week" ? "Week of " : ""}${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
};

const W = 1000, H = 240;
/** A round number at or above the peak whose half is round too, so both grid lines read cleanly. */
export const ceiling = (peak: number) => { if (peak <= 0) return 2; const unit = 10 ** Math.floor(Math.log10(peak)); const top = [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map((step) => step * unit).find((step) => step >= peak)!; return top < 10 && top % 2 === 1 ? top + 1 : top; };

function Frame({ max, labels, lines, hover, onHover, tip, format, children, label, size = "full" }: {
  max: number; labels: string[]; lines: GappedLine[]; hover: number | null; onHover: (index: number | null) => void; tip: ReactNode; format: (value: number) => string; children: ReactNode; label: string; size?: "full" | "small";
}) {
  const count = labels.length;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onHover(Math.max(0, Math.min(count - 1, Math.round(((event.clientX - box.left) / box.width) * (count - 1)))));
  };
  const ticks = count > 1 ? [...new Set([0, 1, 2, 3, 4].map((step) => Math.round((step / 4) * (count - 1))))] : [0];
  const at = hover == null || count < 2 ? 0 : (hover / (count - 1)) * 100;
  return <div className="cl-chart" data-size={size}>
    <div className="cl-chart__y" aria-hidden="true">{[1, 0.5, 0].map((part) => <span key={part}>{format(max * part)}</span>)}</div>
    <div className="cl-chart__plot" onPointerMove={move} onPointerLeave={() => onHover(null)} role="img" aria-label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {[0, H / 2, H].map((y) => <line key={y} x1="0" x2={W} y1={y} y2={y} className="cl-chart__grid" />)}
        <g className="cl-chart__draw">{children}</g>
      </svg>
      {hover != null ? <><i className="cl-chart__cross" style={{ left: `${at}%` }} /><div className="cl-chart__tip" data-side={at > 60 ? "left" : "right"} style={{ left: `${at}%` }}>{tip}</div></> : null}
    </div>
    <div className="cl-chart__x" aria-hidden="true">{ticks.map((index) => <span key={index}>{labels[index]}</span>)}</div>
    <table className="cl-chart__table"><caption>{label}</caption><thead><tr><th />{lines.map((line) => <th key={line.key}>{line.label}</th>)}</tr></thead>
      <tbody>{labels.map((name, index) => <tr key={`${name}-${index}`}><th>{name}</th>{lines.map((line) => <td key={line.key}>{line.values[index] ?? ""}</td>)}</tr>)}</tbody></table>
  </div>;
}

const x = (index: number, count: number) => count < 2 ? 0 : (index / (count - 1)) * W;

/** Layers stacked in a fixed order, with a key that says how much each one is. */
export function StackedArea({ days, unit, lines, format = compact, label, size = "full", legend = true }: { days: string[]; unit: Unit; lines: Line[]; format?: (value: number) => string; label: string; size?: "full" | "small"; legend?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const { layers, max } = useMemo(() => {
    const base = new Array<number>(days.length).fill(0);
    const built = lines.map((line) => { const low = [...base]; line.values.forEach((value, index) => { base[index] += value; }); return { line, low, high: [...base] }; });
    return { layers: built, max: ceiling(Math.max(0, ...base)) };
  }, [days, lines]);
  const y = (value: number) => H - (value / max) * H;
  const sum = (line: Line) => line.values.reduce((total, value) => total + value, 0);
  const names = days.map((day) => dayLabel(day, unit));
  return <>
    <Frame max={max} labels={names} lines={lines} hover={hover} onHover={setHover} format={format} label={label} size={size}
      tip={hover == null ? null : <><b>{names[hover]}</b>{[...lines].reverse().filter((line) => line.values[hover]).map((line) => <span key={line.key}><i style={{ background: line.color }} />{line.label}<em>{format(line.values[hover])}</em></span>)}
        {lines.length > 1 ? <span className="cl-chart__total">Total<em>{format(lines.reduce((total, line) => total + line.values[hover], 0))}</em></span> : null}</>}>
      {layers.map(({ line, low, high }) => <g key={line.key} style={{ color: line.color }}>
        <path className="cl-chart__area" d={`${high.map((value, index) => `${index ? "L" : "M"}${x(index, days.length).toFixed(1)},${y(value).toFixed(1)}`).join(" ")} ${low.map((value, index) => `L${x(index, days.length).toFixed(1)},${y(value).toFixed(1)}`).reverse().join(" ")} Z`} />
        <path className="cl-chart__line" d={high.map((value, index) => `${index ? "L" : "M"}${x(index, days.length).toFixed(1)},${y(value).toFixed(1)}`).join(" ")} />
      </g>)}
    </Frame>
    {legend && lines.length > 1 ? <ul className="cl-chart__key">{lines.map((line) => <li key={line.key}><i style={{ background: line.color }} />{line.label}<b>{format(sum(line))}</b></li>)}</ul> : null}
  </>;
}

/** Lines on one scale. A missing value is a gap, never a zero. */
export function LineChart({ labels, lines, format = compact, label, size = "full", legend = false }: { labels: string[]; lines: GappedLine[]; format?: (value: number) => string; label: string; size?: "full" | "small"; legend?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = ceiling(Math.max(0, ...lines.flatMap((line) => line.values.filter((value): value is number => value != null))));
  const path = (values: Array<number | null>) => { let drawing = false; return values.map((value, index) => { if (value == null) { drawing = false; return ""; } const step = `${drawing ? "L" : "M"}${x(index, labels.length).toFixed(1)},${(H - (value / max) * H).toFixed(1)}`; drawing = true; return step; }).join(" "); };
  // A point with gaps either side has no line to be part of.
  const alone = (values: Array<number | null>, index: number) => values[index] != null && values[index - 1] == null && values[index + 1] == null;
  return <>
    <Frame max={max} labels={labels} lines={lines} hover={hover} onHover={setHover} format={format} label={label} size={size}
      tip={hover == null ? null : <><b>{labels[hover]}</b>{lines.filter((line) => line.values[hover] != null).sort((a, b) => b.values[hover]! - a.values[hover]!).map((line) => <span key={line.key}><i style={{ background: line.color }} />{line.label}<em>{format(line.values[hover]!)}</em></span>)}</>}>
      {lines.map((line) => <g key={line.key} style={{ color: line.color }}><path className="cl-chart__line" d={path(line.values)} />
        {line.values.map((value, index) => alone(line.values, index) ? <line key={index} className="cl-chart__point" x1={x(index, labels.length)} x2={x(index, labels.length)} y1={H - (value! / max) * H} y2={H - (value! / max) * H} /> : null)}</g>)}
    </Frame>
    {legend && lines.length > 1 ? <ul className="cl-chart__key">{lines.map((line) => <li key={line.key}><i style={{ background: line.color }} />{line.label}</li>)}</ul> : null}
  </>;
}

/** Change against the stretch before. More isn't always better: `good` says which way is. */
export function Delta({ now, before, good = "up", suffix = "" }: { now: number; before: number | null | undefined; good?: "up" | "down" | "none"; suffix?: string }) {
  const percent = change(now, before);
  if (percent == null) return null;
  const tone = !percent || good === "none" ? "flat" : (percent > 0) === (good === "up") ? "good" : "bad";
  return <span className="cl-delta" data-tone={tone}>{percent > 0 ? "▲" : percent < 0 ? "▼" : ""} {Math.abs(percent)}%{suffix}</span>;
}

export function Kpi({ label, value, children, detail }: { label: string; value: ReactNode; detail?: ReactNode; children?: ReactNode }) {
  return <div className="cl-kpi"><div><small>{label}</small><b>{value}</b>{typeof detail === "string" ? <span>{detail}</span> : detail}</div>{children}</div>;
}

/** What happened, as one sentence: the parts joined with commas and an "and". */
export function Headline({ parts }: { parts: ReactNode[] }) {
  if (!parts.length) return null;
  return <p className="cl-headline">{parts.map((part, index) => <span key={index}>{index ? (index === parts.length - 1 ? " and " : ", ") : ""}{part}</span>)}.</p>;
}

/** The shape of a number, small: no axes, and the number itself sits beside it. */
export function Sparkline({ values, className = "" }: { values: number[]; className?: string }) {
  if (values.length < 2 || !values.some(Boolean)) return null;
  const low = Math.min(...values), high = Math.max(...values), span = high - low || 1;
  const points = values.map((value, index) => `${((index / (values.length - 1)) * 100).toFixed(1)},${(28 - ((value - low) / span) * 24 - 2).toFixed(1)}`);
  return <svg className={`cl-spark ${className}`} viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><path d={`M${points.join(" L")}`} /></svg>;
}

/** A share of a whole. */
export function Ring({ percent }: { percent: number }) {
  const around = 2 * Math.PI * 15, part = Math.max(0, Math.min(100, percent)) / 100;
  return <svg className="cl-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" /><circle cx="18" cy="18" r="15" strokeDasharray={`${around * part} ${around}`} transform="rotate(-90 18 18)" /></svg>;
}

export type Hour = { at: string; views: number };
/** Views in each of the last 48 hours. */
export function HourBars({ hours }: { hours: Hour[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const peak = Math.max(1, ...hours.map((hour) => hour.views));
  const shown = hover == null ? null : hours[hover];
  const time = (value: string) => new Date(value).toLocaleString(undefined, { weekday: "short", hour: "numeric" });
  return <div className="cl-hours" onPointerLeave={() => setHover(null)}>
    <div role="img" aria-label="Views per hour, last 48 hours">{hours.map((hour, index) => <span key={hour.at} onPointerEnter={() => setHover(index)} data-on={index === hover || undefined}><i style={{ height: `${hour.views ? Math.max(3, (hour.views / peak) * 100) : 0}%` }} /></span>)}</div>
    <p><span>{shown ? time(shown.at) : "48 hours ago"}</span><b>{shown ? `${compact(shown.views)} view${shown.views === 1 ? "" : "s"}` : ""}</b><span>{shown ? "" : "Now"}</span></p>
  </div>;
}
