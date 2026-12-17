using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

public sealed class ApiException(int status, string code, string message) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
}

public sealed record User(string Id, string Username, string? DisplayName, string? PreferredName, string? AvatarUrl, bool? IsAdmin)
{
    public string Name => !string.IsNullOrWhiteSpace(PreferredName) ? PreferredName! : !string.IsNullOrWhiteSpace(DisplayName) ? DisplayName! : Username;
    public string Initial => Name.Length > 0 ? Name[..1].ToUpperInvariant() : "?";
}

public sealed record SignInResult(User? User, string? MfaChallenge);

public sealed record GitAccess(string BaseUrl, string Username, IReadOnlyList<string> TokenIds);

/// <summary>
/// Talks to one Cluster server the way the iOS app does: a session cookie, a CSRF
/// token for changes, and the native-client headers the server checks.
/// </summary>
public sealed class ServerClient : IDisposable
{
    public const string ClientProtocol = "2";
    static readonly HashSet<string> SignInRoutes = ["/api/auth/login", "/api/auth/mfa/challenge", "/api/auth/passkeys/login/start", "/api/auth/passkeys/login/verify", "/api/auth/mfa/passkeys/challenge"];

    readonly HttpClient _http;
    readonly CookieContainer _cookies = new();
    readonly string _deviceId;
    string? _csrf;

    public ServerClient(Uri baseUrl, string deviceId, HttpMessageHandler? handler = null)
    {
        BaseUrl = baseUrl;
        _deviceId = deviceId;
        _http = new HttpClient(handler ?? new HttpClientHandler { CookieContainer = _cookies, UseCookies = true }) { BaseAddress = baseUrl, Timeout = TimeSpan.FromSeconds(30) };
    }

    public Uri BaseUrl { get; }
    public event Action? SignedOut;

    /// <summary>Normalises what someone types ("cluster.studio.dev") into a server address.</summary>
    public static Uri? ParseAddress(string text)
    {
        var value = text.Trim().TrimEnd('/');
        if (value.Length == 0) return null;
        if (!value.Contains("://", StringComparison.Ordinal)) value = "https://" + value;
        return Uri.TryCreate(value + "/", UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttps || uri.IsLoopback || uri.Scheme == Uri.UriSchemeHttp) ? uri : null;
    }

    public string ExportSession() => _cookies.GetCookieHeader(BaseUrl);

    /// <summary>The session cookies, for handing the session to the web screens.</summary>
    public IReadOnlyList<Cookie> Cookies => _cookies.GetCookies(BaseUrl).ToList();

    public void ImportSession(string? header)
    {
        if (string.IsNullOrEmpty(header)) return;
        foreach (var part in header.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            var eq = part.IndexOf('=');
            if (eq > 0) _cookies.Add(BaseUrl, new Cookie(part[..eq], part[(eq + 1)..], "/"));
        }
    }

    public async Task<User?> CurrentUserAsync(CancellationToken ct = default)
    {
        var me = await SendAsync(HttpMethod.Get, "/api/me", null, ct);
        return me?["user"] is JsonObject user ? user.Deserialize(Json.Shared.GetTypeInfo<User>()) : null;
    }

    public async Task<SignInResult> SignInAsync(string identifier, string password, CancellationToken ct = default)
        => Accept(await SendAsync(HttpMethod.Post, "/api/auth/login", new JsonObject { ["identifier"] = identifier, ["password"] = password }, ct));

    public async Task<SignInResult> VerifyCodeAsync(string challenge, string code, bool recovery, CancellationToken ct = default)
        => Accept(await SendAsync(HttpMethod.Post, "/api/auth/mfa/challenge", new JsonObject { ["challenge"] = challenge, [recovery ? "recoveryCode" : "code"] = code }, ct));

    public async Task SignOutAsync(CancellationToken ct = default)
    {
        try { await SendAsync(HttpMethod.Post, "/api/auth/logout", new JsonObject(), ct); }
        catch (ApiException) { }
        foreach (Cookie cookie in _cookies.GetCookies(BaseUrl)) cookie.Expired = true;
        _csrf = null;
    }

    static SignInResult Accept(JsonNode? reply)
    {
        if (reply?["mfaRequired"]?.GetValue<bool>() == true) return new SignInResult(null, reply["challenge"]?.GetValue<string>());
        var user = reply?["user"]?.Deserialize(Json.Shared.GetTypeInfo<User>());
        return user is null ? throw new ApiException(0, "SIGN_IN_INCOMPLETE", "Sign-in didn't finish. Try again.") : new SignInResult(user, null);
    }

    public async Task<GitAccess> GitAccessAsync(CancellationToken ct = default)
    {
        var reply = await SendAsync(HttpMethod.Get, "/api/source-control/git-access", null, ct);
        var ids = reply?["tokens"]?.AsArray().Select(t => t?["id"]?.GetValue<string>()).OfType<string>().ToList() ?? [];
        return new GitAccess(reply?["baseUrl"]?.GetValue<string>() ?? "", reply?["username"]?.GetValue<string>() ?? "", ids);
    }

    /// <summary>A personal Git token for this computer, so Git can clone and push here.</summary>
    public async Task<(string Id, string Token)> CreateGitTokenAsync(string name, CancellationToken ct = default)
    {
        var reply = await SendAsync(HttpMethod.Post, "/api/source-control/git-access/tokens", new JsonObject { ["name"] = name, ["expiresInDays"] = 365 }, ct);
        return (reply?["credential"]?["id"]?.GetValue<string>() ?? "", reply?["token"]?.GetValue<string>() ?? throw new ApiException(0, "GIT_TOKEN", "The server didn't issue a Git token."));
    }

    public async Task RevokeGitTokenAsync(string id, CancellationToken ct = default)
    {
        try { await SendAsync(HttpMethod.Delete, $"/api/source-control/git-access/tokens/{Uri.EscapeDataString(id)}", new JsonObject(), ct); }
        catch (ApiException) { }
    }

    public Task<JsonNode?> GetAsync(string path, CancellationToken ct = default) => SendAsync(HttpMethod.Get, path, null, ct);
    public Task<JsonNode?> PostAsync(string path, JsonNode? body, CancellationToken ct = default) => SendAsync(HttpMethod.Post, path, body ?? new JsonObject(), ct);

    async Task<JsonNode?> SendAsync(HttpMethod method, string path, JsonNode? body, CancellationToken ct, bool retried = false)
    {
        var route = path.Split('?', 2)[0];
        using var request = new HttpRequestMessage(method, path.TrimStart('/'));
        request.Headers.Add("Accept", "application/json");
        request.Headers.Add("X-Cluster-Client-Host", "desktop");
        request.Headers.Add("X-Cluster-Client-Protocol", ClientProtocol);
        request.Headers.Add("X-Cluster-Device-Id", _deviceId);
        request.Headers.Add("X-Client-Request-Id", Guid.NewGuid().ToString("D"));
        if (method != HttpMethod.Get)
        {
            request.Content = JsonContent.Create(body ?? new JsonObject(), Json.Shared.GetTypeInfo<JsonNode>());
            if (route.StartsWith("/api/", StringComparison.Ordinal) && !SignInRoutes.Contains(route))
                request.Headers.Add("X-Cluster-CSRF", await CsrfAsync(ct));
            if (!route.StartsWith("/api/auth/", StringComparison.Ordinal))
                request.Headers.Add("X-Cluster-Idempotency-Key", Guid.NewGuid().ToString("D"));
        }

        HttpResponseMessage response;
        try { response = await _http.SendAsync(request, ct); }
        catch (HttpRequestException) { throw new ApiException(0, "OFFLINE", "Couldn't reach this Cluster server."); }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested) { throw new ApiException(0, "TIMEOUT", "The server took too long to answer."); }

        using (response)
        {
            var status = (int)response.StatusCode;
            if (status == 403 && !retried && response.Headers.TryGetValues("X-Cluster-CSRF-Invalid", out _))
            {
                _csrf = null;
                return await SendAsync(method, path, body, ct, retried: true);
            }
            if (SignInRoutes.Contains(route) || route == "/api/auth/logout") _csrf = null;
            var text = await response.Content.ReadAsStringAsync(ct);
            JsonNode? json = null;
            try { json = text.Length > 0 ? JsonNode.Parse(text) : null; } catch (JsonException) { }
            if (response.IsSuccessStatusCode) return json;
            if (status == 401 && !route.StartsWith("/api/auth/", StringComparison.Ordinal)) { _csrf = null; SignedOut?.Invoke(); }
            throw new ApiException(status, json?["code"]?.GetValue<string>() ?? $"HTTP_{status}",
                json?["error"]?.GetValue<string>() ?? json?["message"]?.GetValue<string>() ?? $"The server answered {status}.");
        }
    }

    async Task<string> CsrfAsync(CancellationToken ct)
    {
        if (_csrf is not null) return _csrf;
        var reply = await SendAsync(HttpMethod.Get, "/api/auth/csrf", null, ct);
        return _csrf = reply?["token"]?.GetValue<string>() ?? throw new ApiException(0, "CSRF", "The server didn't issue a request token.");
    }

    public void Dispose() => _http.Dispose();
}
