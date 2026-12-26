import { Kpi, LineChart } from "../../components/ClusterCharts";
import { performanceLines, slowestLine, speedLabel, type PerformancePoint, type RecentSpeed } from "./server-speed";
import { useReading } from "./trend-data";
import "./trends.css";

type Reading = { recent?: RecentSpeed; history?: PerformancePoint[]; runtime?: { requests?: { p95Ms?: number; errorRate?: number; total?: number } }; databaseQueries?: { p95Ms?: number; slowQueries?: number } };
const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** How fast the server has been answering, a point every five minutes since it last started. */
export function ServerSpeed() {
  const { data } = useReading<Reading>("/api/admin/operations/performance", 5 * 60_000);
  const points = data?.history || [];
  if (points.length < 2) return null;
  const requests = data?.runtime?.requests;
  return <section className="trend" aria-label="Response times">
    <div className="trend__chart">
      <header><div><small>95% of requests within</small><p><b>{data?.recent?.p95Ms == null ? "—" : speedLabel(data.recent.p95Ms)}</b></p></div></header>
      <LineChart labels={points.map((point) => timeOf(point.at))} lines={performanceLines(points)} format={speedLabel} label="Response times" legend />
      {slowestLine(data?.recent) ? <small className="muted">{slowestLine(data?.recent)}</small> : null}
    </div>
    <div className="trend__side">
      <Kpi label="Requests" value={(requests?.total || 0).toLocaleString()} detail="Recent" />
      <Kpi label="Errors" value={`${((requests?.errorRate || 0) * 100).toFixed(1)}%`} />
      <Kpi label="Slow queries" value={(data?.databaseQueries?.slowQueries || 0).toLocaleString()} />
    </div>
  </section>;
}
