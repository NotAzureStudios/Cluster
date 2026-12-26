import SwiftUI

private struct CardSnapshot {
    let card: CardDetail
    let lists: [BoardList]
    let boardName: String?
}

struct CardDetailView: View {
    @Environment(AppModel.self) private var model
    let cardId: String
    @State private var newItem = ""
    @State private var error: String?
    @State private var editing: CardDetail?

    var body: some View {
        Loader(load: load) { snapshot, reload in
            let card = snapshot.card
            List {
                Section {
                    Text(card.title).font(.cTitle)
                    if let board = snapshot.boardName { Text(board).font(.cCaption).foregroundStyle(.secondary) }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                }
                Section {
                    Picker(selection: Binding(get: { card.listId }, set: { target in
                        guard target != card.listId else { return }
                        Task { await mutate(reload) { try await model.client.call("POST", "/api/cards/\(card.id)/move", ["listId": target, "expectedRevision": card.revision ?? 1]) } }
                    })) {
                        ForEach(snapshot.lists) { Text($0.title).tag($0.id) }
                    } label: {
                        Label("Status", systemImage: "circle.dashed")
                    }
                    if let label = Priority.label(card.priority) {
                        LabeledContent { Pill(text: label, color: Priority.color(card.priority)) } label: { Label("Priority", systemImage: "flag") }
                    }
                    if let due = card.dueDate {
                        LabeledContent { Text(due.formatted(date: .abbreviated, time: .omitted)) } label: { Label("Due", systemImage: "calendar") }
                    }
                    if let person = card.assignee {
                        LabeledContent {
                            HStack(spacing: 6) {
                                Avatar(name: person.name, url: person.avatarUrl, accent: person.personalAccentColor, size: 22)
                                Text(person.name)
                            }
                        } label: { Label("Assignee", systemImage: "person") }
                    }
                    if let labels = card.labels, !labels.isEmpty {
                        LabeledContent { Text(labels.joined(separator: ", ")).lineLimit(2) } label: { Label("Labels", systemImage: "tag") }
                    }
                }
                if let description = card.description?.nonEmpty {
                    Section("Description") { Text(Format.markdown(description)).font(.cCallout) }
                }
                CustomFieldsSection(entity: "card", entityId: card.id)
                Section("Checklist") {
                    ForEach(card.checklistItems ?? []) { item in
                        Button {
                            Task { await mutate(reload) { try await model.client.call("PATCH", "/api/checklist/\(item.id)", ["completed": !item.completed]) } }
                        } label: {
                            Label {
                                Text(item.text).strikethrough(item.completed).foregroundStyle(item.completed ? Color.secondary : Color.primary)
                            } icon: {
                                Image(systemName: item.completed ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(item.completed ? Color.clusterAccent : Color.secondary)
                            }
                        }
                        .disabled(item.id.hasPrefix("waiting-"))
                        .sensoryFeedback(.selection, trigger: item.completed)
                    }
                    TextField("Add an item", text: $newItem)
                        .submitLabel(.done)
                        .onSubmit {
                            guard let text = newItem.nonEmpty else { return }
                            newItem = ""
                            Task { await mutate(reload) { try await model.client.call("POST", "/api/cards/\(card.id)/checklist", ["text": text]) } }
                        }
                }
                Section("Comments") {
                    let comments = (card.comments ?? []).sorted { ($0.createdAt ?? .distantPast) < ($1.createdAt ?? .distantPast) }
                    if comments.isEmpty { EmptyNote(text: "No comments yet") }
                    ForEach(comments) { comment in
                        HStack(alignment: .top, spacing: 10) {
                            Avatar(name: comment.user?.name ?? "?", url: comment.user?.avatarUrl, accent: comment.user?.personalAccentColor, size: 28)
                            VStack(alignment: .leading, spacing: 3) {
                                HStack {
                                    Text(comment.user?.name ?? "Someone").font(.cHeadline)
                                    Text(Format.relative(comment.createdAt)).font(.cCaption).foregroundStyle(.secondary)
                                }
                                Text(Format.markdown(comment.body)).font(.cCallout)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                Composer(placeholder: "Comment") { text in
                    try await model.client.call("POST", "/api/cards/\(card.id)/comments", ["body": text])
                    await reload()
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Edit") { editing = card }
                }
            }
            .sheet(item: $editing) { card in
                CardEditor(card: card) { await reload() }
            }
        }
        .navigationTitle("Card")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> CardSnapshot {
        let card = try await model.client.get("/api/cards/\(cardId)", as: CardDetail.self)
        var board: Board?
        if let boardId = card.list?.boardId { board = try? await model.client.get("/api/boards/\(boardId)", as: Board.self) }
        return CardSnapshot(card: card, lists: board?.openLists ?? [], boardName: board?.name)
    }

    private func mutate(_ reload: () async -> Void, _ change: () async throws -> Void) async {
        do {
            try await change()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }
}

/// Every field of a card in one sheet: what the web's card editor holds, plus a ticket's stage and archiving.
struct CardEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let card: CardDetail
    let saved: () async -> Void

    @State private var fields = CardFields()
    @State private var loaded = false
    @State private var isTicket = false
    @State private var stage = ""
    @State private var people: [Profile] = []
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingArchive = false

    private static let stages = [("new", "New"), ("accepted", "Accepted"), ("working", "Working"), ("waiting", "Waiting"),
                                 ("review", "In review"), ("resolved", "Resolved"), ("rejected", "Rejected")]

    var body: some View {
        NavigationStack {
            Form {
                Section { TextField("Title", text: $fields.title, axis: .vertical).font(.cHeadline) }
                if isTicket {
                    Section {
                        Picker("Stage", selection: $stage) {
                            Text("Not set").tag("")
                            ForEach(Self.stages, id: \.0) { Text($0.1).tag($0.0) }
                        }
                    }
                }
                CardFieldsForm(fields: $fields, people: people, currentAssignee: card.assignee)
                Section {
                    Button("Archive", role: .destructive) { confirmingArchive = true }
                }
                if let error { Section { Text(error).foregroundStyle(.red) } }
            }
            .disabled(!loaded)
            .navigationTitle(isTicket ? "Edit ticket" : "Edit card")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Save") { Task { await save(nil) } }.disabled(!loaded || fields.title.nonEmpty == nil) }
                }
            }
            .task { await load() }
            .confirmationDialog("Archive \(card.title)?", isPresented: $confirmingArchive, titleVisibility: .visible) {
                Button("Archive", role: .destructive) { Task { await save(["archived": true]) } }
            } message: {
                Text("It leaves the board. You can restore it on the web.")
            }
        }
    }

    private func load() async {
        async let everyone = Assignable.load(model)
        let raw = (try? await model.client.json("/api/cards/\(card.id)")) ?? [:]
        var next = CardFields()
        next.title = card.title
        next.details = card.description ?? ""
        next.priority = card.priority ?? "medium"
        next.assigneeId = card.assignee?.id ?? ""
        next.labels = (card.labels ?? []).joined(separator: ", ")
        if let due = card.dueDate { next.hasDue = true; next.due = due }
        if let text = raw["startDate"] as? String, let start = ClusterDate.parse(text) { next.hasStart = true; next.start = start }
        if let points = raw["estimatePoints"] as? Int { next.hasEstimate = true; next.estimate = points }
        next.criteria = raw["completionCriteria"] as? String ?? ""
        next.link = raw["externalUrl"] as? String ?? ""
        fields = next
        isTicket = (raw["workItemKind"] as? String) == "ticket"
        stage = raw["ticketStage"] as? String ?? ""
        people = await everyone
        loaded = true
    }

    private func save(_ only: [String: Any]?) async {
        busy = true
        error = nil
        defer { busy = false }
        var body = only ?? fields.payload(creating: false)
        if only == nil, isTicket, !stage.isEmpty { body["ticketStage"] = stage }
        if let revision = card.revision { body["expectedRevision"] = revision }
        do {
            try await model.client.call("PATCH", "/api/cards/\(card.id)", body)
            await saved()
            dismiss()
        } catch let failure as APIError where failure.status == 409 {
            error = "Someone else changed this card. Close and reopen it, then try again."
        } catch {
            self.error = error.localizedDescription
        }
    }
}
