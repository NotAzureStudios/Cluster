import SwiftUI

struct BoardView: View {
    @Environment(AppModel.self) private var model
    let boardId: String
    let name: String
    @State private var selectedList: String?
    @State private var adding = false
    @State private var newTitle = ""
    @State private var error: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/boards/\(boardId)", as: Board.self) }) { board, reload in
            let lists = board.openLists
            let current = lists.first { $0.id == selectedList } ?? lists.first
            VStack(spacing: 0) {
                ScrollView(.horizontal, showsIndicators: false) {
                    GlassGroup(spacing: 6) {
                        HStack(spacing: 6) {
                            ForEach(lists) { list in
                                let selected = list.id == current?.id
                                Button {
                                    withAnimation(.snappy) { selectedList = list.id }
                                } label: {
                                    HStack(spacing: 6) {
                                        Text(list.title).font(Brand.font(14, selected ? .bold : .semibold, relativeTo: .subheadline))
                                        Text("\(list.openCards.count)").font(.cCaption).opacity(0.7)
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 9)
                                    .foregroundStyle(selected ? Color.white : Color.primary)
                                    .clusterGlass(in: Capsule(), tint: selected ? .clusterAccent : nil, interactive: true)
                                }
                                .buttonStyle(.plain)
                                .sensoryFeedback(.selection, trigger: selected)
                            }
                        }
                        .padding(.horizontal)
                        .padding(.vertical, 10)
                    }
                }
                List {
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    let cards = current?.openCards ?? []
                    if cards.isEmpty { EmptyNote(text: "No cards in \(current?.title ?? "this list")") }
                    ForEach(cards) { card in
                        NavigationLink(value: Route.card(id: card.id)) { BoardCardRow(card: card) }
                            .contextMenu {
                                Menu("Move to") {
                                    ForEach(lists.filter { $0.id != card.listId }) { target in
                                        Button(target.title) { Task { await move(card, to: target, reload: reload) } }
                                    }
                                }
                            }
                            .swipeActions(edge: .trailing) {
                                if let next = lists.firstIndex(where: { $0.id == card.listId }).flatMap({ lists.indices.contains($0 + 1) ? lists[$0 + 1] : nil }) {
                                    Button { Task { await move(card, to: next, reload: reload) } } label: {
                                        Label(next.title, systemImage: "arrow.right")
                                    }
                                    .tint(.clusterAccent)
                                }
                            }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { adding = true } label: { Image(systemName: "plus") }
                        .disabled(current == nil)
                        .accessibilityLabel("Add card")
                }
            }
            .alert("New card in \(current?.title ?? "")", isPresented: $adding) {
                TextField("Title", text: $newTitle)
                Button("Add") { Task { await add(to: current, reload: reload) } }
                Button("Cancel", role: .cancel) { newTitle = "" }
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func move(_ card: CardSummary, to list: BoardList, reload: () async -> Void) async {
        var body: [String: Any] = ["listId": list.id]
        if let revision = card.revision { body["expectedRevision"] = revision }
        do {
            try await model.client.call("POST", "/api/cards/\(card.id)/move", body)
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }

    private func add(to list: BoardList?, reload: () async -> Void) async {
        guard let list, let title = newTitle.nonEmpty else { return }
        newTitle = ""
        do {
            try await model.client.call("POST", "/api/cards", ["listId": list.id, "title": title])
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await reload()
    }
}

struct BoardCardRow: View {
    let card: CardSummary
    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(card.title).font(.cBody).lineLimit(3)
            HStack(spacing: 8) {
                if let label = Priority.label(card.priority) { Pill(text: label, color: Priority.color(card.priority)) }
                ForEach((card.labels ?? []).prefix(2), id: \.self) { Pill(text: $0, color: .secondary) }
                if let due = card.dueDate {
                    Label(Format.due(due), systemImage: "calendar").font(.cCaption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
                if let person = card.assignee {
                    Avatar(name: person.name, url: person.avatarUrl, accent: person.personalAccentColor, size: 26)
                }
            }
        }
        .padding(.vertical, 3)
    }
}
