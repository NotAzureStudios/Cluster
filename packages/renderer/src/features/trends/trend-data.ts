import { useEffect, useState } from "react";
import { queryApi } from "../../core/api";
import { useVisibleRefresh } from "../../core/visible-refresh";
import { OTHER_COLOR, type Line } from "../../components/ClusterCharts";

export type TrendDays = "7" | "28" | "90" | "365";
export type Trend = { unit: "day" | "week" | "month"; days: string[]; lines: Array<{ key: string; label: string; color: string | null; slot: number | null; values: number[] }>; total: number; previous: number };
export type WorkTrend = Trend & { added: number[]; addedTotal: number; open: number[]; openNow: number };
export type HoursTrend = Trend & { canManage: boolean; scope: "me" | "studio"; capacityMinutes: number | null };
export type TicketTrend = Trend & { openNow: number; reply: { median: number | null; previous: number | null; answered: number; values: Array<number | null> } };

const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
export const trendPath = (kind: "work" | "hours" | "tickets", options: { days: TrendDays; projectId?: string | null; userId?: string | null; scope?: "me" | "studio"; by?: "project" | "person" }) => {
  const params = new URLSearchParams({ days: options.days, tz: zone() });
  for (const key of ["projectId", "userId", "scope", "by"] as const) if (options[key]) params.set(key, options[key]!);
  return `${kind === "work" ? "/api/trends/work" : kind === "hours" ? "/api/time/trend" : "/api/studio/tickets/trend"}?${params}`;
};

const TAGS: Record<string, string[]> = { "/api/trends/work": ["cards", "projects"], "/api/time/trend": ["time"], "/api/studio/tickets/trend": ["tickets"] };

/** Read something chartable and keep it fresh while it's on screen. Null path: nothing to read. */
export function useReading<T>(path: string | null, intervalMs = 5 * 60_000) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string }>({ path: null, data: null, error: "" });
  const read = async () => {
    if (!path) return;
    try { const data = await queryApi<T>(path, { staleMs: 60_000, maxAgeMs: 10 * 60_000, tags: TAGS[path.split("?")[0]] || [] }); setState({ path, data, error: "" }); }
    catch (cause) { setState((current) => ({ path, data: current.path === path ? current.data : null, error: cause instanceof Error ? cause.message : "Couldn't load." })); }
  };
  useEffect(() => { void read(); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  useVisibleRefresh(read, { intervalMs });
  const current = state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : "", loading: Boolean(path) && !(current && (state.data || state.error)), retry: () => void read() };
}

/** `per` turns the values into the unit on the axis, so its steps are round numbers. */
export const trendLines = (trend: Trend, per = 1): Line[] => trend.lines.map((line) => ({ key: line.key, label: line.label, values: per === 1 ? line.values : line.values.map((value) => value / per), color: line.color || (line.slot ? `var(--cl-series-${line.slot})` : OTHER_COLOR) }));
/** Everything together, for a small trend line. */
export const trendSum = (trend: Trend) => trend.days.map((_, index) => trend.lines.reduce((sum, line) => sum + line.values[index], 0));

export const hoursLabel = (minutes: number) => minutes < 60 ? `${Math.round(minutes)}m` : `${Intl.NumberFormat(undefined, { maximumFractionDigits: minutes < 600 ? 1 : 0 }).format(minutes / 60)}h`;
/** For charts drawn in hours. */
export const hourTick = (hours: number) => hoursLabel(hours * 60);
export const waitLabel = (minutes: number) => minutes < 60 ? `${Math.max(1, Math.round(minutes))} min` : minutes < 2880 ? `${Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(minutes / 60)} h` : `${Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(minutes / 1440)} days`;
export const PERIOD: Record<TrendDays, string> = { "7": "7 days", "28": "28 days", "90": "90 days", "365": "a year" };
