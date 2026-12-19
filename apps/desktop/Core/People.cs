using System.Text.Json.Nodes;

namespace Cluster.Desktop.Core;

public sealed record Person(string Id, string Username, string? DisplayName, string? PreferredName, string? Email, string? AvatarUrl)
{
    public string Name => !string.IsNullOrWhiteSpace(PreferredName) ? PreferredName! : !string.IsNullOrWhiteSpace(DisplayName) ? DisplayName! : Username;
    public string Initial => Name.Length > 0 ? Name[..1].ToUpperInvariant() : "?";
}

/// <summary>
/// The studio's people, loaded once per server, so Git authors and lock owners show as
/// the people they are: matched by email first, then by username or name.
/// </summary>
public sealed class People(ServerClient server)
{
    Task<List<Person>>? _load;

    public async Task<Person?> FindAsync(string? name, string? email = null)
    {
        if (string.IsNullOrWhiteSpace(name) && string.IsNullOrWhiteSpace(email)) return null;
        var people = await (_load ??= LoadAsync());
        return Match(people, name, email);
    }

    public static Person? Match(IReadOnlyList<Person> people, string? name, string? email)
    {
        static bool Same(string? a, string? b) => !string.IsNullOrWhiteSpace(a) && !string.IsNullOrWhiteSpace(b) && string.Equals(a.Trim(), b.Trim(), StringComparison.OrdinalIgnoreCase);
        return people.FirstOrDefault(p => Same(p.Email, email))
            ?? people.FirstOrDefault(p => Same(p.Username, name))
            ?? people.FirstOrDefault(p => Same(p.Username, email?.Split('@')[0]))
            ?? people.FirstOrDefault(p => Same(p.PreferredName, name) || Same(p.DisplayName, name));
    }

    async Task<List<Person>> LoadAsync()
    {
        try
        {
            var reply = await server.GetAsync("/api/users?summary=true&limit=1000");
            var list = reply as JsonArray ?? reply?["items"] as JsonArray ?? reply?["users"] as JsonArray ?? [];
            return list.OfType<JsonObject>().Select(u => new Person(
                Text(u["id"]) ?? "", Text(u["username"]) ?? "", Text(u["displayName"]), Text(u["preferredName"]), Text(u["email"]), Text(u["avatarUrl"])))
                .Where(p => p.Id.Length > 0).ToList();
        }
        catch (ApiException) { _load = null; return []; }
    }

    static string? Text(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
}
