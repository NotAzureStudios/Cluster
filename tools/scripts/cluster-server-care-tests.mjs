// Being watched from outside, history, holding heavy work, the PC's health and
// automatic certificates: the parts that must be right when nobody's looking.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const dist = "../../apps/server/dist/core/";
const { averagePoints, createServerHistory, serverHistoryPath } = await import(`${dist}server-history.js`);
const { createServerWork, groupWork } = await import(`${dist}server-work.js`);
const { createServerWatch, watcherCompose } = await import(`${dist}server-watch.js`);
const { certificateFiles, certificateStatus, setAutomaticCertificate } = await import(`${dist}server-certificate.js`);
const { pcOverview } = await import(`${dist}server-overview.js`);
const { ResourceGovernor } = await import(`${dist}resource-governor.js`);
const data = await fs.mkdtemp(path.join(os.tmpdir(), "cluster-care-"));
const MINUTE = 60_000, HOUR = 60 * MINUTE;

try {
  // History: five-minute points today, hourly ones after, and it survives a restart.
  let cpu = { idle: 0, total: 0 };
  const start = Date.UTC(2026, 11, 1);
  const history = createServerHistory(data, () => cpu);
  for (let minute = 0; minute < 26 * 60; minute += 1) {
    cpu = { idle: cpu.idle + 25, total: cpu.total + 100 };
    await history.sample(start + minute * MINUTE, { freeBytes: 40, totalBytes: 100 }, minute % 3);
  }
  const end = start + 26 * HOUR;
  const day = await history.read("day", end);
  assert.ok(day.length > 280 && day.length <= 289, `${day.length} points in a day`);
  assert.deepEqual([day[100].cpu, day[100].disk, day[100].people], [75, 60, 2]);
  assert.ok((await createServerHistory(data).read("week", end)).length >= 24);
  assert.ok((await fs.stat(serverHistoryPath(data))).size < 200_000);
  assert.equal(averagePoints([{ at: 0, cpu: 1, memory: 1, disk: null, people: 4 }], 0).disk, null);

  // Work is named for people, and holding it leaves what they wait for alone.
  const at = new Date(start);
  const groups = groupWork([{ type: "youtube.upload", progress: 40, startedAt: at }, { type: "media.encode.h264", progress: 20, startedAt: at }, { type: "media.encode.hevc", progress: 60, startedAt: at }, { type: "something.new", progress: 0, startedAt: null }]);
  assert.deepEqual(groups.map((row) => [row.label, row.progress]), [["2 video conversions", 40], ["1 background task", null], ["1 YouTube upload", 40]]);
  const workers = new Map([["a", "active"], ["b", "maintenance"]]);
  const prisma = {
    backgroundJob: { findMany: async () => [], count: async () => 3 },
    uploadSession: { findMany: async () => [{ totalBytes: 100n, receivedBytes: 25n, createdAt: at }] },
    mediaWorkerHeartbeat: {
      findMany: async ({ where }) => [...workers].filter(([id, state]) => state === where.desiredState && !(where.id?.notIn ?? []).includes(id)).map(([id]) => ({ id })),
      updateMany: async ({ where, data: change }) => { for (const id of where.id.in) if (workers.get(id) === where.desiredState) workers.set(id, change.desiredState); },
    },
  };
  const governor = new ResourceGovernor();
  const make = () => createServerWork({ prisma, dataRoot: data, governor, backupRunning: () => true, copyRunning: async () => false });
  const work = make();
  await work.hold(60);
  assert.deepEqual([...workers.values()], ["drain", "maintenance"], "a worker someone took offline is left alone");
  assert.ok(governor.allowedJobQueues().includes("library-transfer") && !governor.allowedJobQueues().includes("library-derivative") && !governor.allowedJobQueues().includes("media.software"));
  assert.ok(governor.allowsTask("maintenance"), "the server keeps looking after itself");
  workers.set("c", "active");
  const state = await make().read();
  assert.ok(state.pausedUntil, "a restart doesn't end it");
  assert.equal(workers.get("c"), "drain", "a worker that starts meanwhile waits too");
  assert.deepEqual(state.running.map((row) => row.label), ["Backup", "1 upload"]);
  assert.equal(state.running[1].progress, 25);
  const later = make();
  assert.equal((await later.read(Date.now() + 2 * HOUR)).pausedUntil, null, "it ends by itself");
  assert.deepEqual([...workers.values()], ["active", "maintenance", "active"]);
  assert.ok(governor.allowedJobQueues().includes("library-derivative"));

  // The outside watch: checked before it's saved, and its address stays private.
  let answer = 200;
  const watch = createServerWatch(data, async () => ({ ok: answer < 400, status: answer }));
  await assert.rejects(watch.configure("file:///etc/passwd"), /web address/);
  answer = 404;
  await assert.rejects(watch.configure("https://hc-ping.com/secret-id"), /answered 404/);
  assert.equal((await watch.status()).host, null);
  answer = 200;
  await watch.configure("https://hc-ping.com/secret-id");
  assert.deepEqual([(await watch.status()).host, JSON.stringify(await watch.status()).includes("secret-id")], ["hc-ping.com", false]);
  answer = 500;
  await watch.tick();
  assert.match((await watch.status()).error, /500/);

  // The PC's own line.
  assert.equal((await pcOverview(data)).state, "off");
  const runtime = path.join(data, "system", "runtime");
  await fs.mkdir(runtime, { recursive: true });
  await fs.writeFile(path.join(runtime, "pc-health.json"), JSON.stringify({ schema: 1, writtenAt: new Date().toISOString(), drives: [{ name: "C:", state: "ok" }, { name: "D:", state: "bad", problem: "is failing. Replace it soon" }] }));
  assert.deepEqual([(await pcOverview(data)).state, (await pcOverview(data)).detail], ["warn", "D: is failing. Replace it soon · 1 healthy drive"]);
  await fs.writeFile(path.join(runtime, "pc-power.json"), JSON.stringify({ battery: true, onBattery: true, percent: 71, stopped: false, writtenAt: new Date().toISOString() }));
  assert.match((await pcOverview(data)).detail, /^Power is out, battery at 71%/);

  // Automatic certificates: what the gateway reads.
  const settings = { publicWebUrl: "https://cluster.example.com" };
  await setAutomaticCertificate(data, { automatic: true, email: "alex@example.com" });
  const saved = JSON.parse(await fs.readFile(path.join(data, "system", "operations", "certificate.json"), "utf8"));
  assert.deepEqual([saved.automatic, saved.ask, saved.email], [true, true, "alex@example.com"]);
  assert.equal((await certificateStatus(data, settings)).inUse, false);
  assert.equal((await certificateStatus(data, { ...settings, webTlsCertFile: certificateFiles(data).certificate })).inUse, true);

  // The NAS watcher really runs: it speaks up once when Cluster goes, and once when it's back.
  const file = watcherCompose({ address: "https://cluster.example.com", webhook: "https://discord.com/api/webhooks/1/x", name: 'Studio "A" $HOME' });
  assert.ok(file.includes('NAME: "Studio A HOME"') && !/(^|[^$])\$(?!\$)/m.test(file.split("- |")[1].replaceAll("$$", "")), "every $ is doubled for Compose");
  if (process.platform !== "win32") {
    let up = true;
    const said = [];
    const server = http.createServer((request, response) => {
      if (request.url === "/hook") { let body = ""; request.on("data", (chunk) => { body += chunk; }).on("end", () => { said.push(JSON.parse(body).content); response.end(); }); return; }
      if (up) response.end("ok"); else request.socket.destroy();
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = `http://127.0.0.1:${server.address().port}`;
    const script = file.split("      - |\n")[1].split("\n").map((line) => line.slice(8)).join("\n").replaceAll("$$", "$").replace("sleep 60", "sleep 0.1").replaceAll("wget -q", "wget -t 1 -q"); // BusyBox never retries
    execFileSync("sh", ["-n", "-c", script]);
    const child = spawn("sh", ["-c", script], { env: { PATH: process.env.PATH, ADDRESS: address, WEBHOOK: `${address}/hook`, NAME: "Studio" }, stdio: "ignore", detached: true });
    const until = async (count) => { for (let i = 0; i < 150 && said.length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 100)); };
    await new Promise((resolve) => setTimeout(resolve, 500));
    up = false;
    await until(1);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    up = true;
    await until(2);
    try { process.kill(-child.pid); } catch { /* already gone */ }
    server.closeAllConnections(); server.close();
    assert.deepEqual(said, ["🔴 **Studio** can't be reached.", "🟢 **Studio** can be reached again."]);
  }
  console.log("PASS: history, held work, the outside watch, the PC's health and certificates");
} finally {
  await fs.rm(data, { recursive: true, force: true });
}
