/** Visual summaries of *loaded* authorized rows only. No network reads or inferred history. */
export function summarizeLoadedProjectHealth(rows: readonly { health: { tone: string }; completeness: number }[]) {
  const healthy = rows.filter((row) => row.health.tone === "good").length;
  const attention = rows.length - healthy;
  const finite = rows.map((row) => row.completeness).filter((value) => Number.isFinite(value));
  const averageReadiness = finite.length
    ? Math.round(finite.reduce((sum, value) => sum + Math.min(100, Math.max(0, value)), 0) / finite.length)
    : null;
  return { total: rows.length, healthy, attention, averageReadiness };
}
