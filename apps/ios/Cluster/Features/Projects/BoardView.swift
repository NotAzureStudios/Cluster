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
                // The lists as tabs along the top. The chosen one scrolls into view, and
                // the edges fade to show there are more.
                ScrollViewReader { chips in
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(lists) { list in
                                let selected = list.id == current?.id
                                Button {
                                    withAnimation(.snappy) { selectedList = list.id }
                                } label: {
                                    HStack(spacing: 6) {
                                        Text(list.title).font(.cSubhead.weight(selected ? .semibold : .medium)).lineLimit(1)
                                        Text("\(list.openCards.count)").font(.cSubhead).monospacedDigit().opacity(0.7)
                                    }
                                    .padding(.horizontal, 14)
                                    .frame(minHeight: 36)
                                    .foregroundStyle(selected ? Color.black : Color.primary)
                                    .background(selected ? Color.clusterAccent : Color(.secondarySystemGroupedBackground), in: Capsule())
                                    .contentShape(Capsule())
                                }
                                .buttonStyle(.plain)
                                .id(list.id)
                                .accessibilityAddTraits(selected ? .isSelected : [])
                                .sensoryFeedback(.selection, trigger: selected)
                            }
                        }
                        .padding(.horizontal)
                        .padding(.vertical, 8)
                    }
                    .mask(LinearGradient(stops: [.init(color: .clear, location: 0), .init(color: .black, location: 0.04), .init(color: .black, location: 0.92), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing))
                    .onChange(of: current?.id) { _, id in if let id { withAnimation(.snappy) { chips.scrollTo(id, anchor: .center) } } }
                }
                List {
                    let cards = current?.openCards ?? []
                    if cards.isEmpty { EmptyNote(text: "No cards in \(current?.title ?? "this list")") }
                    ForEach(cards) { card in
                        RouteLink(value: Route.card(id: card.id)) { BoardCardRow(card: card) }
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
        .errorNotice($error)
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
        // The assignee sits beside the title, so a card with nothing else is one line.
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 5) {
                Text(card.title).font(.cBody).lineLimit(3)
                if hasDetails {
                    // Labels give way first when the line is full.
                    ViewThatFits(in: .horizontal) {
                        details(labels: 2)
                        details(labels: 1)
                        details(labels: 0)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let person = card.assignee {
                Avatar(name: person.name, url: person.avatarUrl, accent: person.personalAccentColor, size: 28)
            }
        }
        .padding(.vertical, 3)
    }

    private var hasDetails: Bool { Priority.label(card.priority) != nil || card.dueDate != nil || !(card.labels ?? []).isEmpty }

    private func details(labels count: Int) -> some View {
        HStack(spacing: 6) {
            if let label = Priority.label(card.priority) { Pill(text: label, color: Priority.color(card.priority)) }
            ForEach((card.labels ?? []).prefix(count), id: \.self) { Pill(text: $0, color: .secondary) }
            if let due = card.dueDate {
                Label(Format.due(due), systemImage: "calendar").font(.cCaption).foregroundStyle(.secondary).fixedSize()
            }
        }
    }
}
