#pragma once

#include "CoreMinimal.h"
#include "ISourceControlProvider.h"
#include "ClusterSourceControlState.h"
#include "ClusterWorkstationClient.h"
#include "Runtime/Launch/Resources/Version.h"

#if ENGINE_MAJOR_VERSION != 5 || ENGINE_MINOR_VERSION < 4
#error "Cluster Source Control needs Unreal Engine 5.4 or later."
#endif

class SNotificationItem;

/** One file's status as Cluster Desktop's Git engine reports it. Plain data, so any thread can carry it. */
struct FClusterFileStatus
{
    FString Path;
    FString State;
    bool bTracked = false;
    bool bIgnored = false;
    bool bBinary = false;
    bool bLockable = false;
    FString LockOwnership;
    FString LockOwner;
};

/**
 * Work the editor asked for without waiting: a status refresh, or a Check In /
 * Sync that Cluster Desktop runs. A worker thread does the talking; the editor
 * thread applies the results and reports completion in Tick().
 */
struct FClusterBackgroundCommand : public TSharedFromThis<FClusterBackgroundCommand, ESPMode::ThreadSafe>
{
    enum class EKind { Status, Operation };

    FClusterBackgroundCommand(EKind InKind, const FSourceControlOperationRef& InOperation, FSourceControlOperationComplete InCompletion)
        : Kind(InKind), Operation(InOperation), Completion(MoveTemp(InCompletion))
    {
    }

    const EKind Kind;
    FSourceControlOperationRef Operation;
    FSourceControlOperationComplete Completion;
    FClusterWorkstationClient Client;
    FString RepositoryId;
    /** Absolute filenames, and each file's path in the repository. */
    TArray<FString> Files;
    TMap<FString, FString> FullByRepoPath;
    TSharedPtr<FJsonObject> Input;
    bool bWithHistory = false;
    bool bReleaseLocks = false;
    FText Title;
    /** Editor thread only. */
    TSharedPtr<SNotificationItem> Notification;

    mutable FCriticalSection Mutex;
    /** Guarded by Mutex. */
    bool bCancelRequested = false;
    bool bFinished = false;
    ECommandResult::Type Result = ECommandResult::Failed;
    FString Error;
    FClusterWorkstationOperationSnapshot Progress;
    TArray<FClusterFileStatus> Statuses;
    TMap<FString, TArray<FClusterWorkstationHistoryEntry>> Histories;
};

using FClusterBackgroundCommandRef = TSharedRef<FClusterBackgroundCommand, ESPMode::ThreadSafe>;

class CLUSTERSOURCECONTROL_API FClusterSourceControlProvider final : public ISourceControlProvider
{
public:
    FClusterSourceControlProvider();
    virtual ~FClusterSourceControlProvider() override = default;

    virtual void Init(bool bForceConnection = true) override;
#if ENGINE_MINOR_VERSION >= 8
    /** The Revision Control dialog's entry point: says why a connection failed. */
    virtual FInitResult Init(EInitFlags Flags) override;
#endif
    virtual void Close() override;
    virtual FText GetStatusText() const override;
    virtual TMap<EStatus, FString> GetStatus() const override;
    virtual bool IsEnabled() const override { return bEnabled; }
    virtual bool IsAvailable() const override { return bAvailable; }
    virtual const FName& GetName() const override;
    virtual bool QueryStateBranchConfig(const FString&, const FString&) override { return false; }
    virtual void RegisterStateBranches(const TArray<FString>&, const FString&) override {}
    virtual int32 GetStateBranchIndex(const FString&) const override { return INDEX_NONE; }
#if ENGINE_MINOR_VERSION >= 7
    virtual bool GetStateBranchAtIndex(int32, FString&) const override { return false; }
#endif
    virtual ECommandResult::Type GetState(const TArray<FString>& InFiles, TArray<FSourceControlStateRef>& OutState, EStateCacheUsage::Type InStateCacheUsage) override;
    virtual ECommandResult::Type GetState(const TArray<FSourceControlChangelistRef>&, TArray<FSourceControlChangelistStateRef>& OutState, EStateCacheUsage::Type) override { OutState.Reset(); return ECommandResult::Failed; }
    virtual TArray<FSourceControlStateRef> GetCachedStateByPredicate(TFunctionRef<bool(const FSourceControlStateRef&)> Predicate) const override;
    virtual FDelegateHandle RegisterSourceControlStateChanged_Handle(const FSourceControlStateChanged::FDelegate& Delegate) override { return OnSourceControlStateChanged.Add(Delegate); }
    virtual void UnregisterSourceControlStateChanged_Handle(FDelegateHandle Handle) override { OnSourceControlStateChanged.Remove(Handle); }
    virtual ECommandResult::Type Execute(const FSourceControlOperationRef& InOperation, FSourceControlChangelistPtr InChangelist, const TArray<FString>& InFiles, EConcurrency::Type InConcurrency = EConcurrency::Synchronous, const FSourceControlOperationComplete& InOperationCompleteDelegate = FSourceControlOperationComplete()) override;
    virtual bool CanExecuteOperation(const FSourceControlOperationRef& InOperation) const override;
    virtual bool CanCancelOperation(const FSourceControlOperationRef& InOperation) const override;
    virtual void CancelOperation(const FSourceControlOperationRef& InOperation) override;
    virtual bool UsesLocalReadOnlyState() const override { return false; }
    virtual bool UsesChangelists() const override { return false; }
    virtual bool UsesUncontrolledChangelists() const override { return false; }
    virtual bool UsesCheckout() const override { return true; }
    virtual bool UsesFileRevisions() const override { return true; }
    virtual bool UsesSnapshots() const override { return false; }
    virtual bool AllowsDiffAgainstDepot() const override { return true; }
#if ENGINE_MINOR_VERSION >= 8
    virtual bool UsesSoftRevertOnDelete() const override { return false; }
    virtual TOptional<bool> HasChangesToSync() const override { return TOptional<bool>(); }
    virtual TOptional<bool> HasChangesToCheckIn() const override;
#else
    virtual TOptional<bool> IsAtLatestRevision() const override { return TOptional<bool>(); }
    virtual TOptional<int> GetNumLocalChanges() const override;
#endif
    virtual void Tick() override;
    virtual TArray<TSharedRef<ISourceControlLabel>> GetLabels(const FString&) const override { return {}; }
    virtual TArray<FSourceControlChangelistRef> GetChangelists(EStateCacheUsage::Type) override { return {}; }
#if SOURCE_CONTROL_WITH_SLATE
    virtual TSharedRef<SWidget> MakeSettingsWidget() const override;
#endif

    using ISourceControlProvider::Execute;

private:
    bool ResolveRepository();
    /** The file's path in the repository, or empty for files outside the project (engine and plugin content). */
    FString ToRepositoryRelativePath(const FString& Filename) const;
    FClusterSourceControlStateRef StateForFile(const FString& Filename);
    /** Absolute filename by repository path, for the files that belong to the repository. */
    TMap<FString, FString> RepositoryPathsFor(const TArray<FString>& Files);
    void ApplyStatuses(const TArray<FClusterFileStatus>& Statuses, const TMap<FString, FString>& FullByRepoPath);
    void ApplyHistory(const FString& Full, const FString& RepoPath, const TArray<FClusterWorkstationHistoryEntry>& Entries);
    bool RefreshStatesBlocking(const TArray<FString>& Files);
    bool HydrateHistoryBlocking(const TArray<FString>& Files);
    bool ExecuteWorkstationAction(const FString& Action, const TArray<FString>& Files, const TSharedPtr<FJsonObject>& Input, float TimeoutSeconds);
    void ReleaseOwnedLocks(const TArray<FString>& Files);
    /** The Git engine's input for a Check In or Sync, and whether locks are released afterwards. */
    TSharedPtr<FJsonObject> EngineOperationInput(const FSourceControlOperationRef& InOperation, bool& bOutReleaseLocks) const;
    void FinishCheckIn(const FSourceControlOperationRef& InOperation, ECommandResult::Type Result) const;
    ECommandResult::Type ExecuteSynchronously(const FSourceControlOperationRef& InOperation, const TArray<FString>& InFiles, const FSourceControlOperationComplete& InOperationCompleteDelegate);
    ECommandResult::Type RunEngineOperationWithDialog(const FSourceControlOperationRef& InOperation, const TArray<FString>& InFiles);
    ECommandResult::Type QueueBackground(FClusterBackgroundCommand::EKind Kind, const FSourceControlOperationRef& InOperation, const TArray<FString>& InFiles, const FSourceControlOperationComplete& InOperationCompleteDelegate);
    void FinishBackground(const FClusterBackgroundCommandRef& Command, ECommandResult::Type Result, const FString& Error);

    FClusterWorkstationClient Client;
    FString RepositoryId;
    FString RepositoryName;
    FString ProjectRelativePrefix;
    FString LastError;
    bool bEnabled = true;
    bool bAvailable = false;
    TMap<FString, FClusterSourceControlStateRef> StateCache;
    FSourceControlStateChanged OnSourceControlStateChanged;
    TArray<FClusterBackgroundCommandRef> Background;
};
