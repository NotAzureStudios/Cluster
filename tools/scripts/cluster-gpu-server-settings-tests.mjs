#!/usr/bin/env node
// GPU server settings: Quick Sync beside NVENC (off by default) and jobs per GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url), ts = require('typescript');
const read = (file) => readFileSync(file, 'utf8');
function load(file, stubs = {}) {
  const code = ts.transpileModule(read(file), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText;
  const module = { exports: {} };
  const localRequire = (name) => (name in stubs ? stubs[name] : require(name));
  vm.runInNewContext(code, { module, exports: module.exports, require: localRequire, Set, Map, JSON, Date, Number, Promise, String, Math, Array, Object, Uint32Array, setTimeout, clearTimeout, setInterval, clearInterval, process, Buffer }, { filename: file });
  return module.exports;
}
let bootSettings = {};
const settingsModule = load('apps/server/src/core/media-gpu-settings.ts', { './runtime-config.js': { loadRuntimeConfig: () => ({ bootSettings }) } });
const telemetry = load('apps/server/src/core/gpu-telemetry.ts');
const { resolveMediaGpuSettings, gpuBudgetOptions } = settingsModule;
const { computeGpuMediaBudget, QUICK_SYNC_DEVICE_ID } = telemetry;

let passed = 0;
async function check(label, fn) { await fn(); passed += 1; console.log(`PASS ${label}`); }

const nvidia = (extra = {}) => ({ id: 'GPU-0b6c8a3e-1d2f-4c5b-9a8e-7f6d5c4b3a21', name: 'NVIDIA GeForce GTX 1660 Ti', vendor: 'nvidia', driver: '560', utilizationPercent: 10, memoryUtilizationPercent: 5, memoryTotalMiB: 6144, memoryUsedMiB: 400, temperatureC: 55, powerWatts: 40, ...extra });
const intelDrm = { id: 'card1-0x8086-0x3e9b', name: 'INTEL device 0x3e9b', vendor: 'intel', driver: null, utilizationPercent: null, memoryUtilizationPercent: null, memoryTotalMiB: null, memoryUsedMiB: null, temperatureC: null, powerWatts: null };
const snapshot = (devices) => ({ status: 'available', provider: 'nvidia-smi', sampledAt: new Date().toISOString(), devices, metricsSupported: true });

await check('defaults: Quick Sync off, automatic jobs per GPU', () => {
  const value = resolveMediaGpuSettings({ env: {}, settings: {} });
  assert.deepEqual({ ...value }, { quickSync: false, parallelJobsMode: 'automatic', parallelJobs: 4 });
  assert.equal(resolveMediaGpuSettings({ env: {}, settings: { mediaGpuParallelJobs: 'automatic' } }).parallelJobsMode, 'automatic');
});
await check('Server Configuration values are read and bounded', () => {
  const value = resolveMediaGpuSettings({ env: {}, settings: { mediaQuickSyncEnabled: true, mediaGpuParallelJobs: '6' } });
  assert.deepEqual({ ...value }, { quickSync: true, parallelJobsMode: 'fixed', parallelJobs: 6 });
  assert.equal(resolveMediaGpuSettings({ env: {}, settings: { mediaGpuParallelJobs: '99' } }).parallelJobs, 16);
  assert.equal(resolveMediaGpuSettings({ env: {}, settings: { mediaQuickSyncEnabled: 'true' } }).quickSync, false, 'only a real boolean turns it on');
});
await check('operator environment still wins over the config file', () => {
  const value = resolveMediaGpuSettings({ env: { CLUSTER_MEDIA_QUICK_SYNC: 'off', CLUSTER_MEDIA_GPU_MAX_CONCURRENT: '2' }, settings: { mediaQuickSyncEnabled: true, mediaGpuParallelJobs: '8' } });
  assert.deepEqual({ ...value }, { quickSync: false, parallelJobsMode: 'cap', parallelJobs: 2 });
  assert.equal(resolveMediaGpuSettings({ env: { CLUSTER_MEDIA_QUICK_SYNC: 'on' }, settings: {} }).quickSync, true);
});
await check('settings come from the boot config once per process', () => {
  bootSettings = { mediaQuickSyncEnabled: true, mediaGpuParallelJobs: '3' };
  const saved = process.env.CLUSTER_MEDIA_GPU_MAX_CONCURRENT; delete process.env.CLUSTER_MEDIA_GPU_MAX_CONCURRENT;
  const savedSwitch = process.env.CLUSTER_MEDIA_QUICK_SYNC; delete process.env.CLUSTER_MEDIA_QUICK_SYNC;
  try {
    const first = settingsModule.mediaGpuSettings('/tmp/cluster-gpu-settings-test');
    bootSettings = {};
    assert.equal(first.parallelJobs, 3); assert.equal(first.quickSync, true);
    assert.equal(settingsModule.mediaGpuSettings('/tmp/cluster-gpu-settings-test').parallelJobs, 3, 'cached until restart');
  } finally {
    if (saved !== undefined) process.env.CLUSTER_MEDIA_GPU_MAX_CONCURRENT = saved;
    if (savedSwitch !== undefined) process.env.CLUSTER_MEDIA_QUICK_SYNC = savedSwitch;
  }
});
await check('automatic keeps the size-based budget for a 6 GB card', () => {
  const budget = computeGpuMediaBudget(snapshot([nvidia()]), 'nvenc', gpuBudgetOptions(resolveMediaGpuSettings({ env: {}, settings: {} })));
  assert.equal(budget.limit, 2); assert.match(budget.deviceId, /^GPU-/);
});
await check('a chosen number raises or lowers jobs per GPU', () => {
  const six = gpuBudgetOptions(resolveMediaGpuSettings({ env: {}, settings: { mediaGpuParallelJobs: '6' } }));
  assert.equal(computeGpuMediaBudget(snapshot([nvidia()]), 'nvenc', six).limit, 6);
  const one = gpuBudgetOptions(resolveMediaGpuSettings({ env: {}, settings: { mediaGpuParallelJobs: '1' } }));
  assert.equal(computeGpuMediaBudget(snapshot([nvidia()]), 'nvenc', one).limit, 1);
});
await check('a chosen number still yields to heat, load and free memory', () => {
  const six = gpuBudgetOptions(resolveMediaGpuSettings({ env: {}, settings: { mediaGpuParallelJobs: '6' } }));
  assert.equal(computeGpuMediaBudget(snapshot([nvidia({ utilizationPercent: 97 })]), 'nvenc', six).limit, 0);
  assert.equal(computeGpuMediaBudget(snapshot([nvidia({ temperatureC: 84 })]), 'nvenc', six).limit, 3);
  assert.equal(computeGpuMediaBudget(snapshot([nvidia({ memoryUsedMiB: 4700 })]), 'nvenc', six).limit, 1);
});
await check('legacy env cap keeps its old meaning', () => {
  const cap = gpuBudgetOptions(resolveMediaGpuSettings({ env: { CLUSTER_MEDIA_GPU_MAX_CONCURRENT: '8' }, settings: {} }));
  assert.equal(computeGpuMediaBudget(snapshot([nvidia()]), 'nvenc', cap).limit, 2);
});
await check('Quick Sync gets a lease pool of its own, never the NVIDIA card', () => {
  const auto = computeGpuMediaBudget(snapshot([nvidia(), intelDrm]), 'qsv', {});
  assert.equal(auto.deviceId, QUICK_SYNC_DEVICE_ID); assert.equal(auto.limit, 1);
  const fixed = computeGpuMediaBudget(snapshot([nvidia()]), 'qsv', { maxJobs: 3, fixedJobs: 3 });
  assert.equal(fixed.deviceId, QUICK_SYNC_DEVICE_ID); assert.equal(fixed.limit, 3);
  const stale = computeGpuMediaBudget({ ...snapshot([nvidia()]), status: 'stale' }, 'qsv', {});
  assert.equal(stale.deviceId, QUICK_SYNC_DEVICE_ID);
  const windowsIntel = { ...intelDrm, id: 'windows-intel-0123456789abcdef01234567' };
  assert.equal(computeGpuMediaBudget(snapshot([nvidia(), windowsIntel]), 'qsv', {}).deviceId, windowsIntel.id);
});
await check('worker runs one gate per engine and a separate GPU encode loop', () => {
  const worker = read('apps/server/src/workers/media-worker.ts');
  assert.doesNotMatch(worker, /process\.env\.CLUSTER_MEDIA_GPU_MAX_CONCURRENT/);
  assert.doesNotMatch(worker, /const gpuLimiter = new GpuEncodeLimiter\(1\)/);
  assert.match(worker, /const gpuLimiter = limiterFor\("nvenc"\)/);
  assert.match(worker, /const gpuLimiter = limiterFor\(acceleration\)/);
  assert.match(worker, /activeMediaAccelerations\(tools, gpuSettings\)/);
  assert.match(worker, /workerId: `\$\{worker\.workerId\}:gpu`, queues: encoderQueues/);
  assert.match(worker, /hardwareEncoders\.includes\(routedAcceleration/);
  assert.match(worker, /activeAccelerations: hardwareEncoders, gpuSlots: gpuEncodeSlots\(\)/);
});
await check('Quick Sync is chosen automatically only when switched on, and routing balances engines', () => {
  const processing = read('apps/server/src/core/media-processing.ts');
  assert.match(processing, /gpu\.quickSync \? \["nvenc", "amf", "qsv", "videotoolbox"\] : \["nvenc", "amf", "videotoolbox"\]/);
  assert.match(processing, /export function activeMediaAccelerations\(/);
  assert.match(processing, /safeJson\(worker\.resourceBudgets\)\.activeAccelerations/);
  assert.match(processing, /prisma\.backgroundJob\.groupBy\(\{ by: \["queue"\]/);
});
await check('both settings are server-managed, validated and shown under Performance > GPU', () => {
  assert.match(read('apps/server/src/app/server-services-request-domain.ts'), /"mediaGpuParallelJobs", "mediaQuickSyncEnabled"/);
  const routes = read('apps/server/src/app/server-routes-configuration-integrations.ts');
  assert.match(routes, /mediaGpuParallelJobs: z\.enum\(\["automatic", "1", "2", "3", "4", "6", "8", "12", "16"\]\)\.optional\(\)/);
  assert.match(routes, /mediaQuickSyncEnabled: z\.boolean\(\)\.optional\(\)/);
  const page = read('packages/renderer/src/features/settings/ServerConfigPage.tsx');
  assert.match(page, /key: "mediaGpuParallelJobs", label: "GPU jobs at once \(per GPU\)", section: "performance", group: "GPU", type: "select", restart: true/);
  assert.match(page, /key: "mediaQuickSyncEnabled", label: "Also encode on Intel Quick Sync", section: "performance", group: "GPU", type: "boolean", defaultValue: false, restart: true/);
});
console.log(`${passed}/${passed} GPU server settings checks passed`);
