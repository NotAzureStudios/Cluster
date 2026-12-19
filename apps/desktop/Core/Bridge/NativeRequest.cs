using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Cluster.Desktop.Core.Bridge;

/// <summary>A refusal the web app sees as a failed request with this code.</summary>
public sealed class BridgeException(string code, string message) : Exception(message)
{
    public string Code { get; } = code;
}

/// <summary>
/// One request from the web app (window.clusterDesktop), as it posts it:
/// { schema: 1, id, capability, payload, profileId?, brokerEpoch? }.
/// </summary>
public sealed partial record NativeRequest(string Id, string Capability, JsonObject Payload, string? ProfileId, string? BrokerEpoch)
{
    public const int MaxBodyLength = 256 * 1024;

    [GeneratedRegex("^[A-Za-z0-9_.:-]{1,72}$")] private static partial Regex IdPattern();
    [GeneratedRegex("^[a-z][a-zA-Z]*(\\.[a-zA-Z]+){1,3}$")] private static partial Regex CapabilityPattern();

    /// <summary>The request, or null if the body isn't one (it gets no reply then).</summary>
    public static NativeRequest? Parse(string? body)
    {
        if (string.IsNullOrEmpty(body) || body.Length > MaxBodyLength) return null;
        JsonObject? json;
        try { json = JsonNode.Parse(body) as JsonObject; }
        catch (JsonException) { return null; }
        if (json is null || Number(json["schema"]) != 1) return null;
        var id = Text(json["id"]);
        var capability = Text(json["capability"]);
        if (id is null || !IdPattern().IsMatch(id) || capability is null || capability.Length > 64 || !CapabilityPattern().IsMatch(capability)) return null;
        var payload = json["payload"] switch { null => new JsonObject(), JsonObject o => (JsonObject)o.DeepClone(), _ => null };
        return payload is null ? null : new NativeRequest(id, capability, payload, Text(json["profileId"]), Text(json["brokerEpoch"]));
    }

    public string Reply(JsonNode? result) =>
        new JsonObject { ["schema"] = 1, ["id"] = Id, ["ok"] = true, ["result"] = result }.ToJsonString();

    public string Refuse(string code, string message) =>
        new JsonObject { ["schema"] = 1, ["id"] = Id, ["ok"] = false, ["error"] = new JsonObject { ["code"] = code, ["message"] = message } }.ToJsonString();

    /// <summary>Text from the payload, trimmed and capped; null when missing or empty.</summary>
    public string? Get(string name, int max = 512)
    {
        var value = Text(Payload[name])?.Trim();
        return string.IsNullOrEmpty(value) ? null : value.Length > max ? value[..max] : value;
    }

    public bool? Flag(string name) => Payload[name] is JsonValue v && v.TryGetValue<bool>(out var b) ? b : null;

    static string? Text(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
    static double? Number(JsonNode? node) => node is JsonValue v && v.TryGetValue<double>(out var d) ? d : null;
}
