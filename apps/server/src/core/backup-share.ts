import { spawn } from "node:child_process";
import path from "node:path";

import { nativeUpdateBinary } from "./server-auto-update.js";

/** \\nas\backups\cluster → \\nas\backups, or null for an ordinary folder. */
export function networkShare(folder: string) {
  const match = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(folder.trim());
  return match ? `\\\\${match[1]}\\${match[2]}` : null;
}

/**
 * Cluster's Windows service has no account of its own on a NAS, so it signs in
 * to the share first. The password goes over stdin, never a command line.
 */
export async function openBackupShare(dataRoot: string, folder: string, username: string, password: string) {
  const share = networkShare(folder);
  if (!share || process.platform !== "win32" || !username) return;
  const native = nativeUpdateBinary(dataRoot);
  if (!native) throw new Error("This server can't sign in to a network folder.");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(native.binary, ["--root", native.root, "--open-share"], { cwd: path.dirname(native.binary), windowsHide: true, stdio: ["pipe", "ignore", "pipe"], timeout: 60_000 });
    let problem = "";
    child.stderr.on("data", (chunk) => { problem = (problem + String(chunk)).slice(-2000); });
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolve() : reject(new Error(problem.trim().split("\n").pop()?.trim() || `${share} didn't answer.`)));
    child.stdin.end(JSON.stringify({ share, username, password }));
  });
}
