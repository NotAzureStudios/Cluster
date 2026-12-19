using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using Cluster.Desktop.Core;

namespace Cluster.Desktop.Features.SignIn;

public sealed partial class SignInViewModel : ObservableObject
{
    readonly AppStore _store;
    readonly Func<ServerClient, User, Task> _signedIn;
    ServerClient? _client;
    string? _challenge;

    public SignInViewModel(AppStore store, Func<ServerClient, User, Task> signedIn, Action? cancel = null)
    {
        _store = store;
        _signedIn = signedIn;
        _cancel = cancel;
        _address = store.LastServer?.Url.TrimEnd('/') ?? "";
    }

    readonly Action? _cancel;

    /// <summary>Whether you can go back to the server you're already signed in to.</summary>
    [ObservableProperty] bool _canCancel;

    /// <summary>Starts over, for another server or for this one again.</summary>
    public void Start(string? address, bool canCancel)
    {
        _client?.Dispose();
        _client = null;
        _challenge = null;
        Address = address?.TrimEnd('/') ?? "";
        Username = "";
        Password = "";
        Code = "";
        Error = null;
        AskingForCode = false;
        CanCancel = canCancel;
    }

    [RelayCommand]
    void Cancel()
    {
        Start(_store.LastServer?.Url, canCancel: false);
        _cancel?.Invoke();
    }

    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] string _address;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] string _username = "";
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] string _password = "";
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] string _code = "";
    [ObservableProperty] string? _error;
    [ObservableProperty] [NotifyPropertyChangedFor(nameof(AskingForPassword))] bool _askingForCode;
    [ObservableProperty] [NotifyCanExecuteChangedFor(nameof(SignInCommand))] bool _busy;

    public bool AskingForPassword => !AskingForCode;

    bool CanSignIn() => !Busy && (AskingForCode ? Code.Trim().Length >= 6 : Address.Trim().Length > 0 && Username.Trim().Length > 0 && Password.Length > 0);

    [RelayCommand(CanExecute = nameof(CanSignIn))]
    async Task SignIn()
    {
        Busy = true;
        Error = null;
        try
        {
            if (AskingForCode && _client is not null && _challenge is not null)
            {
                var verified = await _client.VerifyCodeAsync(_challenge, Code.Trim(), recovery: Code.Trim().Length > 8);
                await Finish(_client, verified.User!);
                return;
            }
            var url = ServerClient.ParseAddress(Address) ?? throw new ApiException(0, "ADDRESS", "That isn't a server address.");
            _client?.Dispose();
            _client = new ServerClient(url, _store.DeviceId);
            var result = await _client.SignInAsync(Username.Trim(), Password);
            if (result.MfaChallenge is not null)
            {
                _challenge = result.MfaChallenge;
                AskingForCode = true;
                return;
            }
            await Finish(_client, result.User!);
        }
        catch (ApiException e) { Error = e.Message; }
        finally { Busy = false; }
    }

    [RelayCommand]
    void Back()
    {
        AskingForCode = false;
        Code = "";
        Error = null;
    }

    async Task Finish(ServerClient client, User user)
    {
        _store.Remember(new AppStore.Server(client.BaseUrl.ToString(), client.BaseUrl.Host));
        _store.SetSession(client.BaseUrl.ToString(), client.ExportSession());
        Password = "";
        _client = null;
        await _signedIn(client, user);
    }
}
