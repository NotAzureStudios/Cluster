import path from "node:path";
import { readSmallFile, writeSmallFile } from "./small-file.js";

/**
 * Being noticed when the PC itself is gone. Cluster calls an address every
 * minute, and a service like Uptime Kuma or healthchecks.io speaks up when the
 * calls stop. Or something on another machine, like a NAS, asks Cluster.
 */
type WatchFile = { url: string; lastAt: string | null; error: string | null };

export function createServerWatch(dataRoot: string, request: typeof fetch = fetch) {
  const file = path.join(dataRoot, "system", "operations", "outside-watch.json");
  const read = async (): Promise<WatchFile> => ({ url: "", lastAt: null, error: null, ...await readSmallFile<WatchFile>(file).catch(() => null) });

  async function status() {
    const saved = await read();
    let host: string | null = null;
    try { host = saved.url ? new URL(saved.url).host : null; } catch { /* shown as off */ }
    // The address works like a password, so only its host is shown.
    return { host, lastAt: saved.lastAt, error: saved.error };
  }

  async function call(url: string) {
    const response = await request(url, { redirect: "follow", signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (!response) throw new Error(`${new URL(url).host} didn't answer.`);
    if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}.`);
  }

  async function configure(raw: string) {
    const url = raw.trim();
    if (!url) { await writeSmallFile(file, { url: "", lastAt: null, error: null }); return; }
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new Error("That isn't a web address."); }
    if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("That isn't a web address.");
    await call(url);
    await writeSmallFile(file, { url, lastAt: new Date().toISOString(), error: null });
  }

  async function tick(now = Date.now()) {
    const saved = await read();
    if (!saved.url) return;
    try { await call(saved.url); await writeSmallFile(file, { ...saved, lastAt: new Date(now).toISOString(), error: null }); }
    catch (error) { await writeSmallFile(file, { ...saved, error: error instanceof Error ? error.message : "The call didn't work." }); }
  }

  return { status, configure, tick };
}

const quoted = (value: string) => JSON.stringify(value);

/** A Docker Compose file for a NAS: it asks Cluster every minute, and tells the
 *  same Discord channel after three misses and once it's back. */
export function watcherCompose(input: { address: string; webhook: string; name: string }) {
  const script = [
    "fails=0; down=0",
    "say() { wget -q -O /dev/null --header 'Content-Type: application/json' --post-data \"{\\\"content\\\":\\\"$1\\\"}\" \"$WEBHOOK\"; }",
    "while :; do",
    "  if wget -q -T 15 -O /dev/null \"$ADDRESS/health\"; then",
    "    [ $down = 1 ] && say \"🟢 **$NAME** can be reached again.\"",
    "    fails=0; down=0",
    "  else",
    "    fails=$((fails+1))",
    "    if [ $fails -ge 3 ] && [ $down = 0 ]; then say \"🔴 **$NAME** can't be reached.\" && down=1; fi",
    "  fi",
    "  sleep 60",
    "done",
  ];
  return [
    "# Watches Cluster from another machine, and says so in Discord when it can't be reached.",
    "# On a NAS, add this as a custom app. Keep it private: the webhook works like a password.",
    "services:", "  watch-cluster:", "    image: alpine:3", "    restart: unless-stopped", "    environment:",
    `      ADDRESS: ${quoted(input.address)}`, `      WEBHOOK: ${quoted(input.webhook)}`, `      NAME: ${quoted(input.name.replace(/["\\$`]/g, ""))}`,
    "    command:", "      - sh", "      - -c", "      - |",
    // Compose reads a single $ itself.
    ...script.map((line) => `        ${line.replaceAll("$", "$$$$")}`), "",
  ].join("\n");
}
