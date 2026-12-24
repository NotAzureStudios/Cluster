import SwiftUI
import UIKit

/// Things waiting on you besides cards and forms: required reading, code
/// reviews, record actions, onboarding and comments assigned to you. The
/// same list as "Needs attention" in My Work on the web.
struct AttentionItem: Identifiable {
    enum Kind { case knowledge, policy, review, record, onboarding, comment }
    enum Destination { case route(Route), web(String) }

    let id: String
    let kind: Kind
    let title: String
    let detail: String
    let dueAt: Date?
    let overdue: Bool
    let destination: Destination

    var symbol: String {
        switch kind {
        case .knowledge: "book.closed"
        case .policy: "checkmark.seal"
        case .review: "arrow.triangle.branch"
        case .record: "person.text.rectangle"
        case .onboarding: "figure.wave"
        case .comment: "text.bubble"
        }
    }
}

private struct MyKnowledge: Decodable {
    struct Item: Decodable {
        let id: String
        let kind: String
        let resourceId: String
        let title: String
        let versionLabel: String?
        let dueAt: Date?
        let overdue: Bool?
    }
    let assignments: [Item]
}

private struct MyReviews: Decodable {
    struct Review: Decodable {
        let id: String
        let projectId: String
        let projectName: String?
        let title: String
        let sourceBranch: String?
        let targetBranch: String?
        let myDecision: String?
        let eligibilityMessage: String?
    }
    let reviews: [Review]
}

private struct MyRecords: Decodable {
    struct Record: Decodable {
        struct Action: Decodable { let id: String; let userId: String; let actionType: String; let status: String; let dueAt: Date? }
        let id: String
        let title: String
        let classification: String?
        let actions: [Action]?
    }
    let records: [Record]
}

private struct MyOnboarding: Decodable {
    struct Plan: Decodable {
        struct Lifecycle: Decodable { let dueAt: Date?; let overdue: Bool? }
        struct Info: Decodable { let title: String }
        struct Progress: Decodable { let requiredComplete: Int; let requiredTotal: Int; let done: Bool }
        let assignmentId: String
        let lifecycle: Lifecycle
        let plan: Info
        let progress: Progress
    }
    let plans: [Plan]?
}

private struct MyComments: Decodable {
    struct Comment: Decodable { let id: String; let itemId: String; let itemTitle: String?; let body: String; let author: String? }
    let comments: [Comment]
}

@MainActor
enum Attention {
    /// Each source is optional: one that fails, or a server without it,
    /// leaves the rest of the list in place.
    static func load(_ model: AppModel) async -> [AttentionItem] {
        guard let api = model.api else { return [] }
        let me = model.user?.id ?? ""
        let base = api.baseURL.absoluteString
        async let knowledge = try? api.get("/api/my-knowledge", as: MyKnowledge.self)
        async let reviews = try? api.get("/api/source-control/review-queue?limit=40&assignedOnly=true", as: MyReviews.self)
        async let records = try? api.get("/api/my-records", as: MyRecords.self)
        async let onboarding = try? api.get("/api/onboarding", as: MyOnboarding.self)
        async let comments = try? api.get("/api/entity-comments/assigned", as: MyComments.self)
        var items: [AttentionItem] = []
        let now = Date.now

        for record in await records?.records ?? [] {
            for action in (record.actions ?? []) where action.userId == me && action.status != "completed" {
                let label = action.actionType.replacingOccurrences(of: "_", with: " ").capitalized
                items.append(AttentionItem(
                    id: "record:\(action.id)", kind: .record,
                    title: record.classification == "restricted" ? "Personnel record action" : record.title,
                    detail: "\(label) needed", dueAt: action.dueAt, overdue: (action.dueAt ?? .distantFuture) < now,
                    destination: .web("\(base)/#myRecords")))
            }
        }
        for review in await reviews?.reviews ?? [] where review.myDecision != "approved" && review.myDecision != "changes_requested" {
            let branches = [review.sourceBranch, review.targetBranch].compactMap { $0 }.joined(separator: " to ")
            items.append(AttentionItem(
                id: "review:\(review.id)", kind: .review, title: review.title,
                detail: [review.projectName, branches.nonEmpty, review.myDecision == "commented" ? "Commented, no decision yet" : nil]
                    .compactMap { $0 }.joined(separator: " · "),
                dueAt: nil, overdue: false,
                destination: .web("\(base)/?inspect=source-review:\(review.id)#project/\(review.projectId)/source")))
        }
        for item in await knowledge?.assignments ?? [] {
            let policy = item.kind == "policy"
            items.append(AttentionItem(
                id: "knowledge:\(item.id)", kind: policy ? .policy : .knowledge, title: item.title,
                detail: [policy ? "Policy to accept" : "Packet to read", item.versionLabel].compactMap { $0 }.joined(separator: " · "),
                dueAt: item.dueAt, overdue: item.overdue == true,
                destination: policy ? .web("\(base)/#packets") : .route(.packet(id: item.resourceId, title: item.title))))
        }
        for plan in await onboarding?.plans ?? [] where !plan.progress.done {
            items.append(AttentionItem(
                id: "onboarding:\(plan.assignmentId)", kind: .onboarding, title: plan.plan.title,
                detail: "\(plan.progress.requiredComplete) of \(plan.progress.requiredTotal) required steps done",
                dueAt: plan.lifecycle.dueAt, overdue: plan.lifecycle.overdue == true,
                destination: .web("\(base)/?inspect=onboarding:\(plan.assignmentId)#mywork")))
        }
        for comment in await comments?.comments ?? [] {
            items.append(AttentionItem(
                id: "comment:\(comment.id)", kind: .comment, title: comment.body,
                detail: [comment.author, comment.itemTitle].compactMap { $0 }.joined(separator: " · "),
                dueAt: nil, overdue: false, destination: .route(.libraryItem(id: comment.itemId))))
        }
        return items.sorted { ($0.dueAt ?? .distantFuture, $0.title) < ($1.dueAt ?? .distantFuture, $1.title) }
    }
}

struct AttentionRow: View {
    let item: AttentionItem

    var body: some View {
        switch item.destination {
        case let .route(route):
            NavigationLink(value: route) { label }
        case let .web(address):
            Button {
                if let url = URL(string: address) { UIApplication.shared.open(url) }
            } label: {
                HStack {
                    label
                    Image(systemName: "arrow.up.forward.square").foregroundStyle(.secondary)
                }
            }
            .tint(.primary)
            .accessibilityHint("Opens in Cluster on the web")
        }
    }

    private var label: some View {
        HStack(spacing: 12) {
            Image(systemName: item.symbol)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(item.overdue ? Color.red : Color.clusterAccent)
                .frame(width: 28)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title).font(.cBody).lineLimit(2)
                HStack(spacing: 8) {
                    if let due = item.dueAt {
                        Label(Format.due(due), systemImage: "calendar")
                            .font(.cCaption)
                            .foregroundStyle(item.overdue ? Color.red : Color.secondary)
                    }
                    if !item.detail.isEmpty {
                        Text(item.detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 2)
    }
}
