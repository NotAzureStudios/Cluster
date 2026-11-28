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
