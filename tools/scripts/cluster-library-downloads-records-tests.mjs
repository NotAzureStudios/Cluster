// Library → Downloads and My records, account settings without My studio pages,
// one avatar shape everywhere, and the Desktop board/whiteboard icons on web and iOS.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (file) => readFileSync(path.join(root, file), "utf8");
const checks = [];
const check = (name, run) => checks.push([name, run]);

const manifest = read("packages/shared/src/cluster-manifest.ts");

check("Downloads and My records are for everyone, from the menu on your name; Tickets is in the top bar", () => {
  for (const route of ["myRecords", "downloads"]) assert.doesNotMatch(manifest.match(new RegExp(`  ${route}: \\{[^\\n]*`))[0], /tool:|adminOnly|surface:|sidebar:/);
  const topBar = read("packages/renderer/src/features/application/modules/ApplicationProjectTabs.tsx");
  for (const route of ["myRecords", "downloads"]) assert.ok(topBar.includes(`createNavigationState("${route}")`), route);
  assert.match(read("packages/renderer/src/features/shell/TaskbarTransferCenter.tsx"), /openDownloadsPage\(\)/);
  // Phones have no other way to Tickets, so the button stays there too.
  assert.doesNotMatch(read("packages/renderer/src/features/shell/shell-frame.css"), /\.cl-tb-action\.tickets[^{]*\{ display: none/);
  const shell = read("packages/renderer/src/features/application/ClusterApplication.tsx");
  assert.match(shell, /\{screen === "myRecords" && <LazyMyRecordsPage section=\{routeSection\}/);
  assert.match(shell, /\{screen === "downloads" && <LazyDownloadsPage \/>\}/);
  // The Desktop app keeps them in the same places.
  const desktop = read("apps/desktop/Features/Shell/ShellViewModel.cs");
  assert.match(desktop, /new\("records", "My records", "id-badge-2", "myRecords"\)/);
  assert.match(desktop, /new\("downloads", "Downloads", "download", "downloads"\)/);
  const desktopWindow = read("apps/desktop/Features/Shell/MainWindow.axaml");
  for (const section of ["TicketsSection", "RecordsSection", "DownloadsSection"]) { assert.match(desktop, new RegExp(`public Section ${section} \\{ get; \\} = new\\(`)); assert.ok(desktopWindow.includes(`CommandParameter="{Binding ${section}}"`), section); }
  const icons = read("apps/desktop/Theme/Icons.axaml");
  for (const name of ["id-badge-2", "download"]) assert.match(icons, new RegExp(`x:Key="Icon\\.${name}"`));
});

check("My records holds personal records and assigned forms; Packets no longer does", () => {
  const page = read("packages/renderer/src/features/records/MyRecordsPage.tsx");
  assert.match(page, /active === "forms" \? <MyFormsPanel \/> : <PersonnelRecordsPanel \/>/);
  const packets = read("packages/renderer/src/features/packets/PacketsPage.tsx");
  assert.doesNotMatch(packets, /PersonnelRecordsPanel|value: "records"/);
  assert.match(read("packages/renderer/src/features/work/MyWorkPage.tsx"), /openClusterWorkNavigation\(\{ screen: "myRecords" \}\)/);
  const shell = read("packages/renderer/src/features/application/ClusterApplication.tsx");
  assert.match(shell, /setScreen\("myRecords", \{ section: delegatedForms \}\)/);
  assert.doesNotMatch(shell, /screen === "myRecords" \? "records"/);
});

check("Account settings keep only account and preference pages", () => {
  const sections = read("packages/renderer/src/features/settings/account-settings-registry.ts");
  for (const key of ["forms", "git", "licenses"]) assert.doesNotMatch(sections, new RegExp(`key: "${key}"`));
  assert.doesNotMatch(sections, /My studio/);
  assert.doesNotMatch(read("packages/renderer/src/features/application/application-models/time-qa-build.ts"), /"licenses" \| "forms" \| "git"/);
  const page = read("packages/renderer/src/features/settings/AccountSettingsPage.tsx");
  assert.doesNotMatch(page, /GitAccessPanel|MyFormsPanel|MyInventoryLicensesPanel/);
  assert.equal(existsSync(path.join(root, "packages/renderer/src/features/settings/GitAccessPanel.tsx")), false);
  // Desktop still makes its own Git token per computer, and projects still show clone URLs.
  assert.match(read("apps/desktop/Core/ServerClient.cs"), /\/api\/source-control\/git-access\/tokens/);
  assert.match(read("packages/renderer/src/features/source/SourceControlPanel.tsx"), /from "\.\.\/projects\/git-clone-url"/);
  // Assigned licenses and keys live in Inventory → My items.
  assert.match(read("packages/renderer/src/features/application/ClusterApplication.tsx"), /target\.screen === "inventory" && target\.inspectScope === "inventory-seat"\) \{ void setScreen\("inventory", \{ section: "mine" \}\)/);
});

check("Downloads offers the Desktop build that matches this server", async () => {
  const routes = await import(pathToFileURL(path.join(root, "apps/server/dist/domains/downloads/downloads-routes.js")).href);
  assert.deepEqual(routes.desktopDownloads("2.5.14"), {
    version: "2.5.14",
    installerUrl: "https://github.com/NotAzureStudios/Cluster/releases/download/desktop-v2.5.14/Cluster-Desktop-Installer-2.5.14-windows-x64.exe",
    portableUrl: "https://github.com/NotAzureStudios/Cluster/releases/download/desktop-v2.5.14/Cluster-Desktop-2.5.14-windows-x64.zip",
    releaseUrl: "https://github.com/NotAzureStudios/Cluster/releases/tag/desktop-v2.5.14",
  });
  assert.equal(routes.desktopDownloads("0.0.0"), null);
  assert.ok(routes.TESTFLIGHT_LINK.test("https://testflight.apple.com/join/AbCd1234"));
  for (const bad of ["https://testflight.apple.com/nope", "http://testflight.apple.com/join/AbCd1234", "https://evil.example/join/AbCd1234", "javascript:alert(1)"]) assert.equal(routes.TESTFLIGHT_LINK.test(bad), false, bad);
  const source = read("apps/server/src/domains/downloads/downloads-routes.ts");
  assert.match(source, /app\.put\("\/api\/downloads\/ios", async \(request: any, reply: any\) => \{\n    if \(!\(await authorization\.requireAdmin\(request, reply\)\)\) return;/);
  assert.match(source, /patchSettings\(\{ iosTestflightUrl: body\.testflightUrl \}, body\.expectedSettings\)/);
});

check("Each Desktop version is published to its own release, which the signed feed points at", () => {
  assert.match(read("tools/scripts/cluster-sign-desktop-release.mjs"), /releases\/download\/\$\{desktopReleaseTag\(version\)\}\/\$\{filename\}/);
  const publish = read(".github/workflows/cluster-server-signed-main-publish.yml");
  assert.match(publish, /gh release create \$desktopTag \$installer \$portable [^\n]*--latest=false/);
  assert.match(publish, /already holds a different installer; refusing to sign this build/);
  assert.ok(publish.indexOf("gh release create $desktopTag") < publish.indexOf("node tools/scripts/cluster-sign-desktop-release.mjs"), "the release exists before the feed points at it");
});

check("Desktop reports its own install and the Unreal plugin to the page, without raw paths", () => {
  const bridge = read("apps/desktop/Features/Web/NativeBridge.cs");
  for (const capability of ["unreal.projects", "unreal.plugin.install", "unreal.plugin.remove", "unreal.plugin.settings"]) assert.match(bridge.slice(0, bridge.indexOf("OwnCapabilities")), new RegExp(`"${capability.replaceAll(".", "\\.")}"`));
  // The page never opens local files: plugin folders are only highlighted in Explorer.
  assert.ok(!bridge.slice(0, bridge.indexOf("OwnCapabilities =")).includes('"git.local.open"'), "web screens must not open repository files");
  assert.match(bridge, /engine\.CapabilityAsync\("git\.local\.open", new JsonObject \{ \["repositoryId"\] = repository, \["relativePath"\] = folder, \["reveal"\] = true \}\)/);
  for (const capability of ["app.status", "app.update.check", "app.update.install", "app.reveal", "unreal.plugin.reveal"]) assert.match(bridge, new RegExp(`case "${capability.replaceAll(".", "\\.")}":`));
  assert.match(bridge, /\["location"\] = installed \? @"%LOCALAPPDATA%\\Programs\\Cluster" : Path\.GetFileName\(folder\)/);
  const engine = read("apps/workstation-go/unreal_plugin.go");
  assert.match(engine, /"pluginFolder": filepath\.ToSlash\(filepath\.Join\(filepath\.Dir\(filepath\.FromSlash\(project\.relative\)\), "Plugins", unrealPluginName\)\)/);
  const desktop = read("packages/renderer/src/core/desktop.ts");
  for (const capability of ["app.status", "app.update.check", "app.update.install", "app.reveal", "unreal.projects", "unreal.plugin.reveal"]) assert.match(desktop, new RegExp(`\\| "${capability.replaceAll(".", "\\.")}"`));
  assert.match(read("apps/desktop/App.axaml.cs"), /app\.Updates = new AppUpdates\(Updater\.ForCurrentInstall/);
});

check("Every avatar is one rounded square, set in the always-loaded avatar styles", () => {
  const owner = read("packages/renderer/src/styles/components/presence-avatar.css");
  assert.match(owner, /:root \{ --cluster-avatar-radius: 26%; \}/);
  assert.match(owner, /\.cluster-presence-avatar-v227 \{ border-radius: var\(--cluster-avatar-radius\); \}/);
  assert.match(owner, /:where\(\*\):has\(> \.cluster-person-picture\) \{ overflow: hidden; aspect-ratio: 1; \}/);
  assert.doesNotMatch(read("packages/renderer/src/features/application/admin-control-center.css"), /\.cluster-presence-avatar-v227 \{ border-radius: 9px; \}/);
  // No stylesheet gives an avatar or a person picture its own shape.
  const skip = /indicator|fallback|badge|is-group|editor|__over|avatar i\b|-row|stack|strip\b|avatars|picker|upload/;
  const files = [];
  const walk = (dir) => { for (const name of readdirSync(dir)) { const full = path.join(dir, name); if (statSync(full).isDirectory()) walk(full); else if (name.endsWith(".css")) files.push(full); } };
  walk(path.join(root, "packages/renderer/src"));
  const offenders = [];
  for (const file of files) {
    const css = readFileSync(file, "utf8");
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const parts = match[1].split(",").map((part) => part.trim()).filter(Boolean);
      if (!parts.length || !parts.every((part) => { const last = part.split(/\s+/).pop(); return /avatar/.test(last) && !skip.test(last); })) continue;
      for (const radius of match[2].matchAll(/border-radius\s*:\s*([^;}!]+)/g)) {
        const value = radius[1].trim();
        if (value !== "inherit" && !value.startsWith("var(--cluster-avatar-radius")) offenders.push(`${path.relative(root, file)}: ${match[1].trim().slice(-60)} → ${value}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
  assert.match(read("packages/renderer/src/features/application/styles/phase1-identity-v473.css"), /\.profile-account-avatar-v547>\.cluster-presence-avatar-v227\{--avatar-size:72px/);
  assert.match(read("apps/desktop/Controls/PersonBadge.cs"), /CornerRadius = new CornerRadius\(22 \* 0\.26\);/);
  assert.match(read("apps/ios/Cluster/Features/Shell/Components.swift"), /RoundedRectangle\(cornerRadius: size \* 0\.26, style: \.continuous\)/);
  assert.doesNotMatch(read("apps/ios/Cluster/Features/Shell/Components.swift"), /\.clipShape\(Circle\(\)\)/);
});

check("Boards and Whiteboards use the Desktop app's icons on web and iOS", () => {
  const generator = read("tools/scripts/generate-cluster-icons.mjs");
  assert.match(generator, /"board": "layout-kanban"/);
  assert.match(generator, /"whiteboard": "chalkboard"/);
  assert.match(read("apps/desktop/Theme/Icons.axaml"), /Icon\.layout-kanban[\s\S]*Icon\.chalkboard/);
  assert.match(manifest, /board: \{[^\n]*sidebar: \{ section: "work", order: 10, icon: "board" \}/);
  assert.match(manifest, /whiteboard: \{[^\n]*sidebar: \{ section: "work", order: 20, icon: "whiteboard" \}/);
  const catalog = JSON.parse(read("packages/renderer/src/components/icon-catalog.generated.json"));
  for (const name of ["tabler:board", "tabler:whiteboard", "tabler:records"]) assert.ok(catalog[name]?.body, name);
  for (const name of ["cluster.board", "cluster.whiteboard"]) {
    const contents = JSON.parse(read(`apps/ios/Cluster/Resources/Assets.xcassets/${name}.imageset/Contents.json`));
    assert.equal(contents.properties["template-rendering-intent"], "template");
    assert.equal(contents.properties["preserves-vector-representation"], true);
  }
  const search = read("apps/ios/Cluster/Features/Search/SearchView.swift");
  assert.match(search, /case "board": "cluster\.board"\n        case "whiteboard": "cluster\.whiteboard"/);
});

let failed = 0;
for (const [name, run] of checks) {
  try { await run(); console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}\n${error.stack || error}`); }
}
if (failed) process.exit(1);
console.log(`cluster-library-downloads-records-tests: ${checks.length} checks passed`);
