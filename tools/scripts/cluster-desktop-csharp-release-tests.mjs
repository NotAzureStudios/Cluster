#!/usr/bin/env node
// Cluster Desktop (C#): how it's built, signed, installed and kept up to date, and how the
// web screens reach it. The C# logic itself is checked by apps/desktop/tools/Checks in CI.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { generateKeyPairSync, verify } from "node:crypto";
import { canonical, desktopManifest, signManifest } from "./cluster-sign-desktop-release.mjs";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

check("A signed Desktop manifest verifies over its canonical bytes", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const manifest = desktopManifest({ version: "2.5.14", commit: "abc", installer: "out/Cluster-Desktop-Installer-2.5.14-windows-x64.exe", sha256: "a".repeat(64), size: 10, publishedAt: new Date("2026-12-19T12:00:00.123Z") });
  assert.equal(manifest.product, "cluster-desktop");
  assert.equal(manifest.publishedAt, "2026-12-19T12:00:00Z");
  assert.equal(manifest.artifacts[0].url, "https://github.com/NotAzureStudios/Cluster/releases/download/desktop-v2.5.14/Cluster-Desktop-Installer-2.5.14-windows-x64.exe");
  assert.ok(manifest.artifacts[0].filename.toLowerCase().startsWith("cluster-desktop-"), "the update helper only accepts cluster-desktop- files");
  const { signature, ...unsigned } = signManifest(manifest, privateKey);
  assert.ok(verify(null, Buffer.from(canonical(unsigned)), publicKey, Buffer.from(signature, "base64")));
  assert.equal(canonical({ b: 1, a: [true, null, "x"] }), '{"a":[true,null,"x"],"b":1}');
  assert.throws(() => desktopManifest({ version: "2.5", commit: "", installer: "x", sha256: "a".repeat(64), size: 1 }));
  assert.throws(() => desktopManifest({ version: "2.5.14", commit: "", installer: "out/Cluster-Installer.exe", sha256: "a".repeat(64), size: 1 }), /must be named/);
});

check("The signer only signs with the key the app trusts", () => {
  const signer = read("tools/scripts/cluster-sign-desktop-release.mjs");
  assert.match(signer, /apps\/server-launcher-go\/assets\/server-update-public-key\.pem/);
  assert.match(signer, /doesn't match the publisher key the desktop app trusts/);
  assert.match(signer, /The signed manifest doesn't verify/);
});

check("The Windows build bundles the helper, the key, the plugin and pinned Git", () => {
  const build = read("tools/scripts/build-desktop-windows.ps1");
  for (const part of ["cluster-workstation-service.exe", "cluster-update-helper.exe", "update-public-key.pem", "unreal/ClusterSourceControl", "-p:Version=$Version"]) assert.ok(build.includes(part), part);
  assert.ok(build.includes("e3bf78351fe777fba47ddee5950082f8a98bb0f02604fdc7ba3ee2cb68ffa877") && build.includes("5bb771c12b3dacc535e912d0270a010c209d4da2e63819c5918e3547c2defed9"), "Git and Git LFS are hash-pinned");
  assert.ok(build.includes("Cluster-desktop-build-receipt.json") && build.includes("product = 'cluster-desktop'"));
});

check("The installer is per-user, waits for Cluster and reopens it after an update", () => {
  const nsi = read("apps/desktop/installer/Cluster.nsi");
  assert.match(nsi, /RequestExecutionLevel user/);
  assert.match(nsi, /InstallDir "\$LOCALAPPDATA\\Programs\\Cluster"/);
  assert.match(nsi, /taskkill \/F \/IM cluster-workstation-service\.exe/);
  assert.match(nsi, /\$\{GetOptions\} \$R0 "\/RESTART" \$R1/);
  assert.match(nsi, /DeleteRegKey HKCU "Software\\Classes\\cluster"/);
});

check("The updater reads the signed feed the publisher writes, and refuses other products", () => {
  const updater = read("apps/desktop/Core/Updater.cs");
  const publisher = read(".github/workflows/cluster-server-signed-main-publish.yml");
  assert.match(updater, /server-update-feed\/cluster-desktop-stable\.json/);
  assert.ok(publisher.includes("$feedBranch = 'server-update-feed'") && publisher.includes("$feedFile = 'cluster-desktop-stable.json'"));
  assert.match(updater, /Text\(manifest\["product"\]\) != "cluster-desktop"/);
  assert.match(updater, /The downloaded update didn't match its signed checksum/);
  assert.match(updater, /"\/S", "\/RESTART"/);
});

check("Main builds make the release files the release publishes", () => {
  const build = read(".github/workflows/desktop-release.yml");
  assert.match(build, /name: Build Cluster Desktop/);
  assert.match(build, /branches: \[main\]/);
  assert.match(build, /cluster-stamp-release\.mjs/);
  assert.match(build, /name: cluster-desktop-windows-x64-\$\{\{ github\.sha \}\}/);
  assert.match(read(".github/workflows/publish-cluster-manual.yml"), /--name "cluster-desktop-windows-x64-\$SERVER_SHA"/);
});

check("The web screens post requests to the app and replay early links", () => {
  const desktop = read("packages/renderer/src/core/desktop.ts");
  assert.match(desktop, /window\.invokeCSharpAction \?\? window\.chrome\?\.webview\?\.postMessage/);
  assert.match(desktop, /window\.__clusterDeepLinkReady = true;/);
  assert.match(desktop, /__clusterPendingDeepLinks\?\.splice\(0\)/);
  const pane = read("apps/desktop/Features/Web/WebPane.axaml.cs");
  assert.match(pane, /\?embed=desktop&clusterDesktop=1#/);
  assert.match(pane, /window\.__clusterNativeDeliver/);
});

check("Every server gets its own web data, and requests are bound to it", () => {
  assert.match(read("apps/desktop/Features/Web/WebPane.axaml.cs"), /AppStore\.ProfileFolder\(server\.BaseUrl\.ToString\(\)\)/);
  const bridge = read("apps/desktop/Features/Web/NativeBridge.cs");
  assert.match(bridge, /PROFILE_CONTEXT_MISMATCH/);
  assert.match(bridge, /BROKER_EPOCH_EXPIRED/);
  assert.match(bridge, /throw new BridgeException\("NOT_AVAILABLE"/);
});

check("The server resolves a clone's remote to its projects", () => {
  const routes = read("apps/server/src/domains/source-control/source-control-routes.ts");
  assert.match(routes, /deps\.app\.get\("\/api\/source-control\/resolve-repository"/);
  assert.match(read("apps/desktop/Core/Reviews.cs"), /\/api\/source-control\/resolve-repository\?key=/);
});

check("The engine settles conflicts and never waits on an editor", () => {
  const engine = read("apps/workstation-go/main.go");
  assert.match(engine, /case "conflict\.mine", "conflict\.theirs", "conflict\.resolved":/);
  assert.match(engine, /setEnvironmentValue\(env, "GIT_EDITOR", ":"\)/);
  assert.match(engine, /case "git\.local\.open":/);
  const bridge = read("apps/desktop/Features/Web/NativeBridge.cs");
  const forwarded = bridge.slice(bridge.indexOf("EngineCapabilities ="), bridge.indexOf("OwnCapabilities ="));
  assert.ok(!forwarded.includes('"git.local.open"'), "the web screens can't open local files through the engine");
});

const gitRoutes = await import(new URL("../../apps/server/dist/domains/source-control/git-http-routes.js", import.meta.url).href);
check("Desktop's Git token is replaced before it expires", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  assert.deepEqual(gitRoutes.liveGitTokens("u1", now), { credentialType: "git_token", createdById: "u1", revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] });
  const server = read("apps/server/src/domains/source-control/git-http-routes.ts");
  assert.match(server, /findMany\(\{ where: liveGitTokens\(user\.id\)/);
  assert.match(server, /count\(\{ where: liveGitTokens\(user\.id\) \}\)/);
  const shell = read("apps/desktop/Features/Shell/ShellViewModel.cs");
  assert.match(shell, /expires is null \|\| expires > DateTimeOffset\.UtcNow\.AddDays\(30\)/);
  assert.match(shell, /if \(old is \{ \} previous && access\.Tokens\.ContainsKey\(previous\.Id\)\) await client\.RevokeGitTokenAsync\(previous\.Id\);/);
  assert.match(shell, /_ = KeepGitSignedInAsync\(client\);/);
});

check("The Unreal plugin finds the Git engine where Desktop and the engine put it", () => {
  // Engine: ~/.cluster/workstation/source-control-endpoint.json. Desktop reads the same file.
  assert.match(read("apps/workstation-go/main.go"), /return filepath\.Join\(home, "\.cluster", "workstation"\)/);
  assert.match(read("apps/desktop/Core/Workstation.cs"), /Path\.Combine\(home, "\.cluster", "workstation", "source-control-endpoint\.json"\)/);
  const plugin = read("integrations/unreal/ClusterSourceControl/Source/ClusterSourceControl/Private/ClusterWorkstationClient.cpp");
  assert.match(plugin, /GetEnvironmentVariable\(PLATFORM_WINDOWS \? TEXT\("USERPROFILE"\) : TEXT\("HOME"\)\)/);
  assert.match(plugin, /FPaths::Combine\(Home, TEXT\("\.cluster"\), TEXT\("workstation"\), TEXT\("source-control-endpoint\.json"\)\)/);
});

console.log(`cluster-desktop-csharp-release-tests: ${count} checks passed`);
