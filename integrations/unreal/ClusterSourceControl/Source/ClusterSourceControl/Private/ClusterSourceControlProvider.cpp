#include "ClusterSourceControlProvider.h"

#include "Async/Async.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "Framework/Notifications/NotificationManager.h"
#include "HAL/PlatformProcess.h"
#include "Interfaces/IPluginManager.h"
#include "Misc/Paths.h"
#include "Misc/ScopeLock.h"
#include "Misc/ScopedSlowTask.h"
#include "SourceControlOperations.h"
#include "Widgets/Notifications/SNotificationList.h"
#if SOURCE_CONTROL_WITH_SLATE
#include "Widgets/Input/SButton.h"
#include "Widgets/SBoxPanel.h"
#include "Widgets/Text/STextBlock.h"
#endif

#define LOCTEXT_NAMESPACE "ClusterSourceControlProvider"

namespace
{
const FName ProviderName(TEXT("Cluster"));

bool OperationIs(const FSourceControlOperationRef& Operation, const TCHAR* Name)
{
    return Operation->GetName() == FName(Name);
}

bool IsEngineOperation(const FSourceControlOperationRef& Operation)
{
    return OperationIs(Operation, TEXT("CheckIn")) || OperationIs(Operation, TEXT("Sync"));
}

// How long the editor waits on a blocking request to the Git engine. Sized for
// Unreal content: a status over a large Content tree, the LFS clean filter
// while staging. Check In and Sync have no editor deadline (see RunEngineOperation).
constexpr float StatusTimeoutSeconds = 120.0f;
constexpr float LocalWriteTimeoutSeconds = 600.0f;
constexpr float NetworkShortTimeoutSeconds = 120.0f;

/** Asks the Git engine for the state of some repository paths. Safe on any thread. */
bool FetchStatuses(const FClusterWorkstationClient& Client, const FString& RepositoryId, const TArray<FString>& RepoPaths, TArray<FClusterFileStatus>& OutStatuses, FString& OutError)
{
    OutStatuses.Reset();
    if (RepoPaths.IsEmpty()) return true;

    FClusterWorkstationActionResponse Response;
    if (!Client.RequestActionBlocking(TEXT("files.status"), RepositoryId, RepoPaths, MakeShared<FJsonObject>(), Response, StatusTimeoutSeconds) || !Response.Result.IsValid())
    {
        OutError = Response.ErrorMessage;
        return false;
    }
    const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
    if (!Response.Result->TryGetArray(Values) || Values == nullptr)
    {
        OutError = TEXT("Cluster Desktop returned file states it couldn't read.");
        return false;
    }
    for (const TSharedPtr<FJsonValue>& Value : *Values)
    {
        const TSharedPtr<FJsonObject>* Object = nullptr;
        if (!Value.IsValid() || !Value->TryGetObject(Object) || Object == nullptr || !Object->IsValid()) continue;
        FClusterFileStatus& Status = OutStatuses.AddDefaulted_GetRef();
        (*Object)->TryGetStringField(TEXT("path"), Status.Path);
        (*Object)->TryGetStringField(TEXT("state"), Status.State);
        (*Object)->TryGetBoolField(TEXT("tracked"), Status.bTracked);
        (*Object)->TryGetBoolField(TEXT("ignored"), Status.bIgnored);
        (*Object)->TryGetBoolField(TEXT("binary"), Status.bBinary);
        (*Object)->TryGetBoolField(TEXT("lockable"), Status.bLockable);
        const TSharedPtr<FJsonObject>* Lock = nullptr;
        if ((*Object)->TryGetObjectField(TEXT("lock"), Lock) && Lock && Lock->IsValid())
        {
            (*Lock)->TryGetStringField(TEXT("ownership"), Status.LockOwnership);
            (*Lock)->TryGetStringField(TEXT("owner"), Status.LockOwner);
        }
    }
    return true;
}

bool IsTerminal(const FString& State)
{
    return State == TEXT("succeeded") || State == TEXT("failed") || State == TEXT("cancelled");
}

/**
 * Runs a Check In or Sync in the Git engine and waits for it to finish. There is
 * no editor deadline: a check-in can push gigabytes of LFS content. The engine
 * enforces its own ceiling, the user can cancel, and only an engine that stops
 * answering ends the wait. Safe on any thread.
 */
ECommandResult::Type RunEngineOperation(
    const FClusterWorkstationClient& Client,
    const FString& RepositoryId,
    const TArray<FString>& RepoPaths,
    const TSharedPtr<FJsonObject>& Input,
    float PollSeconds,
    TFunctionRef<void(const FClusterWorkstationOperationSnapshot&)> OnProgress,
    TFunctionRef<bool()> ShouldCancel,
    FString& OutError)
{
    FClusterWorkstationOperationSnapshot Snapshot;
    if (!Client.StartOperationBlocking(RepositoryId, RepoPaths, Input, Snapshot, OutError)) return ECommandResult::Failed;

    constexpr int32 MaxConsecutiveStatusFailures = 20;
    int32 StatusFailures = 0;
    bool bCancelSent = false;
    for (;;)
    {
        OnProgress(Snapshot);
        if (IsTerminal(Snapshot.State))
        {
            if (Snapshot.State == TEXT("succeeded")) return ECommandResult::Succeeded;
            OutError = Snapshot.LastError;
            if (Snapshot.State == TEXT("cancelled")) return ECommandResult::Cancelled;
            if (OutError.IsEmpty()) OutError = TEXT("Cluster Desktop couldn't finish this.");
            return ECommandResult::Failed;
        }
        if (!bCancelSent && ShouldCancel())
        {
            FClusterWorkstationOperationSnapshot Cancelled;
            FString CancelError;
            bCancelSent = Client.CancelOperationBlocking(RepositoryId, Snapshot.Id, Cancelled, CancelError);
        }
        FPlatformProcess::Sleep(PollSeconds);
        FClusterWorkstationOperationSnapshot Next;
        if (Client.GetOperationStatusBlocking(RepositoryId, Snapshot.Id, Next, OutError))
        {
            Snapshot = Next;
            StatusFailures = 0;
        }
        else if (++StatusFailures >= MaxConsecutiveStatusFailures)
        {
            if (OutError.IsEmpty()) OutError = TEXT("Cluster Desktop stopped responding.");
            return ECommandResult::Failed;
        }
    }
}

FText ProgressText(const FText& Title, const FClusterWorkstationOperationSnapshot& Snapshot)
{
    if (Snapshot.ProgressMessage.IsEmpty()) return Title;
    return FText::Format(LOCTEXT("ProgressFormat", "{0} · {1} ({2}%)"), Title, FText::FromString(Snapshot.ProgressMessage), FText::AsNumber(FMath::Clamp(Snapshot.Progress, 0, 100)));
}

FString PluginVersion()
{
    const TSharedPtr<IPlugin> Plugin = IPluginManager::Get().FindPlugin(TEXT("ClusterSourceControl"));
    return Plugin.IsValid() ? Plugin->GetDescriptor().VersionName : FString();
}
}

FClusterSourceControlProvider::FClusterSourceControlProvider() = default;

const FName& FClusterSourceControlProvider::GetName() const
{
    return ProviderName;
}

void FClusterSourceControlProvider::Init(bool bForceConnection)
{
    bEnabled = true;
    Client.RefreshDiscovery();
    bAvailable = bForceConnection ? ResolveRepository() : !RepositoryId.IsEmpty();
}

#if ENGINE_MINOR_VERSION >= 8
ISourceControlProvider::FInitResult FClusterSourceControlProvider::Init(EInitFlags Flags)
{
    Init(EnumHasAnyFlags(Flags, EInitFlags::AttemptConnection));
    FInitResult Result;
    Result.bIsAvailable = bAvailable;
    Result.ConnectionSettings = GetStatus();
    if (!bAvailable) Result.Errors.ErrorMessage = GetStatusText();
    return Result;
}
#endif

void FClusterSourceControlProvider::Close()
{
    for (const FClusterBackgroundCommandRef& Command : Background)
    {
        {
            FScopeLock Lock(&Command->Mutex);
            Command->bCancelRequested = true;
        }
        if (Command->Notification.IsValid()) Command->Notification->ExpireAndFadeout();
    }
    Background.Reset();
    StateCache.Reset();
    RepositoryId.Reset();
    RepositoryName.Reset();
    ProjectRelativePrefix.Reset();
    bAvailable = false;
}

bool FClusterSourceControlProvider::ResolveRepository()
{
    Client.RefreshDiscovery();
    FClusterResolvedRepository Resolution;
    if (!Client.ResolveRepositoryBlocking(FPaths::ProjectDir(), Resolution))
    {
        RepositoryId.Reset();
        RepositoryName.Reset();
        ProjectRelativePrefix.Reset();
        LastError = Resolution.Error;
        return false;
    }
    RepositoryId = Resolution.RepositoryId;
    RepositoryName = Resolution.DisplayName;
    ProjectRelativePrefix = Resolution.ProjectRelativePrefix;
    LastError.Reset();
    return true;
}

FText FClusterSourceControlProvider::GetStatusText() const
{
    if (!bAvailable)
    {
        return LastError.IsEmpty() ? LOCTEXT("Unavailable", "Cluster Desktop isn't connected.") : FText::FromString(LastError);
    }
    return FText::Format(LOCTEXT("Connected", "Cluster Desktop · {0}"), FText::FromString(RepositoryName));
}

TMap<ISourceControlProvider::EStatus, FString> FClusterSourceControlProvider::GetStatus() const
{
    TMap<EStatus, FString> Status;
    Status.Add(EStatus::Enabled, bEnabled ? TEXT("Yes") : TEXT("No"));
    Status.Add(EStatus::Connected, bAvailable ? TEXT("Yes") : TEXT("No"));
    Status.Add(EStatus::Repository, RepositoryName);
    Status.Add(EStatus::PluginVersion, PluginVersion());
    Status.Add(EStatus::ScmVersion, FString::Printf(TEXT("Cluster Desktop, protocol %d"), CLUSTER_WORKSTATION_SOURCE_CONTROL_PROTOCOL));
    return Status;
}

FString FClusterSourceControlProvider::ToRepositoryRelativePath(const FString& Filename) const
{
    const FString Full = FPaths::ConvertRelativePathToFull(Filename);
    const FString ProjectRoot = FPaths::ConvertRelativePathToFull(FPaths::ProjectDir());
    FString Relative = Full;
    if (!FPaths::MakePathRelativeTo(Relative, *ProjectRoot)) return FString();
    Relative.ReplaceInline(TEXT("\\"), TEXT("/"));
    while (Relative.StartsWith(TEXT("./"))) Relative.RightChopInline(2);
    // Engine and plugin content lies outside the project; the engine would refuse a path that climbs out.
    if (Relative.IsEmpty() || Relative == TEXT("..") || Relative.StartsWith(TEXT("../"))) return FString();
    if (!ProjectRelativePrefix.IsEmpty())
    {
        Relative = FPaths::Combine(ProjectRelativePrefix, Relative);
        Relative.ReplaceInline(TEXT("\\"), TEXT("/"));
    }
    return Relative;
}

FClusterSourceControlStateRef FClusterSourceControlProvider::StateForFile(const FString& Filename)
{
    const FString Full = FPaths::ConvertRelativePathToFull(Filename);
    if (const FClusterSourceControlStateRef* Existing = StateCache.Find(Full)) return *Existing;
    FClusterSourceControlStateRef State = MakeShared<FClusterSourceControlState, ESPMode::ThreadSafe>(Full);
    StateCache.Add(Full, State);
    return State;
}

TMap<FString, FString> FClusterSourceControlProvider::RepositoryPathsFor(const TArray<FString>& Files)
{
    TMap<FString, FString> FullByRepoPath;
    for (const FString& File : Files)
    {
        const FString Full = FPaths::ConvertRelativePathToFull(File);
        StateForFile(Full);
        const FString RepoPath = ToRepositoryRelativePath(Full);
        if (!RepoPath.IsEmpty()) FullByRepoPath.Add(RepoPath, Full);
    }
    return FullByRepoPath;
}

void FClusterSourceControlProvider::ApplyStatuses(const TArray<FClusterFileStatus>& Statuses, const TMap<FString, FString>& FullByRepoPath)
{
    for (const FClusterFileStatus& Status : Statuses)
    {
        if (const FString* Full = FullByRepoPath.Find(Status.Path))
        {
            StateForFile(*Full)->UpdateFromWorkstation(Status.State, Status.bTracked, Status.bIgnored, Status.bBinary, Status.bLockable, Status.LockOwnership, Status.LockOwner);
        }
    }
    OnSourceControlStateChanged.Broadcast();
}

void FClusterSourceControlProvider::ApplyHistory(const FString& Full, const FString& RepoPath, const TArray<FClusterWorkstationHistoryEntry>& Entries)
{
    TArray<TSharedRef<FClusterSourceControlRevision, ESPMode::ThreadSafe>> History;
    History.Reserve(Entries.Num());
    for (int32 Index = 0; Index < Entries.Num(); ++Index)
    {
        const FClusterWorkstationHistoryEntry& Entry = Entries[Index];
        FDateTime Date(0);
        if (!Entry.AuthoredAt.IsEmpty()) FDateTime::ParseIso8601(*Entry.AuthoredAt, Date);
        History.Add(MakeShared<FClusterSourceControlRevision, ESPMode::ThreadSafe>(
            Client, RepositoryId, RepoPath, Full, Entry.Revision,
            Entry.ShortRevision.IsEmpty() ? Entry.Revision.Left(12) : Entry.ShortRevision,
            Entry.Summary, Entry.Author, Date, Entries.Num() - Index));
    }
    StateForFile(Full)->ReplaceHistory(MoveTemp(History));
}

bool FClusterSourceControlProvider::RefreshStatesBlocking(const TArray<FString>& Files)
{
    if (!bAvailable && !ResolveRepository()) return false;
    const TMap<FString, FString> FullByRepoPath = RepositoryPathsFor(Files);
    TArray<FString> RepoPaths;
    FullByRepoPath.GetKeys(RepoPaths);
    TArray<FClusterFileStatus> Statuses;
    if (!FetchStatuses(Client, RepositoryId, RepoPaths, Statuses, LastError)) return false;
    LastError.Reset();
    ApplyStatuses(Statuses, FullByRepoPath);
    return true;
}

bool FClusterSourceControlProvider::HydrateHistoryBlocking(const TArray<FString>& Files)
{
    if (!bAvailable && !ResolveRepository()) return false;
    bool bSucceeded = true;
    for (const TPair<FString, FString>& Pair : RepositoryPathsFor(Files))
    {
        TArray<FClusterWorkstationHistoryEntry> Entries;
        FString Error;
        if (!Client.RequestHistoryBlocking(RepositoryId, Pair.Key, 50, Entries, Error))
        {
            LastError = Error;
            bSucceeded = false;
            continue;
        }
        ApplyHistory(Pair.Value, Pair.Key, Entries);
    }
    if (bSucceeded) LastError.Reset();
    return bSucceeded;
}

ECommandResult::Type FClusterSourceControlProvider::GetState(const TArray<FString>& InFiles, TArray<FSourceControlStateRef>& OutState, EStateCacheUsage::Type InStateCacheUsage)
{
    if (InStateCacheUsage == EStateCacheUsage::ForceUpdate && !RefreshStatesBlocking(InFiles))
    {
        OutState.Reset();
        return ECommandResult::Failed;
    }
    OutState.Reset(InFiles.Num());
    for (const FString& File : InFiles) OutState.Add(StateForFile(File));
    return ECommandResult::Succeeded;
}

TArray<FSourceControlStateRef> FClusterSourceControlProvider::GetCachedStateByPredicate(TFunctionRef<bool(const FSourceControlStateRef&)> Predicate) const
{
    TArray<FSourceControlStateRef> Results;
    for (const auto& Pair : StateCache)
    {
        if (Predicate(Pair.Value)) Results.Add(Pair.Value);
    }
    return Results;
}

bool FClusterSourceControlProvider::ExecuteWorkstationAction(const FString& Action, const TArray<FString>& Files, const TSharedPtr<FJsonObject>& Input, float TimeoutSeconds)
{
    if (!bAvailable && !ResolveRepository()) return false;
    TArray<FString> RepoPaths;
    RepositoryPathsFor(Files).GetKeys(RepoPaths);
    FClusterWorkstationActionResponse Response;
    const bool bSucceeded = Client.RequestActionBlocking(Action, RepositoryId, RepoPaths, Input, Response, TimeoutSeconds);
    LastError = bSucceeded ? FString() : Response.ErrorMessage;
    return bSucceeded;
}

void FClusterSourceControlProvider::ReleaseOwnedLocks(const TArray<FString>& Files)
{
    RefreshStatesBlocking(Files);
    for (const TPair<FString, FString>& Pair : RepositoryPathsFor(Files))
    {
        if (!StateForFile(Pair.Value)->IsCheckedOut()) continue;
        FClusterWorkstationActionResponse Response;
        Client.RequestActionBlocking(TEXT("locks.release"), RepositoryId, {Pair.Key}, MakeShared<FJsonObject>(), Response, NetworkShortTimeoutSeconds);
    }
}

bool FClusterSourceControlProvider::CanExecuteOperation(const FSourceControlOperationRef& InOperation) const
{
    const FName Name = InOperation->GetName();
    return Name == FName(TEXT("Connect")) || Name == FName(TEXT("UpdateStatus")) || Name == FName(TEXT("CheckOut")) ||
           Name == FName(TEXT("MarkForAdd")) || Name == FName(TEXT("Delete")) || Name == FName(TEXT("Revert")) ||
           Name == FName(TEXT("CheckIn")) || Name == FName(TEXT("Sync"));
}

TSharedPtr<FJsonObject> FClusterSourceControlProvider::EngineOperationInput(const FSourceControlOperationRef& InOperation, bool& bOutReleaseLocks) const
{
    TSharedPtr<FJsonObject> Input = MakeShared<FJsonObject>();
    bOutReleaseLocks = false;
    if (OperationIs(InOperation, TEXT("CheckIn")))
    {
        const TSharedRef<FCheckIn, ESPMode::ThreadSafe> CheckIn = StaticCastSharedRef<FCheckIn>(InOperation);
        Input->SetStringField(TEXT("action"), TEXT("changes.commit"));
        Input->SetStringField(TEXT("message"), CheckIn->GetDescription().ToString());
        // Check In publishes. Locks are released only after the push lands, so
        // nobody can lock and edit an asset whose new version isn't on the
        // server yet. A failed push keeps the locks; checking in again retries.
        Input->SetBoolField(TEXT("push"), true);
        bOutReleaseLocks = !CheckIn->GetKeepCheckedOut();
    }
    else
    {
        Input->SetStringField(TEXT("action"), TEXT("repository.sync"));
        Input->SetStringField(TEXT("mode"), TEXT("rebase"));
    }
    return Input;
}

void FClusterSourceControlProvider::FinishCheckIn(const FSourceControlOperationRef& InOperation, ECommandResult::Type Result) const
{
    if (Result != ECommandResult::Succeeded || !OperationIs(InOperation, TEXT("CheckIn"))) return;
    StaticCastSharedRef<FCheckIn>(InOperation)->SetSuccessMessage(FText::Format(LOCTEXT("CheckedIn", "Checked in and pushed to {0}."), FText::FromString(RepositoryName)));
}

ECommandResult::Type FClusterSourceControlProvider::RunEngineOperationWithDialog(const FSourceControlOperationRef& InOperation, const TArray<FString>& InFiles)
{
    if (!bAvailable && !ResolveRepository()) return ECommandResult::Failed;
    bool bReleaseLocks = false;
    const TSharedPtr<FJsonObject> Input = EngineOperationInput(InOperation, bReleaseLocks);
    TArray<FString> RepoPaths;
    RepositoryPathsFor(InFiles).GetKeys(RepoPaths);

    // The editor asked to wait: show Cluster Desktop's progress, with Cancel.
    const FText Title = OperationIs(InOperation, TEXT("CheckIn")) ? LOCTEXT("CheckingIn", "Checking in") : LOCTEXT("Syncing", "Getting latest");
    FScopedSlowTask Task(100.0f, Title);
    Task.MakeDialog(/*bShowCancelButton=*/true);
    float Shown = 0.0f;
    FString Error;
    const ECommandResult::Type Result = RunEngineOperation(Client, RepositoryId, RepoPaths, Input, 0.1f,
        [&](const FClusterWorkstationOperationSnapshot& Snapshot)
        {
            const float Target = static_cast<float>(FMath::Clamp(Snapshot.Progress, 0, 100));
            Task.EnterProgressFrame(FMath::Max(0.0f, Target - Shown), ProgressText(Title, Snapshot));
            Shown = FMath::Max(Shown, Target);
        },
        [&]() { return Task.ShouldCancel(); },
        Error);
    LastError = Result == ECommandResult::Succeeded ? FString() : Error;
    if (Result == ECommandResult::Succeeded)
    {
        if (InFiles.Num() > 0) RefreshStatesBlocking(InFiles);
        if (bReleaseLocks) ReleaseOwnedLocks(InFiles);
    }
    FinishCheckIn(InOperation, Result);
    return Result;
}

ECommandResult::Type FClusterSourceControlProvider::ExecuteSynchronously(
    const FSourceControlOperationRef& InOperation,
    const TArray<FString>& InFiles,
    const FSourceControlOperationComplete& InOperationCompleteDelegate)
{
    ECommandResult::Type Result = ECommandResult::Failed;
    if (IsEngineOperation(InOperation))
    {
        Result = RunEngineOperationWithDialog(InOperation, InFiles);
    }
    else
    {
        bool bSuccess = false;
        if (OperationIs(InOperation, TEXT("Connect")))
        {
            bSuccess = ResolveRepository();
            bAvailable = bSuccess;
        }
        else if (OperationIs(InOperation, TEXT("UpdateStatus")))
        {
            bSuccess = RefreshStatesBlocking(InFiles);
            if (bSuccess && StaticCastSharedRef<FUpdateStatus>(InOperation)->ShouldUpdateHistory()) bSuccess = HydrateHistoryBlocking(InFiles);
        }
        else if (OperationIs(InOperation, TEXT("MarkForAdd")))
        {
            bSuccess = ExecuteWorkstationAction(TEXT("files.add"), InFiles, MakeShared<FJsonObject>(), LocalWriteTimeoutSeconds);
        }
        else if (OperationIs(InOperation, TEXT("Delete")))
        {
            bSuccess = ExecuteWorkstationAction(TEXT("files.delete"), InFiles, MakeShared<FJsonObject>(), LocalWriteTimeoutSeconds);
        }
        else if (OperationIs(InOperation, TEXT("Revert")))
        {
            bSuccess = ExecuteWorkstationAction(TEXT("files.revert"), InFiles, MakeShared<FJsonObject>(), LocalWriteTimeoutSeconds);
            if (bSuccess) ReleaseOwnedLocks(InFiles);
        }
        else if (OperationIs(InOperation, TEXT("CheckOut")))
        {
            bSuccess = RefreshStatesBlocking(InFiles);
            for (const FString& File : InFiles)
            {
                if (!bSuccess) break;
                const FClusterSourceControlStateRef State = StateForFile(File);
                if (!State->IsLockable() || State->IsCheckedOut()) continue;
                TSharedPtr<FJsonObject> Input = MakeShared<FJsonObject>();
                Input->SetBoolField(TEXT("lock"), true);
                bSuccess = ExecuteWorkstationAction(TEXT("files.checkout"), {File}, Input, NetworkShortTimeoutSeconds);
            }
        }
        if (bSuccess && InFiles.Num() > 0 && !OperationIs(InOperation, TEXT("UpdateStatus"))) RefreshStatesBlocking(InFiles);
        Result = bSuccess ? ECommandResult::Succeeded : ECommandResult::Failed;
    }
    InOperationCompleteDelegate.ExecuteIfBound(InOperation, Result);
    return Result;
}

ECommandResult::Type FClusterSourceControlProvider::QueueBackground(
    FClusterBackgroundCommand::EKind Kind,
    const FSourceControlOperationRef& InOperation,
    const TArray<FString>& InFiles,
    const FSourceControlOperationComplete& InOperationCompleteDelegate)
{
    if (!bAvailable && !ResolveRepository())
    {
        InOperationCompleteDelegate.ExecuteIfBound(InOperation, ECommandResult::Failed);
        return ECommandResult::Failed;
    }

    FClusterBackgroundCommandRef Command = MakeShared<FClusterBackgroundCommand, ESPMode::ThreadSafe>(Kind, InOperation, InOperationCompleteDelegate);
    Command->Client = Client;
    Command->RepositoryId = RepositoryId;
    Command->FullByRepoPath = RepositoryPathsFor(InFiles);
    for (const FString& File : InFiles) Command->Files.Add(FPaths::ConvertRelativePathToFull(File));

    if (Kind == FClusterBackgroundCommand::EKind::Status)
    {
        Command->bWithHistory = StaticCastSharedRef<FUpdateStatus>(InOperation)->ShouldUpdateHistory();
    }
    else
    {
        Command->Input = EngineOperationInput(InOperation, Command->bReleaseLocks);
        Command->Title = OperationIs(InOperation, TEXT("CheckIn")) ? LOCTEXT("CheckingIn", "Checking in") : LOCTEXT("Syncing", "Getting latest");
        FNotificationInfo Info(Command->Title);
        Info.bFireAndForget = false;
        Info.ExpireDuration = 4.0f;
        const TWeakPtr<FClusterBackgroundCommand, ESPMode::ThreadSafe> Weak = Command;
        Info.ButtonDetails.Add(FNotificationButtonInfo(
            LOCTEXT("Cancel", "Cancel"),
            LOCTEXT("CancelTooltip", "Stop this in Cluster Desktop."),
            FSimpleDelegate::CreateLambda([Weak]()
            {
                if (const TSharedPtr<FClusterBackgroundCommand, ESPMode::ThreadSafe> Pinned = Weak.Pin())
                {
                    FScopeLock Lock(&Pinned->Mutex);
                    Pinned->bCancelRequested = true;
                }
            })));
        Command->Notification = FSlateNotificationManager::Get().AddNotification(Info);
        if (Command->Notification.IsValid()) Command->Notification->SetCompletionState(SNotificationItem::CS_Pending);
    }

    Background.Add(Command);
    Async(EAsyncExecution::ThreadPool, [Command]()
    {
        TArray<FString> RepoPaths;
        Command->FullByRepoPath.GetKeys(RepoPaths);
        FString Error;
        ECommandResult::Type Result = ECommandResult::Failed;
        if (Command->Kind == FClusterBackgroundCommand::EKind::Status)
        {
            TArray<FClusterFileStatus> Statuses;
            TMap<FString, TArray<FClusterWorkstationHistoryEntry>> Histories;
            bool bOk = FetchStatuses(Command->Client, Command->RepositoryId, RepoPaths, Statuses, Error);
            for (const FString& RepoPath : RepoPaths)
            {
                if (!bOk || !Command->bWithHistory) break;
                bOk = Command->Client.RequestHistoryBlocking(Command->RepositoryId, RepoPath, 50, Histories.Add(RepoPath), Error);
            }
            Result = bOk ? ECommandResult::Succeeded : ECommandResult::Failed;
            FScopeLock Lock(&Command->Mutex);
            Command->Statuses = MoveTemp(Statuses);
            Command->Histories = MoveTemp(Histories);
        }
        else
        {
            Result = RunEngineOperation(Command->Client, Command->RepositoryId, RepoPaths, Command->Input, 0.25f,
                [&Command](const FClusterWorkstationOperationSnapshot& Snapshot)
                {
                    FScopeLock Lock(&Command->Mutex);
                    Command->Progress = Snapshot;
                },
                [&Command]()
                {
                    FScopeLock Lock(&Command->Mutex);
                    return Command->bCancelRequested;
                },
                Error);
        }
        FScopeLock Lock(&Command->Mutex);
        Command->Result = Result;
        Command->Error = MoveTemp(Error);
        Command->bFinished = true;
    });
    return ECommandResult::Succeeded;
}

ECommandResult::Type FClusterSourceControlProvider::Execute(
    const FSourceControlOperationRef& InOperation,
    FSourceControlChangelistPtr,
    const TArray<FString>& InFiles,
    EConcurrency::Type InConcurrency,
    const FSourceControlOperationComplete& InOperationCompleteDelegate)
{
    if (!CanExecuteOperation(InOperation))
    {
        InOperationCompleteDelegate.ExecuteIfBound(InOperation, ECommandResult::Failed);
        return ECommandResult::Failed;
    }
    if (InConcurrency == EConcurrency::Asynchronous)
    {
        // Status checks happen constantly (the Content Browser asks for every visible asset); never make the editor wait on them.
        if (OperationIs(InOperation, TEXT("UpdateStatus"))) return QueueBackground(FClusterBackgroundCommand::EKind::Status, InOperation, InFiles, InOperationCompleteDelegate);
        if (IsEngineOperation(InOperation)) return QueueBackground(FClusterBackgroundCommand::EKind::Operation, InOperation, InFiles, InOperationCompleteDelegate);
    }
    return ExecuteSynchronously(InOperation, InFiles, InOperationCompleteDelegate);
}

bool FClusterSourceControlProvider::CanCancelOperation(const FSourceControlOperationRef& InOperation) const
{
    for (const FClusterBackgroundCommandRef& Command : Background)
    {
        if (&Command->Operation.Get() != &InOperation.Get()) continue;
        FScopeLock Lock(&Command->Mutex);
        return Command->Kind == FClusterBackgroundCommand::EKind::Operation && !Command->bFinished;
    }
    return false;
}

void FClusterSourceControlProvider::CancelOperation(const FSourceControlOperationRef& InOperation)
{
    for (const FClusterBackgroundCommandRef& Command : Background)
    {
        if (&Command->Operation.Get() != &InOperation.Get()) continue;
        FScopeLock Lock(&Command->Mutex);
        if (!Command->bFinished) Command->bCancelRequested = true;
        return;
    }
}

void FClusterSourceControlProvider::FinishBackground(const FClusterBackgroundCommandRef& Command, ECommandResult::Type Result, const FString& Error)
{
    if (Command->Kind == FClusterBackgroundCommand::EKind::Status)
    {
        if (Result == ECommandResult::Succeeded)
        {
            TArray<FClusterFileStatus> Statuses;
            TMap<FString, TArray<FClusterWorkstationHistoryEntry>> Histories;
            {
                FScopeLock Lock(&Command->Mutex);
                Statuses = MoveTemp(Command->Statuses);
                Histories = MoveTemp(Command->Histories);
            }
            ApplyStatuses(Statuses, Command->FullByRepoPath);
            for (const TPair<FString, TArray<FClusterWorkstationHistoryEntry>>& Pair : Histories)
            {
                if (const FString* Full = Command->FullByRepoPath.Find(Pair.Key)) ApplyHistory(*Full, Pair.Key, Pair.Value);
            }
        }
    }
    else
    {
        if (Result == ECommandResult::Succeeded)
        {
            if (Command->Files.Num() > 0) RefreshStatesBlocking(Command->Files);
            if (Command->bReleaseLocks) ReleaseOwnedLocks(Command->Files);
        }
        FinishCheckIn(Command->Operation, Result);
        if (Command->Notification.IsValid())
        {
            const FText Done = Result == ECommandResult::Succeeded
                ? (OperationIs(Command->Operation, TEXT("CheckIn")) ? LOCTEXT("CheckInDone", "Checked in") : LOCTEXT("SyncDone", "Up to date"))
                : Result == ECommandResult::Cancelled ? LOCTEXT("OperationCancelled", "Cancelled")
                : FText::Format(LOCTEXT("OperationFailed", "{0} failed: {1}"), Command->Title, FText::FromString(Error));
            Command->Notification->SetText(Done);
            Command->Notification->SetCompletionState(Result == ECommandResult::Succeeded ? SNotificationItem::CS_Success : SNotificationItem::CS_Fail);
            Command->Notification->ExpireAndFadeout();
        }
    }
    LastError = Result == ECommandResult::Succeeded ? FString() : Error;
    Command->Completion.ExecuteIfBound(Command->Operation, Result);
}

void FClusterSourceControlProvider::Tick()
{
    for (int32 Index = Background.Num() - 1; Index >= 0; --Index)
    {
        const FClusterBackgroundCommandRef Command = Background[Index];
        bool bFinished = false;
        ECommandResult::Type Result = ECommandResult::Failed;
        FString Error;
        FClusterWorkstationOperationSnapshot Progress;
        {
            FScopeLock Lock(&Command->Mutex);
            bFinished = Command->bFinished;
            Result = Command->Result;
            Error = Command->Error;
            Progress = Command->Progress;
        }
        if (!bFinished)
        {
            if (Command->Notification.IsValid()) Command->Notification->SetText(ProgressText(Command->Title, Progress));
            continue;
        }
        Background.RemoveAt(Index);
        FinishBackground(Command, Result, Error);
    }
}

#if ENGINE_MINOR_VERSION >= 8
TOptional<bool> FClusterSourceControlProvider::HasChangesToCheckIn() const
{
    for (const auto& Pair : StateCache)
    {
        if (Pair.Value->CanCheckIn()) return true;
    }
    return false;
}
#else
TOptional<int> FClusterSourceControlProvider::GetNumLocalChanges() const
{
    int32 Count = 0;
    for (const auto& Pair : StateCache)
    {
        if (Pair.Value->IsModified()) ++Count;
    }
    return Count;
}
#endif

#if SOURCE_CONTROL_WITH_SLATE
TSharedRef<SWidget> FClusterSourceControlProvider::MakeSettingsWidget() const
{
    // Cluster Desktop owns the repository, sign-in and Git; there is nothing to configure here.
    return SNew(SVerticalBox)
        + SVerticalBox::Slot().AutoHeight().Padding(2.0f)
        [
            SNew(STextBlock).Text(GetStatusText()).AutoWrapText(true)
        ]
        + SVerticalBox::Slot().AutoHeight().Padding(2.0f)
        [
            SNew(STextBlock)
                .Text(LOCTEXT("SettingsHint", "Sign in and add this project's repository in Cluster Desktop, then choose Accept Settings."))
                .AutoWrapText(true)
                .ColorAndOpacity(FSlateColor::UseSubduedForeground())
        ]
        + SVerticalBox::Slot().AutoHeight().HAlign(HAlign_Left).Padding(2.0f, 6.0f)
        [
            SNew(SButton)
                .Text(LOCTEXT("OpenDesktop", "Open Cluster Desktop"))
                .OnClicked_Lambda([]()
                {
                    FPlatformProcess::LaunchURL(TEXT("cluster://open/dashboard"), nullptr, nullptr);
                    return FReply::Handled();
                })
        ];
}
#endif

#undef LOCTEXT_NAMESPACE
