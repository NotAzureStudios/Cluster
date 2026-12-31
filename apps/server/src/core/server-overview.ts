import fs from "node:fs/promises";
import path from "node:path";
import tls from "node:tls";
import { isPresenceConnected } from "@cluster/shared";
import { readSmallFile } from "./small-file.js";
import type { ServerWorkState } from "./server-work.js";
import { driveSpace } from "./storage-moves.js";

/**
 * How this server is doing, in one small answer: updates, backups, storage,
 * outside access and what went wrong today. The Server Manager, the web app and
 * the iPhone app all read this, so they never disagree. The Manager reads the
 * copy on disk, which stays readable when Cluster is down.
 */
export type ServerOverviewState = "ok" | "warn" | "off";
export type ServerOverviewProblem = { at: string; title: string; count: number; open: boolean };
export type ServerOverview = {
  schema: 1;
  writtenAt: string;
  version: string;
  startedAt: string;
  address: string | null;
  people: number;
  updates: { state: ServerOverviewState; release: string | null; installAt: string | null; problem: string | null };
  backup: { state: ServerOverviewState; lastAt: string | null; tested: boolean; problem: string | null };
  storage: { state: ServerOverviewState; freeBytes: number | null; totalBytes: number | null; fullInDays: number | null; problem: string | null };
  access: { state: ServerOverviewState; checkedAt: string | null; certificateExpiresAt: string | null; problem: string | null };
  problems: ServerOverviewProblem[];
  pc: { state: ServerOverviewState; detail: string | null; drives: PcDrive[]; restartSince: string | null; power: PcPower | null };
  work: ServerWorkState;
};
export type PcDrive = { name: string; state: "ok" | "warn" | "bad"; problem?: string; sizeBytes?: number; temperatureC?: number; wearPercent?: number };
export type PcPower = { battery: boolean; onBattery: boolean; percent: number; stopped: boolean; writtenAt: string };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;

export function serverOverviewPath(dataRoot: string) {
  return path.join(dataRoot, "system", "runtime", "server-overview.json");
}

/* ---- Storage ------------------------------------------------------------ */

export type StorageSample = { at: number; usedBytes: number };

/** Days until the drive is full at the pace of the last month, or null when it
 *  isn't filling up or there's less than three days to judge by. */
export function daysUntilFull(samples: readonly StorageSample[], freeBytes: number) {
  if (samples.length < 4) return null;
  const first = samples[0].at;
  const span = samples[samples.length - 1].at - first;
  if (span < 3 * DAY) return null;
  const meanAt = samples.reduce((sum, row) => sum + (row.at - first), 0) / samples.length;
  const meanUsed = samples.reduce((sum, row) => sum + row.usedBytes, 0) / samples.length;
  let top = 0;
  let bottom = 0;
  for (const row of samples) {
    top += (row.at - first - meanAt) * (row.usedBytes - meanUsed);
    bottom += (row.at - first - meanAt) ** 2;
  }
  const perDay = bottom ? (top / bottom) * DAY : 0;
  // Ignore drift smaller than 50 MB a day: it isn't a trend worth a warning.
  if (perDay < 50 * 1024 ** 2) return null;
  const days = Math.floor(freeBytes / perDay);
  return days > 365 ? null : days;
}

export function storageOverview(space: { freeBytes: number; totalBytes: number } | null, samples: readonly StorageSample[]): ServerOverview["storage"] {
  if (!space || !space.totalBytes) return { state: "off", freeBytes: null, totalBytes: null, fullInDays: null, problem: "The drive couldn't be read." };
  const fullInDays = daysUntilFull(samples, space.freeBytes);
  const low = space.freeBytes < 5 * GIB || (space.freeBytes < 20 * GIB && space.freeBytes / space.totalBytes < 0.1);
  return { state: low || (fullInDays != null && fullInDays <= 30) ? "warn" : "ok", ...space, fullInDays, problem: low ? "Almost full." : null };
}

async function recordStorageSample(file: string, now: number, usedBytes: number): Promise<StorageSample[]> {
  let samples: StorageSample[] = [];
  try {
    const parsed = JSON.parse(await fs.readFile(file, "utf8"));
    if (Array.isArray(parsed)) samples = parsed.filter((row) => Number.isFinite(row?.at) && Number.isFinite(row?.usedBytes));
  } catch { /* first sample */ }
  samples = samples.filter((row) => row.at > now - 30 * DAY && row.at <= now);
  if (!samples.length || now - samples[samples.length - 1].at >= 6 * HOUR) {
    samples.push({ at: now, usedBytes });
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(samples));
  }
  return samples;
}

/* ---- Backups ------------------------------------------------------------ */

/** Everything about the second copy that's worth a warning. */
export type BackupSafety = { onlyOnThisDrive: boolean; copyError: string | null; recoveryKeySaved: boolean };

export function backupOverview(readiness: any, enabled: boolean, now = Date.now(), safety: BackupSafety | null = null): ServerOverview["backup"] {
  const latest = readiness?.latest || null;
  const lastAt = latest?.createdAt ? new Date(latest.createdAt).toISOString() : null;
  const unread = Object.values(latest?.files || {}).reduce((sum: number, file: any) => sum + (Number(file?.skippedFiles) || 0), 0);
  const tested = Boolean(latest?.evidence?.restoreDrill?.ok);
  const problem = !enabled ? "Automatic backups are off."
    : !lastAt ? "No backup yet."
    : latest?.evidence?.verification && !latest.evidence.verification.ok ? "The last backup didn't pass its check."
    : now - Date.parse(lastAt) > 8 * DAY ? "The last backup is over a week old."
    : safety?.copyError ? `The second copy failed: ${safety.copyError}`
    : unread ? unread === 1 ? "A file couldn't be read, so it isn't in the last backup." : `${unread} files couldn't be read, so they aren't in the last backup.`
    : safety?.onlyOnThisDrive ? "Only on this server's drive. Add a second copy."
    : safety && !safety.recoveryKeySaved ? "Save the recovery key, or these can't be opened anywhere else."
    : null;
  return { state: problem ? "warn" : "ok", lastAt, tested, problem };
}

/* ---- Outside access ------------------------------------------------------ */

async function certificateExpiry(url: URL) {
  return new Promise<string | null>((resolve) => {
    const socket = tls.connect({ host: url.hostname, port: Number(url.port) || 443, servername: url.hostname, rejectUnauthorized: false, timeout: 8_000 }, () => {
      const validTo = socket.getPeerCertificate()?.valid_to;
      socket.destroy();
      resolve(validTo ? new Date(validTo).toISOString() : null);
    });
    const give = () => { socket.destroy(); resolve(null); };
    socket.once("error", give);
    socket.once("timeout", give);
  });
}

/** What an answer that isn't Cluster's own means: most often the proxy in front of it. */
export function outsideAnswer(host: string, status: number) {
  if (status === 401 || status === 403 || status === 429) return `${host} turned the check away (${status}). It may still work for people.`;
  if (status >= 500) return `${host} is there, but it can't reach this server (${status}).`;
  return `${host} answered, but not from this server${status === 200 ? "" : ` (${status})`}.`;
}

export async function checkOutsideAccess(address: string, now = Date.now(), request: typeof fetch = fetch, expiry = certificateExpiry): Promise<ServerOverview["access"]> {
  const checkedAt = new Date(now).toISOString();
  let url: URL;
  try { url = new URL(address); } catch { return { state: "off", checkedAt: null, certificateExpiresAt: null, problem: "No web address is set." }; }
  const certificateExpiresAt = url.protocol === "https:" ? await expiry(url) : null;
  try {
    const response = await request(new URL("/health", url), { signal: AbortSignal.timeout(10_000), redirect: "manual" });
    const body = await response.json().catch(() => null) as { ok?: boolean } | null;
    if (!response.ok || !body?.ok) return { state: "warn", checkedAt, certificateExpiresAt, problem: outsideAnswer(url.hostname, response.status) };
  } catch (error) {
    const code = String((error as any)?.cause?.code || "");
    const problem = code.startsWith("CERT_") || code.includes("SELF_SIGNED") || code.includes("UNABLE_TO_VERIFY") ? `${url.hostname}'s certificate isn't valid.`
      : code === "ENOTFOUND" ? `${url.hostname} doesn't point anywhere.`
      // Many routers can't reach their own public address, so this isn't proof.
      : `${url.hostname} didn't answer from this server. It may still work from outside.`;
    return { state: "warn", checkedAt, certificateExpiresAt, problem };
  }
  const daysLeft = certificateExpiresAt ? Math.floor((Date.parse(certificateExpiresAt) - now) / DAY) : null;
  if (daysLeft != null && daysLeft < 14) return { state: "warn", checkedAt, certificateExpiresAt, problem: daysLeft < 0 ? "The certificate has expired." : `The certificate expires in ${daysLeft} day${daysLeft === 1 ? "" : "s"}.` };
  return { state: "ok", checkedAt, certificateExpiresAt, problem: null };
}

/* ---- The PC itself ------------------------------------------------------- */

/** The updater service writes the drives and Windows' state, and Cluster's own
 *  service the power: apps/server-launcher-go/pc_health.go. */
export async function pcOverview(dataRoot: string, now = Date.now()): Promise<ServerOverview["pc"]> {
  const runtime = path.join(dataRoot, "system", "runtime");
  const [health, power] = await Promise.all([
    readSmallFile<{ writtenAt: string; drives: PcDrive[] | null; restartSince?: string }>(path.join(runtime, "pc-health.json")).catch(() => null),
    readSmallFile<PcPower>(path.join(runtime, "pc-power.json")).catch(() => null),
  ]);
  const fresh = health && now - Date.parse(health.writtenAt) < 2 * DAY ? health : null;
  const powered = power?.battery && now - Date.parse(power.writtenAt) < 5 * MINUTE ? power : null;
  const drives = fresh?.drives ?? [];
  const wrong = drives.filter((drive) => drive.state !== "ok");
  const parts = [
    ...(powered?.onBattery ? [`Power is out, battery at ${powered.percent}%`] : []),
    ...wrong.map((drive) => `${drive.name} ${drive.problem ?? "reports a problem"}`),
    ...(drives.length > wrong.length ? [`${drives.length - wrong.length} healthy drive${drives.length - wrong.length === 1 ? "" : "s"}`] : []),
    ...(fresh?.restartSince ? ["Windows is waiting to restart"] : []),
  ];
  return { state: !fresh && !powered ? "off" : powered?.onBattery || wrong.length || fresh?.restartSince ? "warn" : "ok", detail: parts.join(" · ") || null, drives, restartSince: fresh?.restartSince ?? null, power: powered };
}

/* ---- Problems ------------------------------------------------------------ */

const words = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_.:]+/g, " ").trim().toLowerCase();

/** Today's problems, newest first: incidents, failed jobs and failed requests. */
export async function recentProblems(prisma: any, requestFailures: { at: number; count: number } | null, now = Date.now()): Promise<ServerOverviewProblem[]> {
  const since = new Date(now - DAY);
  const [incidents, jobs] = await Promise.all([
    prisma.operationsIncident.findMany({
      where: { OR: [{ openedAt: { gte: since } }, { status: { in: ["open", "investigating", "mitigating", "monitoring"] } }] },
      select: { title: true, openedAt: true, status: true }, orderBy: { openedAt: "desc" }, take: 10,
    }),
    prisma.backgroundJob.groupBy({ by: ["type"], where: { status: { in: ["FAILED", "DEAD_LETTER"] }, updatedAt: { gte: since } }, _count: { _all: true }, _max: { updatedAt: true } }),
  ]);
  const problems: ServerOverviewProblem[] = [
    ...incidents.map((row: any) => ({ at: new Date(row.openedAt).toISOString(), title: String(row.title), count: 1, open: !["resolved", "closed"].includes(row.status) })),
    ...jobs.map((row: any) => ({ at: new Date(row._max.updatedAt).toISOString(), title: `Background work failed: ${words(String(row.type))}`, count: Number(row._count._all), open: false })),
  ];
  if (requestFailures?.count) problems.push({ at: new Date(requestFailures.at).toISOString(), title: "Requests failed", count: requestFailures.count, open: false });
  return problems.sort((a, b) => Number(b.open) - Number(a.open) || b.at.localeCompare(a.at)).slice(0, 12);
}

/* ---- Who's working ------------------------------------------------------- */

export async function peopleOnline(prisma: any, now = Date.now()) {
  const rows = await prisma.user.findMany({ where: { archived: false, lastSeenAt: { gte: new Date(now - 10 * MINUTE) } }, select: { lastSeenAt: true }, take: 5000 });
  return rows.filter((row: any) => isPresenceConnected(row.lastSeenAt, now)).length;
}

/** Why an overnight restart should wait, or null when nobody would notice it. */
export async function serverInUse(prisma: any, now = Date.now()): Promise<string | null> {
  const uploads = await prisma.uploadSession.count({ where: { status: "OPEN", updatedAt: { gte: new Date(now - 5 * MINUTE) } } });
  if (uploads) return uploads === 1 ? "A file is uploading." : `${uploads} files are uploading.`;
  const people = await peopleOnline(prisma, now);
  return people ? people === 1 ? "Someone is working." : `${people} people are working.` : null;
}

/* ---- Runtime ------------------------------------------------------------- */

export function createServerOverviewRuntime(deps: {
  prisma: any;
  dataRoot: string;
  version: string;
  drives: () => string[];
  readSettings: () => Promise<any>;
  recoveryReadiness: () => Promise<any>;
  backupSafety: (latest: any) => Promise<BackupSafety>;
  updateNotice: () => Promise<{ state: string; release: string | null; installAt: string | null; message: string | null }>;
  requestErrors: () => number;
  work: () => Promise<ServerWorkState>;
  sampled: (now: number, disk: { freeBytes: number; totalBytes: number } | null, people: number) => Promise<unknown>;
}) {
  const startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  let current: ServerOverview | null = null;
  let access: { address: string; at: number; value: ServerOverview["access"] } | null = null;
  let backup: { at: number; value: any } | null = null;
  let errors = { seen: deps.requestErrors(), days: [] as { at: number; count: number }[] };

  function requestFailures(now: number) {
    const total = deps.requestErrors();
    if (total > errors.seen) errors.days.push({ at: now, count: total - errors.seen });
    errors.seen = total;
    errors.days = errors.days.filter((row) => row.at > now - DAY);
    const last = errors.days[errors.days.length - 1];
    return last ? { at: last.at, count: errors.days.reduce((sum, row) => sum + row.count, 0) } : null;
  }

  async function tightestDrive() {
    const spaces = (await Promise.all([...new Set(deps.drives())].map((drive) => driveSpace(drive)))).filter((space): space is NonNullable<typeof space> => Boolean(space?.totalBytes));
    return spaces.sort((a, b) => a.freeBytes - b.freeBytes)[0] || null;
  }

  /** `fresh` re-checks what's normally cached: the web address and the backup folder. */
  async function refresh(fresh = false): Promise<ServerOverview> {
    const now = Date.now();
    const settings = await deps.readSettings();
    const address = String(settings.publicWebUrl || "").trim().replace(/\/+$/, "");
    if (fresh || !access || access.address !== address || now - access.at > (access.value.state === "ok" ? 30 : 5) * MINUTE) access = { address, at: now, value: await checkOutsideAccess(address, now) };
    if (fresh || !backup || now - backup.at > 10 * MINUTE) backup = { at: now, value: await deps.recoveryReadiness() };
    const space = await tightestDrive();
    const samples = space ? await recordStorageSample(path.join(deps.dataRoot, "system", "operations", "storage-samples.json"), now, space.totalBytes - space.freeBytes).catch(() => []) : [];
    const notice = await deps.updateNotice();
    const people = await peopleOnline(deps.prisma, now);
    await deps.sampled(now, space, people).catch(() => undefined);
    current = {
      schema: 1,
      writtenAt: new Date(now).toISOString(),
      version: deps.version,
      startedAt,
      address: address || null,
      people,
      updates: { state: notice.state === "attention" ? "warn" : "ok", release: notice.release, installAt: notice.installAt, problem: notice.state === "attention" ? notice.message || "The update needs attention." : null },
      backup: backupOverview(backup.value, Boolean(settings.backupEnabled), now, await deps.backupSafety(backup.value?.latest)),
      storage: storageOverview(space, samples),
      access: access.value,
      problems: await recentProblems(deps.prisma, requestFailures(now), now),
      pc: await pcOverview(deps.dataRoot, now),
      work: await deps.work(),
    };
    const file = serverOverviewPath(deps.dataRoot);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(`${file}.next`, JSON.stringify(current));
    await fs.rename(`${file}.next`, file);
    return current;
  }

  return { refresh, read: async () => current ?? refresh(), backupChanged: () => { backup = null; } };
}
