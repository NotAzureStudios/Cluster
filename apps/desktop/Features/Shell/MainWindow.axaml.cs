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
        KeyDown += (_, e) =>
        {
            if (e.Key != Key.S || e.KeyModifiers != (KeyModifiers.Control | KeyModifiers.Shift)) return;
            e.Handled = true;
            ShowServers();
        };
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
