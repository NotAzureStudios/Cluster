import os from "node:os";
import path from "node:path";
import { readSmallFile, writeSmallFile } from "./small-file.js";

/**
 * How busy the PC has been: a point every five minutes for two days, then one
 * an hour for five weeks. The Server Manager draws the same file.
 */
export type HistoryPoint = { at: number; cpu: number; memory: number; disk: number | null; people: number };
type HistoryFile = { schema: 1; recent: HistoryPoint[]; hourly: HistoryPoint[] };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const HISTORY_RANGES = { day: DAY, week: 7 * DAY, month: 30 * DAY } as const;
export type HistoryRange = keyof typeof HISTORY_RANGES;

export function serverHistoryPath(dataRoot: string) {
  return path.join(dataRoot, "system", "operations", "server-history.json");
}

/** The average of a stretch, except people: the most there were at once. */
export function averagePoints(points: readonly HistoryPoint[], at: number): HistoryPoint {
  const mean = (values: number[]) => values.length ? Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 10) / 10 : 0;
  const disks = points.flatMap((point) => point.disk == null ? [] : [point.disk]);
  return { at, cpu: mean(points.map((point) => point.cpu)), memory: mean(points.map((point) => point.memory)), disk: disks.length ? mean(disks) : null, people: Math.max(0, ...points.map((point) => point.people)) };
}

export function createServerHistory(dataRoot: string, readCpu: () => { idle: number; total: number } = cpuTimes) {
  const file = serverHistoryPath(dataRoot);
  let saved: HistoryFile | null = null;
  let waiting: HistoryPoint[] = [];
  let last = readCpu();

  async function load(): Promise<HistoryFile> {
    if (saved) return saved;
    const read = await readSmallFile<HistoryFile>(file).catch(() => null);
    saved = read?.schema === 1 && Array.isArray(read.recent) && Array.isArray(read.hourly) ? read : { schema: 1, recent: [], hourly: [] };
    return saved;
  }

  /** Called every minute with what only the server knows. */
  async function sample(now: number, disk: { freeBytes: number; totalBytes: number } | null, people: number) {
    const history = await load();
    const cpu = readCpu();
    const total = cpu.total - last.total;
    const busy = total > 0 ? 100 * (1 - (cpu.idle - last.idle) / total) : 0;
    last = cpu;
    waiting.push({ at: now, cpu: Math.max(0, Math.min(100, busy)), memory: 100 * (1 - os.freemem() / os.totalmem()), disk: disk?.totalBytes ? 100 * (1 - disk.freeBytes / disk.totalBytes) : null, people });
    const slot = Math.floor(now / (5 * MINUTE)) * 5 * MINUTE;
    if (history.recent.length && slot <= history.recent[history.recent.length - 1].at) return;
    history.recent.push(averagePoints(waiting, slot));
    waiting = [];
    const hour = Math.floor(now / HOUR) * HOUR;
    const lastHour = history.hourly[history.hourly.length - 1]?.at ?? 0;
    const finished = history.recent.filter((point) => point.at >= hour - HOUR && point.at < hour);
    if (finished.length && lastHour < hour - HOUR) history.hourly.push(averagePoints(finished, hour - HOUR));
    history.recent = history.recent.filter((point) => point.at > now - 2 * DAY);
    history.hourly = history.hourly.filter((point) => point.at > now - 35 * DAY);
    await writeSmallFile(file, history);
  }

  async function read(range: HistoryRange, now = Date.now()) {
    const history = await load();
    return (range === "day" ? history.recent : history.hourly).filter((point) => point.at > now - HISTORY_RANGES[range]);
  }

  return { sample, read };
}

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) { idle += cpu.times.idle; total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq; }
  return { idle, total };
}
