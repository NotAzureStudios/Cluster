// Signs the Cluster Desktop update manifest for an already-built, released installer.
// The desktop app trusts the same Ed25519 publisher key as the Server; the signed
// "product": "cluster-desktop" keeps a Server manifest from ever being a Desktop update.
// Key material comes from the protected release environment (CLUSTER_SERVER_SIGNING_KEY_FILE).
import fs from "node:fs";
import path from "node:path";
import { createHash, createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
function option(name) {
  const i = args.indexOf(name);
  if (i < 0 || i + 1 >= args.length || args[i + 1].startsWith("--")) throw Error(`Missing ${name}`);
  return args[i + 1];
}
function assert(condition, message) { if (!condition) throw Error(message); }

/** Sorted keys, no spaces: the exact bytes the update helper checks. */
export function canonical(value) {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
  return JSON.stringify(value);
}

/** The GitHub release that holds one Desktop version's installer and portable ZIP. */
export const desktopReleaseTag = (version) => `desktop-v${version}`;

export function desktopManifest({ version, commit, installer, sha256, size, repository = "NotAzureStudios/Cluster", publishedAt = new Date() }) {
  assert(/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version), "Version must be major.minor.patch");
  assert(/^[0-9a-f]{64}$/.test(sha256) && size > 0, "Installer hash and size are required");
  const filename = `Cluster-Desktop-Installer-${version}-windows-x64.exe`;
  assert(path.basename(installer) === filename, `The installer must be named ${filename}`);
  return {
    schemaVersion: 1,
    product: "cluster-desktop",
    version,
    channel: "stable",
    commit,
    publishedAt: publishedAt.toISOString().replace(/\.\d{3}Z$/, "Z"),
    artifacts: [{
      platform: "windows", arch: "x64", kind: "installer", version, filename,
      url: `https://github.com/${repository}/releases/download/${desktopReleaseTag(version)}/${filename}`, sha256, size,
    }],
  };
}

export function signManifest(manifest, privateKey) {
  const signature = sign(null, Buffer.from(canonical(manifest)), privateKey).toString("base64");
  return { ...manifest, signature };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const installer = path.resolve(option("--installer"));
  const output = path.resolve(option("--output"));
  const keyFile = process.env.CLUSTER_SERVER_SIGNING_KEY_FILE;
  assert(keyFile && fs.existsSync(keyFile), "Set CLUSTER_SERVER_SIGNING_KEY_FILE to the protected Ed25519 private key");
  const key = createPrivateKey(fs.readFileSync(keyFile));
  assert(key.asymmetricKeyType === "ed25519", "Release signing requires Ed25519");
  const trusted = fs.readFileSync(path.join(root, "apps/server-launcher-go/assets/server-update-public-key.pem"), "utf8").replace(/\r\n/g, "\n").trim();
  assert(createPublicKey(key).export({ format: "pem", type: "spki" }).toString().trim() === trusted, "Signing key doesn't match the publisher key the desktop app trusts");
  const bytes = fs.readFileSync(installer);
  const manifest = desktopManifest({
    version: option("--version"), commit: option("--commit"), installer,
    sha256: createHash("sha256").update(bytes).digest("hex"), size: bytes.length,
  });
  const signed = signManifest(manifest, key);
  const { signature, ...unsigned } = signed;
  assert(verify(null, Buffer.from(canonical(unsigned)), createPublicKey(trusted), Buffer.from(signature, "base64")), "The signed manifest doesn't verify");
  fs.writeFileSync(output, JSON.stringify(signed, null, 2) + "\n");
  console.log(`Signed Cluster Desktop ${manifest.version} manifest: ${output}`);
}
