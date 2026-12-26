import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, apiErrorText } from "../../core/api";
import { formatBytes } from "../../components/SpaceMeter";
import { downloadJsonFile } from "../../core/storage";
import { confirmCluster, promptCluster } from "../../components/cluster-dialog-service";
import { ClusterButton, ClusterIconButton } from "../../components/ClusterButton";
import { ClusterIcon, type ClusterIconName } from "../../components/ClusterIcon";
import { formatRelativeTime } from "../../core/format";
import "./server-health.css";

type Tone = "good" | "warning" | "danger";
type Backup = { fileName: string; createdAt: string | null; reason: string; files?: Record<string, { sizeBytes?: number } | null>; evidence?: { verification?: { ok?: boolean }; restoreDrill?: { ok?: boolean } } | null; recoveryReady?: boolean };
type Schedule = { enabled: boolean; frequency: string; scheduleTime: string; scheduleDays: string };
type Jobs = { counts: Record<"queued" | "running" | "failed" | "deadLetter" | "succeeded", number>; pressure: { oldestQueuedAgeMs: number | null; stalledLeases: number; byQueue: Array<{ queue: string; queued: number; running: number; failed: number; deadLetter: number }> }; stuck?: Array<{ id: string; type: string; reason: string }> };
type Database = {
  queries: { slowQueries: number; p95Ms: number };
  postgres: { version: string; databaseBytes: number; connections: { total: number; active: number; max: number }; workload: { cacheHitRatio: number; deadlocks: number; largestDeadTableRows: number }; tables: Array<{ table: string; liveRows: number; totalBytes: number }>; migrations: { failed: number; unfinished: number } } | null;
};
type Media = { workers: Array<{ id: string; hostname: string; online: boolean; status: string; activeJobs: number; concurrency: number; lastError: string | null; selectedAcceleration: string }>; queue: Array<{ status: string; count: number }>; storage: { usedBytes: number; assetBytes: number; artifactBytes: number } };
type Health = { backups?: Backup[]; schedule?: Schedule; jobs?: Jobs; database?: Database; media?: Media };

const post = <T,>(path: string, body?: unknown, confirmation?: string) => api<T>(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(confirmation ? { headers: { "X-Cluster-Confirmation": confirmation } } : {}) });
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const waited = (ms: number) => ms < 60_000 ? "under a minute" : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} h`;
const backupSize = (backup: Backup) => Object.values(backup.files || {}).reduce((sum, file) => sum + (file?.sizeBytes || 0), 0);

/** Server settings → Updates & maintenance: how the server is doing, and what can be run on it. */
export function ServerMaintenanceTools({ onOpenOperationsCenter, onEnableBackups }: { onOpenOperationsCenter?: () => void; onEnableBackups?: () => Promise<boolean> }) {
  const [health, setHealth] = useState<Health>({}), [busy, setBusy] = useState("");
  const [results, setResults] = useState<Record<string, { text: string; tone: Tone }>>({});
  const gone = useRef(false);
  async function load() {
    const read = <T,>(path: string) => api<T>(path).catch(() => undefined);
    await Promise.all([
      read<{ backups: Backup[] }>("/api/admin/backups").then((value) => { if (!gone.current) setHealth((now) => ({ ...now, backups: value?.backups })); }),
      read<Schedule>("/api/admin/backups/schedule").then((schedule) => { if (!gone.current) setHealth((now) => ({ ...now, schedule })); }),
      read<Jobs>("/api/admin/operations/jobs/metrics").then((jobs) => { if (!gone.current) setHealth((now) => ({ ...now, jobs })); }),
      read<Database>("/api/admin/operations/database").then((database) => { if (!gone.current) setHealth((now) => ({ ...now, database })); }),
      read<Media>("/api/admin/media-processing/operations").then((media) => { if (!gone.current) setHealth((now) => ({ ...now, media })); }),
    ]);
  }
  useEffect(() => { gone.current = false; void load(); return () => { gone.current = true; }; }, []);

  /** Runs one tool; what it returns is shown beside it. Nothing returned means the person changed their mind. */
  async function run(key: string, work: () => Promise<string | { text: string; tone: Tone } | null>) {
    if (busy) return;
    setBusy(key);
    try {
      const outcome = await work();
      if (outcome) setResults((now) => ({ ...now, [key]: typeof outcome === "string" ? { text: outcome, tone: "good" } : outcome }));
    } catch (error) { setResults((now) => ({ ...now, [key]: { text: apiErrorText(error), tone: "danger" } })); }
    finally { setBusy(""); void load(); }
  }
  const latestBackup = () => { const name = health.backups?.[0]?.fileName; if (!name) throw new Error("There's no backup yet."); return name; };

  const tools: Record<string, () => Promise<string | { text: string; tone: Tone } | null>> = {
    "backup-create": async () => {
      const result = await post<{ ok: boolean; error?: string }>("/api/admin/backups/now");
      if (!result.ok) throw new Error(result.error || "The backup wasn't made.");
      return "Backed up.";
    },
    "backup-nightly": async () => await onEnableBackups?.() ? "On, every night." : null,
    "backup-verify": async () => {
      const result = await post<{ ok: boolean; mismatches?: unknown[] }>(`/api/admin/backups/${encodeURIComponent(latestBackup())}/verify`);
      return result.ok ? "The latest backup is sound." : { text: `${plural(result.mismatches?.length || 0, "problem")} in the latest backup.`, tone: "danger" };
    },
    "restore-drill": async () => {
      const name = latestBackup();
      const typed = await promptCluster({ title: "Test a restore", message: "Restores the latest backup into a separate place and checks it. Live data isn't touched.", label: "Required confirmation", expectedValue: "RUN RESTORE DRILL", confirmLabel: "Run test" });
      if (typed !== "RUN RESTORE DRILL") return null;
      const result = await post<{ ok: boolean; mismatchCount?: number }>(`/api/admin/backups/${encodeURIComponent(name)}/restore-drill`, undefined, "RUN RESTORE DRILL");
      return result.ok ? "The latest backup restores." : { text: `${plural(result.mismatchCount || 0, "difference")} after restoring.`, tone: "danger" };
    },
    "retry-failed": async () => {
      const preview = await post<{ requested: number }>("/api/admin/operations/jobs/retry-failed", { dryRun: true, limit: 25 });
      if (!preview.requested) return "Nothing to retry.";
      if (!await confirmCluster({ title: `Retry ${plural(preview.requested, "failed job")}?`, message: "Each one runs again with the access it had.", confirmLabel: "Retry" })) return null;
      const result = await post<{ requested: number; retried: number }>("/api/admin/operations/jobs/retry-failed", { dryRun: false, limit: 25 });
      return { text: `${result.retried} of ${result.requested} retried.`, tone: result.retried === result.requested ? "good" : "warning" };
    },
    "media-reprocess": async () => {
      const preview = await post<{ requested: number }>("/api/admin/media-processing/reprocess", { dryRun: true, limit: 25 });
      if (!preview.requested) return "Nothing to retry.";
      if (!await confirmCluster({ title: `Retry ${plural(preview.requested, "failed media job")}?`, message: "Previews and conversions are made again.", confirmLabel: "Retry" })) return null;
      const result = await post<{ requested: number; retried: number }>("/api/admin/media-processing/reprocess", { dryRun: false, limit: 25 });
      return { text: `${result.retried} of ${result.requested} retried.`, tone: result.retried === result.requested ? "good" : "warning" };
    },
    "database-optimize": async () => {
      if (!await confirmCluster({ title: "Tune the database?", message: "Refreshes the statistics it plans queries with. Nothing is changed or removed.", confirmLabel: "Tune" })) return null;
      await post("/api/admin/database/optimize");
      return "Tuned.";
    },
    "search-rebuild": async () => {
      const { preview } = await post<{ preview: { totalIndexed: number; rebuilding: boolean } }>("/api/admin/operations/search/rebuild", { dryRun: true, reason: "Admin Maintenance" });
      if (preview.rebuilding) return "Already rebuilding.";
      if (!await confirmCluster({ title: "Rebuild the search index?", message: `${plural(preview.totalIndexed, "record")} indexed now. Search keeps working while it runs.`, confirmLabel: "Rebuild" })) return null;
      await post("/api/admin/operations/search/rebuild", { dryRun: false, reason: "Admin Maintenance" });
      return "Queued.";
    },
    "storage-verify": async () => {
      const result = await post<{ verification?: { ok?: boolean } }>("/api/admin/storage/verify");
      return result.verification?.ok === false ? { text: "Some files need a look.", tone: "warning" } : "All files are where they should be.";
    },
    "data-integrity": async () => {
      const result = await post<{ ok: boolean; integrity?: { issues?: unknown[] } }>("/api/admin/operations/integrity/refresh", { confirmation: "REFRESH INTEGRITY EVIDENCE" });
      const found = result.integrity?.issues?.length || 0;
      return found ? { text: `${plural(found, "problem")} found.`, tone: "warning" } : "No problems.";
    },
    "storage-lifecycle": async () => {
      if (!await confirmCluster({ title: "Run storage lifecycle check?", message: "Applies trash and retention rules to stored files. Library files aren't destroyed.", confirmLabel: "Run" })) return null;
      const result = await post<{ ok: boolean }>("/api/admin/operations/storage-lifecycle/run", { confirmation: "RUN STORAGE LIFECYCLE" });
      return result.ok ? "Done." : { text: "Finished with problems.", tone: "warning" };
    },
    "history-prune": async () => {
      if (!await confirmCluster({ title: "Clear old history?", message: "Removes signed-out sessions, activity and sync records past the limits in Data & privacy. The security log stays.", confirmLabel: "Clear", tone: "danger" })) return null;
      const result = await post<{ totalDeleted: number }>("/api/admin/maintenance/prune", {}, "PRUNE AUDIT DATA");
      return result.totalDeleted ? `${plural(result.totalDeleted, "record")} cleared.` : "Nothing was old enough.";
    },
    "integration-diagnostics": async () => {
      const catalog = await api<{ providers?: Array<{ id: string; label: string; implementation: string; configured: boolean; healthCheck?: string }> }>("/api/admin/integrations/providers");
      const targets = (catalog.providers || []).filter((provider) => provider.implementation === "active" && provider.configured && provider.healthCheck === "live").slice(0, 20);
      if (!targets.length) return "No integrations to check.";
      const states = await Promise.all(targets.map((provider) => api<{ health?: { state?: string } }>(`/api/admin/integrations/providers/${encodeURIComponent(provider.id)}/health`).then((result) => result.health?.state).catch(() => "failed")));
      const bad = targets.filter((_, index) => states[index] !== "healthy");
      return bad.length ? { text: `Check ${bad.map((provider) => provider.label).join(", ")}.`, tone: "warning" } : `${plural(targets.length, "integration")} working.`;
    },
    "collaboration-diagnostics": async () => {
      const live = await api<{ rooms?: number; sessions?: number }>("/api/collaboration/diagnostics");
      return `Working. ${plural(live.sessions || 0, "live session")}.`;
    },
    diagnostics: async () => { downloadJsonFile(`cluster-diagnostics-${new Date().toISOString().slice(0, 10)}.json`, await api<Record<string, unknown>>("/api/admin/diagnostics/bundle")); return "Downloaded."; },
  };
  const upkeep: Array<{ key: string; label: string; detail: string; icon: ClusterIconName; verb?: string }> = [
    { key: "search-rebuild", label: "Rebuild search", detail: "When results are missing or stale", icon: "search", verb: "Rebuild" },
    { key: "storage-verify", label: "Check files", detail: "Every stored file is there and intact", icon: "folder", verb: "Check" },
    { key: "data-integrity", label: "Check records", detail: "Nothing points at something missing", icon: "list", verb: "Check" },
    { key: "storage-lifecycle", label: "Storage rules", detail: "Trash and retention, applied now", icon: "archive" },
    { key: "history-prune", label: "Clear old history", detail: "Sessions, activity and sync past their limits", icon: "clock", verb: "Clear" },
    { key: "integration-diagnostics", label: "Check integrations", detail: "Each connected service answers", icon: "link", verb: "Check" },
    { key: "collaboration-diagnostics", label: "Check live editing", detail: "Rooms and sessions", icon: "users", verb: "Check" },
    { key: "diagnostics", label: "Support bundle", detail: "No secrets, names or addresses", icon: "download", verb: "Download" },
  ];
  // The cards' own actions, kept beside what they act on.
  const card: Record<"backups" | "jobs" | "database" | "media", Array<{ key: string; label: string }>> = {
    backups: [{ key: "backup-create", label: "Back up now" }, ...(health.schedule && !health.schedule.enabled && onEnableBackups ? [{ key: "backup-nightly", label: "Back up nightly" }] : []), ...(health.backups?.length ? [{ key: "backup-verify", label: "Verify" }, { key: "restore-drill", label: "Test restore" }] : [])],
    jobs: health.jobs && health.jobs.counts.failed + health.jobs.counts.deadLetter ? [{ key: "retry-failed", label: "Retry failed" }] : [],
    database: [{ key: "database-optimize", label: "Tune" }],
    media: health.media?.queue.some((row) => ["FAILED", "DEAD_LETTER"].includes(row.status) && row.count) ? [{ key: "media-reprocess", label: "Retry failed" }] : [],
  };
  const actions = (name: keyof typeof card, extra?: ReactNode) => {
    const last = card[name].map((action) => results[action.key]).filter(Boolean).at(-1);
    return <footer>{card[name].map((action, index) => <ClusterButton key={action.key} size="compact" variant={index ? "quiet" : "secondary"} busy={busy === action.key} disabled={Boolean(busy)} onClick={() => void run(action.key, tools[action.key])}>{action.label}</ClusterButton>)}{extra}{last ? <small role="status" data-tone={last.tone}>{last.text}</small> : null}</footer>;
  };

  const { backups, schedule, jobs, database, media } = health, newest = backups?.[0], db = database?.postgres;
  const age = newest?.createdAt ? Date.now() - Date.parse(newest.createdAt) : Infinity;
  const failed = jobs ? jobs.counts.failed + jobs.counts.deadLetter : 0, late = (jobs?.pressure.oldestQueuedAgeMs || 0) > 10 * 60_000;
  const online = media?.workers.filter((worker) => worker.online) || [], count = (...states: string[]) => media?.queue.filter((row) => states.includes(row.status)).reduce((sum, row) => sum + row.count, 0) || 0;
  const biggest = db?.tables.slice().sort((a, b) => b.totalBytes - a.totalBytes).slice(0, 4) || [];

  return <section className="sh" aria-label="Maintenance tools">
    <header className="sh-head"><h2>Server health</h2><ClusterIconButton size="compact" label="Refresh" onClick={() => void load()}><ClusterIcon name="refresh" /></ClusterIconButton></header>
    <div className="sh-cards">
      <Card icon="archive" title="Backups" ready={Boolean(backups)} tone={!newest ? "danger" : age > 8 * 86_400_000 ? "warning" : "good"}
        value={newest?.createdAt ? formatRelativeTime(newest.createdAt) : "None yet"} note={schedule ? schedule.enabled ? `${schedule.frequency[0].toUpperCase()}${schedule.frequency.slice(1)} at ${schedule.scheduleTime}` : "Schedule off" : ""} noteTone={schedule && !schedule.enabled ? "warning" : undefined}>
        {newest ? <><ul className="sh-dots" aria-label="Recent backups">{(backups || []).slice(0, 14).reverse().map((backup) => <li key={backup.fileName} data-tone={backup.recoveryReady ? "good" : backup.evidence?.verification?.ok === false ? "danger" : backup.evidence?.verification?.ok ? "accent" : undefined} title={`${backup.createdAt ? new Date(backup.createdAt).toLocaleString() : backup.fileName}\n${backup.recoveryReady ? "Restore tested" : backup.evidence?.verification?.ok ? "Verified" : backup.evidence?.verification?.ok === false ? "Damaged" : "Not checked"}`} />)}</ul>
          <Facts rows={[["Kept", String(backups!.length)], ["Latest size", formatBytes(backupSize(newest))], ["Restore", newest.evidence?.restoreDrill?.ok ? "Tested" : "Not tested"]]} /></> : null}
        {actions("backups")}
      </Card>
      <Card icon="operations" title="Jobs" ready={Boolean(jobs)} tone={failed || jobs?.pressure.stalledLeases ? "danger" : late ? "warning" : "good"}
        value={jobs ? jobs.counts.running ? `${jobs.counts.running} running` : jobs.counts.queued ? `${jobs.counts.queued} waiting` : "Idle" : ""} note={late ? `Oldest has waited ${waited(jobs!.pressure.oldestQueuedAgeMs!)}` : ""} noteTone="warning">
        {jobs ? <Facts rows={[["Waiting", jobs.counts.queued.toLocaleString()], ["Failed", failed.toLocaleString(), failed ? "danger" : undefined], ["Done", jobs.counts.succeeded.toLocaleString()]]} /> : null}
        {jobs?.stuck?.length ? <ul className="sh-bars">{jobs.stuck.map((job) => <li key={job.id} title={job.reason}><span>{job.type.replace(/[-.]/g, " ")}</span><small data-tone="warning">{job.reason}</small></li>)}</ul>
          : jobs?.pressure.byQueue.some((row) => row.queued + row.running + row.failed + row.deadLetter) ? <ul className="sh-bars">{jobs.pressure.byQueue.filter((row) => row.queued + row.running + row.failed + row.deadLetter).slice(0, 4).map((row) => <li key={row.queue}><span>{row.queue.replace(/[-.]/g, " ")}</span><small>{[row.running ? `${row.running} running` : "", row.queued ? `${row.queued} waiting` : "", row.failed + row.deadLetter ? `${row.failed + row.deadLetter} failed` : ""].filter(Boolean).join(" · ")}</small></li>)}</ul> : null}
        {actions("jobs", onOpenOperationsCenter ? <ClusterButton size="compact" variant={card.jobs.length ? "quiet" : "secondary"} onClick={onOpenOperationsCenter}>Open Jobs</ClusterButton> : null)}
      </Card>
      <Card icon="list" title="Database" ready={Boolean(database)} tone={!db || db.migrations.failed ? "danger" : db.connections.total > db.connections.max * .8 || db.workload.cacheHitRatio < .9 || (database?.queries.slowQueries || 0) > 20 ? "warning" : "good"}
        value={db ? formatBytes(db.databaseBytes) : "Unavailable"} note={db ? `PostgreSQL ${db.version.split(" ")[0]}` : ""}>
        {db ? <><Facts rows={[["Connections", `${db.connections.total} of ${db.connections.max}`], ["From memory", `${Math.round(db.workload.cacheHitRatio * 100)}%`], ["Slow queries", database!.queries.slowQueries.toLocaleString(), database!.queries.slowQueries > 20 ? "warning" : undefined]]} />
          <ul className="sh-bars">{biggest.map((row) => <li key={row.table} title={plural(row.liveRows, "row")}><span>{row.table.replace(/([a-z])([A-Z])/g, "$1 $2")}</span><i><i style={{ width: `${Math.max(2, Math.round((row.totalBytes / (biggest[0].totalBytes || 1)) * 100))}%` }} /></i><small>{formatBytes(row.totalBytes)}</small></li>)}</ul></> : null}
        {actions("database")}
      </Card>
      <Card icon="video" title="Media work" ready={Boolean(media)} tone={!online.length || count("FAILED", "DEAD_LETTER") ? "danger" : online.some((worker) => worker.lastError) ? "warning" : "good"}
        value={!online.length ? "No worker" : count("RUNNING") ? `${count("RUNNING")} running` : count("QUEUED") ? `${count("QUEUED")} waiting` : "Idle"} note={online.length ? plural(online.length, "worker") : "Previews and conversions wait until one is running"} noteTone={online.length ? undefined : "danger"}>
        {media ? <Facts rows={[["Waiting", count("QUEUED").toLocaleString()], ["Failed", count("FAILED", "DEAD_LETTER").toLocaleString(), count("FAILED", "DEAD_LETTER") ? "danger" : undefined], ["Previews kept", formatBytes(media.storage.artifactBytes)]]} /> : null}
        {online.length ? <ul className="sh-bars">{online.slice(0, 4).map((worker) => <li key={worker.id} title={worker.lastError || undefined}><span>{worker.hostname}</span><small data-tone={worker.lastError ? "warning" : undefined}>{worker.lastError ? "Last job failed" : `${worker.activeJobs} of ${worker.concurrency} · ${worker.selectedAcceleration}`}</small></li>)}</ul> : null}
        {card.media.length ? actions("media") : null}
      </Card>
    </div>
    <ul className="sh-tools">{upkeep.map((tool) => <li key={tool.key}>
      <ClusterIcon name={tool.icon} aria-hidden="true" /><span><b>{tool.label}</b><small role={results[tool.key] ? "status" : undefined} data-tone={results[tool.key]?.tone}>{results[tool.key]?.text || tool.detail}</small></span>
      <ClusterButton size="compact" variant="secondary" busy={busy === tool.key} disabled={Boolean(busy)} onClick={() => void run(tool.key, tools[tool.key])}>{tool.verb || "Run"}</ClusterButton>
    </li>)}</ul>
  </section>;
}

function Card({ icon, title, ready, tone, value, note, noteTone, children }: { icon: ClusterIconName; title: string; ready: boolean; tone: Tone; value: string; note?: string; noteTone?: Tone; children: ReactNode }) {
  return <article className="sh-card" aria-busy={!ready || undefined}>
    <header><ClusterIcon name={icon} aria-hidden="true" /><h3>{title}</h3>{ready ? <i data-tone={tone} title={tone === "good" ? "Fine" : "Needs a look"} /> : null}</header>
    {ready ? <><p><b>{value}</b>{note ? <small data-tone={noteTone}>{note}</small> : null}</p>{children}</> : <span className="cluster-skeleton"><i className="skeleton-line" style={{ width: "50%" }} /></span>}
  </article>;
}
function Facts({ rows }: { rows: Array<[string, string, Tone?]> }) {
  return <dl>{rows.map(([label, value, tone]) => <div key={label}><dt>{label}</dt><dd data-tone={tone}>{value}</dd></div>)}</dl>;
}
