// For a CI machine only: builds three versions of this checkout, signed with a
// key made for this run, for Test-Signed-Server-Update.ps1. The second one has
// a database migration that fails halfway.
//   node tools/installer/build-test-updates.mjs <output folder> <feed address>
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { stamp } from "../scripts/cluster-stamp-release.mjs";

if (process.env.GITHUB_ACTIONS !== "true") throw new Error("CI only: this replaces the update key in the checkout.");
const root = path.resolve(import.meta.dirname, "../.."), [output, feed] = process.argv.slice(2);
const run = (command, ...args) => {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", shell: command === "npm" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
};
const commit = (message) => { run("git", "add", "-A", "apps/server-launcher-go/assets", "apps/server/prisma"); run("git", "-c", "user.name=ci", "-c", "user.email=ci@localhost", "commit", "-qm", message); };
const canonical = (value) => value && typeof value === "object" ? `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}` : JSON.stringify(value);

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
fs.writeFileSync(path.join(root, "apps/server-launcher-go/assets/server-update-public-key.pem"), publicKey.export({ format: "pem", type: "spki" }));
commit("test key");
const { line } = JSON.parse(fs.readFileSync(path.join(root, "config/release-candidate.json"), "utf8"));
const broken = path.join(root, "apps/server/prisma/migrations/99990101000000_broken_on_purpose");

for (const [name, patch] of [["first", 9001], ["broken", 9002], ["good", 9003]]) {
  if (name === "broken") {
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, "migration.sql"), 'CREATE TABLE "BrokenOnPurpose" ("id" TEXT);\nSELECT 1 / count(*) FROM "BrokenOnPurpose";\n');
    commit("a migration that fails");
  }
  if (name === "good") { fs.rmSync(broken, { recursive: true }); commit("without it"); }
  const version = `${line}.${patch}`;
  stamp(version);
  for (const script of ["build-native-host", "build-server-launcher", "build-cluster-server-entry", "build-update-helper", "build-workstation-service"]) run("node", `tools/scripts/${script}.mjs`);
  run("npm", "run", "build");
  run("npm", "run", "cluster:installer:build");
  const folder = path.join(output, name), installer = path.join(folder, "Cluster-Installer.exe");
  fs.mkdirSync(folder, { recursive: true });
  fs.copyFileSync(path.join(root, "bin/Cluster-Installer.exe"), installer);
  const release = JSON.parse(fs.readFileSync(path.join(root, "config/release-candidate.json"), "utf8"));
  const manifest = {
    schemaVersion: 1, product: "cluster-server", target: "server-windows-x64", channel: "main",
    release: release.release, sequence: release.sequence, sourceVersion: release.sourceVersion,
    commit: spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim(),
    artifact: { kind: "installer", filename: "Cluster-Installer.exe", url: `${feed}/${name}/Cluster-Installer.exe`, sha256: createHash("sha256").update(fs.readFileSync(installer)).digest("hex"), size: fs.statSync(installer).size },
  };
  fs.writeFileSync(path.join(folder, "manifest.json"), JSON.stringify({ ...manifest, signature: sign(null, Buffer.from(canonical(manifest)), privateKey).toString("base64") }));
  console.log(`Built ${name}: ${version}`);
}
