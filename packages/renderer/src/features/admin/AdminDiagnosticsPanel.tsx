import { useEffect, useMemo, useState } from "react";
import { ClusterButton } from "../../components/ClusterButton";
import { ClusterEmptyState } from "../../components/ClusterEmptyState";
import { ClusterSegmentedControl } from "../../components/ClusterSegmentedControl";
import { api, apiErrorPresentation } from "../../core/api";
import "./admin-diagnostics.css";
import { ClusterSearchField } from "../../components/ClusterSearchField";
import { ErrorCodeReference } from "./ErrorCodeReference";

type View = "database" | "storage" | "recovery" | "services" | "api" | "errors";
const SOURCES: Record<Exclude<View, "api" | "errors">, { path: string; pick: (value: any) => unknown }> = {
  database: { path: "/api/admin/database/diagnostics", pick: (value) => ({ database: value.database, queries: value.queries }) },
  storage: { path: "/api/admin/storage/status", pick: (value) => value.storage },
  recovery: { path: "/api/admin/recovery/status", pick: (value) => ({ needsReview: value.requiresOperatorReview, lastRecovery: value.recoveryApply }) },
  services: { path: "/api/admin/architecture/domains", pick: (value) => ({ jobs: value.jobs, scale: value.scale, events: value.events, domains: value.architecture }) },
};

const label = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());
function scalar(value: unknown) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString() : value.toFixed(2);
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2}T/.test(text) ? new Date(text).toLocaleString() : text;
}

/** Read-only view of a nested status payload: values as rows, objects as groups. */
function Tree({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || typeof value !== "object") return <span>{scalar(value)}</span>;
  const entries = Array.isArray(value) ? value.slice(0, 50).map((item, index) => [String(index + 1), item] as const) : Object.entries(value as Record<string, unknown>);
  if (!entries.length) return <span className="muted">None</span>;
  const rows = entries.filter(([, item]) => item === null || typeof item !== "object");
  const groups = entries.filter(([, item]) => item !== null && typeof item === "object");
  return <div className="adx-tree">
    {rows.length ? <dl>{rows.map(([key, item]) => <div key={key}><dt>{label(key)}</dt><dd>{scalar(item)}</dd></div>)}</dl> : null}
    {groups.map(([key, item]) => depth >= 3
      ? <div key={key} className="adx-raw"><b>{label(key)}</b><code>{JSON.stringify(item).slice(0, 240)}</code></div>
      : <details key={key} open={depth === 0}><summary>{label(key)}</summary><Tree value={item} depth={depth + 1} /></details>)}
  </div>;
}

type Spec = { info?: { version?: string }; paths: Record<string, Record<string, { summary?: string; tags?: string[]; security?: unknown[] }>> };

function ApiReference() {
  const [spec, setSpec] = useState<Spec | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => { api<Spec>("/api/meta/openapi.json").then(setSpec).catch((cause) => setError(apiErrorPresentation(cause).message)); }, []);
  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const byTag = new Map<string, Array<{ method: string; path: string; summary: string; auth: string }>>();
    for (const [path, methods] of Object.entries(spec?.paths || {})) for (const [method, op] of Object.entries(methods)) {
      const row = { method: method.toUpperCase(), path, summary: op.summary || "", auth: JSON.stringify(op.security || []).includes("serviceBearer") ? "API key" : op.security?.length ? "Session" : "Public" };
      if (needle && !`${row.method} ${path} ${row.summary}`.toLowerCase().includes(needle)) continue;
      const tag = op.tags?.[0] || "Other";
      byTag.set(tag, [...(byTag.get(tag) || []), row]);
    }
    return [...byTag.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [spec, query]);
  function download() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(spec, null, 2)], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "cluster-openapi.json"; anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (error) return <p role="alert" className="muted">{error}</p>;
  return <div className="adx-api">
    <div className="adx-api__bar">
      <ClusterSearchField className="adx-api__search" placeholder="Search endpoints" value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search endpoints" />
      <ClusterButton type="button" size="compact" variant="secondary" disabled={!spec} onClick={download}>Download OpenAPI</ClusterButton>
    </div>
    {groups.map(([tag, rows]) => <details key={tag} open={Boolean(query)}><summary>{tag} <span className="muted">{rows.length}</span></summary>
      <ul>{rows.map((row) => <li key={`${row.method} ${row.path}`}><span className="adx-method" data-method={row.method}>{row.method}</span><code>{row.path}</code><span className="muted">{row.summary}</span><small>{row.auth}</small></li>)}</ul>
    </details>)}
    {spec && !groups.length ? <ClusterEmptyState compact kind="empty" title="No matches" description="" /> : null}
  </div>;
}

/** Server internals for when a self-hosted box misbehaves. */
export function AdminDiagnosticsPanel() {
  const [view, setView] = useState<View>("database");
  const [data, setData] = useState<unknown>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  async function load(target: View) {
    if (target === "api" || target === "errors") return;
    setLoading(true); setError("");
    try { const source = SOURCES[target]; setData(source.pick(await api<any>(source.path))); }
    catch (cause) { setError(apiErrorPresentation(cause).message); setData(null); }
    finally { setLoading(false); }
  }
  useEffect(() => { setData(null); void load(view); }, [view]);
  return <section className="panel adx">
    <div className="adx__head">
      <ClusterSegmentedControl value={view} onChange={(value) => setView(value as View)} label="Diagnostics" size="compact" options={[
        { value: "database", label: "Database" }, { value: "storage", label: "Storage" }, { value: "recovery", label: "Recovery" },
        { value: "services", label: "Services" }, { value: "api", label: "API" }, { value: "errors", label: "Error codes" },
      ]} />
      {view !== "api" && view !== "errors" ? <ClusterButton type="button" size="compact" variant="quiet" disabled={loading} onClick={() => void load(view)}>Refresh</ClusterButton> : null}
    </div>
    {error ? <p role="alert" className="muted">{error}</p> : null}
    {view === "api" ? <ApiReference /> : view === "errors" ? <ErrorCodeReference /> : data ? <Tree value={data} /> : null}
  </section>;
}
