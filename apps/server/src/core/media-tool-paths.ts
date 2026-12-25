import path from "node:path";

function workspaceRoot(cwd = process.cwd()) {
  if (path.basename(cwd) === "server" && path.basename(path.dirname(cwd)) === "apps") return path.resolve(cwd, "../..");
  return cwd;
}

/**
 * Where FFmpeg is looked for, in order: an explicit path, the GPU-ready build
 * that ships with the installer (bin/runtime/ffmpeg), a copy placed by hand in
 * runtime/ffmpeg, then PATH.
 */
export function executableCandidates(name: "ffmpeg" | "ffprobe", cwd = process.cwd(), platform: NodeJS.Platform = process.platform) {
  const explicit = String(process.env[name === "ffmpeg" ? "CLUSTER_FFMPEG_PATH" : "CLUSTER_FFPROBE_PATH"] || "").trim();
  if (explicit) return [explicit];
  const file = platform === "win32" ? `${name}.exe` : name;
  const root = workspaceRoot(cwd);
  return [
    path.join(root, "bin", "runtime", "ffmpeg", "bin", file),
    path.join(root, "runtime", "ffmpeg", "bin", file),
  ];
}
