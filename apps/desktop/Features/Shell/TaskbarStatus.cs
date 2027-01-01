using System.Globalization;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;
using Avalonia.Media.Imaging;
using Avalonia.Platform;
using Avalonia.Threading;
using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.Shell;

/// <summary>The unread count and work in progress on the taskbar button, and a dot on the tray icon.</summary>
sealed class TaskbarStatus
{
    readonly Window _window;
    readonly TrayIcon _tray;
    readonly WindowIcon? _plain;
    int _count;
    (bool Working, int? Percent) _progress;

    public TaskbarStatus(Window window, TrayIcon tray)
    {
        (_window, _tray, _plain) = (window, tray, tray.Icon);
        // Windows makes a new taskbar button every time the window comes back.
        window.PropertyChanged += (_, e) =>
        {
            if (e.Property == Visual.IsVisibleProperty && window.IsVisible) DispatcherTimer.RunOnce(MarkTaskbar, TimeSpan.FromSeconds(1));
        };
    }

    public void ShowUnread(int count)
    {
        _count = count;
        MarkTaskbar();
        _tray.ToolTipText = count == 0 ? "Cluster" : $"Cluster · {count} unread";
        _tray.Icon = count == 0 ? _plain : new WindowIcon(new MemoryStream(TrayPicture()));
    }

    public void ShowProgress(bool working, int? percent)
    {
        if (_progress == (working, percent)) return;
        _progress = (working, percent);
        MarkTaskbar();
    }

    void MarkTaskbar()
    {
        if (!_window.IsVisible || _window.TryGetPlatformHandle()?.Handle is not { } handle) return;
        OsIntegration.SetTaskbarProgress(handle, _progress.Working, _progress.Percent);
        OsIntegration.SetTaskbarBadge(handle, _count == 0 ? null : Count(_count), $"{_count} unread");
    }

    internal static byte[] Count(int count) => Draw(32, context =>
    {
        context.DrawEllipse(Red, null, new Point(16, 16), 16, 16);
        var text = new FormattedText(count > 99 ? "99" : count.ToString(CultureInfo.InvariantCulture), CultureInfo.InvariantCulture, FlowDirection.LeftToRight,
            new Typeface(FontFamily.Default, weight: FontWeight.Bold), count > 9 ? 18 : 22, Brushes.White);
        context.DrawText(text, new Point(16 - text.Width / 2, 16 - text.Height / 2));
    });

    static byte[] TrayPicture() => Draw(32, context =>
    {
        using var source = AssetLoader.Open(new Uri("avares://Cluster/Assets/cluster.png"));
        using var logo = new Bitmap(source);
        context.DrawImage(logo, new Rect(0, 0, 32, 32));
        context.DrawEllipse(Red, null, new Point(24, 24), 8, 8);
    });

    static readonly IBrush Red = new SolidColorBrush(Color.Parse("#EF4444"));

    static byte[] Draw(int size, Action<DrawingContext> paint)
    {
        using var bitmap = new RenderTargetBitmap(new PixelSize(size, size));
        using (var context = bitmap.CreateDrawingContext()) paint(context);
        using var stream = new MemoryStream();
        bitmap.Save(stream);
        return stream.ToArray();
    }
}
