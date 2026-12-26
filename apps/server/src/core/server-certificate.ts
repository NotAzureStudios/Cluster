import path from "node:path";
import { readSmallFile, writeSmallFile } from "./small-file.js";

/** What Cluster's gateway needs to get and renew its own certificate, and how
 *  that went. The names match apps/host-go/certificate.go. */
type CertificateFile = { automatic: boolean; email: string; domain: string; expiresAt: string; triedAt: string; error: string; ask: boolean };

export function certificateFiles(dataRoot: string) {
  return { certificate: path.join(dataRoot, "system", "tls", "certificate.pem"), key: path.join(dataRoot, "system", "tls", "key.pem") };
}

const planFile = (dataRoot: string) => path.join(dataRoot, "system", "operations", "certificate.json");

export async function certificateStatus(dataRoot: string, settings: { publicWebUrl?: unknown; webTlsCertFile?: unknown }) {
  const saved = await readSmallFile<CertificateFile>(planFile(dataRoot)).catch(() => null);
  const files = certificateFiles(dataRoot);
  let domain = "";
  try { domain = new URL(String(settings.publicWebUrl || "")).hostname; } catch { /* none set */ }
  return {
    automatic: Boolean(saved?.automatic), email: saved?.email || "", domain, working: Boolean(saved?.ask),
    expiresAt: saved?.domain === domain ? saved?.expiresAt || null : null, triedAt: saved?.triedAt || null, error: saved?.error || null,
    inUse: path.normalize(String(settings.webTlsCertFile || "").trim()).toLowerCase() === files.certificate.toLowerCase(),
    certificateFile: files.certificate, keyFile: files.key,
  };
}

export async function setAutomaticCertificate(dataRoot: string, input: { automatic: boolean; email?: string }) {
  const saved = await readSmallFile<CertificateFile>(planFile(dataRoot)).catch(() => null);
  await writeSmallFile(planFile(dataRoot), { domain: "", expiresAt: "", triedAt: "", ...saved, error: "", automatic: input.automatic, email: (input.email ?? saved?.email ?? "").trim(), ask: input.automatic });
}
