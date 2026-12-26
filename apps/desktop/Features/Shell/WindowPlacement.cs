using Avalonia;
using Avalonia.Controls;
using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.Shell;

/// <summary>Opens the window where you left it, as long as that screen is still there.</summary>
static class WindowPlacement
{
    public static void Restore(Window window, AppStore.WindowPlace? place)
    {
        if (place is null) return;
        window.Width = Math.Max(place.Width, window.MinWidth);
        window.Height = Math.Max(place.Height, window.MinHeight);
        // The title bar's middle has to be reachable.
        var grip = new PixelPoint(place.X + (int)(place.Width / 2), place.Y + 20);
        if (window.Screens.All.Any(screen => screen.WorkingArea.Contains(grip)))
        {
            window.WindowStartupLocation = WindowStartupLocation.Manual;
            window.Position = new PixelPoint(place.X, place.Y);
        }
        if (place.Maximized) window.WindowState = WindowState.Maximized;
    }

    public static void Save(Window window, AppStore store)
    {
        // Hidden and minimized windows were saved when they were last in view.
        if (!window.IsVisible || window.WindowState == WindowState.Minimized || window.Position.X <= -20_000) return;
        var maximized = window.WindowState != WindowState.Normal;
        store.Window = maximized && store.Window is { } last ? last with { Maximized = true }
            : new(window.Position.X, window.Position.Y, maximized ? window.MinWidth : window.ClientSize.Width, maximized ? window.MinHeight : window.ClientSize.Height, maximized);
    }
}
