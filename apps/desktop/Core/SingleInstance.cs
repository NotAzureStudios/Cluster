using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;

namespace Cluster.Desktop.Core;

/// <summary>
/// One Cluster per person signed in to this computer. Opening it again, or opening a
/// cluster:// link, hands the arguments to the running app over a pipe and exits.
/// </summary>
public sealed class SingleInstance : IDisposable
{
    const int MaxMessage = 16 * 1024;
    readonly Mutex _mutex;
    readonly string _name;
    readonly CancellationTokenSource _stop = new();

    SingleInstance(Mutex mutex, string name) { _mutex = mutex; _name = name; }

    /// <summary>Arguments from a later launch: empty when it was just opened again.</summary>
    public event Action<IReadOnlyList<string>>? Received;

    /// <summary>A name for this person on this computer, so two people never share one app.</summary>
    public static string DefaultName() =>
        "Cluster.Desktop." + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{Environment.UserDomainName}\\{Environment.UserName}")))[..16];

    /// <summary>Becomes the running app, or passes the arguments to it and returns null.</summary>
    public static SingleInstance? Claim(IReadOnlyList<string> args, string? name = null)
    {
        name ??= DefaultName();
        var mutex = new Mutex(false, name);
        bool owned;
        try { owned = mutex.WaitOne(0); }
        catch (AbandonedMutexException) { owned = true; }
        if (owned)
        {
            var instance = new SingleInstance(mutex, name);
            _ = instance.ListenAsync();
            return instance;
        }
        mutex.Dispose();
        Send(name, args);
        return null;
    }

    /// <summary>One line per argument; a link can't contain a line break.</summary>
    public static byte[] Encode(IReadOnlyList<string> args) =>
        Encoding.UTF8.GetBytes(string.Join('\n', args.Where(a => !a.Contains('\n') && !a.Contains('\r')).Take(8)));

    public static IReadOnlyList<string> Decode(byte[] bytes, int length) =>
        Encoding.UTF8.GetString(bytes, 0, Math.Min(length, MaxMessage)).Split('\n', StringSplitOptions.RemoveEmptyEntries);

    static void Send(string name, IReadOnlyList<string> args)
    {
        try
        {
            using var pipe = new NamedPipeClientStream(".", name, PipeDirection.Out, PipeOptions.CurrentUserOnly);
            pipe.Connect(3000);
            var bytes = Encode(args);
            pipe.Write(bytes, 0, Math.Min(bytes.Length, MaxMessage));
        }
        catch (Exception e) when (e is IOException or TimeoutException or UnauthorizedAccessException) { }
    }

    async Task ListenAsync()
    {
        var buffer = new byte[MaxMessage];
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                await using var server = new NamedPipeServerStream(_name, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
                await server.WaitForConnectionAsync(_stop.Token);
                var total = 0;
                int read;
                while (total < buffer.Length && (read = await server.ReadAsync(buffer.AsMemory(total), _stop.Token)) > 0) total += read;
                Received?.Invoke(Decode(buffer, total));
            }
            catch (OperationCanceledException) { return; }
            catch (IOException) { await Task.Delay(250); }
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        try { _mutex.ReleaseMutex(); } catch (ApplicationException) { }
        _mutex.Dispose();
    }
}

/// <summary>cluster:// links: the web app reads them; the app only finds and forwards them.</summary>
public static class DeepLink
{
    public const int MaxLength = 2048;

    public static bool IsLink(string? value) =>
        value is { Length: > 10 and <= MaxLength }
        && value.StartsWith("cluster://", StringComparison.OrdinalIgnoreCase)
        && !value.Any(char.IsControl)
        && Uri.TryCreate(value, UriKind.Absolute, out _);

    public static string? Find(IEnumerable<string> args) => args.Select(a => a.Trim()).FirstOrDefault(IsLink);

    /// <summary>The one-time code your browser sends back to finish signing in.</summary>
    public static string? SignInCode(string link)
    {
        const string prefix = "cluster://sign-in/";
        if (!link.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
        var code = link[prefix.Length..].TrimEnd('/');
        return code.Length is >= 32 and <= 256 && code.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_') ? code : null;
    }

    /// <summary>A web app route ("project/abc") as a link that opens it.</summary>
    public static string ForRoute(string route) => "cluster://open/" + route.Trim().TrimStart('/');

    /// <summary>Routes a notification may open: letters, digits and a few separators, no "..".</summary>
    public static bool SafeRoute(string? route) =>
        route is { Length: > 0 and <= 512 } && !route.Contains("..", StringComparison.Ordinal) && !route.Contains("//", StringComparison.Ordinal)
        && route.All(c => char.IsAsciiLetterOrDigit(c) || c is '/' or '-' or '_' or '.' or ':');
}
