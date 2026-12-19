using System.Globalization;
using Avalonia.Controls;
using Avalonia.Data.Converters;

namespace Cluster.Desktop.Features.SourceControl;

public partial class ChangesView : UserControl { public ChangesView() => InitializeComponent(); }
public partial class HistoryView : UserControl { public HistoryView() => InitializeComponent(); }
public partial class LocksView : UserControl { public LocksView() => InitializeComponent(); }
public partial class ReviewsView : UserControl { public ReviewsView() => InitializeComponent(); }

/// <summary>Picks the diff line style from its kind.</summary>
public static class DiffKind
{
    public static readonly IValueConverter Added = Is("added");
    public static readonly IValueConverter Removed = Is("removed");
    public static readonly IValueConverter Hunk = Is("hunk");
    static IValueConverter Is(string kind) => new FuncValueConverter<string?, bool>(value => value == kind);
}

/// <summary>"3 hours ago" for Git's ISO dates.</summary>
public static class When
{
    public static readonly IValueConverter Ago = new FuncValueConverter<string?, string>(value =>
    {
        if (!DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.None, out var at)) return value ?? "";
        var span = DateTimeOffset.Now - at;
        return span.TotalMinutes < 1 ? "just now"
            : span.TotalHours < 1 ? $"{(int)span.TotalMinutes} min ago"
            : span.TotalDays < 1 ? $"{(int)span.TotalHours} h ago"
            : span.TotalDays < 7 ? $"{(int)span.TotalDays} d ago"
            : at.LocalDateTime.ToString("MMM d, yyyy", CultureInfo.InvariantCulture);
    });
}
