using Avalonia.Controls;
using Avalonia.Input;
using Avalonia.Platform.Storage;
using Avalonia.Threading;

namespace Cluster.Desktop.Features.Shell;

public partial class MainWindow : Window
{
    public MainWindow()
    {
        InitializeComponent();
        DataContextChanged += (_, _) =>
        {
            if (DataContext is ShellViewModel shell) shell.PickFolder = PickFolderAsync;
        };
        DragDrop.SetAllowDrop(this, true);
        AddHandler(DragDrop.DragOverEvent, OnDragOver);
        AddHandler(DragDrop.DragLeaveEvent, (_, _) => { if (DataContext is ShellViewModel shell) shell.Dropping = false; });
        AddHandler(DragDrop.DropEvent, OnDrop);
        KeyDown += (_, e) =>
        {
            if (e.Key != Key.S || e.KeyModifiers != (KeyModifiers.Control | KeyModifiers.Shift)) return;
            e.Handled = true;
            ShowServers();
        };
    }

    // Source control takes folders dropped on it. Nothing is copied or moved, so it's a link.
    void OnDragOver(object? sender, DragEventArgs e)
    {
        if (DataContext is not ShellViewModel shell) return;
        shell.Dropping = shell.CanDropFolders && e.DataTransfer.Contains(DataFormat.File);
        e.DragEffects = shell.Dropping ? DragDropEffects.Link : DragDropEffects.None;
        e.Handled = true;
    }

    async void OnDrop(object? sender, DragEventArgs e)
    {
        if (DataContext is not ShellViewModel { Dropping: true } shell) return;
        shell.Dropping = false;
        e.Handled = true;
        await shell.AddFoldersAsync((e.DataTransfer.TryGetFiles() ?? []).Select(f => f.TryGetLocalPath()).OfType<string>().ToList());
    }

    /// <summary>Opens the server switcher.</summary>
    public void ShowServers() => ServersButton.Flyout?.ShowAt(ServersButton);

    // After the click has done its work: closing first would take the button's command with it.
    void CloseUserMenu(object? sender, Avalonia.Interactivity.RoutedEventArgs e) => Dispatcher.UIThread.Post(() => UserButton.Flyout?.Hide());

    async Task<string?> PickFolderAsync()
    {
        var folders = await StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = "Choose a folder", AllowMultiple = false });
        return folders.FirstOrDefault()?.TryGetLocalPath();
    }
}
