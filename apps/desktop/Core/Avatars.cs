using Avalonia.Media.Imaging;

namespace Cluster.Desktop.Core;

/// <summary>People's pictures, downloaded once per address and shrunk to avatar size.</summary>
public sealed class Avatars(ServerClient server)
{
    static readonly HttpClient External = new() { Timeout = TimeSpan.FromSeconds(15) };
    readonly Dictionary<string, Task<Bitmap?>> _cache = [];

    public Task<Bitmap?> GetAsync(string? url, int size = 64)
    {
        if (string.IsNullOrWhiteSpace(url)) return Task.FromResult<Bitmap?>(null);
        lock (_cache)
        {
            var key = $"{size}:{url}";
            if (!_cache.TryGetValue(key, out var task)) _cache[key] = task = LoadAsync(url.Trim(), size);
            return task;
        }
    }

    async Task<Bitmap?> LoadAsync(string url, int size)
    {
        try
        {
            // Pictures Cluster stores need your session; ones from elsewhere (an identity provider) don't get it.
            using var response = Uri.TryCreate(url, UriKind.Absolute, out var absolute) && absolute.Host != server.BaseUrl.Host
                ? await External.GetAsync(absolute, HttpCompletionOption.ResponseHeadersRead)
                : await server.SendRawAsync(HttpMethod.Get, absolute?.PathAndQuery ?? url, null);
            if (!response.IsSuccessStatusCode) return null;
            await using var stream = await response.Content.ReadAsStreamAsync();
            var buffer = new MemoryStream();
            await stream.CopyToAsync(buffer);
            buffer.Position = 0;
            return Bitmap.DecodeToWidth(buffer, size, BitmapInterpolationMode.HighQuality);
        }
        catch (Exception)
        {
            return null; // unreachable, missing or not an image: the letter stays
        }
    }
}
