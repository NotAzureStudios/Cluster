import SwiftUI

// MARK: Models

struct QueuedReview: Decodable, Identifiable {
    let id: String
    let projectId: String
    let projectName: String?
    let repositoryName: String?
    let title: String
    let eligibilityState: String?
    let sourceBranch: String?
    let targetBranch: String?
    let requestedForMe: Bool?
    let myDecision: String?
    let approvals: Int?
    let changesRequested: Int?
    let updatedAt: Date?
}

struct SourceReview: Decodable, Identifiable {
    struct Summary: Decodable {
        let commits: Int?
        let files: Int?
        let additions: Int?
        let deletions: Int?
        let approvals: Int?
        let requiredApprovals: Int?
        let qaLinked: Bool?
        let buildLinked: Bool?
    }
    struct Decision: Decodable, Identifiable {
        let id: String
        let userId: String
        let decision: String
        let comment: String?
        let updatedAt: Date?
    }
    let id: String
    let repositoryId: String
    let projectId: String?
    let title: String
    let description: String?
    let sourceBranch: String
    let targetBranch: String
    let sourceRevision: String?
    let status: String
    let eligibilityState: String?
    let eligibilityMessage: String?
    let changeSummary: Summary?
    let createdById: String?
    let updatedAt: Date?
    let decisions: [Decision]
}

private struct ReviewQueue: Decodable { let reviews: [QueuedReview] }
private struct ReviewEnvelope: Decodable { let review: SourceReview }
private struct ProjectSource: Decodable { let reviews: [SourceReview]? }

struct SourceChange: Decodable, Identifiable {
    var id: String { path }
    let path: String
    let previousPath: String?
    let changeType: String?
    let additions: Int?
    let deletions: Int?
    let binary: Bool?
}

/// A commit, what it's compared with, and the files between the two.
private struct CommitChanges: Decodable {
    struct Commit: Decodable { let revision: String }
    let commit: Commit
    let base: String
    let total: Int
    let files: [SourceChange]
}
private struct FilePatch: Decodable { let patch: String?; let binary: Bool?; let truncated: Bool? }

enum ReviewState {
    static func label(_ state: String?) -> String {
        switch state {
        case "ready": "Ready to merge"
        case "blocked": "Blocked"
        case "conflict", "conflicts": "Has conflicts"
        default: "Checking"
        }
    }
    static func color(_ state: String?) -> Color {
        switch state {
        case "ready": .green
        case "blocked", "conflict", "conflicts": .orange
        default: .secondary
        }
    }
    static func decision(_ value: String?) -> String {
        switch value {
        case "approved": "Approved"
        case "changes_requested": "Asked for changes"
        case "commented": "Commented"
        default: "No decision"
        }
    }
}

// MARK: Lists

/// Open code reviews across the studio, the ones asking for you first.
struct CodeReviewsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader(load: { try await model.client.get("/api/source-control/review-queue?limit=60", as: ReviewQueue.self).reviews }) { reviews, _ in
            List {
                let mine = reviews.filter { $0.requestedForMe == true }
                let others = reviews.filter { $0.requestedForMe != true }
                if reviews.isEmpty { EmptyNote(text: "No open code reviews") }
                if !mine.isEmpty { Section("Asking for you") { ForEach(mine) { QueuedReviewRow(review: $0) } } }
                if !others.isEmpty { Section("Open") { ForEach(others) { QueuedReviewRow(review: $0) } } }
            }
        }
        .navigationTitle("Code reviews")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct QueuedReviewRow: View {
    let review: QueuedReview

    var body: some View {
        RouteLink(value: Route.sourceReview(projectId: review.projectId, id: review.id)) {
            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(review.title).font(.cBody).lineLimit(2)
                    Spacer(minLength: 0)
                    Pill(text: ReviewState.label(review.eligibilityState), color: ReviewState.color(review.eligibilityState))
                }
                Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }

    private var detail: String {
        var parts: [String] = []
        if let project = review.projectName { parts.append(project) }
        if let source = review.sourceBranch, let target = review.targetBranch { parts.append("\(source) to \(target)") }
        if let approvals = review.approvals, approvals > 0 { parts.append("\(approvals) approved") }
        if let mine = review.myDecision { parts.append("You: \(ReviewState.decision(mine).lowercased())") }
        return parts.joined(separator: " · ")
    }
}

/// A project's code reviews.
struct ProjectCodeReviewsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/projects/\(projectId)/source-control", as: ProjectSource.self).reviews ?? [] }) { reviews, _ in
            List {
                let open = reviews.filter { $0.status == "open" }
                let closed = reviews.filter { $0.status != "open" }
                if reviews.isEmpty { EmptyNote(text: "No code reviews in this project") }
                if !open.isEmpty { Section("Open") { ForEach(open) { row($0) } } }
                if !closed.isEmpty { Section("Merged or closed") { ForEach(closed.prefix(30)) { row($0) } } }
            }
        }
        .navigationTitle("Code reviews")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ review: SourceReview) -> some View {
        RouteLink(value: Route.sourceReview(projectId: projectId, id: review.id)) {
            VStack(alignment: .leading, spacing: 3) {
                Text(review.title).font(.cBody).lineLimit(2)
                Text("\(review.sourceBranch) to \(review.targetBranch) · \(review.status == "open" ? ReviewState.label(review.eligibilityState) : review.status.capitalized)")
                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
    }
}

// MARK: One review

/// A code review: what changed, who decided what, and your decision. Merging starts on the server once the review is ready.
struct SourceReviewView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let reviewId: String

    @State private var people: [String: Profile] = [:]
    @State private var deciding: String?
    @State private var comment = ""
    @State private var confirmingMerge = false
    @State private var busy = false
    @State private var error: String?
    @State private var info: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/projects/\(projectId)/source-control/reviews/\(reviewId)", as: ReviewEnvelope.self).review }) { review, reload in
            List {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(review.title).font(.cTitle)
                        Text("\(review.sourceBranch) to \(review.targetBranch)").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    if review.status == "open" {
                        Pill(text: ReviewState.label(review.eligibilityState), color: ReviewState.color(review.eligibilityState))
                        if let message = review.eligibilityMessage?.nonEmpty { Text(message).font(.cFootnote).foregroundStyle(.secondary) }
                    } else {
                        Pill(text: review.status.capitalized, color: .secondary)
                    }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    if let info { Text(info).font(.cFootnote).foregroundStyle(.secondary) }
                }
                if let summary = review.changeSummary {
                    Section {
                        LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4)) {
                            figure("\(summary.commits ?? 0)", "Commits")
                            figure("\(summary.files ?? 0)", "Files")
                            figure("+\(summary.additions ?? 0)", "Added", .green)
                            figure("-\(summary.deletions ?? 0)", "Removed", .red)
                        }
                        if let required = summary.requiredApprovals, required > 0 {
                            LabeledContent("Approvals", value: "\(summary.approvals ?? 0) of \(required)")
                        }
                    }
                }
                if let details = review.description?.nonEmpty {
                    Section("Description") { Text(Format.markdown(details)).font(.cCallout) }
                }
                if let revision = review.sourceRevision {
                    Section {
                        NavigationLink {
                            ReviewFilesView(projectId: projectId, revision: revision)
                        } label: {
                            Label("Files in the latest commit", systemImage: "doc.text.magnifyingglass")
                        }
                    }
                }
                Section("Decisions") {
                    if review.decisions.isEmpty { EmptyNote(text: "No decisions yet") }
                    ForEach(review.decisions) { decision in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(people[decision.userId]?.name ?? "Someone").font(.cBody)
                                Spacer()
                                Text(ReviewState.decision(decision.decision)).font(.cCaption)
                                    .foregroundStyle(decision.decision == "approved" ? .green : decision.decision == "changes_requested" ? .orange : .secondary)
                            }
                            if let text = decision.comment?.nonEmpty { Text(text).font(.cCaption).foregroundStyle(.secondary) }
                        }
                    }
                }
                if review.status == "open" {
                    Section {
                        Button("Approve", systemImage: "checkmark.circle") { deciding = "approved" }
                        Button("Ask for changes", systemImage: "arrow.uturn.backward.circle") { deciding = "changes_requested" }
                        Button("Comment", systemImage: "text.bubble") { deciding = "commented" }
                        if review.eligibilityState == "ready" {
                            Button("Merge", systemImage: "arrow.triangle.merge") { confirmingMerge = true }
                        }
                    } footer: {
                        Text("Merging needs manage access to the project.")
                    }
                    .disabled(busy)
                }
            }
            .task(id: review.id) { await loadPeople() }
            .alert(Self.title(deciding), isPresented: Binding(get: { deciding != nil }, set: { if !$0 { deciding = nil } })) {
                TextField(deciding == "changes_requested" ? "What needs to change" : "Comment (optional)", text: $comment)
                Button("Cancel", role: .cancel) { comment = "" }
                Button("Send") { if let decision = deciding { Task { await decide(decision, reload) } } }
            }
            .confirmationDialog("Merge \(review.sourceBranch) into \(review.targetBranch)?", isPresented: $confirmingMerge, titleVisibility: .visible) {
                Button("Merge") { Task { await merge(reload) } }
            }
        }
        .navigationTitle("Code review")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func figure(_ value: String, _ label: String, _ color: Color = .primary) -> some View {
        VStack(spacing: 2) {
            Text(value).font(Brand.font(16, .bold)).foregroundStyle(color).monospacedDigit()
            Text(label).font(.cCaption).foregroundStyle(.secondary)
        }
    }

    static func title(_ decision: String?) -> String {
        switch decision {
        case "approved": "Approve this review?"
        case "changes_requested": "Ask for changes?"
        default: "Add a comment"
        }
    }

    private func loadPeople() async {
        guard people.isEmpty, let everyone = try? await model.client.get("/api/users", as: [Profile].self) else { return }
        people = Dictionary(everyone.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    }

    private func decide(_ decision: String, _ reload: () async -> Void) async {
        if decision == "changes_requested" && comment.nonEmpty == nil {
            error = "Say what needs to change."
            return
        }
        busy = true
        error = nil
        defer { busy = false; comment = "" }
        do {
            var body: [String: Any] = ["decision": decision]
            if let text = comment.nonEmpty { body["comment"] = text }
            try await model.client.call("POST", "/api/projects/\(projectId)/source-control/reviews/\(reviewId)/decision", body)
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func merge(_ reload: () async -> Void) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.client.call("POST", "/api/projects/\(projectId)/source-control/reviews/\(reviewId)/merge")
            info = "Merge started. It finishes on the server."
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The files the review's newest commit touched, each opening its line changes.
struct ReviewFilesView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let revision: String

    var body: some View {
        Loader(load: load) { loaded, _ in
            List {
                if loaded.files.isEmpty { EmptyNote(text: "No files changed") }
                ForEach(loaded.files) { change in
                    NavigationLink {
                        FilePatchView(projectId: projectId, base: loaded.base, head: loaded.commit.revision, path: change.path, previousPath: change.previousPath)
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: Self.icon(change.changeType)).foregroundStyle(Self.color(change.changeType)).frame(width: 20)
                            VStack(alignment: .leading, spacing: 2) {
                                Text((change.path as NSString).lastPathComponent).font(.cBody).lineLimit(1)
                                Text((change.path as NSString).deletingLastPathComponent).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                    }
                }
                if loaded.total > loaded.files.count { Text("Showing \(loaded.files.count) of \(loaded.total) files.").font(.cCaption).foregroundStyle(.secondary) }
            }
        }
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> CommitChanges {
        try await model.client.get("/api/projects/\(projectId)/source-control/revisions/\(revision)", as: CommitChanges.self)
    }

    static func icon(_ type: String?) -> String {
        switch type {
        case "added": "plus.square"
        case "deleted": "minus.square"
        case "renamed", "copied": "arrow.right.square"
        default: "pencil.line"
        }
    }

    static func color(_ type: String?) -> Color {
        switch type {
        case "added": .green
        case "deleted": .red
        default: .clusterAccent
        }
    }
}

/// One file's line changes, added lines green and removed lines red.
struct FilePatchView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let base: String
    let head: String
    let path: String
    let previousPath: String?

    var body: some View {
        Loader(load: load) { patch, _ in
            ScrollView([.vertical, .horizontal]) {
                if patch.binary == true {
                    EmptyNote(text: "This file isn't text, so there are no lines to show.").padding()
                } else {
                    // Git's own heading lines come before the first change.
                    let lines = (patch.patch ?? "").components(separatedBy: "\n").drop { !$0.hasPrefix("@@") }
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                            Text(line.isEmpty ? " " : line)
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(Self.color(line))
                                .padding(.horizontal, 10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Self.background(line))
                        }
                        if patch.truncated == true {
                            Text("The rest of this file's changes are too long to show here.").font(.cCaption).foregroundStyle(.secondary).padding(10)
                        }
                    }
                    .textSelection(.enabled)
                }
            }
        }
        .navigationTitle((path as NSString).lastPathComponent)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> FilePatch {
        func encoded(_ value: String) -> String {
            value.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed.subtracting(CharacterSet(charactersIn: "&+=?#"))) ?? value
        }
        let previous = previousPath.map { "&previousPath=\(encoded($0))" } ?? ""
        return try await model.client.get("/api/projects/\(projectId)/source-control/diff?base=\(base)&head=\(head)&path=\(encoded(path))\(previous)", as: FilePatch.self)
    }

    static func color(_ line: String) -> Color {
        if line.hasPrefix("@@") { return .clusterAccent }
        if line.hasPrefix("+") && !line.hasPrefix("+++") { return .green }
        if line.hasPrefix("-") && !line.hasPrefix("---") { return .red }
        return .primary
    }

    static func background(_ line: String) -> Color {
        if line.hasPrefix("+") && !line.hasPrefix("+++") { return .green.opacity(0.08) }
        if line.hasPrefix("-") && !line.hasPrefix("---") { return .red.opacity(0.08) }
        return .clear
    }
}
