#include "ClusterSourceControlState.h"

#if SOURCE_CONTROL_WITH_SLATE
#include "RevisionControlStyle/RevisionControlStyle.h"
#include "Textures/SlateIcon.h"
#endif

#define LOCTEXT_NAMESPACE "ClusterSourceControlState"

FClusterSourceControlState::FClusterSourceControlState(FString InFilename)
    : Filename(MoveTemp(InFilename)), TimeStamp(FDateTime::UtcNow())
{
}

void FClusterSourceControlState::UpdateFromWorkstation(
    const FString& InState,
    bool bInTracked,
    bool bInIgnored,
    bool bInBinary,
    bool bInLockable,
    const FString& InLockOwnership,
    const FString& InLockOwner)
{
    State = InState.ToLower();
    bTracked = bInTracked;
    bIgnored = bInIgnored;
    bBinary = bInBinary;
    bLockable = bInLockable;
    LockOwnership = InLockOwnership.ToLower();
    LockOwner = InLockOwner;
    TimeStamp = FDateTime::UtcNow();
}

FText FClusterSourceControlState::GetDisplayName() const
{
    if (IsCheckedOutOther()) return LockOwner.IsEmpty() ? LOCTEXT("LockedOther", "Locked by someone else") : FText::Format(LOCTEXT("LockedBy", "Locked by {0}"), FText::FromString(LockOwner));
    if (IsCheckedOut()) return LOCTEXT("LockedOurs", "Locked by you");
    if (State == TEXT("clean")) return LOCTEXT("Clean", "Clean");
    if (State == TEXT("untracked")) return LOCTEXT("Untracked", "Untracked");
    if (State == TEXT("added")) return LOCTEXT("Added", "Added");
    if (State == TEXT("modified")) return LOCTEXT("Modified", "Modified");
    if (State == TEXT("deleted")) return LOCTEXT("Deleted", "Deleted");
    if (State == TEXT("renamed")) return LOCTEXT("Renamed", "Renamed");
    if (State == TEXT("conflicted")) return LOCTEXT("Conflicted", "Conflicted");
    if (IsIgnored()) return LOCTEXT("Ignored", "Ignored");
    return LOCTEXT("Unknown", "Unknown");
}

FText FClusterSourceControlState::GetDisplayTooltip() const
{
    if (IsCheckedOutOther())
    {
        return FText::Format(LOCTEXT("LockedOtherTooltip", "Git LFS lock owned by {0}."), FText::FromString(LockOwner));
    }
    if (IsCheckedOut()) return LOCTEXT("LockedOursTooltip", "Git LFS lock owned by you through Cluster Desktop.");
    if (bLockable) return FText::Format(LOCTEXT("LockableTooltip", "{0}. This binary asset uses Cluster Desktop Git LFS locking."), GetDisplayName());
    return GetDisplayName();
}

#if SOURCE_CONTROL_WITH_SLATE
FSlateIcon FClusterSourceControlState::GetIcon() const
{
    // The editor's own revision-control badges, as the Perforce and Git providers use them.
    const auto Badge = [](const TCHAR* Name) { return FSlateIcon(FRevisionControlStyleManager::GetStyleSetName(), FName(*(FString(TEXT("RevisionControl.")) + Name))); };
    if (IsCheckedOutOther()) return Badge(TEXT("CheckedOutByOtherUser"));
    if (IsConflicted()) return Badge(TEXT("Branched"));
    if (IsAdded()) return Badge(TEXT("OpenForAdd"));
    if (IsDeleted()) return Badge(TEXT("MarkedForDelete"));
    if (IsCheckedOut() || IsModified()) return Badge(TEXT("CheckedOut"));
    if (!bTracked && !IsIgnored() && State == TEXT("untracked")) return Badge(TEXT("NotInDepot"));
    return FSlateIcon();
}
#endif

bool FClusterSourceControlState::CanCheckIn() const
{
    return !IsCheckedOutOther() && (State == TEXT("added") || State == TEXT("modified") || State == TEXT("deleted") || State == TEXT("renamed") || State == TEXT("conflicted"));
}

bool FClusterSourceControlState::CanCheckout() const
{
    return bLockable && !IsCheckedOut() && !IsCheckedOutOther() && !IsIgnored();
}

bool FClusterSourceControlState::IsCheckedOut() const
{
    return LockOwnership == TEXT("ours");
}

bool FClusterSourceControlState::IsCheckedOutOther(FString* Who) const
{
    // "unknown": the LFS server listed the lock but could not say whose it is
    // (no lock verification). Treat it as held, so nobody edits an asset that
    // may be someone else's.
    const bool bOther = LockOwnership == TEXT("theirs") || LockOwnership == TEXT("unknown");
    if (bOther && Who) *Who = LockOwnership == TEXT("unknown") ? FString::Printf(TEXT("%s (unverified)"), *LockOwner) : LockOwner;
    return bOther;
}

bool FClusterSourceControlState::CanEdit() const
{
    if (IsCheckedOutOther()) return false;
    if (!bLockable) return true;
    return IsCheckedOut();
}

bool FClusterSourceControlState::IsModified() const
{
    return State == TEXT("added") || State == TEXT("modified") || State == TEXT("deleted") || State == TEXT("renamed") || State == TEXT("conflicted");
}


TSharedPtr<ISourceControlRevision, ESPMode::ThreadSafe> FClusterSourceControlState::GetHistoryItem(int32 HistoryIndex) const
{
    return History.IsValidIndex(HistoryIndex) ? History[HistoryIndex] : nullptr;
}

TSharedPtr<ISourceControlRevision, ESPMode::ThreadSafe> FClusterSourceControlState::FindHistoryRevision(int32 RevisionNumber) const
{
    for (const TSharedRef<FClusterSourceControlRevision, ESPMode::ThreadSafe>& Revision : History)
    {
        if (Revision->GetRevisionNumber() == RevisionNumber) return Revision;
    }
    return nullptr;
}

TSharedPtr<ISourceControlRevision, ESPMode::ThreadSafe> FClusterSourceControlState::FindHistoryRevision(const FString& RevisionText) const
{
    for (const TSharedRef<FClusterSourceControlRevision, ESPMode::ThreadSafe>& Revision : History)
    {
        if (Revision->GetRevision().Equals(RevisionText, ESearchCase::IgnoreCase) || Revision->GetFullRevision().Equals(RevisionText, ESearchCase::IgnoreCase))
        {
            return Revision;
        }
    }
    return nullptr;
}

TSharedPtr<ISourceControlRevision, ESPMode::ThreadSafe> FClusterSourceControlState::GetCurrentRevision() const
{
    return History.Num() > 0 ? History[0] : nullptr;
}

void FClusterSourceControlState::ReplaceHistory(TArray<TSharedRef<FClusterSourceControlRevision, ESPMode::ThreadSafe>> InHistory)
{
    History = MoveTemp(InHistory);
    TimeStamp = FDateTime::UtcNow();
}

#undef LOCTEXT_NAMESPACE
