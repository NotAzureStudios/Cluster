// Bundled FFmpeg: the pinned download config, the installer's file list, the
// license notice, where the Server looks for FFmpeg and the first-run GPU
// self-test. With CLUSTER_EXPECT_BUNDLED_FFMPEG=1 (after
// fetch-bundled-runtime.mjs ffmpeg) it also runs the self-test on the real
// bundled build and prints what this machine's hardware can do.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const { tsImport } = await import("tsx/esm/api");
const runtimes = await import("./fetch-bundled-runtime.mjs");
const paths = await tsImport("../../apps/server/src/core/media-tool-paths.ts", import.meta.url);
const selfTest = await tsImport("../../apps/server/src/core/ffmpeg-self-test.ts", import.meta.url);
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed += 1; console.log(`PASS ${name}`); };

// Pinned config
const ffmpeg = runtimes.loadBundledRuntime("ffmpeg");
check("FFmpeg is pinned to one version and a SHA-256", /^\d+\.\d+(\.\d+)?$/.test(ffmpeg.version) && /^[a-f0-9]{64}$/.test(ffmpeg.sha256) && !/^0+$/.test(ffmpeg.sha256));
check("the download is a versioned asset, not a moving latest link", ffmpeg.url.includes(ffmpeg.version) && !/latest/i.test(ffmpeg.url));
check("the source link is the same FFmpeg version", ffmpeg.sourceUrl.includes(`ffmpeg-${ffmpeg.version}.`));
check("FFmpeg lands where the Server looks first", ffmpeg.destination === "bin/runtime/ffmpeg" && ffmpeg.required.includes("bin/ffmpeg.exe") && ffmpeg.required.includes("bin/ffprobe.exe"));
check("the build check asks for every GPU feature later parts use",
  ["h264_nvenc", "hevc_nvenc", "h264_qsv", "hevc_qsv"].every((name) => ffmpeg.verify.encoders.includes(name))
  && ["scale_cuda", "libplacebo", "zscale"].every((name) => ffmpeg.verify.filters.includes(name))
  && ["cuda", "qsv"].every((name) => ffmpeg.verify.hwaccels.includes(name)));
const bad = (change) => { try { runtimes.validateBundledRuntime({ ...ffmpeg, ...change }, "ffmpeg"); return false; } catch { return true; } };
check("a latest link is refused", bad({ url: "https://github.com/x/y/releases/latest/download/a.zip" }));
check("a placeholder hash is refused", bad({ sha256: "abc" }));
check("a destination outside bin/runtime is refused", bad({ destination: "apps/server" }));
check("a path that climbs out is refused", bad({ files: [{ from: "../x", to: "x" }] }));

// Installer and release
const required = runtimes.bundledRuntimeRequiredArtifacts();
const installer = fs.readFileSync(path.join(root, "tools/installer/Install-Cluster.ps1"), "utf8");
const builder = fs.readFileSync(path.join(root, "tools/scripts/build-cluster-installer.mjs"), "utf8");
check("the installer records the FFmpeg binaries, license and notice", ["bin/ffmpeg.exe", "bin/ffprobe.exe", "LICENSE.txt", "NOTICE.txt"].every((file) => required.includes(`bin/runtime/ffmpeg/${file}`)));
check("the installer checks each FFmpeg file it records", required.filter((file) => file.startsWith("bin/runtime/ffmpeg/")).every((file) => installer.includes(`'${file}'`)));
check("the installer also checks tools that later configs add", installer.includes("$recorded.Name.StartsWith('bin/runtime/')"));
check("the packager takes its list from the configs", builder.includes("...bundledRuntimeRequiredArtifacts()"));
const notice = runtimes.bundledRuntimeNotice(ffmpeg);
check("the notice names the license, the source and the download hash", notice.includes(ffmpeg.license) && notice.includes(ffmpeg.sourceUrl) && notice.includes(ffmpeg.sha256) && notice.includes(ffmpeg.licenseFile));
const build = fs.readFileSync(path.join(root, ".github/workflows/cluster-server-windows-build.yml"), "utf8");
const publish = fs.readFileSync(path.join(root, ".github/workflows/cluster-server-signed-main-publish.yml"), "utf8");
check("the release build downloads FFmpeg before packaging", build.indexOf("fetch-bundled-runtime.mjs ffmpeg") > 0 && build.indexOf("fetch-bundled-runtime.mjs ffmpeg") < build.indexOf("Build complete precompiled Windows Server installer"));
check("each published Server release names FFmpeg's license and source", publish.includes("config/bundled-runtimes") && publish.includes("$bundledNotice") && publish.includes("$($runtime.sourceUrl)"));

// Where the Server looks
delete process.env.CLUSTER_FFMPEG_PATH;
const order = paths.executableCandidates("ffmpeg", path.join("C:", "Cluster"), "win32");
check("the bundled build comes before a hand-placed copy", order[0].endsWith(path.join("bin", "runtime", "ffmpeg", "bin", "ffmpeg.exe")) && order[1].endsWith(path.join("runtime", "ffmpeg", "bin", "ffmpeg.exe")) && !order[1].includes(path.join("bin", "runtime")));
check("apps/server as the working folder still finds the install root", paths.executableCandidates("ffprobe", path.join(root, "apps", "server"), "linux")[0] === path.join(root, "bin", "runtime", "ffmpeg", "bin", "ffprobe"));
process.env.CLUSTER_FFMPEG_PATH = "D:\\tools\\ffmpeg.exe";
check("an explicit path still wins", paths.executableCandidates("ffmpeg", root, "win32")[0] === "D:\\tools\\ffmpeg.exe");
delete process.env.CLUSTER_FFMPEG_PATH;
check("the bundled build is recognised by its path", selfTest.isBundledFfmpeg("C:\\Cluster\\bin\\runtime\\ffmpeg\\bin\\ffmpeg.exe") && !selfTest.isBundledFfmpeg("C:\\ffmpeg\\bin\\ffmpeg.exe"));

// Self-test summary and saved results
const sample = (checks) => ({ schema: 1, ffmpegPath: "ffmpeg", ffmpegVersion: "8", bundled: true, testedAt: new Date().toISOString(), durationMs: 1, checks, working: [] });
check("a GPU pass is summed up by name", selfTest.ffmpegSelfTestSummary(sample([{ id: "nvenc.h264", label: "NVENC H.264", kind: "encode", status: "works" }, { id: "cpu.h264", label: "CPU H.264 (x264)", kind: "encode", status: "works" }])) === "Passed: NVENC H.264");
check("no GPU pass says why", selfTest.ffmpegSelfTestSummary(sample([{ id: "nvenc.h264", label: "NVENC H.264", kind: "encode", status: "failed", detail: "No NVENC capable devices found" }])).includes("No NVENC capable devices found"));
const store = fs.mkdtempSync(path.join(os.tmpdir(), "cluster-ffmpeg-selftest-"));
fs.writeFileSync(path.join(store, "ffmpeg-self-test.json"), JSON.stringify(sample([])));
check("a saved result is reused for the same FFmpeg", Boolean(await selfTest.readFfmpegSelfTest(store, { ffmpegPath: "ffmpeg", ffmpegVersion: "8" })));
check("a new FFmpeg build is tested again", (await selfTest.readFfmpegSelfTest(store, { ffmpegPath: "ffmpeg", ffmpegVersion: "9" })) === null);
check("no FFmpeg means no test", (await selfTest.runFfmpegSelfTest({ ffmpegPath: "ffmpeg", ffmpegVersion: null })) === null);
fs.rmSync(store, { recursive: true, force: true });

// Real FFmpeg: the bundled build in CI, or whatever is on PATH.
const bundledPath = path.join(root, "bin", "runtime", "ffmpeg", "bin", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg");
const expectBundled = process.env.CLUSTER_EXPECT_BUNDLED_FFMPEG === "1";
if (expectBundled) check("the bundled FFmpeg was unpacked", fs.existsSync(bundledPath));
const realPath = fs.existsSync(bundledPath) ? bundledPath : "ffmpeg";
const version = spawnSync(realPath, ["-hide_banner", "-version"], { encoding: "utf8", windowsHide: true });
if (version.status === 0) {
  const result = await selfTest.runFfmpegSelfTest({ ffmpegPath: realPath, ffmpegVersion: version.stdout.split(/\r?\n/)[0] });
  console.log(`Self-test of ${realPath} (${result.durationMs} ms):`);
  for (const item of result.checks) console.log(`  ${item.status.padEnd(12)} ${item.label}${item.detail ? ` — ${item.detail}` : ""}`);
  check("the self-test covers every encoder, decoder and filter", result.checks.length >= 15);
  check("CPU H.264 works, so there is always a fallback", result.checks.find((item) => item.id === "cpu.h264")?.status === "works");
  if (expectBundled) {
    check("the bundled build reports itself as bundled", result.bundled);
    for (const id of ["nvenc.h264", "nvenc.hevc", "qsv.h264", "qsv.hevc", "nvdec.h264", "cuda.scale", "vulkan.libplacebo"]) {
      check(`the bundled build includes ${id} (a CI runner has no GPU, so it may not pass)`, result.checks.find((item) => item.id === id)?.status !== "not_in_build");
    }
    for (const id of ["cpu.hevc", "cpu.zscale"]) check(`${id} works on the bundled build`, result.checks.find((item) => item.id === id)?.status === "works");
  }
} else if (expectBundled) {
  assert.fail(`The bundled FFmpeg did not run: ${version.stderr || version.error}`);
} else {
  console.log("No FFmpeg here; skipped the real self-test.");
}
console.log(`${passed}/${passed} bundled FFmpeg checks passed`);
