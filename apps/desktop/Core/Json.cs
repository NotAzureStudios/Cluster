using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;

namespace Cluster.Desktop.Core;

/// <summary>JSON for the server and the Git engine: camelCase, source-generated.</summary>
[JsonSourceGenerationOptions(PropertyNamingPolicy = JsonKnownNamingPolicy.CamelCase, PropertyNameCaseInsensitive = true,
    DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull)]
[JsonSerializable(typeof(JsonNode))]
[JsonSerializable(typeof(string))]
[JsonSerializable(typeof(User))]
[JsonSerializable(typeof(Workspace))]
[JsonSerializable(typeof(List<Workspace>))]
[JsonSerializable(typeof(RepoStatus))]
[JsonSerializable(typeof(List<FileChange>))]
[JsonSerializable(typeof(List<FileLock>))]
[JsonSerializable(typeof(List<Commit>))]
[JsonSerializable(typeof(List<Branch>))]
[JsonSerializable(typeof(Recovery))]
[JsonSerializable(typeof(List<Remote>))]
[JsonSerializable(typeof(List<Cluster.Desktop.Core.Library.LibraryEntry>))]
[JsonSerializable(typeof(Cluster.Desktop.Core.Library.MirrorState))]
[JsonSerializable(typeof(GitOperation))]
[JsonSerializable(typeof(List<UnrealProject>))]
[JsonSerializable(typeof(WorkstationDiscovery))]
[JsonSerializable(typeof(List<GitOperation>))]
public sealed partial class Json : JsonSerializerContext
{
    public static JsonSerializerOptions Shared => Default.Options;
}

static class JsonOptionsExtensions
{
    public static JsonTypeInfo<T> GetTypeInfo<T>(this JsonSerializerOptions options) => (JsonTypeInfo<T>)options.GetTypeInfo(typeof(T));
}
