import SwiftUI

/// A request waiting for an admin: time off, a project marked complete, a
/// new profile picture and the like.
struct ApprovalRequest: Decodable, Identifiable {
    struct Payload: Decodable {
        let newUrl: String?
        let previousUrl: String?
        private enum Keys: String, CodingKey { case newUrl, previousUrl }
        init(from decoder: Decoder) throws {
            let container = try? decoder.container(keyedBy: Keys.self)
            newUrl = try? container?.decodeIfPresent(String.self, forKey: .newUrl)
            previousUrl = try? container?.decodeIfPresent(String.self, forKey: .previousUrl)
        }
    }

    let id: String
    let type: String
    let title: String
    let status: String
    let requestedByName: String?
    let reason: String?
    let note: String?
    let startsAt: String?
    let endsAt: String?
    let createdAt: String?
    let decisionNote: String?
    let payload: Payload?

    var pending: Bool { status == "pending" }
    var created: Date? { createdAt.flatMap(ClusterDate.parse) }

    var typeLabel: String {
        switch type {
        case "time_off": "Time off"
        case "avatar_change": "Profile picture"
        case "project_completion": "Project complete"
        default: type.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    var statusLabel: String {
        switch status {
        case "pending": "Waiting"
        case "approved": "Approved"
        case "rejected": "Declined"
        default: status.capitalized
        }
    }

    var statusColor: Color {
        switch status {
        case "approved": .green
        case "rejected": .red
        default: .orange
        }
    }
}

private struct ApprovalFeed: Decodable {
    let requests: [ApprovalRequest]
    let avatarAudits: [ApprovalRequest]?
    let warnings: [String]?
}

private struct ApprovalEnvelope: Decodable { let approval: ApprovalRequest }

/// Every request waiting on an admin, newest first, with past decisions below.
struct ApprovalsView: View {
    @Environment(AppModel.self) private var model
    @State private var showDecided = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/admin/approvals?status=all&limit=200", as: ApprovalFeed.self) }) { feed, _ in
            let all = (feed.requests + (feed.avatarAudits ?? [])).sorted { ($0.created ?? .distantPast) > ($1.created ?? .distantPast) }
            let waiting = all.filter(\.pending)
            let decided = all.filter { !$0.pending }
            List {
                ForEach(feed.warnings ?? [], id: \.self) { warning in
                    Label(warning, systemImage: "exclamationmark.triangle.fill").font(.cFootnote).foregroundStyle(.orange)
                }
                Section("Waiting") {
                    if waiting.isEmpty { EmptyNote(text: "Nothing waiting for approval") }
                    ForEach(waiting) { request in
                        NavigationLink(value: Route.approval(id: request.id)) { ApprovalRow(request: request) }
                    }
                }
                Section {
                    NavigationLink(value: Route.inventoryApprovals) {
                        Label("Inventory requests", systemImage: "shippingbox")
                    }
                }
                if showDecided {
                    Section("Decided") {
                        if decided.isEmpty { EmptyNote(text: "No past decisions") }
                        ForEach(decided.prefix(50)) { request in
                            NavigationLink(value: Route.approval(id: request.id)) { ApprovalRow(request: request) }
                        }
                    }
                }
            }
        }
        .navigationTitle("Approvals")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Toggle("Show decided", isOn: $showDecided)
                } label: { Image(systemName: "line.3.horizontal.decrease") }
            }
        }
    }
}

private struct ApprovalRow: View {
    let request: ApprovalRequest

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(request.title).font(.cBody).lineLimit(2)
                Spacer(minLength: 8)
                if !request.pending { Pill(text: request.statusLabel, color: request.statusColor) }
            }
            Text([request.typeLabel, request.requestedByName, Format.relative(request.created).nonEmpty].compactMap { $0 }.joined(separator: " · "))
                .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
        }
        .padding(.vertical, 2)
    }
}

/// One request: what was asked and by whom, then approve or decline with a note.
struct ApprovalDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let approvalId: String

    @State private var note = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingDecline = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/admin/approvals/\(approvalId)", as: ApprovalEnvelope.self).approval }) { request, reload in
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(request.title).font(.cTitle)
                        Text(request.typeLabel).font(.cFootnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                    LabeledContent("Status") { Pill(text: request.statusLabel, color: request.statusColor) }
                    if let who = request.requestedByName { LabeledContent("Asked by", value: who) }
                    if let created = request.created { LabeledContent("Asked", value: created.formatted(date: .abbreviated, time: .shortened)) }
                    if let start = request.startsAt.flatMap(ClusterDate.parse) {
                        LabeledContent("From", value: start.formatted(date: .abbreviated, time: .shortened))
                    }
                    if let end = request.endsAt.flatMap(ClusterDate.parse) {
                        LabeledContent("Until", value: end.formatted(date: .abbreviated, time: .shortened))
                    }
                }
                if let reason = request.reason?.nonEmpty {
                    Section("Reason") { Text(reason).font(.cCallout) }
                }
                if let picture = request.payload?.newUrl, let api = model.api {
                    Section("New picture") {
                        AsyncImage(url: api.url(for: picture)) { image in
                            image.resizable().scaledToFit()
                        } placeholder: { ProgressView() }
                        .frame(maxHeight: 220)
                        .frame(maxWidth: .infinity)
                    }
                }
                if request.pending {
                    Section {
                        TextField("Note (optional)", text: $note, axis: .vertical).lineLimit(2...5)
                    } footer: {
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                    Section {
                        Button {
                            Task { await decide(request, "approved", reload) }
                        } label: {
                            Label(busy ? "Saving…" : "Approve", systemImage: "checkmark.circle.fill").frame(maxWidth: .infinity)
                        }
                        .disabled(busy)
                        Button(role: .destructive) {
                            confirmingDecline = true
                        } label: {
                            Label("Decline", systemImage: "xmark.circle").frame(maxWidth: .infinity)
                        }
                        .disabled(busy)
                    }
                } else if let decision = request.decisionNote?.nonEmpty {
                    Section("Decision note") { Text(decision).font(.cCallout) }
                }
            }
            .confirmationDialog("Decline this request?", isPresented: $confirmingDecline, titleVisibility: .visible) {
                Button("Decline", role: .destructive) { Task { await decide(request, "rejected", reload) } }
            }
        }
        .navigationTitle("Request")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func decide(_ request: ApprovalRequest, _ decision: String, _ reload: () async -> Void) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.client.call("POST", "/api/admin/approvals/\(request.id)/decision",
                                        ["decision": decision, "note": note.nonEmpty.map { $0 as Any } ?? NSNull()])
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
