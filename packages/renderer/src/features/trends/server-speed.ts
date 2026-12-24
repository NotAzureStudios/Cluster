import type { GappedLine } from "../../components/ClusterCharts";

export type PerformancePoint = { at: number; requestP95Ms: number | null; databaseP95Ms: number | null; requests: number };
export const speedLabel = (ms: number) => ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
export const performanceLines = (points: PerformancePoint[]): GappedLine[] => [
  { key: "requests", label: "Requests", color: "var(--cl-series-1)", values: points.map((point) => point.requestP95Ms) },
  { key: "database", label: "Database", color: "var(--cl-series-2)", values: points.map((point) => point.databaseP95Ms) },
];
