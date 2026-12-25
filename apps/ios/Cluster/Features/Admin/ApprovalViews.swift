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
                    NavigationLink(value: Route.formReviews) {
                        Label("Form responses", systemImage: "doc.text.magnifyingglass")
                    }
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

// MARK: Form responses

private struct StudioFormList: Decodable {
    struct Form: Decodable, Identifiable { let id: String; let key: String; let title: String; let purpose: String?; let status: String? }
    let forms: [Form]
}

private struct SubmissionPage: Decodable {
    struct Row: Decodable, Identifiable {
        let id: String
        let formId: String
        let submittedAt: Date?
        let status: String
        let respondentName: String?
    }
    let submissions: [Row]
}

/// One form response with its answers, for review.
private struct SubmissionDetail: Decodable {
    let id: String
    let formId: String
    let status: String
    let submittedAt: Date?
    let updatedAt: String
    let respondentName: String?
    let respondentEmail: String?
    let reviewNote: String?
    let fields: [FormField]
    let answers: [String: FormValue]

    private enum Keys: String, CodingKey { case id, formId, status, submittedAt, updatedAt, respondentName, respondentEmail, reviewNote, fields, answers }
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: Keys.self)
        id = try container.decode(String.self, forKey: .id)
        formId = try container.decode(String.self, forKey: .formId)
        status = try container.decode(String.self, forKey: .status)
        submittedAt = try? container.decodeIfPresent(Date.self, forKey: .submittedAt)
        updatedAt = try container.decode(String.self, forKey: .updatedAt)
        respondentName = try? container.decodeIfPresent(String.self, forKey: .respondentName)
        respondentEmail = try? container.decodeIfPresent(String.self, forKey: .respondentEmail)
        reviewNote = try? container.decodeIfPresent(String.self, forKey: .reviewNote)
        fields = (try? container.decodeIfPresent([FormField].self, forKey: .fields)) ?? []
        // A file or other structured answer doesn't stop the rest showing.
        if let raw = try? container.decodeIfPresent([String: LenientValue].self, forKey: .answers) {
            answers = raw.compactMapValues(\.value)
        } else {
            answers = [:]
        }
    }

    private struct LenientValue: Decodable {
        let value: FormValue?
        init(from decoder: Decoder) throws { value = try? FormValue(from: decoder) }
    }
}

private struct SubmissionEnvelope: Decodable { let submission: SubmissionDetail }

/// Form responses waiting for review, across every form you can review.
struct FormReviewsView: View {
    @Environment(AppModel.self) private var model

    private struct Queue {
        let forms: [StudioFormList.Form]
        let rows: [String: [SubmissionPage.Row]]
    }

    var body: some View {
        Loader(load: load) { queue, _ in
            let waiting = queue.forms.filter { !(queue.rows[$0.id] ?? []).isEmpty }
            List {
                if waiting.isEmpty { EmptyNote(text: "No form responses waiting") }
                ForEach(waiting) { form in
                    Section(form.title) {
                        ForEach(queue.rows[form.id] ?? []) { row in
                            NavigationLink(value: Route.formResponse(formId: form.id, responseId: row.id)) {
                                VStack(alignment: .leading, spacing: 3) {
                                    HStack {
                                        Text(row.respondentName ?? "Response").font(.cBody)
                                        Spacer()
                                        if row.status == "under_review" { Pill(text: "In review", color: .purple) }
                                    }
                                    if let sent = row.submittedAt {
                                        Text("Sent \(Format.relative(sent))").font(.cCaption).foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle("Form responses")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> Queue {
        let api = model.client
        let forms = try await api.get("/api/studio-systems/forms", as: StudioFormList.self).forms
            .filter { $0.purpose != "application" && $0.status != "archived" }
            .prefix(30)
        var rows: [String: [SubmissionPage.Row]] = [:]
        await withTaskGroup(of: (String, [SubmissionPage.Row]).self) { group in
            for form in forms {
                group.addTask {
                    async let sent = try? api.get("/api/studio-systems/forms/\(form.id)/submissions?status=submitted&limit=25", as: SubmissionPage.self)
                    async let reviewing = try? api.get("/api/studio-systems/forms/\(form.id)/submissions?status=under_review&limit=25", as: SubmissionPage.self)
                    let list = ((await sent)?.submissions ?? []) + ((await reviewing)?.submissions ?? [])
                    return (form.id, list)
                }
            }
            for await (id, list) in group { rows[id] = list }
        }
        return Queue(forms: Array(forms), rows: rows)
    }
}

/// A response's answers, then approve, decline with a reason, or mark it in review.
struct FormResponseView: View {
    @Environment(AppModel.self) private var model
    let formId: String
    let responseId: String

    @State private var note = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/studio-systems/forms/\(formId)/submissions/\(responseId)", as: SubmissionEnvelope.self).submission }) { response, reload in
            Form {
                Section {
                    LabeledContent("From", value: response.respondentName ?? "Unknown")
                    if let email = response.respondentEmail { LabeledContent("Email", value: email) }
                    if let sent = response.submittedAt { LabeledContent("Sent", value: sent.formatted(date: .abbreviated, time: .shortened)) }
                    LabeledContent("Status", value: Self.statusLabel(response.status))
                }
                Section("Answers") {
                    let shown = response.fields.filter { response.answers[$0.id] != nil }
                    if shown.isEmpty { EmptyNote(text: "No answers") }
                    ForEach(shown) { field in
                        VStack(alignment: .leading, spacing: 3) {
                            Text(field.label).font(.cCaption).foregroundStyle(.secondary)
                            Text(Self.text(response.answers[field.id])).font(.cBody).textSelection(.enabled)
                        }
                        .padding(.vertical, 2)
                    }
                }
                if response.status == "submitted" || response.status == "under_review" {
                    Section {
                        TextField("Note (needed to decline)", text: $note, axis: .vertical).lineLimit(2...6)
                    } footer: {
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                    Section {
                        Button("Approve") { Task { await review(response, "approved", reload) } }.disabled(busy)
                        if response.status == "submitted" {
                            Button("Mark as in review") { Task { await review(response, "under_review", reload) } }.disabled(busy)
                        }
                        Button("Decline", role: .destructive) { Task { await review(response, "rejected", reload) } }
                            .disabled(busy || note.nonEmpty == nil)
                    }
                } else if let decided = response.reviewNote?.nonEmpty {
                    Section("Review note") { Text(decided).font(.cCallout) }
                }
            }
        }
        .navigationTitle("Response")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func review(_ response: SubmissionDetail, _ status: String, _ reload: () async -> Void) async {
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await model.client.call("PATCH", "/api/studio-systems/forms/\(formId)/submissions/\(response.id)/review",
                                        ["expectedUpdatedAt": response.updatedAt, "status": status, "note": note.nonEmpty ?? ""])
            note = ""
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }

    static func statusLabel(_ status: String) -> String {
        switch status {
        case "submitted": "Waiting"
        case "under_review": "In review"
        case "approved": "Approved"
        case "rejected": "Declined"
        default: status.capitalized
        }
    }

    static func text(_ value: FormValue?) -> String {
        switch value {
        case let .text(text)?: text
        case let .number(number)?: number.formatted()
        case let .flag(flag)?: flag ? "Yes" : "No"
        case let .list(items)?: items.joined(separator: ", ")
        case nil: ""
        }
    }
}
