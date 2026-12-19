using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace Cluster.Desktop.Core;

public sealed record Review(
    string Id, string ProjectId, string ProjectName, string RepositoryId, string Title, string EligibilityState, string? EligibilityMessage,
    string SourceBranch, string TargetBranch, bool RequestedForMe, string? MyDecision, int Approvals, int ChangesRequested, string? CreatedById)
{
    public string Branches => $"{SourceBranch} → {TargetBranch}";
    public bool Ready => EligibilityState == "ready";
    public bool HasChangesRequested => ChangesRequested > 0;
    public string ApprovalText => Approvals == 1 ? "1 approval" : $"{Approvals} approvals";
    public string ChangesText => ChangesRequested == 1 ? "1 asked for changes" : $"{ChangesRequested} asked for changes";
    public string? MyDecisionText => MyDecision switch { "approved" => "You approved", "changes_requested" => "You asked for changes", "commented" => "You commented", _ => null };
    /// <summary>A link that opens the review in the web screens.</summary>
    public string Link => $"cluster://resource/source_review/{Id}/{ProjectId}";
}

/// <summary>The server repository a clone pushes to, and the project its reviews belong to.</summary>
public sealed record RepoLink(string RepositoryId, string ProjectId, string ProjectName, string DefaultBranch);

/// <summary>
/// Source reviews from the desktop: the open ones you can see, your decision on them, and
/// opening one for a branch you pushed. A review lives in the Cluster project that links
/// the repository this clone pushes to.
/// </summary>
public sealed partial class Reviews(ServerClient server)
{
    [GeneratedRegex(@"/git/(?<key>[A-Za-z0-9][A-Za-z0-9._:-]{0,199}?)(\.git)?/?$", RegexOptions.IgnoreCase)] private static partial Regex GitPath();

    /// <summary>The repository key in a remote on this server ("…/git/raft.git" → "raft"); null for other hosts.</summary>
    public static string? RemoteKey(string? remote, Uri serverUrl)
    {
        if (remote is null || !Uri.TryCreate(remote, UriKind.Absolute, out var url) || !string.Equals(url.Host, serverUrl.Host, StringComparison.OrdinalIgnoreCase)) return null;
        var match = GitPath().Match(url.AbsolutePath);
        return match.Success ? match.Groups["key"].Value : null;
    }

    public async Task<RepoLink?> ResolveAsync(string key, CancellationToken ct = default)
    {
        try
        {
            var reply = await server.GetAsync($"/api/source-control/resolve-repository?key={Uri.EscapeDataString(key)}", ct);
            var project = reply?["projects"]?.AsArray().FirstOrDefault();
            return project is null ? null : new RepoLink(Text(reply!["repositoryId"]) ?? key, Text(project["projectId"]) ?? "", Text(project["projectName"]) ?? "Project", Text(project["defaultBranch"]) ?? "main");
        }
        catch (ApiException e) when (e.Status == 404) { return null; }
    }

    /// <summary>Open reviews you can see, newest first.</summary>
    public async Task<List<Review>> OpenAsync(CancellationToken ct = default)
    {
        var reply = await server.GetAsync("/api/source-control/review-queue?limit=100", ct);
        return (reply?["reviews"]?.AsArray() ?? []).OfType<JsonObject>().Select(r => new Review(
            Text(r["id"]) ?? "", Text(r["projectId"]) ?? "", Text(r["projectName"]) ?? "Project", Text(r["repositoryId"]) ?? "", Text(r["title"]) ?? "Review",
            Text(r["eligibilityState"]) ?? "pending", Text(r["eligibilityMessage"]), Text(r["sourceBranch"]) ?? "", Text(r["targetBranch"]) ?? "",
            r["requestedForMe"]?.GetValue<bool>() == true, Text(r["myDecision"]), Number(r["approvals"]), Number(r["changesRequested"]), Text(r["createdById"])))
            .Where(r => r.Id.Length > 0).ToList();
    }

    /// <summary>"approved", "changes_requested" (needs a comment) or "commented".</summary>
    public Task DecideAsync(Review review, string decision, string? comment, CancellationToken ct = default) =>
        server.PostAsync($"/api/projects/{Uri.EscapeDataString(review.ProjectId)}/source-control/reviews/{Uri.EscapeDataString(review.Id)}/decision?repositoryId={Uri.EscapeDataString(review.RepositoryId)}",
            new JsonObject { ["decision"] = decision, ["comment"] = comment }, ct);

    /// <summary>Opens a review of a branch you pushed: Cluster prepares its copy of the branch, then the review.</summary>
    public async Task<string> StartAsync(RepoLink link, string branch, string title, string? description, CancellationToken ct = default)
    {
        var scope = $"/api/projects/{Uri.EscapeDataString(link.ProjectId)}/source-control";
        var query = $"?repositoryId={Uri.EscapeDataString(link.RepositoryId)}";
        var prepared = await server.PostAsync($"{scope}/workspaces{query}", new JsonObject { ["branchName"] = branch, ["createBranch"] = false }, ct);
        var workingCopy = Text(prepared?["workingCopy"]?["id"]) ?? throw new ApiException(0, "SOURCE_WORKING_COPY", "Cluster didn't prepare the branch.");
        var created = await server.PostAsync($"{scope}/reviews{query}",
            new JsonObject { ["workingCopyId"] = workingCopy, ["title"] = title, ["description"] = description, ["targetBranch"] = link.DefaultBranch }, ct);
        return Text(created?["review"]?["id"]) ?? throw new ApiException(0, "SOURCE_REVIEW", "Cluster didn't open the review.");
    }

    static string? Text(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;
    static int Number(JsonNode? node) => node is JsonValue v && v.TryGetValue<double>(out var d) ? (int)d : 0;
}
