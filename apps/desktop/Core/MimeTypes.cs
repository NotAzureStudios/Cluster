namespace Cluster.Desktop.Core;

/// <summary>A file's type from its extension, for uploads and picked files.</summary>
public static class MimeTypes
{
    static readonly Dictionary<string, string> Known = new(StringComparer.OrdinalIgnoreCase)
    {
        [".png"] = "image/png", [".jpg"] = "image/jpeg", [".jpeg"] = "image/jpeg", [".gif"] = "image/gif", [".webp"] = "image/webp", [".svg"] = "image/svg+xml",
        [".psd"] = "image/vnd.adobe.photoshop", [".mp4"] = "video/mp4", [".mov"] = "video/quicktime", [".webm"] = "video/webm", [".mkv"] = "video/x-matroska",
        [".mp3"] = "audio/mpeg", [".wav"] = "audio/wav", [".ogg"] = "audio/ogg", [".flac"] = "audio/flac", [".pdf"] = "application/pdf",
        [".txt"] = "text/plain", [".md"] = "text/markdown", [".csv"] = "text/csv", [".json"] = "application/json", [".zip"] = "application/zip",
        [".glb"] = "model/gltf-binary", [".gltf"] = "model/gltf+json", [".blend"] = "application/x-blender", [".fbx"] = "application/octet-stream",
    };

    public static string For(string name) => Known.GetValueOrDefault(Path.GetExtension(name), "application/octet-stream");
}
