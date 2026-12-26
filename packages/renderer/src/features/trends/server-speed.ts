import type { GappedLine } from "../../components/ClusterCharts";

export type PerformancePoint = { at: number; requestP95Ms: number | null; databaseP95Ms: number | null; requests: number };
/** What was asked for, in words: "/api/youtube/channels/:id/analytics" is "youtube channels analytics". */
export const routeWords = (route: string) => route.split("/").filter((part) => part && part !== "api" && !part.startsWith(":")).join(" ").replace(/-/g, " ") || route;
export type RecentSpeed = { p95Ms: number | null; slowest: Array<{ route: string; p95Ms: number; count: number }> };
export const slowestLine = (recent?: RecentSpeed) => recent?.slowest.length ? `Slowest: ${recent.slowest.map((item) => `${routeWords(item.route)} ${speedLabel(item.p95Ms)}`).join(", ")}` : null;
export const speedLabel = (ms: number) => ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
export const performanceLines = (points: PerformancePoint[]): GappedLine[] => [
  { key: "requests", label: "Requests", color: "var(--cl-series-1)", values: points.map((point) => point.requestP95Ms) },
  { key: "database", label: "Database", color: "var(--cl-series-2)", values: points.map((point) => point.databaseP95Ms) },
];
