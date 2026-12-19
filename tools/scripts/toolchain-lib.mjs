import { readFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";

export const root = process.cwd();
export const versions = JSON.parse(await readFile(path.join(root, "config", "toolchain-versions.json"), "utf8"));

export function parseVersion(value) {
  return String(value || "").replace(/^v/, "").match(/\d+(?:\.\d+){0,3}/)?.[0] || "0";
}
export function compareVersions(a, b) {
  const aa = parseVersion(a).split(".").map(Number);
  const bb = parseVersion(b).split(".").map(Number);
  for (let i = 0; i < Math.max(aa.length, bb.length); i += 1) {
    const delta = (aa[i] || 0) - (bb[i] || 0);
    if (delta) return delta;
  }
  return 0;
}
export function commandPath(command, env = process.env) {
  const probe = spawnSync(process.platform === "win32" ? "where" : "which", [command], { encoding: "utf8", windowsHide: true, env });
  if (probe.status !== 0) return "";
  return String(probe.stdout || "").split(/\r?\n/).map((v) => v.trim()).find(Boolean) || "";
}
export function commandVersion(command, args = ["--version"], env = process.env) {
  const result = spawnSync(command, args, { encoding: "utf8", windowsHide: true, env });
  if (result.status !== 0) return "";
  return parseVersion(`${result.stdout || ""}\n${result.stderr || ""}`);
}

