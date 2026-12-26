using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

public sealed class ApiException(int status, string code, string message, JsonNode? details = null) : Exception(message)
{
    public int Status { get; } = status;
    public string Code { get; } = code;
    /// <summary>The refusal's JSON body, for fields beyond code and message.</summary>
    public JsonNode? Details { get; } = details;
    /// <summary>Worth trying again later: offline, timed out, throttled or a server fault.</summary>
    public bool Retryable => Status is 0 or 408 or 429 or >= 500;
}

public sealed record User(string Id, string Username, string? DisplayName, string? PreferredName, string? AvatarUrl, bool? IsAdmin)
{
    public string Name => !string.IsNullOrWhiteSpace(PreferredName) ? PreferredName! : !string.IsNullOrWhiteSpace(DisplayName) ? DisplayName! : Username;
    public string Initial => Name.Length > 0 ? Name[..1].ToUpperInvariant() : "?";
}

public sealed record SignInResult(User? User, string? MfaChallenge);

/// <summary>The server's Git address and your live tokens, by id, with when each expires (null: never).</summary>
public sealed record GitAccess(string BaseUrl, string Username, IReadOnlyDictionary<string, DateTimeOffset?> Tokens);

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
        _http = new HttpClient(handler ?? new HttpClientHandler { CookieContainer = _cookies, UseCookies = true }) { BaseAddress = baseUrl, Timeout = Timeout.InfiniteTimeSpan };
        // Cloudflare and similar turn away programs that don't say what they are.
        _http.DefaultRequestHeaders.UserAgent.ParseAdd($"Cluster-Desktop/{typeof(ServerClient).Assembly.GetName().Version?.ToString(3) ?? "0.0.0"}");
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
        var tokens = new Dictionary<string, DateTimeOffset?>(StringComparer.Ordinal);
        foreach (var token in reply?["tokens"]?.AsArray().OfType<JsonObject>() ?? Enumerable.Empty<JsonObject>())
            if (token["id"]?.GetValue<string>() is { } id)
                tokens[id] = DateTimeOffset.TryParse(token["expiresAt"]?.GetValue<string>(), out var expires) ? expires : null;
        return new GitAccess(reply?["baseUrl"]?.GetValue<string>() ?? "", reply?["username"]?.GetValue<string>() ?? "", tokens);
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

    public Task<JsonNode?> SendJsonAsync(HttpMethod method, string path, JsonNode? body, CancellationToken ct = default) => SendAsync(method, path, body, ct);

    /// <summary>
    /// A request whose body or reply isn't JSON (file bytes). The caller owns the reply;
    /// errors are raised the same way as for JSON calls.
    /// </summary>
    public async Task<HttpResponseMessage> SendRawAsync(HttpMethod method, string path, HttpContent? content, IReadOnlyDictionary<string, string>? headers = null, CancellationToken ct = default)
    {
        var request = await BuildAsync(method, path, content, ct);
        foreach (var (name, value) in headers ?? new Dictionary<string, string>())
        {
            request.Headers.Remove(name);
            if (!request.Headers.TryAddWithoutValidation(name, value)) request.Content?.Headers.TryAddWithoutValidation(name, value);
        }
        var response = await TransmitAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        if (response.IsSuccessStatusCode) return response;
        using (response) throw await ErrorAsync(response, path.Split('?', 2)[0], ct);
    }

    async Task<HttpRequestMessage> BuildAsync(HttpMethod method, string path, HttpContent? content, CancellationToken ct)
    {
        var route = path.Split('?', 2)[0];
        var request = new HttpRequestMessage(method, path.TrimStart('/'));
        request.Headers.Add("Accept", "application/json");
        request.Headers.Add("X-Cluster-Client-Host", "desktop");
        request.Headers.Add("X-Cluster-Client-Protocol", ClientProtocol);
        request.Headers.Add("X-Cluster-Device-Id", _deviceId);
        request.Headers.Add("X-Client-Request-Id", Guid.NewGuid().ToString("D"));
        if (method != HttpMethod.Get)
        {
            request.Content = content;
            if (route.StartsWith("/api/", StringComparison.Ordinal) && !SignInRoutes.Contains(route))
                request.Headers.Add("X-Cluster-CSRF", await CsrfAsync(ct));
            if (!route.StartsWith("/api/auth/", StringComparison.Ordinal))
                request.Headers.Add("X-Cluster-Idempotency-Key", Guid.NewGuid().ToString("D"));
        }
        return request;
    }

    /// <summary>JSON calls get 30 seconds; file transfers get 5 minutes to send their body and start answering.</summary>
    async Task<HttpResponseMessage> TransmitAsync(HttpRequestMessage request, HttpCompletionOption completion, CancellationToken ct)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(completion == HttpCompletionOption.ResponseContentRead ? TimeSpan.FromSeconds(30) : TimeSpan.FromMinutes(5));
        try { return await _http.SendAsync(request, completion, limit.Token); }
        catch (HttpRequestException) { throw new ApiException(0, "OFFLINE", "Couldn't reach this Cluster server."); }
        catch (TaskCanceledException) when (!ct.IsCancellationRequested) { throw new ApiException(0, "TIMEOUT", "The server took too long to answer."); }
        finally { request.Dispose(); }
    }

    async Task<ApiException> ErrorAsync(HttpResponseMessage response, string route, CancellationToken ct)
    {
        var status = (int)response.StatusCode;
        JsonNode? json = null;
        try { var text = await response.Content.ReadAsStringAsync(ct); json = text.Length > 0 ? JsonNode.Parse(text) : null; } catch (JsonException) { }
        if (status == 401 && !route.StartsWith("/api/auth/", StringComparison.Ordinal)) { _csrf = null; SignedOut?.Invoke(); }
        return new ApiException(status, json?["code"]?.GetValue<string>() ?? $"HTTP_{status}",
            json?["error"]?.GetValue<string>() ?? json?["message"]?.GetValue<string>() ?? Unexplained(response), json);
    }

    /// <summary>Cluster always gives a reason; a bare status came from something in front of it.</summary>
    static string Unexplained(HttpResponseMessage response)
    {
        var status = (int)response.StatusCode;
        if (status is not (401 or 403 or 429 or 503)) return $"The server answered {status}.";
        var blocker = response.Headers.Server.ToString().Contains("cloudflare", StringComparison.OrdinalIgnoreCase) ? "Cloudflare" : "Something in front of the server";
        return $"{blocker} blocked this app before it reached Cluster ({status}).";
    }

    async Task<JsonNode?> SendAsync(HttpMethod method, string path, JsonNode? body, CancellationToken ct, bool retried = false)
    {
        var route = path.Split('?', 2)[0];
        var content = method == HttpMethod.Get ? null : JsonContent.Create(body ?? new JsonObject(), Json.Shared.GetTypeInfo<JsonNode>());
        var response = await TransmitAsync(await BuildAsync(method, path, content, ct), HttpCompletionOption.ResponseContentRead, ct);

        using (response)
        {
            var status = (int)response.StatusCode;
            if (status == 403 && !retried && response.Headers.TryGetValues("X-Cluster-CSRF-Invalid", out _))
            {
                _csrf = null;
                return await SendAsync(method, path, body, ct, retried: true);
            }
            if (SignInRoutes.Contains(route) || route == "/api/auth/logout") _csrf = null;
            if (!response.IsSuccessStatusCode) throw await ErrorAsync(response, route, ct);
            var text = await response.Content.ReadAsStringAsync(ct);
            try { return text.Length > 0 ? JsonNode.Parse(text) : null; } catch (JsonException) { return null; }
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
