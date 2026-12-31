import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { managerSource } from "./cluster-manager-source.mjs";

const source = path => readFileSync(path,"utf8");
const main = source("apps/server-launcher-go/main.go");
const runtime = source("apps/server-launcher-go/runtime_windows.go");
const admission = source("apps/server-launcher-go/managed_release_admission.go");
const panel = managerSource;
const service = source("apps/server-launcher-go/windows_service.go");
const logging = source("apps/server-launcher-go/native_logging.go");

const managedStart = main.split("if managedInstall {")[1]?.split("\n\tneedsBuild :=")[0];
assert.ok(managedStart, "managed release requires an early return before development build path");
assert.match(managedStart, /installedDependencyGraphHealthy\(root\)/);
assert.match(managedStart, /verifyManagedStartup\(root, force, prebuiltReady, dependenciesReady\)/);
assert.match(managedStart, /runManagedDatabaseCommandContext\(ctx, root, node, env, "deploy"\)/);
assert.match(managedStart, /return nil/);
assert.doesNotMatch(managedStart, /runNpm|db:generate|build:server|build:web/);

const deploy = main.split("func runManagedDatabaseCommandContext(")[1]?.split("\nfunc runNpm(")[0];
assert.ok(deploy, "managed Prisma runner must be distinct from npm");
assert.match(deploy, /exec\.CommandContext\(ctx, node, script, action\)/);
assert.match(deploy, /database-command\.mjs/);
assert.match(deploy, /prisma.*build.*index\.js/);
assert.match(deploy, /ctx\.Err\(\)/);
assert.doesNotMatch(deploy, /runNpm|\bnpm\b|build:server|build:web/);

assert.match(admission, /ManagedBy != "cluster-installer"/);
assert.match(admission, /if explicitRepair \{/);
assert.match(admission, /cannot be source-repaired in place/);
assert.match(main, /if options\.repair && fileExists/);
assert.match(panel, /if forceRepair && fileExists/);
assert.match(runtime, /installerNodeRoot := filepath\.Join\(filepath\.Dir\(root\), "Toolchains"/);
assert.match(runtime, /managed Cluster Node\.js runtime is missing/);
assert.match(runtime, /normal startup will not download runtimes/);
assert.match(panel, /runManagedDatabaseCommandContext\(context\.Background\(\), root, node, readEnvFile\([^\n]*"doctor"\)/);

assert.match(logging, /func rotateNativeSessionLog/);
assert.match(logging, /func redactNativeLogLine/);
assert.match(logging, /func openNativeLineLogWriter/);
assert.match(logging, /nativeLogMaxLineBytes = 64 \* 1024/);
assert.match(panel, /scanBoundedNativeLines\(reader,/);
assert.match(panel, /redactNativeLogLine\(raw\)/);
assert.match(logging, /func scanBoundedNativeLines/);
assert.match(panel, /openNativeLineLogWriter\(logPath, 32\*1024\*1024, 4\)/);
assert.match(service, /openNativeLineLogWriter\(serviceLogPath\(root\), 32\*1024\*1024, 4\)/);
assert.match(service, /errServiceHostUnexpectedExit/);
// A Server that was running and crashed is always started again; one that never
// came up fails the service, so the updater can put the previous version back.
assert.match(service, /for attempt := 0; !readyAt\.IsZero\(\) && err != nil && ctx\.Err\(\) == nil; attempt\+\+/);
assert.match(service, /serviceRecoveryDelay\(attempt\)/);

const offline = source("apps/server-launcher-go/offline_diagnostics.go");
const provision = source("apps/server-launcher-go/service_provision_windows.go");
assert.match(main, /flag\.Bool\("diagnose"/);
assert.match(main, /writeNativeOfflineDiagnostics\(os\.Stdout, report\)/);
assert.match(panel, /collectNativeOfflineDiagnostics\(root\)/);
assert.match(offline, /os\.Lstat/);
assert.doesNotMatch(offline, /exec\.Command|os\.WriteFile|os\.RemoveAll|MkdirAll/);
assert.match(provision, /"icacls\.exe"/);
assert.match(provision, /"\/grant:r"/);
assert.doesNotMatch(provision, /"\/T"|LocalSystem/);
assert.match(service, /provisionClusterServiceWorkspace\(root\)/);
assert.match(runtime, /inspectEmbeddedPostgresData\(data\)/);
assert.match(runtime, /publishNewPostgresDataDirectory\(temporary, data\)/);
const postgresInit = runtime.split("func ensureDatabase(root string)")[1]?.split("if !portFree(port)")[0];
assert.ok(postgresInit, "Windows PostgreSQL boot path missing");
assert.doesNotMatch(postgresInit, /stageRuntimeDirectory\(temporary, data\)|os\.RemoveAll\(temporary\)/);
const managedRepair = source("apps/server-launcher-go/managed_repair.go");
const windowsRepair = source("apps/server-launcher-go/managed_repair_windows.go");
assert.match(main, /flag\.Bool\("repair-managed"/);
assert.match(main, /repairManagedInstallation\(root\)/);
assert.match(panel, /case idFix: c\.FixEverything\(\)/);
// Files are repaired only while Cluster is down, and before it's started again.
const fixing = panel.split("func (c *windowsServerController) fixSteps()")[1];
assert.ok(fixing.indexOf("if state != panelRunning {") < fixing.indexOf("repairManagedInstallation(root)"));
assert.ok(fixing.indexOf("repairManagedInstallation(root)") < fixing.indexOf('"Starting Cluster"'));
assert.match(managedRepair, /validateManagedRepairRoot/);
assert.match(managedRepair, /PG_VERSION/);
assert.match(windowsRepair, /service\.State != serviceStopped/);
assert.match(windowsRepair, /repairManagedWorkspaceLinks/);
assert.match(windowsRepair, /verifySHA256\(archive,trustedNodeArchiveSHA256\)/);
assert.match(windowsRepair, /extractPinnedNode/);
assert.match(windowsRepair, /checkManagedReleaseArtifactHashes\(root\)/);
const integrity = source("apps/server-launcher-go/managed_repair_integrity.go");
assert.match(integrity, /sha256\.New\(\)/);
assert.match(integrity, /managedReleaseHashFiles/);
assert.match(integrity, /prebuilt-runtime\.json/);
assert.match(windowsRepair, /installPostgresRuntime\(root,pgRoot\)/);
assert.doesNotMatch(windowsRepair, /runNpm|db:generate|build:server|build:web|os\.RemoveAll\(.*postgresql/);
console.log("PASS: native managed startup, bounded self-repair, offline diagnostics, data-preserving PostgreSQL init and logging");
