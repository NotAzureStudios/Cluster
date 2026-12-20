using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.Shell;

/// <summary>
/// Keeps Cluster current: checks a minute after start, then every six hours, and
/// whenever Downloads asks. Development builds have no updater and never check.
/// </summary>
public sealed class AppUpdates(Updater? updater)
{
    readonly SemaphoreSlim _checking = new(1, 1);

    public bool Enabled => updater is not null;
    public bool Checking { get; private set; }
    public DateTimeOffset? CheckedAt { get; private set; }
    public string? Error { get; private set; }
    /// <summary>A newer Cluster, downloaded and checked; null when current.</summary>
    public UpdateOffer? Offer { get; private set; }
    /// <summary>Raised on the checking thread when a newer Cluster is ready to install.</summary>
    public event Action<UpdateOffer>? Ready;

    public async Task CheckAsync()
    {
        if (updater is null) return;
        await _checking.WaitAsync();
        Checking = true;
        try
        {
            if (await updater.CheckAsync() is { } offer)
            {
                Offer = offer;
                Ready?.Invoke(offer);
            }
            Error = null;
        }
        catch (Exception e) when (e is UpdateException or HttpRequestException or IOException or TaskCanceledException)
        {
            Error = e is UpdateException ? e.Message : "Couldn't reach the update feed.";
        }
        finally
        {
            CheckedAt = DateTimeOffset.UtcNow;
            Checking = false;
            _checking.Release();
        }
    }

    public async Task KeepCurrentAsync()
    {
        if (updater is null) return;
        await Task.Delay(TimeSpan.FromMinutes(1));
        while (true)
        {
            await CheckAsync();
            await Task.Delay(TimeSpan.FromHours(6));
        }
    }
}
