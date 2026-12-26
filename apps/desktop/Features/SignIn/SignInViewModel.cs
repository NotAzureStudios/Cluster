using System.Buffers.Text;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.SignIn;

/// <summary>
/// Signing in happens in your browser, where you usually already are. It sends back a
/// one-time code that only works with the secret this app made for the attempt.
/// </summary>
public sealed partial class SignInViewModel(AppStore store, Func<ServerClient, User, Task> signedIn, Action? cancel = null) : ObservableObject
{
    (Uri Server, string Verifier)? _attempt;

    /// <summary>Whether you can go back to the server you're already signed in to.</summary>
    [ObservableProperty] bool _canCancel;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] string _address = store.LastServer?.Url.TrimEnd('/') ?? "";
    [ObservableProperty] string? _error;
    /// <summary>The browser is open and hasn't answered yet.</summary>
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(ButtonText))] bool _waiting;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] bool _busy;

    public string ButtonText => Waiting ? "Open the browser again" : "Sign in with your browser";

    /// <summary>Opens a web address; replaced in checks.</summary>
    public Action<string> OpenBrowser { get; set; } = url => Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });

    /// <summary>Starts over, for another server or for this one again.</summary>
    public void Start(string? address, bool canCancel)
    {
        _attempt = null;
        Address = address?.TrimEnd('/') ?? "";
        Error = null;
        Waiting = false;
        CanCancel = canCancel;
    }

    [RelayCommand]
    void Cancel()
    {
        Start(store.LastServer?.Url, canCancel: false);
        cancel?.Invoke();
    }

    bool CanSignIn() => !Busy && Address.Trim().Length > 0;

    [RelayCommand(CanExecute = nameof(CanSignIn))]
    void SignIn()
    {
        Error = null;
        if (ServerClient.ParseAddress(Address) is not { } server) { Error = "That isn't a server address."; return; }
        var verifier = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
        _attempt = (server, verifier);
        try
        {
            OpenBrowser($"{server}#desktop-sign-in/{Base64Url.EncodeToString(SHA256.HashData(Encoding.ASCII.GetBytes(verifier)))}");
            Waiting = true;
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or InvalidOperationException) { Error = "Your browser didn't open."; }
    }

    /// <summary>The browser came back. A code this app didn't ask for is ignored.</summary>
    public async Task CompleteAsync(string code)
    {
        if (_attempt is not { } attempt || Busy) return;
        Busy = true;
        Error = null;
        var client = new ServerClient(attempt.Server, store.DeviceId);
        try
        {
            var user = await client.RedeemAsync(code, attempt.Verifier);
            _attempt = null;
            Waiting = false;
            store.Remember(new AppStore.Server(client.BaseUrl.ToString(), client.BaseUrl.Host));
            store.SetSession(client.BaseUrl.ToString(), client.ExportSession());
            await signedIn(client, user);
        }
        catch (ApiException e)
        {
            client.Dispose();
            Waiting = false;
            Error = e.Message;
        }
        finally { Busy = false; }
    }
}
