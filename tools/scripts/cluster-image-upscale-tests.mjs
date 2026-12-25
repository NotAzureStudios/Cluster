// Image upscaling for the Convert menu: device detection, size limits, naming and the
// "exits 0 without an image" behaviour of realesrgan-ncnn-vulkan. Runs on
// plain Node (type stripping), with sharp and the subprocess runner stubbed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cluster-upscale-tests-'));
let checks = 0;
const check = async (label, fn) => { await fn(); checks += 1; console.log('PASS', label); };

// Stubs live on globalThis so each test can change what they do.
globalThis.__upscale = { run: async () => ({ stdout: '', stderr: '' }), produced: true };
const stubs = {
  'sharp': `const make = () => { const chain = { png: () => chain, jpeg: () => chain, webp: () => chain, rotate: () => chain, resize: () => chain,
      toFile: async (file) => { (await import('node:fs')).writeFileSync(file, 'x'); return {}; },
      metadata: async () => { if (!globalThis.__upscale.produced) throw new Error('missing'); return { width: 64, height: 64, format: 'png' }; } }; return chain; };
    export default function sharp() { return make(); }`,
  '@cluster/shared': `export const DEFAULT_RESOURCE_BUDGETS = { maxImagePixels: 160000000 };`,
  './managed-subprocess.js': `export const runManagedSubprocess = (input) => globalThis.__upscale.run(input);`,
};
let loads = 0;
function load(file) {
  loads += 1;
  let code = stripTypeScriptTypes(fs.readFileSync(path.join(root, file), 'utf8'));
  for (const [specifier, source] of Object.entries(stubs)) {
    const stubFile = path.join(work, `${loads}-${specifier.replace(/[^a-z0-9]+/gi, '_')}.mjs`);
    fs.writeFileSync(stubFile, source);
    code = code.replaceAll(`from "${specifier}"`, `from ${JSON.stringify(pathToFileURL(stubFile).href)}`);
  }
  const out = path.join(work, path.basename(file).replace(/\.ts$/, '.mjs'));
  fs.writeFileSync(out, code);
  return import(pathToFileURL(out).href);
}
const runtime = await load('apps/server/src/core/upscale-runtime.ts');

const NVIDIA_OUTPUT = `[0 NVIDIA GeForce GTX 1660 Ti]  queueC=2[8]  queueG=0[16]  queueT=1[2]
[0 NVIDIA GeForce GTX 1660 Ti]  bugsbn1=0  bugbilz=0  bugcopc=0  bugihfa=0
[1 Intel(R) UHD Graphics 630]  queueC=0[1]  queueG=0[1]  queueT=0[1]
0.00%
100.00%`;
const LLVMPIPE_OUTPUT = `[0 llvmpipe (LLVM 20.1.2, 256 bits)]  queueC=0[1]  queueG=0[1]  queueT=0[1]
[0 llvmpipe (LLVM 20.1.2, 256 bits)]  bugsbn1=0  bugbilz=0  bugcopc=0  bugihfa=0
decode image nope.jpg failed`;

await check('lists each Vulkan device once and marks CPU-emulated ones', () => {
  assert.deepEqual(runtime.parseVulkanDevices(NVIDIA_OUTPUT), [
    { index: 0, name: 'NVIDIA GeForce GTX 1660 Ti', software: false },
    { index: 1, name: 'Intel(R) UHD Graphics 630', software: false },
  ]);
  assert.deepEqual(runtime.parseVulkanDevices(LLVMPIPE_OUTPUT), [{ index: 0, name: 'llvmpipe (LLVM 20.1.2, 256 bits)', software: true }]);
  assert.deepEqual(runtime.parseVulkanDevices('vkCreateInstance failed -9\ninvalid gpu device'), []);
});
await check('picks the first hardware GPU and never a software one', () => {
  assert.equal(runtime.chooseUpscaleDevice(runtime.parseVulkanDevices(NVIDIA_OUTPUT))?.index, 0);
  assert.equal(runtime.chooseUpscaleDevice(runtime.parseVulkanDevices(LLVMPIPE_OUTPUT)), null);
  assert.equal(runtime.chooseUpscaleDevice([{ index: 0, name: 'SwiftShader Device', software: true }, { index: 1, name: 'AMD Radeon RX 6600', software: false }])?.index, 1);
});
await check('refuses pictures over 4096 x 4096 and outputs over the pixel budget, in plain words', () => {
  runtime.assertUpscaleFits(2048, 2048, 4);
  runtime.assertUpscaleFits(4096, 4096, 2);
  assert.throws(() => runtime.assertUpscaleFits(5000, 4000, 2), (error) => error.code === 'UPSCALE_SOURCE_TOO_LARGE' && /4096 x 4096/.test(error.message));
  assert.throws(() => runtime.assertUpscaleFits(4000, 4000, 4), (error) => error.code === 'UPSCALE_OUTPUT_TOO_LARGE' && /Try 2x/.test(error.message));
  assert.throws(() => runtime.assertUpscaleFits(0, 10, 2), (error) => error.code === 'UPSCALE_IMAGE_UNREADABLE');
});
await check('keeps JPEG, PNG and WebP and turns other formats into PNG', () => {
  assert.deepEqual(runtime.upscaleOutputFormat('jpeg'), { extension: 'jpg', mimeType: 'image/jpeg' });
  assert.deepEqual(runtime.upscaleOutputFormat('webp'), { extension: 'webp', mimeType: 'image/webp' });
  assert.deepEqual(runtime.upscaleOutputFormat('tiff'), { extension: 'png', mimeType: 'image/png' });
  assert.deepEqual(runtime.upscaleOutputFormat(undefined), { extension: 'png', mimeType: 'image/png' });
});
await check('names the copy after the original with its scale', () => {
  assert.equal(runtime.upscaledFileName('Concept art.png', 4, 'png'), 'Concept art (4x).png');
  assert.equal(runtime.upscaledFileName('thumb.final.HEIC', 2, 'png'), 'thumb.final (2x).png');
  assert.equal(runtime.upscaledFileName('C:\\art\\hero.jpg', 2, 'jpg'), 'hero (2x).jpg');
  assert.equal(runtime.upscaledFileName('', 4, 'png'), 'Picture (4x).png');
});
await check('looks for the bundled binary under bin/runtime/realesrgan after the override', () => {
  const candidates = runtime.upscalerBinaryCandidates('/srv/cluster', { CLUSTER_REALESRGAN_PATH: '/opt/esrgan/realesrgan-ncnn-vulkan' });
  assert.equal(candidates[0], path.resolve('/opt/esrgan/realesrgan-ncnn-vulkan'));
  assert.ok(candidates[1].includes(path.join('bin', 'runtime', 'realesrgan')));
  assert.ok(candidates[2].includes(path.join('runtime', 'realesrgan')));
});

// A fake install: the probe goes by the image it writes, not the exit code.
function fakeInstall(name) {
  const cwd = path.join(work, name);
  const binary = path.join(cwd, 'bin', 'runtime', 'realesrgan', process.platform === 'win32' ? 'realesrgan-ncnn-vulkan.exe' : 'realesrgan-ncnn-vulkan');
  fs.mkdirSync(path.join(path.dirname(binary), 'models'), { recursive: true });
  fs.writeFileSync(binary, 'fake');
  for (const model of ['realesrgan-x4plus', 'realesrgan-x4plus-anime']) for (const ext of ['param', 'bin']) fs.writeFileSync(path.join(path.dirname(binary), 'models', `${model}.${ext}`), 'm');
  return cwd;
}
await check('a working GPU is reported with its name', async () => {
  globalThis.__upscale.produced = true;
  globalThis.__upscale.run = async () => ({ stdout: '', stderr: NVIDIA_OUTPUT });
  const status = await runtime.inspectUpscaler(fakeInstall('gpu'));
  assert.equal(status.gpu, true);
  assert.equal(status.device?.name, 'NVIDIA GeForce GTX 1660 Ti');
});
await check('a run that "succeeds" without writing an image means no GPU', async () => {
  globalThis.__upscale.produced = false;
  globalThis.__upscale.run = async () => ({ stdout: '', stderr: 'vkCreateInstance failed -9\ninvalid gpu device' });
  const status = await runtime.inspectUpscaler(fakeInstall('nogpu'));
  assert.equal(status.gpu, false);
  assert.match(status.reason, /No Vulkan GPU/);
});
await check('only a software Vulkan device falls back to resizing', async () => {
  globalThis.__upscale.produced = true;
  globalThis.__upscale.run = async () => ({ stdout: '', stderr: LLVMPIPE_OUTPUT });
  const status = await runtime.inspectUpscaler(fakeInstall('software'));
  assert.equal(status.gpu, false);
  assert.match(status.reason, /software/);
});
await check('a missing model is named', async () => {
  const cwd = fakeInstall('nomodel');
  fs.rmSync(path.join(cwd, 'bin', 'runtime', 'realesrgan', 'models', 'realesrgan-x4plus-anime.bin'));
  const status = await runtime.inspectUpscaler(cwd);
  assert.equal(status.gpu, false);
  assert.match(status.reason, /realesrgan-x4plus-anime/);
});
await check('no binary means not installed', async () => {
  const status = await runtime.inspectUpscaler(path.join(work, 'empty'));
  assert.equal(status.gpu, false);
  assert.equal(status.binaryPath, null);
});

// The Convert menu: four upscale presets and the "upscale" engine.
const presetsFile = path.join(work, 'media-conversion-presets.mjs');
fs.writeFileSync(presetsFile, stripTypeScriptTypes(fs.readFileSync(path.join(root, 'packages/shared/src/media-conversion-presets.ts'), 'utf8')));
Object.assign(stubs, {
  '@cluster/shared': `export * from ${JSON.stringify(pathToFileURL(presetsFile).href)}; export const DEFAULT_RESOURCE_BUDGETS = { maxImageSourceBytes: 512 * 1024 * 1024 };`,
  './gpu-media-leases.js': `export class GpuMediaLeaseCoordinator { async tryAcquire() { return null; } }`,
  './gpu-telemetry.js': `export class GpuTelemetry { async sample() { return { status: 'unavailable', devices: [] }; } snapshot() { return { status: 'unavailable', devices: [] }; } }
    export class GpuEncodeLimiter { run(work) { return work(); } }
    export const computeGpuMediaBudget = () => ({ limit: 0, deviceId: null }); export const verifiedGpuDeviceId = () => false;`,
  './media-gpu-settings.js': `export const mediaGpuSettings = () => ({ parallelJobs: 4, parallelJobsMode: 'automatic' }); export const gpuBudgetOptions = (_s, extra) => ({ maxJobs: 4, ...extra });`,
  './media-conversion.js': `export const registerMediaConversionExecutor = (engine, executor) => { (globalThis.__executors ||= {})[engine] = executor; };`,
  './upscale-runtime.js': `export const UPSCALE_SCALES = [2, 4]; export const UPSCALE_STYLES = ['photo', 'art'];
    export class UpscaleGpuBusyError extends Error {} export class UpscaleInputError extends Error { constructor(code, message) { super(message); this.code = code; } }
    export const forgetUpscalerProbe = () => {}; export const inspectUpscaler = async () => globalThis.__upscale.status;
    export const upscaleImage = async (input) => { globalThis.__upscale.lastInput = input; return globalThis.__upscale.result(input); };`,
});
const shared = await import(pathToFileURL(presetsFile).href);
await load('apps/server/src/core/upscale-conversion.ts');
await check('the Convert menu offers four upscale presets for PNG, JPEG and TIFF pictures', () => {
  const ids = (ext) => shared.mediaConversionPresetsFor('image', ext).filter((preset) => preset.engine === 'upscale').map((preset) => preset.id).sort();
  assert.deepEqual(ids('png'), ['image.upscale-2x-art', 'image.upscale-2x-photo', 'image.upscale-4x-art', 'image.upscale-4x-photo']);
  assert.equal(ids('jpg').length, 4);
  assert.equal(ids('tiff').length, 4);
  assert.deepEqual(ids('svg'), []);
  assert.deepEqual(ids('bmp'), []);
  assert.equal(shared.mediaConversionOutputName('Concept art.png', shared.mediaConversionPreset('image.upscale-4x-art')), 'Concept art (Upscale 4x · art).png');
});
const runPreset = async (id) => globalThis.__executors.upscale({ preset: shared.mediaConversionPreset(id), sourcePath: path.join(work, 'src.png'), outputPath: path.join(work, 'job', 'output.png'), signal: new AbortController().signal, updateProgress: async () => {} });
fs.writeFileSync(path.join(work, 'src.png'), 'x');
await check('the upscale engine says plainly when it only resized', async () => {
  globalThis.__upscale.status = { gpu: false, reason: 'No Vulkan GPU was found on this server.' };
  globalThis.__upscale.result = (input) => ({ engine: 'resize', scale: input.scale, style: input.style });
  const result = await runPreset('image.upscale-2x-photo');
  assert.equal(globalThis.__upscale.lastInput.scale, 2);
  assert.equal(globalThis.__upscale.lastInput.outputFormat, 'png');
  assert.equal(result.acceleration, 'software');
  assert.match(result.notes[0], /not AI upscaled: No Vulkan GPU was found on this server$/);
});
await check('the upscale engine names the GPU and model when Real-ESRGAN ran', async () => {
  globalThis.__upscale.status = { gpu: true, device: { name: 'NVIDIA GeForce GTX 1660 Ti' } };
  globalThis.__upscale.result = () => ({ engine: 'realesrgan', device: 'NVIDIA GeForce GTX 1660 Ti', model: 'realesrgan-x4plus-anime' });
  const result = await runPreset('image.upscale-4x-art');
  assert.equal(globalThis.__upscale.lastInput.style, 'art');
  assert.equal(result.acceleration, 'vulkan');
  assert.match(result.notes[0], /4x on NVIDIA GeForce GTX 1660 Ti with Real-ESRGAN \(realesrgan-x4plus-anime\)/);
});

// Packaging: the Windows build ships the binary, and both installer lists agree.
await check('the Windows build downloads the pinned release and the installers require its files', () => {
  const build = fs.readFileSync(path.join(root, '.github/workflows/cluster-server-windows-build.yml'), 'utf8');
  assert.match(build, /realesrgan-ncnn-vulkan-20220424-windows\.zip/);
  assert.match(build, /abc02804e17982a3be33675e4d471e91ea374e65b70167abc09e31acb412802d/);
  const builder = fs.readFileSync(path.join(root, 'tools/scripts/build-cluster-installer.mjs'), 'utf8');
  const installer = fs.readFileSync(path.join(root, 'tools/installer/Install-Cluster.ps1'), 'utf8');
  for (const file of ['bin/runtime/realesrgan/realesrgan-ncnn-vulkan.exe', 'bin/runtime/realesrgan/models/realesrgan-x4plus.bin', 'bin/runtime/realesrgan/models/realesrgan-x4plus-anime.bin']) {
    assert.ok(builder.includes(`'${file}'`), file);
    assert.ok(installer.includes(`'${file}'`), file);
  }
  assert.ok(fs.existsSync(path.join(root, 'config/third-party/realesrgan-ncnn-vulkan-NOTICE.txt')));
});

fs.rmSync(work, { recursive: true, force: true });
console.log(`${checks}/${checks} image upscale checks passed`);
