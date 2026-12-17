using Avalonia.Controls;
using Avalonia.Platform.Storage;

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
    }

    async Task<string?> PickFolderAsync()
    {
        var folders = await StorageProvider.OpenFolderPickerAsync(new FolderPickerOpenOptions { Title = "Choose a folder", AllowMultiple = false });
        return folders.FirstOrDefault()?.TryGetLocalPath();
    }
}
