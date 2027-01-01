import SwiftUI

// MARK: Comments

struct ChannelComment: Decodable, Identifiable {
    struct CardRef: Decodable { let id: String; let title: String? }
    let id: String
    let videoId: String
    let authorName: String
    let authorAvatarUrl: String?
    let text: String
    let likeCount: Int?
    let replyCount: Int?
    let publishedAt: Date?
    let flags: [String]?
    let status: String?
    let videoTitle: String?
    let card: CardRef?
}

private struct CommentFeed: Decodable {
    struct Counts: Decodable { let new: Int; let questions: Int; let requests: Int; let done: Int }
    let counts: Counts
    let comments: [ChannelComment]
}

/// The channel's comments inbox: reply, mark done, hide, or turn one into a card.
struct ChannelCommentsView: View {
    @Environment(AppModel.self) private var model
    let channelId: String

    @State private var view = "new"
    @State private var replying: ChannelComment?
    @State private var carding: ChannelComment?
    @State private var hiding: ChannelComment?
    @State private var error: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/youtube/channels/\(channelId)/comments?view=\(view)", as: CommentFeed.self) }) { feed, reload in
            List {
                Section {
                    Picker("Show", selection: $view) {
                        Text("New \(feed.counts.new)").tag("new")
                        Text("Questions \(feed.counts.questions)").tag("questions")
                        Text("Requests \(feed.counts.requests)").tag("requests")
                        Text("Done").tag("done")
                    }
                    .pickerStyle(.menu)
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                Section {
                    if feed.comments.isEmpty { EmptyNote(text: view == "done" ? "Nothing marked done yet" : "No comments waiting") }
                    ForEach(feed.comments) { comment in
                        CommentRow(comment: comment)
                            .swipeActions(edge: .trailing) {
                                if comment.status == "done" {
                                    Button("Undo", systemImage: "arrow.uturn.backward") { Task { await mark(comment, "new", reload) } }
                                } else {
                                    Button("Done", systemImage: "checkmark") { Task { await mark(comment, "done", reload) } }.tint(.green)
                                }
                            }
                            .swipeActions(edge: .leading) {
                                Button("Reply", systemImage: "arrowshape.turn.up.left") { replying = comment }.tint(.clusterAccent)
                            }
                            .contextMenu {
                                Button("Reply", systemImage: "arrowshape.turn.up.left") { replying = comment }
                                if comment.card == nil {
                                    Button("Make a card", systemImage: "rectangle.stack.badge.plus") { carding = comment }
                                }
                                if let url = URL(string: "https://www.youtube.com/watch?v=\(comment.videoId)&lc=\(comment.id)") {
                                    Link(destination: url) { Label("Open on YouTube", systemImage: "play.rectangle") }
                                }
                                Button("Hide on YouTube", systemImage: "eye.slash", role: .destructive) { hiding = comment }
                            }
                    }
                }
            }
            .sheet(item: $replying) { comment in
                CommentReplySheet(comment: comment) { await reload() }
            }
            .sheet(item: $carding) { comment in
                ProjectPicker(title: "Make a card") { project in
                    try await model.client.call("POST", "/api/youtube/comments/\(comment.id)/card", ["projectId": project.id])
                    await reload()
                }
            }
            .confirmationDialog("Hide this comment on YouTube?", isPresented: Binding(get: { hiding != nil }, set: { if !$0 { hiding = nil } }), titleVisibility: .visible) {
                if let comment = hiding {
                    Button("Hide comment", role: .destructive) { Task { await hide(comment, block: false, reload) } }
                    Button("Hide and block \(comment.authorName)", role: .destructive) { Task { await hide(comment, block: true, reload) } }
                }
            } message: {
                Text("Viewers stop seeing it. Blocking hides this person's future comments too.")
            }
        }
        .id(view)
        .navigationTitle("Comments")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func mark(_ comment: ChannelComment, _ status: String, _ reload: () async -> Void) async {
        do { try await model.client.call("PATCH", "/api/youtube/comments/\(comment.id)", ["status": status]); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }

    private func hide(_ comment: ChannelComment, block: Bool, _ reload: () async -> Void) async {
        do { try await model.client.call("POST", "/api/youtube/comments/\(comment.id)/visibility", ["hidden": true, "ban": block]); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }
}

private struct CommentRow: View {
    let comment: ChannelComment

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Avatar(name: comment.authorName, url: comment.authorAvatarUrl, size: 30)
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Text(comment.authorName).font(.cHeadline).lineLimit(1)
                    Text(Format.relative(comment.publishedAt)).font(.cCaption).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    ForEach(comment.flags ?? [], id: \.self) { flag in
                        Pill(text: flag == "question" ? "Question" : flag == "request" ? "Request" : flag.capitalized, color: flag == "question" ? .purple : .orange)
                    }
                }
                Text(comment.text).font(.cCallout).lineLimit(6)
                HStack(spacing: 10) {
                    if let title = comment.videoTitle { Label(title, systemImage: "play.rectangle").lineLimit(1) }
                    if let likes = comment.likeCount, likes > 0 { Label("\(likes)", systemImage: "hand.thumbsup") }
                    if let replies = comment.replyCount, replies > 0 { Label("\(replies)", systemImage: "bubble.left") }
                    if comment.card != nil { Label("Card", systemImage: "rectangle.stack") }
                }
                .font(.cCaption)
                .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
    }
}

private struct CommentReplySheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let comment: ChannelComment
    let sent: () async -> Void

    @State private var text = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(comment.authorName).font(.cHeadline)
                        Text(comment.text).font(.cCallout).foregroundStyle(.secondary)
                    }
                }
                Section {
                    TextField("Your reply", text: $text, axis: .vertical).lineLimit(3...10)
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) } else { Text("Posts on YouTube as the channel and marks the comment done.") }
                }
            }
            .navigationTitle("Reply")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Posting…" : "Post") { Task { await post() } }.disabled(busy || text.nonEmpty == nil)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func post() async {
        guard let reply = text.nonEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            try await model.client.call("POST", "/api/youtube/comments/\(comment.id)/reply", ["text": reply])
            await sent()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Video

private struct VideoChecks: Decodable {
    struct Check: Decodable, Identifiable { let key: String; let label: String; let state: String; let detail: String?; var id: String { key } }
    let publishAt: Date?
    let checks: [Check]
}

private struct VideoDetails: Decodable {
    struct Details: Decodable {
        let title: String
        let description: String
        let tags: [String]?
        let privacyStatus: String
        let publishAt: String?
    }
    let details: Details
    let canSchedule: Bool?
}

/// One video: the pre-publish checks, and for people who manage Channels, its
/// title, description, visibility and schedule on YouTube.
struct ChannelVideoView: View {
    @Environment(AppModel.self) private var model
    let videoId: String
    let title: String

    @State private var editing: VideoDetails?
    @State private var detailsError: String?

    private struct Snapshot { let checks: VideoChecks?; let details: VideoDetails?; let detailsError: String? }

    var body: some View {
        Loader(load: load) { snapshot, reload in
            List {
                Section {
                    if let url = URL(string: "https://www.youtube.com/watch?v=\(videoId)") {
                        Link(destination: url) { Label("Open on YouTube", systemImage: "play.rectangle.fill") }
                    }
                    if let details = snapshot.details {
                        LabeledContent("Visibility", value: details.details.privacyStatus.capitalized)
                        if let scheduled = details.details.publishAt.flatMap(ClusterDate.parse) {
                            LabeledContent("Goes public", value: scheduled.formatted(date: .abbreviated, time: .shortened))
                        }
                    }
                }
                if let details = snapshot.details {
                    Section("Details") {
                        Text(details.details.title).font(.cHeadline)
                        if let text = details.details.description.nonEmpty {
                            Text(text).font(.cCallout).foregroundStyle(.secondary).lineLimit(8)
                        }
                        if let tags = details.details.tags, !tags.isEmpty {
                            Text(tags.joined(separator: ", ")).font(.cCaption).foregroundStyle(.secondary).lineLimit(3)
                        }
                        Button("Edit on YouTube", systemImage: "pencil") { editing = details }
                    }
                } else if let note = snapshot.detailsError {
                    Section { Text(note).font(.cFootnote).foregroundStyle(.secondary) }
                }
                if let checks = snapshot.checks?.checks, !checks.isEmpty {
                    Section("Before it goes out") {
                        ForEach(checks) { check in
                            Label {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(check.label).font(.cBody)
                                    if let detail = check.detail { Text(detail).font(.cCaption).foregroundStyle(.secondary) }
                                }
                            } icon: {
                                Image(systemName: Self.symbol(check.state)).foregroundStyle(Self.color(check.state))
                            }
                        }
                    }
                }
            }
            .sheet(item: Binding(get: { editing.map { EditTarget(details: $0) } }, set: { if $0 == nil { editing = nil } })) { target in
                VideoDetailsEditor(videoId: videoId, details: target.details) { await reload() }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct EditTarget: Identifiable { let details: VideoDetails; var id: String { "edit" } }

    private func load() async throws -> Snapshot {
        let api = model.client
        async let checks = try? api.get("/api/youtube/videos/\(videoId)/checklist", as: VideoChecks.self)
        var details: VideoDetails?
        var note: String?
        do {
            details = try await api.get("/api/youtube/videos/\(videoId)/details", as: VideoDetails.self)
        } catch let failure as APIError where failure.status == 403 {
            note = "People who manage Channels can change this video's details."
        } catch {
            note = error.localizedDescription
        }
        return Snapshot(checks: await checks, details: details, detailsError: note)
    }

    static func symbol(_ state: String) -> String {
        switch state {
        case "pass": "checkmark.circle.fill"
        case "warn": "exclamationmark.triangle.fill"
        case "fail": "xmark.octagon.fill"
        default: "info.circle"
        }
    }

    static func color(_ state: String) -> Color {
        switch state {
        case "pass": .green
        case "warn": .orange
        case "fail": .red
        default: .secondary
        }
    }
}

private struct VideoDetailsEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let videoId: String
    let details: VideoDetails
    let saved: () async -> Void

    @State private var title: String
    @State private var description: String
    @State private var privacy: String
    @State private var scheduled: Bool
    @State private var publishAt: Date
    @State private var busy = false
    @State private var error: String?

    init(videoId: String, details: VideoDetails, saved: @escaping () async -> Void) {
        self.videoId = videoId
        self.details = details
        self.saved = saved
        let when = details.details.publishAt.flatMap(ClusterDate.parse)
        _title = State(initialValue: details.details.title)
        _description = State(initialValue: details.details.description)
        _privacy = State(initialValue: details.details.privacyStatus)
        _scheduled = State(initialValue: when != nil)
        _publishAt = State(initialValue: when ?? Date.now.addingTimeInterval(24 * 3600))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title, axis: .vertical)
                } footer: {
                    Text("\(title.count) of 100 characters")
                }
                Section("Description") {
                    TextField("Description", text: $description, axis: .vertical).lineLimit(5...16)
                }
                Section {
                    Picker("Visibility", selection: $privacy) {
                        Text("Public").tag("public")
                        Text("Unlisted").tag("unlisted")
                        Text("Private").tag("private")
                    }
                    if details.canSchedule == true && privacy == "private" {
                        Toggle("Schedule", isOn: $scheduled.animation())
                        if scheduled {
                            DatePicker("Goes public", selection: $publishAt, in: Date.now.addingTimeInterval(120)...)
                        }
                    }
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("Edit video")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(busy || title.nonEmpty == nil || title.count > 100)
                }
            }
        }
    }

    private func save() async {
        var patch: [String: Any] = [:]
        if title != details.details.title { patch["title"] = title.trimmingCharacters(in: .whitespacesAndNewlines) }
        if description != details.details.description { patch["description"] = description }
        if privacy != details.details.privacyStatus { patch["privacyStatus"] = privacy }
        let wasScheduled = details.details.publishAt != nil
        if details.canSchedule == true && privacy == "private" {
            if scheduled { patch["publishAt"] = ClusterDate.string(publishAt) } else if wasScheduled { patch["publishAt"] = NSNull() }
        }
        guard !patch.isEmpty else { dismiss(); return }
        busy = true
        defer { busy = false }
        do {
            try await model.client.call("PATCH", "/api/youtube/videos/\(videoId)/details", patch)
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Upload plan

struct PlanTimeline: Decodable {
    struct Step: Decodable, Identifiable { let key: String; let label: String; let done: Bool; let at: String?; let auto: Bool?; var id: String { key } }
    let steps: [Step]
    let current: String?
}

struct PlanChecklist: Decodable {
    struct Item: Decodable, Identifiable { let key: String; let label: String; let done: Bool; var id: String { key } }
    let items: [Item]
    let done: Int
    let total: Int
}

private struct PlanList: Decodable {
    struct Plan: Decodable, Identifiable {
        let projectId: String
        let name: String
        let color: String?
        let plannedAt: Date?
        let published: Bool?
        let timeline: PlanTimeline
        let checklist: PlanChecklist
        let sponsors: [String]?
        var id: String { projectId }
    }
    let plans: [Plan]
}

/// Every video planned for the channel, by date, with where each one is.
struct ChannelPlansView: View {
    @Environment(AppModel.self) private var model
    let channelId: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/youtube/channels/\(channelId)/plans", as: PlanList.self).plans }) { plans, _ in
            let upcoming = plans.filter { $0.published != true }
            let out = plans.filter { $0.published == true }
            List {
                if plans.isEmpty { EmptyNote(text: "No videos planned. Plan one from a project on the web.") }
                if !upcoming.isEmpty {
                    Section("Coming up") { ForEach(upcoming) { PlanRow(plan: $0, channelId: channelId) } }
                }
                if !out.isEmpty {
                    Section("Out") { ForEach(out.reversed()) { PlanRow(plan: $0, channelId: channelId) } }
                }
            }
        }
        .navigationTitle("Upload plan")
        .navigationBarTitleDisplayMode(.inline)
    }

    private struct PlanRow: View {
        let plan: PlanList.Plan
        let channelId: String

        var body: some View {
            RouteLink(value: Route.channelPlan(projectId: plan.projectId, name: plan.name)) {
                HStack(spacing: 12) {
                    RoundedRectangle(cornerRadius: 2).fill(Color(hex: plan.color) ?? .clusterAccent).frame(width: 4, height: 36)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(plan.name).font(.cBody).lineLimit(1)
                        let step = plan.timeline.steps.first { $0.key == plan.timeline.current }?.label
                        Text([plan.plannedAt.map { Format.due($0) }, step.map { "Next: \($0)" }, "\(plan.checklist.done) of \(plan.checklist.total) checks"]
                            .compactMap { $0 }.joined(separator: " · "))
                            .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                        if let sponsors = plan.sponsors, !sponsors.isEmpty {
                            Label(sponsors.joined(separator: ", "), systemImage: "dollarsign.circle").font(.cCaption).foregroundStyle(.orange).lineLimit(1)
                        }
                    }
                }
            }
        }
    }
}

private struct ProjectChannel: Decodable {
    struct Plan: Decodable { let channelId: String; let plannedAt: Date?; let timeline: PlanTimeline; let checklist: PlanChecklist }
    struct SponsorRead: Decodable, Identifiable { let id: String; let title: String; let status: String?; let dueAt: Date?; let sponsor: String? }
    let canEdit: Bool?
    let plan: Plan?
    let sponsors: [SponsorRead]?
}

/// One video's production steps and upload checklist, ticked off here.
struct ChannelPlanView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let name: String
    @State private var error: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/projects/\(projectId)/channel", as: ProjectChannel.self) }) { data, reload in
            if let plan = data.plan {
                let editable = data.canEdit == true
                List {
                    Section {
                        DatePicker("Planned for", selection: Binding(get: { plan.plannedAt ?? .now }, set: { date in
                            Task { await put(plan.channelId, ["plannedAt": ClusterDate.string(date)], reload) }
                        }), displayedComponents: .date)
                        .disabled(!editable)
                        RouteLink(value: Route.project(id: projectId, name: name)) { Label("Open project", systemImage: "folder") }
                        if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    }
                    Section("Steps") {
                        ForEach(plan.timeline.steps) { step in
                            Button {
                                Task { await put(plan.channelId, ["steps": [step.key: !step.done]], reload) }
                            } label: {
                                Label {
                                    HStack {
                                        Text(step.label).foregroundStyle(.primary)
                                        Spacer()
                                        if let at = step.at.flatMap(ClusterDate.parse) { Text(Format.due(at)).font(.cCaption).foregroundStyle(.secondary) }
                                    }
                                } icon: {
                                    Image(systemName: step.done ? "checkmark.circle.fill" : "circle").foregroundStyle(step.done ? Color.clusterAccent : .secondary)
                                }
                            }
                            .disabled(!editable || step.auto == true)
                        }
                    }
                    Section("Upload checklist (\(plan.checklist.done) of \(plan.checklist.total))") {
                        ForEach(plan.checklist.items) { item in
                            Button {
                                Task { await put(plan.channelId, ["checklist": [item.key: !item.done]], reload) }
                            } label: {
                                Label {
                                    Text(item.label).foregroundStyle(.primary)
                                } icon: {
                                    Image(systemName: item.done ? "checkmark.square.fill" : "square").foregroundStyle(item.done ? Color.clusterAccent : .secondary)
                                }
                            }
                            .disabled(!editable)
                        }
                    }
                    if let reads = data.sponsors, !reads.isEmpty {
                        Section("Sponsor reads") {
                            ForEach(reads) { read in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(read.title).font(.cBody)
                                    Text([read.sponsor, read.status?.capitalized, read.dueAt.map { "Due \(Format.due($0))" }].compactMap { $0 }.joined(separator: " · "))
                                        .font(.cCaption).foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                }
            } else {
                ContentUnavailableView("Not planned", systemImage: "calendar.badge.exclamationmark", description: Text("This project isn't planned for a channel."))
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func put(_ channelId: String, _ change: [String: Any], _ reload: () async -> Void) async {
        var body = change
        body["channelId"] = channelId
        do { try await model.client.call("PUT", "/api/projects/\(projectId)/channel", body); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }
}

// MARK: Sponsors

struct SponsorList: Decodable {
    struct Sponsor: Decodable, Identifiable {
        let id: String
        let name: String
        let website: String?
        let notes: String?
        let deals: [Deal]
    }
    struct Deal: Decodable, Identifiable {
        let id: String
        let title: String
        let status: String
        let startsAt: Date?
        let endsAt: Date?
        let valueCents: Int?
        let currency: String?
        let deliverables: [Deliverable]
        let invoices: [Invoice]?
    }
    struct Deliverable: Decodable, Identifiable {
        let id: String
        let kind: String?
        let title: String
        let dueAt: Date?
        let status: String
        let projectName: String?
        let reviewNote: String?
    }
    struct Invoice: Decodable, Identifiable {
        let id: String
        let number: String?
        let amountCents: Int
        let dueAt: Date?
        let sentAt: Date?
        let paidAt: Date?
        let state: String
    }
    let canEdit: Bool?
    let canManage: Bool?
    let sponsors: [Sponsor]
}

enum Money {
    static func text(_ cents: Int, _ currency: String?) -> String {
        (Double(cents) / 100).formatted(.currency(code: currency ?? "USD"))
    }
}

/// Sponsors and their deals: what's owed to each, and for managers, the money.
struct SponsorsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Loader(load: { try await model.client.get("/api/youtube/sponsors", as: SponsorList.self) }) { list, _ in
            List {
                if list.sponsors.isEmpty { EmptyNote(text: "No sponsors yet") }
                ForEach(list.sponsors) { sponsor in
                    RouteLink(value: Route.sponsor(id: sponsor.id, name: sponsor.name)) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(sponsor.name).font(.cBody)
                            let open = sponsor.deals.filter { !["complete", "cancelled"].contains($0.status) }
                            let owed = open.flatMap(\.deliverables).filter { $0.status != "published" }.count
                            Text([open.isEmpty ? "No open deals" : "\(open.count) open deal\(open.count == 1 ? "" : "s")",
                                  owed > 0 ? "\(owed) to deliver" : nil].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption).foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .navigationTitle("Sponsors")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// One sponsor's deals with their deliverables and invoices, changed in place.
struct SponsorView: View {
    @Environment(AppModel.self) private var model
    let sponsorId: String
    let name: String

    @State private var error: String?
    @State private var addingDeliverable: SponsorList.Deal?
    @State private var addingInvoice: SponsorList.Deal?

    static let dealStatuses = [("negotiating", "Negotiating"), ("signed", "Signed"), ("live", "Live"), ("complete", "Complete"), ("cancelled", "Cancelled")]
    static let deliverableStatuses = [("planned", "Planned"), ("drafting", "Drafting"), ("review", "With sponsor"), ("changes", "Changes asked"), ("approved", "Approved"), ("published", "Published")]

    var body: some View {
        Loader(load: { try await model.client.get("/api/youtube/sponsors", as: SponsorList.self) }) { list, reload in
            let canEdit = list.canEdit == true
            let canManage = list.canManage == true
            if let sponsor = list.sponsors.first(where: { $0.id == sponsorId }) {
                List {
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    if sponsor.website != nil || sponsor.notes != nil {
                        Section {
                            if let site = sponsor.website, let url = URL(string: site) { Link(destination: url) { Label(site, systemImage: "link") } }
                            if let notes = sponsor.notes?.nonEmpty { Text(notes).font(.cCallout) }
                        }
                    }
                    if sponsor.deals.isEmpty { EmptyNote(text: "No deals yet") }
                    ForEach(sponsor.deals) { deal in
                        Section {
                            Picker("Status", selection: Binding(get: { deal.status }, set: { status in
                                Task { await patch("/api/youtube/sponsor-deals/\(deal.id)", ["status": status], reload) }
                            })) {
                                ForEach(Self.dealStatuses, id: \.0) { Text($0.1).tag($0.0) }
                            }
                            .disabled(!canEdit)
                            if let cents = deal.valueCents, canManage { LabeledContent("Value", value: Money.text(cents, deal.currency)) }
                            if let start = deal.startsAt {
                                LabeledContent("Runs", value: [start, deal.endsAt].compactMap { $0?.formatted(date: .abbreviated, time: .omitted) }.joined(separator: " to "))
                            }
                            ForEach(deal.deliverables) { item in
                                Picker(selection: Binding(get: { item.status }, set: { status in
                                    Task { await patch("/api/youtube/sponsor-deliverables/\(item.id)", ["status": status], reload) }
                                })) {
                                    ForEach(Self.deliverableStatuses, id: \.0) { Text($0.1).tag($0.0) }
                                } label: {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.title).font(.cBody)
                                        Text([item.kind?.capitalized, item.projectName, item.dueAt.map { "Due \(Format.due($0))" }].compactMap { $0 }.joined(separator: " · "))
                                            .font(.cCaption).foregroundStyle(item.dueAt.map { $0 < .now && item.status != "published" } == true ? Color.red : Color.secondary)
                                        if let note = item.reviewNote?.nonEmpty { Text("Sponsor: \(note)").font(.cCaption).foregroundStyle(.orange).lineLimit(3) }
                                    }
                                }
                                .disabled(!canEdit)
                            }
                            if canEdit {
                                Button("Add a deliverable", systemImage: "plus") { addingDeliverable = deal }
                            }
                            if canManage {
                                ForEach(deal.invoices ?? []) { invoice in
                                    InvoiceRow(invoice: invoice, currency: deal.currency) { change in
                                        Task { await patch("/api/youtube/sponsor-invoices/\(invoice.id)", change, reload) }
                                    }
                                }
                                Button("Add an invoice", systemImage: "doc.badge.plus") { addingInvoice = deal }
                            }
                        } header: {
                            Text(deal.title)
                        }
                    }
                }
                .sheet(item: $addingDeliverable) { deal in
                    NewDeliverableSheet(deal: deal) { await reload() }
                }
                .sheet(item: $addingInvoice) { deal in
                    NewInvoiceSheet(deal: deal) { await reload() }
                }
            } else {
                ContentUnavailableView("Sponsor not found", systemImage: "questionmark.circle")
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func patch(_ path: String, _ body: [String: Any], _ reload: () async -> Void) async {
        do { try await model.client.call("PATCH", path, body); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }
}

private struct InvoiceRow: View {
    let invoice: SponsorList.Invoice
    let currency: String?
    let change: ([String: Any]) -> Void

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text("Invoice\(invoice.number.map { " \($0)" } ?? "") · \(Money.text(invoice.amountCents, currency))").font(.cBody)
                Text([invoice.dueAt.map { "Due \(Format.due($0))" }, invoice.paidAt.map { "Paid \(Format.due($0))" }].compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption).foregroundStyle(.secondary)
            }
            Spacer()
            Pill(text: invoice.state.capitalized, color: invoice.state == "paid" ? .green : invoice.state == "overdue" ? .red : invoice.state == "sent" ? .blue : .secondary)
        }
        .contextMenu {
            if invoice.sentAt == nil { Button("Mark sent", systemImage: "paperplane") { change(["sentAt": ClusterDate.string(.now)]) } }
            if invoice.paidAt == nil { Button("Mark paid", systemImage: "checkmark.circle") { change(["paidAt": ClusterDate.string(.now)]) } }
            else { Button("Mark unpaid", systemImage: "arrow.uturn.backward") { change(["paidAt": NSNull()]) } }
        }
        .swipeActions {
            if invoice.paidAt == nil { Button("Paid", systemImage: "checkmark") { change(["paidAt": ClusterDate.string(.now)]) }.tint(.green) }
        }
    }
}

private struct NewDeliverableSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let deal: SponsorList.Deal
    let added: () async -> Void

    @State private var title = ""
    @State private var kind = "integration"
    @State private var hasDue = false
    @State private var due = Date.now.addingTimeInterval(7 * 24 * 3600)
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What's owed", text: $title)
                    Picker("Kind", selection: $kind) {
                        Text("Integration").tag("integration"); Text("Dedicated video").tag("dedicated")
                        Text("Short").tag("short"); Text("Post").tag("post"); Text("Other").tag("other")
                    }
                    Toggle("Due date", isOn: $hasDue.animation())
                    if hasDue { DatePicker("Due", selection: $due, displayedComponents: .date) }
                } footer: { if let error { Text(error).foregroundStyle(.red) } }
            }
            .navigationTitle(deal.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Adding…" : "Add") { Task { await add() } }.disabled(busy || title.nonEmpty == nil)
                }
            }
        }
        .presentationDetents([.medium])
    }

    private func add() async {
        guard let name = title.nonEmpty else { return }
        busy = true
        defer { busy = false }
        var body: [String: Any] = ["title": name, "kind": kind]
        if hasDue { body["dueAt"] = ClusterDate.string(due) }
        do {
            try await model.client.call("POST", "/api/youtube/sponsor-deals/\(deal.id)/deliverables", body)
            await added()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}

private struct NewInvoiceSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let deal: SponsorList.Deal
    let added: () async -> Void

    @State private var number = ""
    // Kept as typed: a value-bound field only updates when editing ends, and
    // the decimal pad has no return key, so Add would stay off.
    @State private var amountText = ""
    @State private var hasDue = true
    @State private var due = Date.now.addingTimeInterval(30 * 24 * 3600)
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Invoice number", text: $number)
                    LabeledContent {
                        TextField("0.00", text: $amountText).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                    } label: {
                        Text("Amount (\(deal.currency ?? "USD"))")
                    }
                    Toggle("Due date", isOn: $hasDue.animation())
                    if hasDue { DatePicker("Due", selection: $due, displayedComponents: .date) }
                } footer: { if let error { Text(error).foregroundStyle(.red) } else { Text("This records the invoice in Cluster. It doesn't send it.") } }
            }
            .navigationTitle("New invoice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Adding…" : "Add") { Task { await add() } }.disabled(busy || (amount ?? 0) <= 0)
                }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private var amount: Double? {
        let cleaned = amountText.filter { $0.isNumber || $0 == "." || $0 == "," }
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        if let value = formatter.number(from: cleaned)?.doubleValue { return value }
        return Double(cleaned.replacingOccurrences(of: ",", with: "."))
    }

    private func add() async {
        guard let amount, amount > 0 else { return }
        busy = true
        defer { busy = false }
        var body: [String: Any] = ["amountCents": Int((amount * 100).rounded())]
        if let text = number.nonEmpty { body["number"] = text }
        if hasDue { body["dueAt"] = ClusterDate.string(due) }
        do {
            try await model.client.call("POST", "/api/youtube/sponsor-deals/\(deal.id)/invoices", body)
            await added()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
