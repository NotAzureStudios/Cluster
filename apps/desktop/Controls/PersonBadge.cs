using Avalonia;
using Avalonia.Controls;
using Avalonia.Layout;
using Avalonia.Media;
using Cluster.Desktop.Features.Shell;

namespace Cluster.Desktop.Controls;

/// <summary>
/// Someone's picture, from a name or email (a Git author, a lock owner). Shows their
/// initial until the picture loads, or if they have none or aren't in the studio.
/// A rounded square like every avatar in Cluster (corners at 26% of the size).
/// </summary>
public sealed class PersonBadge : Border
{
    public static readonly StyledProperty<string?> WhoProperty = AvaloniaProperty.Register<PersonBadge, string?>(nameof(Who));
    public static readonly StyledProperty<string?> EmailProperty = AvaloniaProperty.Register<PersonBadge, string?>(nameof(Email));

    readonly TextBlock _initial = new() { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, FontWeight = FontWeight.Bold, FontSize = 10 };
    readonly Image _picture = new() { Stretch = Stretch.UniformToFill, IsVisible = false };
    int _version;

    public PersonBadge()
    {
        Width = Height = 22;
        CornerRadius = new CornerRadius(22 * 0.26);
        ClipToBounds = true;
        Child = new Panel { Children = { _initial, _picture } };
    }

    public string? Who { get => GetValue(WhoProperty); set => SetValue(WhoProperty, value); }
    public string? Email { get => GetValue(EmailProperty); set => SetValue(EmailProperty, value); }

    protected override void OnPropertyChanged(AvaloniaPropertyChangedEventArgs change)
    {
        base.OnPropertyChanged(change);
        if (change.Property == WhoProperty || change.Property == EmailProperty) _ = ResolveAsync();
    }

    protected override void OnAttachedToVisualTree(VisualTreeAttachmentEventArgs e)
    {
        base.OnAttachedToVisualTree(e);
        if (this.TryFindResource("Brush.Accent", out var accent) && accent is IBrush background) Background = background;
        if (this.TryFindResource("Brush.OnAccent", out var onAccent) && onAccent is IBrush foreground) _initial.Foreground = foreground;
        _ = ResolveAsync();
    }

    async Task ResolveAsync()
    {
        var version = ++_version;
        var who = Who?.Trim();
        _initial.Text = string.IsNullOrEmpty(who) ? "?" : who[..1].ToUpperInvariant();
        _picture.IsVisible = false;
        _picture.Source = null;
        ToolTip.SetTip(this, who);
        if (TopLevel.GetTopLevel(this)?.DataContext is not ShellViewModel { People: { } people, Avatars: { } avatars }) return;
        var person = await people.FindAsync(who, Email);
        if (version != _version || person is null) return;
        _initial.Text = person.Initial;
        ToolTip.SetTip(this, person.Name);
        var picture = await avatars.GetAsync(person.AvatarUrl);
        if (version != _version || picture is null) return;
        _picture.Source = picture;
        _picture.IsVisible = true;
    }
}
