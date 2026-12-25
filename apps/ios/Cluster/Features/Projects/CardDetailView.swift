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

/// Title, priority, due date, assignee and description in one sheet.
struct CardEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let card: CardDetail
    let saved: () async -> Void

    @State private var title: String
    @State private var priority: String
    @State private var hasDue: Bool
    @State private var due: Date
    @State private var assigneeId: String
    @State private var details: String
    @State private var people: [Profile] = []
    @State private var busy = false
    @State private var error: String?

    init(card: CardDetail, saved: @escaping () async -> Void) {
        self.card = card
        self.saved = saved
        _title = State(initialValue: card.title)
        _priority = State(initialValue: card.priority ?? "medium")
        _hasDue = State(initialValue: card.dueDate != nil)
        _due = State(initialValue: card.dueDate ?? Calendar.current.date(byAdding: .day, value: 1, to: .now)!)
        _assigneeId = State(initialValue: card.assignee?.id ?? "")
        _details = State(initialValue: card.description ?? "")
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title, axis: .vertical).font(.cHeadline)
                }
                Section {
                    Picker("Priority", selection: $priority) {
                        Text("Low").tag("low")
                        Text("Medium").tag("medium")
                        Text("High").tag("high")
                        Text("Urgent").tag("urgent")
                    }
                    Toggle("Due date", isOn: $hasDue.animation())
                    if hasDue { DatePicker("Due", selection: $due, displayedComponents: [.date]) }
                    Picker("Assignee", selection: $assigneeId) {
                        Text("Unassigned").tag("")
                        ForEach(people) { person in Text(person.name).tag(person.id) }
                        if !assigneeId.isEmpty, !people.contains(where: { $0.id == assigneeId }), let current = card.assignee {
                            Text(current.name).tag(current.id)
                        }
                    }
                }
                Section("Description") {
                    TextField("Add details", text: $details, axis: .vertical).lineLimit(4...16)
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .navigationTitle("Edit card")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else { Button("Save", action: save).disabled(title.nonEmpty == nil) }
                }
            }
            .task {
                let everyone = (try? await model.client.get("/api/users", as: [Profile].self)) ?? []
                people = everyone.filter { $0.archived != true && ($0.accountType ?? "employee") != "client" }
                    .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
            }
        }
    }

    private func save() {
        guard let name = title.nonEmpty else { return }
        busy = true
        error = nil
        Task {
            var body: [String: Any] = [
                "title": name, "priority": priority, "description": details,
                "dueDate": hasDue ? ClusterDate.string(Calendar.current.startOfDay(for: due).addingTimeInterval(12 * 3600)) as Any : NSNull() as Any,
                "assigneeId": assigneeId.isEmpty ? NSNull() as Any : assigneeId as Any,
            ]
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
            busy = false
        }
    }
}
