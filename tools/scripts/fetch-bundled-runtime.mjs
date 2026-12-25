// Downloads one third-party tool that ships inside the Server installer,
// checks it against its pinned SHA-256, unpacks the listed files into
// bin/runtime/<id>, writes its license notice and checks the build.
//
//   node tools/scripts/fetch-bundled-runtime.mjs ffmpeg
//
// Each tool is described by config/bundled-runtimes/<id>.json, so adding a
// tool means adding one config file and one workflow step; nothing here needs
// to change. Node core only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const configRoot = path.join(root, "config", "bundled-runtimes");

export function loadBundledRuntime(id) {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(String(id || ""))) throw new Error(`Invalid bundled runtime id: ${id}`);
  const config = JSON.parse(fs.readFileSync(path.join(configRoot, `${id}.json`), "utf8"));
  validateBundledRuntime(config, id);
  return config;
}

export function listBundledRuntimes() {
  if (!fs.existsSync(configRoot)) return [];
  return fs.readdirSync(configRoot).filter((name) => name.endsWith(".json")).sort().map((name) => loadBundledRuntime(name.slice(0, -5)));
}

function safeRelative(value, label) {
  const text = String(value || "");
  if (!text || path.isAbsolute(text) || text.includes("\\") || text.split("/").some((part) => part === ".." || part === ".")) throw new Error(`Unsafe ${label}: ${text}`);
  return text;
}

export function validateBundledRuntime(config, id = config?.id) {
  const fail = (message) => { throw new Error(`config/bundled-runtimes/${id}.json: ${message}`); };
  if (config?.schema !== 1 || config.id !== id) fail("schema must be 1 and id must match the file name");
  for (const key of ["name", "version", "license", "build", "url", "sha256", "sourceUrl", "destination", "licenseFile"]) if (typeof config[key] !== "string" || !config[key]) fail(`${key} is required`);
  if (!/^https:\/\/[^\s]+$/.test(config.url) || /\/latest\//.test(config.url)) fail("url must be a pinned https download, not a moving latest link");
  if (!/^https:\/\/[^\s]+$/.test(config.sourceUrl)) fail("sourceUrl must be https");
  if (!/^[a-f0-9]{64}$/.test(config.sha256)) fail("sha256 must be 64 lower-case hex digits");
  if (!safeRelative(config.destination, "destination").startsWith("bin/runtime/")) fail("destination must be under bin/runtime/");
  if (!Array.isArray(config.files) || !config.files.length) fail("files must list what to copy");
  for (const file of config.files) { safeRelative(file.from, "files.from"); safeRelative(file.to.replace(/\/$/, "") || "x", "files.to"); }
  if (!Array.isArray(config.required) || !config.required.length) fail("required must list the files the installer checks");
  for (const file of config.required) safeRelative(file, "required");
  safeRelative(config.licenseFile, "licenseFile");
  return config;
}

/** Installer-relative paths whose SHA-256 the installer records and checks. */
export function bundledRuntimeRequiredArtifacts() {
  return listBundledRuntimes().flatMap((config) => [...config.required, config.licenseFile, "NOTICE.txt"].map((file) => `${config.destination}/${file}`));
}

async function download(url, target) {
  const response = await fetch(url, { redirect: "follow", headers: { "User-Agent": "cluster-release-build" } });
  if (!response.ok || !response.body) throw new Error(`Download failed with HTTP ${response.status}: ${url}`);
  const hash = createHash("sha256");
  const stream = Readable.fromWeb(response.body);
  stream.on("data", (chunk) => hash.update(chunk));
  await pipeline(stream, fs.createWriteStream(target));
  return hash.digest("hex");
}

// When a pinned asset is missing or its hash differs, list what the release
// page offers so the person updating the pin can pick the right asset.
async function describeGithubRelease(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\//.exec(url);
  if (!match) return;
  const [, owner, repo] = match;
  try {
    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases?per_page=8`, { headers: { "User-Agent": "cluster-release-build", Accept: "application/vnd.github+json" } });
    if (!response.ok) { console.error(`Could not list ${owner}/${repo} releases (HTTP ${response.status}).`); return; }
    for (const release of await response.json()) {
      console.error(`Release ${release.tag_name} (${release.published_at})`);
      for (const asset of release.assets || []) if (/win|shared|full|\.zip$|\.7z$/i.test(asset.name)) console.error(`  ${asset.name}  ${asset.size} bytes  ${asset.digest || "no digest"}  ${asset.browser_download_url}`);
    }
  } catch (error) {
    console.error(`Could not list releases: ${error.message}`);
  }
}

// GitHub records a SHA-256 for each release asset. When it has one, it must
// agree with the pin too, so a pin can't be taken from a tampered download.
async function githubAssetDigest(url) {
  const match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url);
  if (!match) return null;
  const [, owner, repo, tag, asset] = match;
  try {
    const response = await fetch(`https://api.github.com/repos/${owner}/${repo}/releases/tags/${tag}`, { headers: { "User-Agent": "cluster-release-build", Accept: "application/vnd.github+json" } });
    if (!response.ok) return null;
    const release = await response.json();
    const digest = (release.assets || []).find((item) => item.name === decodeURIComponent(asset))?.digest;
    return typeof digest === "string" && digest.startsWith("sha256:") ? digest.slice(7) : null;
  } catch {
    return null;
  }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed (${result.status}): ${(result.stderr || result.stdout || "").slice(0, 2000)}`);
  return `${result.stdout || ""}\n${result.stderr || ""}`;
}

function has7z() {
  const result = spawnSync("7z", ["i"], { windowsHide: true, encoding: "utf8" });
  return !result.error && result.status === 0;
}

function extract(archive, folder) {
  fs.mkdirSync(folder, { recursive: true });
  if (has7z()) run("7z", ["x", "-y", `-o${folder}`, archive]);
  else if (/\.zip$/i.test(archive)) run("tar", ["-xf", archive, "-C", folder]);
  else throw new Error("7-Zip is needed to unpack this archive");
}

function unpackedRoot(folder, strip) {
  if (!strip) return folder;
  const entries = fs.readdirSync(folder, { withFileTypes: true });
  if (entries.length !== 1 || !entries[0].isDirectory()) throw new Error(`Expected one top folder in the archive, found ${entries.map((entry) => entry.name).join(", ")}`);
  return path.join(folder, entries[0].name);
}

function copyFiles(config, source, destination) {
  for (const file of config.files) {
    const from = file.from.split("/");
    const name = from.pop();
    const directory = path.join(source, ...from);
    const matches = name.includes("*")
      ? (fs.existsSync(directory) ? fs.readdirSync(directory).filter((entry) => new RegExp(`^${name.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`, "i").test(entry)) : [])
      : (fs.existsSync(path.join(directory, name)) ? [name] : []);
    if (!matches.length) {
      if (file.optional) continue;
      throw new Error(`The archive has no ${file.from}`);
    }
    for (const match of matches) {
      const target = file.to.endsWith("/") ? path.join(destination, ...file.to.split("/").filter(Boolean), match) : path.join(destination, ...file.to.split("/"));
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const real = fs.lstatSync(path.join(directory, match));
      if (!real.isFile()) throw new Error(`Not a regular file in the archive: ${file.from}`);
      fs.copyFileSync(path.join(directory, match), target);
    }
  }
}

export function bundledRuntimeNotice(config) {
  return [
    `${config.name} ${config.version}`,
    "",
    `Cluster Server ships this unmodified third-party build so media work can use the GPU.`,
    `It runs as a separate program; Cluster calls it and does not link to it.`,
    "",
    `License: ${config.license}. The full license text is in ${config.licenseFile} in this folder.`,
    `Build: ${config.build}`,
    `Downloaded from: ${config.url}`,
    `SHA-256 of that download: ${config.sha256}`,
    `Source code for this version: ${config.sourceUrl}`,
    config.buildInfoUrl ? `Build scripts and the source of the libraries in this build: ${config.buildInfoUrl}` : null,
    "",
    "You may copy, change and share this program under the terms of its license.",
    "",
  ].filter((line) => line !== null).join("\r\n");
}

function verifyBuild(config, destination) {
  const verify = config.verify;
  if (!verify) return;
  const command = path.join(destination, ...verify.command.split("/"));
  if (process.platform !== "win32" && command.endsWith(".exe")) {
    console.log(`Skipping the ${config.name} build check: ${verify.command} only runs on Windows.`);
    return;
  }
  const version = run(command, ["-hide_banner", "-version"]);
  if (verify.versionIncludes && !version.includes(verify.versionIncludes)) throw new Error(`${config.name} version drift: expected ${verify.versionIncludes}, got ${version.split(/\r?\n/)[0]}`);
  const lists = { encoders: run(command, ["-hide_banner", "-encoders"]), filters: run(command, ["-hide_banner", "-filters"]), hwaccels: run(command, ["-hide_banner", "-hwaccels"]) };
  const missing = [];
  for (const kind of ["encoders", "filters", "hwaccels"]) {
    for (const name of verify[kind] || []) if (!new RegExp(`(^|\\s)${name}(\\s|$)`, "m").test(lists[kind])) missing.push(`${kind.slice(0, -1)} ${name}`);
  }
  if (missing.length) throw new Error(`${config.name} build is missing: ${missing.join(", ")}`);
  console.log(`${config.name} build check passed: ${version.split(/\r?\n/)[0]}`);
  console.log(`  encoders: ${(verify.encoders || []).join(", ")}`);
  console.log(`  filters: ${(verify.filters || []).join(", ")}`);
  console.log(`  hardware decode: ${(verify.hwaccels || []).join(", ")}`);
}

export async function fetchBundledRuntime(id) {
  const config = loadBundledRuntime(id);
  const destination = path.join(root, ...config.destination.split("/"));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), `cluster-runtime-${id}-`));
  try {
    const archive = path.join(work, path.basename(new URL(config.url).pathname) || `${id}.archive`);
    let actual;
    try {
      actual = await download(config.url, archive);
    } catch (error) {
      await describeGithubRelease(config.url);
      throw error;
    }
    if (actual !== config.sha256) {
      console.error(`Downloaded ${config.url}`);
      console.error(`SHA-256 is ${actual}`);
      await describeGithubRelease(config.url);
      throw new Error(`${config.name} download does not match the pinned SHA-256 ${config.sha256}`);
    }
    const published = await githubAssetDigest(config.url);
    if (published && published !== actual) throw new Error(`${config.name}: GitHub lists SHA-256 ${published} for this asset, but the download is ${actual}`);
    console.log(published ? `${config.name}: the download matches the pin and GitHub's recorded SHA-256.` : `${config.name}: the download matches the pin (GitHub listed no SHA-256 to compare).`);
    const unpacked = path.join(work, "unpacked");
    extract(archive, unpacked);
    fs.rmSync(destination, { recursive: true, force: true });
    fs.mkdirSync(destination, { recursive: true });
    copyFiles(config, unpackedRoot(unpacked, config.stripTopFolder), destination);
    fs.writeFileSync(path.join(destination, "NOTICE.txt"), bundledRuntimeNotice(config));
    for (const file of [...config.required, config.licenseFile, "NOTICE.txt"]) {
      const full = path.join(destination, ...file.split("/"));
      if (!fs.existsSync(full) || fs.statSync(full).size === 0) throw new Error(`${config.name} is missing ${file} after unpacking`);
    }
    verifyBuild(config, destination);
    console.log(`${config.name} ${config.version} is in ${config.destination} (SHA-256 verified).`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ids = process.argv.slice(2);
  if (!ids.length) { console.error("Usage: node tools/scripts/fetch-bundled-runtime.mjs <id> [<id> ...]"); process.exit(2); }
  for (const id of ids) await fetchBundledRuntime(id);
}
