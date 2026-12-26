import path from "node:path";
import { readSmallFile, writeSmallFile } from "./small-file.js";

/** What the server is busy with, and holding the heavy part of it. */
export type ServerWork = { key: string; label: string; count: number; progress: number | null; startedAt: string | null };
export type ServerWorkState = { running: ServerWork[]; queued: number; pausedUntil: string | null };

const MINUTE = 60_000;

const NAMES: Array<[RegExp, string, string]> = [
  [/^(library\.derivative|media\.derive|derive\.thumbnail|derive\.storyboard|derive\.waveform)/, "preview", "previews"],
  [/captions|transcri|speech/, "transcription", "transcriptions"],
  [/encode|transcode|media\.|conversion/, "video conversion", "video conversions"],
  [/^youtube\.upload/, "YouTube upload", "YouTube uploads"],
  [/^youtube\./, "YouTube sync", "YouTube syncs"],
  [/^source\./, "Git sync", "Git syncs"],
  [/^library\.picture/, "picture search update", "picture search updates"],
  [/^library\.transfer/, "upload being filed", "uploads being filed"],
  [/^library\./, "Library change", "Library changes"],
  [/^data-export/, "data export", "data exports"],
  [/^data-import/, "data import", "data imports"],
  [/search-rebuild/, "search rebuild", "search rebuilds"],
  [/^(mail|notifications|integration)/, "message", "messages"],
];

export function workName(type: string, count: number) {
  const found = NAMES.find(([pattern]) => pattern.test(type));
  return found ? found[count === 1 ? 1 : 2] : count === 1 ? "background task" : "background tasks";
}

export function groupWork(jobs: ReadonlyArray<{ type: string; progress: number; startedAt: Date | null }>): ServerWork[] {
  const groups = new Map<string, { type: string; jobs: Array<(typeof jobs)[number]> }>();
  for (const job of jobs) {
    const key = workName(job.type, 1);
    const group = groups.get(key) ?? { type: job.type, jobs: [] };
    group.jobs.push(job);
    groups.set(key, group);
  }
  return [...groups].map(([key, { type, jobs: rows }]) => {
    const known = rows.filter((row) => row.progress > 0);
    const started = rows.flatMap((row) => row.startedAt ? [row.startedAt.getTime()] : []);
    return { key, label: `${rows.length} ${workName(type, rows.length)}`, count: rows.length, progress: known.length ? Math.round(known.reduce((sum, row) => sum + row.progress, 0) / known.length) : null, startedAt: started.length ? new Date(Math.min(...started)).toISOString() : null };
  }).sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
}

export function createServerWork(deps: {
  prisma: any;
  dataRoot: string;
  governor: { hold: (until: number | null) => void };
  backupRunning: () => boolean;
  copyRunning: () => Promise<boolean>;
}) {
  const file = path.join(deps.dataRoot, "system", "operations", "work-pause.json");
  type Pause = { until: number; workers: string[] };
  let pause: Pause | null | undefined;

  /** Picks up a pause from before a restart, and ends one that's over. */
  async function check(now = Date.now()) {
    if (pause === undefined) pause = await readSmallFile<Pause | null>(file).catch(() => null);
    if (pause && pause.until <= now) await resume();
    deps.governor.hold(pause?.until ?? null);
    if (pause) {
      // A worker that started meanwhile waits as well.
      const started = (await deps.prisma.mediaWorkerHeartbeat.findMany({ where: { desiredState: "active", id: { notIn: pause.workers } }, select: { id: true } })).map((row: any) => String(row.id));
      if (started.length) await drain({ until: pause.until, workers: [...pause.workers, ...started] });
    }
    return pause ?? null;
  }

  async function drain(next: Pause) {
    pause = next;
    await writeSmallFile(file, pause);
    if (next.workers.length) await deps.prisma.mediaWorkerHeartbeat.updateMany({ where: { id: { in: next.workers }, desiredState: "active" }, data: { desiredState: "drain" } });
  }

  async function read(now = Date.now()): Promise<ServerWorkState> {
    const held = await check(now);
    const [jobs, queued, uploads, copying] = await Promise.all([
      deps.prisma.backgroundJob.findMany({ where: { status: "RUNNING" }, select: { type: true, progress: true, startedAt: true }, take: 200 }),
      deps.prisma.backgroundJob.count({ where: { status: "QUEUED", runAfter: { lte: new Date(now) } } }),
      deps.prisma.uploadSession.findMany({ where: { status: "OPEN", updatedAt: { gte: new Date(now - 5 * MINUTE) } }, select: { totalBytes: true, receivedBytes: true, createdAt: true }, take: 200 }),
      deps.copyRunning(),
    ]);
    const running = groupWork(jobs);
    if (uploads.length) {
      const total = uploads.reduce((sum: number, row: any) => sum + Number(row.totalBytes), 0);
      const received = uploads.reduce((sum: number, row: any) => sum + Number(row.receivedBytes), 0);
      running.unshift({ key: "upload", label: uploads.length === 1 ? "1 upload" : `${uploads.length} uploads`, count: uploads.length, progress: total ? Math.round((received / total) * 100) : null, startedAt: null });
    }
    if (copying) running.unshift({ key: "copy", label: "Second copy of the backups", count: 1, progress: null, startedAt: null });
    if (deps.backupRunning()) running.unshift({ key: "backup", label: "Backup", count: 1, progress: null, startedAt: null });
    return { running, queued, pausedUntil: held ? new Date(held.until).toISOString() : null };
  }

  /** Holds conversions, previews and syncing. What's already running finishes;
   *  uploads, messages and saving are never held. */
  async function hold(minutes: number, now = Date.now()) {
    await check(now);
    const workers = pause?.workers ?? (await deps.prisma.mediaWorkerHeartbeat.findMany({ where: { desiredState: "active" }, select: { id: true } })).map((row: any) => String(row.id));
    await drain({ until: now + minutes * MINUTE, workers });
    deps.governor.hold(now + minutes * MINUTE);
  }

  async function resume() {
    const workers = pause?.workers ?? [];
    if (workers.length) await deps.prisma.mediaWorkerHeartbeat.updateMany({ where: { id: { in: workers }, desiredState: "drain" }, data: { desiredState: "active" } });
    pause = null;
    await writeSmallFile(file, null);
    deps.governor.hold(null);
  }

  return { read, hold, resume, check };
}
