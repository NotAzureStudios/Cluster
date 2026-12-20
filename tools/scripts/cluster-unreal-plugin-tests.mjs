// The Unreal plugin: builds on 5.4–5.8, keeps the editor responsive, shows progress,
// status badges and lock owners, and talks only to Cluster Desktop's Git engine.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const base = "integrations/unreal/ClusterSourceControl";
const read = (file) => readFileSync(path.join(root, base, file), "utf8");
const header = read("Source/ClusterSourceControl/Public/ClusterSourceControlProvider.h");
const provider = read("Source/ClusterSourceControl/Private/ClusterSourceControlProvider.cpp");
const state = read("Source/ClusterSourceControl/Private/ClusterSourceControlState.cpp");
const stateHeader = read("Source/ClusterSourceControl/Public/ClusterSourceControlState.h");
const client = read("Source/ClusterSourceControl/Private/ClusterWorkstationClient.cpp");
const descriptor = JSON.parse(read("ClusterSourceControl.uplugin"));
let count = 0;
const check = (label, fn) => { fn(); count += 1; console.log("PASS", label); };

check("Builds on Unreal 5.4+ with the 5.7 and 5.8 API differences guarded", () => {
  assert.match(header, /#if ENGINE_MAJOR_VERSION != 5 \|\| ENGINE_MINOR_VERSION < 4\n#error "Cluster Source Control needs Unreal Engine 5\.4 or later\."/);
  assert.match(header, /#if ENGINE_MINOR_VERSION >= 7\n    virtual bool GetStateBranchAtIndex/);
  assert.match(header, /#if ENGINE_MINOR_VERSION >= 8\n    virtual bool UsesSoftRevertOnDelete\(\) const override \{ return false; \}\n    virtual TOptional<bool> HasChangesToSync\(\) const override \{ return TOptional<bool>\(\); \}\n    virtual TOptional<bool> HasChangesToCheckIn\(\) const override;\n#else\n    virtual TOptional<bool> IsAtLatestRevision\(\) const override \{ return TOptional<bool>\(\); \}\n    virtual TOptional<int> GetNumLocalChanges\(\) const override;\n#endif/);
  // Flag enums don't compare with 0; the editor's dialog gets the reason a connection failed.
  assert.match(provider, /Init\(EnumHasAnyFlags\(Flags, EInitFlags::AttemptConnection\)\);/);
  assert.match(provider, /if \(!bAvailable\) Result\.Errors\.ErrorMessage = GetStatusText\(\);/);
  assert.doesNotMatch(provider, /Flags & EInitFlags/);
  assert.equal(existsSync(path.join(root, base, "Config")), false, "no config for a settings class that doesn't exist");
});

check("Files outside the project are never sent to the Git engine", () => {
  assert.match(provider, /if \(Relative\.IsEmpty\(\) \|\| Relative == TEXT\("\.\."\) \|\| Relative\.StartsWith\(TEXT\("\.\.\/"\)\)\) return FString\(\);/);
});

check("Status checks the editor doesn't wait for run in the background", () => {
  assert.match(provider, /if \(OperationIs\(InOperation, TEXT\("UpdateStatus"\)\)\) return QueueBackground\(FClusterBackgroundCommand::EKind::Status/);
  // The worker only fetches; the editor thread applies results in Tick.
  const worker = provider.slice(provider.indexOf("Async(EAsyncExecution::ThreadPool"), provider.indexOf("return ECommandResult::Succeeded;\n}\n\nECommandResult::Type FClusterSourceControlProvider::Execute("));
  assert.doesNotMatch(worker, /StateCache|ApplyStatuses|Broadcast|StateForFile/);
  assert.match(provider, /Background\.RemoveAt\(Index\);\n        FinishBackground\(Command, Result, Error\);/);
});

check("Check In and Sync show progress with Cancel, waiting or not", () => {
  assert.match(provider, /FScopedSlowTask Task\(100\.0f, Title\);\n    Task\.MakeDialog\(\/\*bShowCancelButton=\*\/true\);/);
  assert.match(provider, /\[&\]\(\) \{ return Task\.ShouldCancel\(\); \}/);
  assert.match(provider, /Info\.ButtonDetails\.Add\(FNotificationButtonInfo\(\n            LOCTEXT\("Cancel", "Cancel"\)/);
  assert.match(provider, /Command->Notification->SetText\(ProgressText\(Command->Title, Progress\)\);/);
  assert.match(provider, /SetSuccessMessage\(FText::Format\(LOCTEXT\("CheckedIn", "Checked in and pushed to \{0\}\."\)/);
  // Locks are released only after the push lands.
  assert.match(provider, /if \(Result == ECommandResult::Succeeded\)\n    \{\n        if \(InFiles\.Num\(\) > 0\) RefreshStatesBlocking\(InFiles\);\n        if \(bReleaseLocks\) ReleaseOwnedLocks\(InFiles\);/);
});

check("Assets show the editor's revision-control badges and who holds a lock", () => {
  assert.match(stateHeader, /virtual FSlateIcon GetIcon\(\) const override;/);
  assert.match(state, /FRevisionControlStyleManager::GetStyleSetName\(\)/);
  for (const badge of ["CheckedOutByOtherUser", "Branched", "OpenForAdd", "MarkedForDelete", "CheckedOut", "NotInDepot"]) assert.match(state, new RegExp(`TEXT\\("${badge}"\\)`));
  assert.match(state, /LOCTEXT\("LockedBy", "Locked by \{0\}"\)/);
});

check("The plugin reports its real version and helps when Desktop isn't running", () => {
  assert.equal(descriptor.VersionName, "0.5.0");
  assert.match(provider, /IPluginManager::Get\(\)\.FindPlugin\(TEXT\("ClusterSourceControl"\)\)/);
  assert.doesNotMatch(provider, /TEXT\("0\.\d+\.\d+"\)/);
  assert.match(provider, /FPlatformProcess::LaunchURL\(TEXT\("cluster:\/\/open\/dashboard"\), nullptr, nullptr\);/);
  assert.match(client, /TEXT\("Cluster Desktop isn't running\. Open it and sign in\."\)/);
  assert.doesNotMatch(client, /TEXT\("Cluster (Desktop )?Workstation/);
});

check("Unreal never runs Git or holds credentials", () => {
  for (const source of [provider, client, state]) {
    assert.doesNotMatch(source, /CreateProc|ExecProcess|TEXT\("git /);
  }
  assert.doesNotMatch(provider + state, /Authorization|Bearer/);
});

console.log(`cluster-unreal-plugin-tests: ${count} checks passed`);
