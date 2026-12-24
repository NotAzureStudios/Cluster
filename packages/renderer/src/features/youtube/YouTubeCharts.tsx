import { useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { compact } from "./YouTubeInsights";

/* Channels' charts. A source keeps its color wherever it appears; anything
   without one of its own is part of "Other". */
const SOURCE_SLOT: Record<string, number> = { SUBSCRIBER: 1, RELATED_VIDEO: 2, YT_SEARCH: 3, EXT_URL: 4, SHORTS: 5, NO_LINK_OTHER: 6, YT_CHANNEL: 7, NOTIFICATION: 8 };
export const sourceColor = (source: unknown) => SOURCE_SLOT[String(source)] ? `var(--yt-s${SOURCE_SLOT[String(source)]})` : "var(--yt-other)";
export const seriesColor = (index: number) => `var(--yt-s${(index % 8) + 1})`;

export type Line = { key: string; label: string; color: string; values: number[] };
type Unit = "day" | "week" | "month";
export const dayLabel = (day: string, unit: Unit = "day") => {
  const date = new Date(`${day}T12:00:00`);
  if (unit === "month") return date.toLocaleDateString(undefined, { month: "short", year: "numeric" });
  return `${unit === "week" ? "Week of " : ""}${date.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
};

const W = 1000, H = 240;
/** A round number at or above the peak, so the top grid line reads cleanly. */
const ceiling = (peak: number) => { if (peak <= 0) return 1; const unit = 10 ** Math.floor(Math.log10(peak)); return [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map((step) => step * unit).find((step) => step >= peak)!; };

function Frame({ max, labels, lines, hover, onHover, tip, format, children, label }: {
  max: number; labels: string[]; lines: Line[]; hover: number | null; onHover: (index: number | null) => void; tip: ReactNode; format: (value: number) => string; children: ReactNode; label: string;
}) {
  const count = labels.length;
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    onHover(Math.max(0, Math.min(count - 1, Math.round(((event.clientX - box.left) / box.width) * (count - 1)))));
  };
  const ticks = count > 1 ? [...new Set([0, 1, 2, 3, 4].map((step) => Math.round((step / 4) * (count - 1))))] : [0];
  const at = hover == null || count < 2 ? 0 : (hover / (count - 1)) * 100;
  return <div className="ytc">
    <div className="ytc__y" aria-hidden="true">{[1, 0.5, 0].map((part) => <span key={part}>{format(max * part)}</span>)}</div>
    <div className="ytc__plot" onPointerMove={move} onPointerLeave={() => onHover(null)} role="img" aria-label={label}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {[0, H / 2, H].map((y) => <line key={y} x1="0" x2={W} y1={y} y2={y} className="ytc__grid" />)}
        <g className="ytc__draw">{children}</g>
      </svg>
      {hover != null ? <><i className="ytc__cross" style={{ left: `${at}%` }} /><div className="ytc__tip" data-side={at > 60 ? "left" : "right"} style={{ left: `${at}%` }}>{tip}</div></> : null}
    </div>
    <div className="ytc__x" aria-hidden="true">{ticks.map((index) => <span key={index}>{labels[index]}</span>)}</div>
    <table className="ytc__table"><caption>{label}</caption><thead><tr><th />{lines.map((line) => <th key={line.key}>{line.label}</th>)}</tr></thead>
      <tbody>{labels.map((name, index) => <tr key={`${name}-${index}`}><th>{name}</th>{lines.map((line) => <td key={line.key}>{line.values[index] ?? ""}</td>)}</tr>)}</tbody></table>
  </div>;
}

const x = (index: number, count: number) => count < 2 ? 0 : (index / (count - 1)) * W;

/** Layers stacked in a fixed order, with a key that says how much each one is. */
export function StackedArea({ days, unit, lines, format = compact, label }: { days: string[]; unit: Unit; lines: Line[]; format?: (value: number) => string; label: string }) {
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
    <Frame max={max} labels={names} lines={lines} hover={hover} onHover={setHover} format={format} label={label}
      tip={hover == null ? null : <><b>{names[hover]}</b>{[...lines].reverse().filter((line) => line.values[hover]).map((line) => <span key={line.key}><i style={{ background: line.color }} />{line.label}<em>{format(line.values[hover])}</em></span>)}
        {lines.length > 1 ? <span className="ytc__total">Total<em>{format(lines.reduce((total, line) => total + line.values[hover], 0))}</em></span> : null}</>}>
      {layers.map(({ line, low, high }) => <g key={line.key} style={{ color: line.color }}>
        <path className="ytc__area" d={`${high.map((value, index) => `${index ? "L" : "M"}${x(index, days.length).toFixed(1)},${y(value).toFixed(1)}`).join(" ")} ${low.map((value, index) => `L${x(index, days.length).toFixed(1)},${y(value).toFixed(1)}`).reverse().join(" ")} Z`} />
        <path className="ytc__line" d={high.map((value, index) => `${index ? "L" : "M"}${x(index, days.length).toFixed(1)},${y(value).toFixed(1)}`).join(" ")} />
      </g>)}
    </Frame>
    {lines.length > 1 ? <ul className="ytc__key">{lines.map((line) => <li key={line.key}><i style={{ background: line.color }} />{line.label}<b>{format(sum(line))}</b></li>)}</ul> : null}
  </>;
}

/** Running totals of several videos by days since they went up. Lines stop where the data does. */
export function CompareLines({ lines, days, label }: { lines: Line[]; days: number; label: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const longest = Math.min(days, Math.max(1, ...lines.map((line) => line.values.length)));
  const max = ceiling(Math.max(0, ...lines.flatMap((line) => line.values)));
  const names = Array.from({ length: longest }, (_, index) => `Day ${index + 1}`);
  return <Frame max={max} labels={names} lines={lines} hover={hover} onHover={setHover} format={compact} label={label}
    tip={hover == null ? null : <><b>{names[hover]}</b>{lines.filter((line) => line.values[hover] != null).sort((a, b) => b.values[hover] - a.values[hover]).map((line) => <span key={line.key}><i style={{ background: line.color }} />{line.label}<em>{compact(line.values[hover])}</em></span>)}</>}>
    {lines.map((line) => <path key={line.key} className="ytc__line" style={{ color: line.color }} d={line.values.slice(0, longest).map((value, index) => `${index ? "L" : "M"}${x(index, longest).toFixed(1)},${(H - (value / max) * H).toFixed(1)}`).join(" ")} />)}
  </Frame>;
}

/** The shape of a number, small: no axes, and the number itself sits beside it. */
export function Sparkline({ values, className = "" }: { values: number[]; className?: string }) {
  if (values.length < 2 || !values.some(Boolean)) return null;
  const low = Math.min(...values), high = Math.max(...values), span = high - low || 1;
  const points = values.map((value, index) => `${((index / (values.length - 1)) * 100).toFixed(1)},${(28 - ((value - low) / span) * 24 - 2).toFixed(1)}`);
  return <svg className={`ytc-spark ${className}`} viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"><path d={`M${points.join(" L")}`} /></svg>;
}

/** A share of a whole. */
export function Ring({ percent }: { percent: number }) {
  const around = 2 * Math.PI * 15, part = Math.max(0, Math.min(100, percent)) / 100;
  return <svg className="ytc-ring" viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15" /><circle cx="18" cy="18" r="15" strokeDasharray={`${around * part} ${around}`} transform="rotate(-90 18 18)" /></svg>;
}

export type Hour = { at: string; views: number };
/** Views in each of the last 48 hours. */
export function HourBars({ hours }: { hours: Hour[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const peak = Math.max(1, ...hours.map((hour) => hour.views));
  const shown = hover == null ? null : hours[hover];
  const time = (value: string) => new Date(value).toLocaleString(undefined, { weekday: "short", hour: "numeric" });
  return <div className="ytc-hours" onPointerLeave={() => setHover(null)}>
    <div role="img" aria-label="Views per hour, last 48 hours">{hours.map((hour, index) => <span key={hour.at} onPointerEnter={() => setHover(index)} data-on={index === hover || undefined}><i style={{ height: `${hour.views ? Math.max(3, (hour.views / peak) * 100) : 0}%` }} /></span>)}</div>
    <p><span>{shown ? time(shown.at) : "48 hours ago"}</span><b>{shown ? `${compact(shown.views)} view${shown.views === 1 ? "" : "s"}` : ""}</b><span>{shown ? "" : "Now"}</span></p>
  </div>;
}
