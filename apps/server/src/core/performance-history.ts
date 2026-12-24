/**
 * The last day of server speed, a point every five minutes, kept in memory:
 * enough to see when things got slow without a table of samples. It starts
 * over when the server does.
 */
export type PerformancePoint = { at: number; requestP95Ms: number | null; databaseP95Ms: number | null; requests: number };
const EVERY_MS = 5 * 60_000;
const KEEP = 288;

const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function createPerformanceHistory(read: () => { requestP95Ms?: number | null; databaseP95Ms?: number | null; totalRequests?: number }, now: () => number = Date.now) {
  const points: PerformancePoint[] = [];
  let seen = 0;
  const reading = () => {
    const { requestP95Ms, databaseP95Ms, totalRequests = 0 } = read();
    return { total: totalRequests, point: { at: now(), requestP95Ms: finite(requestP95Ms), databaseP95Ms: finite(databaseP95Ms), requests: Math.max(0, totalRequests - seen) } };
  };
  function sample() {
    const { total, point } = reading();
    points.push(point);
    seen = total;
    if (points.length > KEEP) points.shift();
  }
  const timer = setInterval(() => { try { sample(); } catch { /* A missed point is a gap. */ } }, EVERY_MS);
  timer.unref();
  return {
    sample,
    /** What was sampled, ending on this moment. */
    points: () => [...points, reading().point],
    stop: () => clearInterval(timer),
  };
}
