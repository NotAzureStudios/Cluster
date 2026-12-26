import fs from "node:fs/promises";
import path from "node:path";

/**
 * Where to say that Cluster itself is down. The Windows service sends these,
 * so the address is a plain file it can read when nothing else is running.
 * The same rules are checked there: apps/native-alerts-go.
 */
const WEBHOOK = /^https:\/\/discord\.com\/api\/webhooks\/\d{5,}\/[A-Za-z0-9_-]{10,}$/;

export function alertWebhookFile(dataRoot: string) {
  return path.join(dataRoot, "system", "operations", "native-alerts", "discord-webhook.txt");
}

export async function readWebhook(dataRoot: string) {
  return (process.env.CLUSTER_NATIVE_ALERT_DISCORD_WEBHOOK_URL || await fs.readFile(alertWebhookFile(dataRoot), "utf8").catch(() => "")).trim();
}

export async function serverAlertStatus(dataRoot: string) {
  return { configured: Boolean(await readWebhook(dataRoot)) };
}

export async function saveAlertWebhook(dataRoot: string, value: string) {
  const webhook = value.trim().replace(/^https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\//, "https://discord.com/");
  const file = alertWebhookFile(dataRoot);
  if (!webhook) { await fs.rm(file, { force: true }); return serverAlertStatus(dataRoot); }
  if (!WEBHOOK.test(webhook)) throw new Error("That isn't a Discord webhook address.");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.next`, webhook, { mode: 0o600 });
  await fs.rename(`${file}.next`, file);
  return serverAlertStatus(dataRoot);
}

export async function sendTestAlert(dataRoot: string, serverName: string, request: typeof fetch = fetch) {
  const webhook = await readWebhook(dataRoot);
  if (!webhook) throw new Error("Add a Discord webhook first.");
  const response = await request(webhook, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/json" },
    body: JSON.stringify({ content: `Test from ${serverName}. You'll hear here if Cluster goes down.`, allowed_mentions: { parse: [] } }),
  }).catch(() => null);
  if (!response) throw new Error("Discord didn't answer.");
  if (!response.ok) throw new Error(response.status === 404 || response.status === 401 ? "Discord doesn't know that webhook. It may have been deleted." : `Discord refused the message (${response.status}).`);
}
