import SwiftUI

/// Searches everything you can see in Cluster, grouped by kind.
struct SearchView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var results: [SearchResult] = []
    @State private var searching = false
    @State private var error: String?
    @State private var presented: Bool

    /// Focuses the field when opened on its own; the Search tab waits for a tap.
    init(autofocus: Bool = true) { _presented = State(initialValue: autofocus) }

    var body: some View {
        List {
            if query.trimmingCharacters(in: .whitespaces).count < 2 {
                EmptyNote(text: "Projects, tasks, people, files, packets and more")
            } else if results.isEmpty && !searching {
                EmptyNote(text: "No results for \u{201C}\(query)\u{201D}")
            }
            ForEach(Self.groups(results), id: \.title) { group in
                Section(group.title) {
                    ForEach(group.items) { result in
                        if let route = Self.route(result) {
                            RouteLink(value: route) { SearchRow(result: result) }
                        } else {
                            SearchRow(result: result).opacity(0.6)
                        }
                    }
                }
            }
        }
        .clusterScreen()
        .overlay { if searching && results.isEmpty { ProgressView() } }
        // A newer search keeps the old results up, with a spinner in the bar.
        .toolbar { if searching && !results.isEmpty { ToolbarItem(placement: .topBarTrailing) { ProgressView() } } }
        .searchable(text: $query, isPresented: $presented, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search Cluster")
        .autocorrectionDisabled()
        .task(id: query) { await search() }
        .onAppear { if let asked = model.pendingSearch { model.pendingSearch = nil; query = asked } }
        .onChange(of: model.pendingSearch) { _, asked in if let asked { model.pendingSearch = nil; query = asked; presented = true } }
        .errorNotice($error)
        .navigationTitle("Search")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func search() async {
        let term = query.trimmingCharacters(in: .whitespaces)
        guard term.count >= 2 else { results = []; return }
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled else { return }
        searching = true
        defer { searching = false }
        var components = URLComponents()
        components.queryItems = [URLQueryItem(name: "q", value: term), URLQueryItem(name: "limit", value: "60")]
        do {
            let found = try await model.client.get("/api/command/search?\(components.percentEncodedQuery ?? "")", as: SearchResults.self).results
            guard !Task.isCancelled else { return }
            results = found.filter { $0.kind != "activity" }
            error = nil
        } catch is CancellationError {
        } catch {
            self.error = error.localizedDescription
        }
    }

    struct Group { let title: String; let items: [SearchResult] }

    private static let order: [(kinds: Set<String>, title: String)] = [
        (["person"], "People"), (["project"], "Projects"), (["card", "ticket", "comment"], "Work"),
        (["file"], "Library"), (["packet"], "Packets"), (["contact"], "Contacts"), (["board", "whiteboard"], "Boards"),
        (["calendar", "timeline", "release"], "Schedule"), (["studio_form"], "Forms"),
    ]

    /// Kinds in a fixed order, keeping the server's ranking inside each.
    static func groups(_ results: [SearchResult]) -> [Group] {
        var groups = order.compactMap { entry -> Group? in
            let items = results.filter { entry.kinds.contains($0.kind) }
            return items.isEmpty ? nil : Group(title: entry.title, items: items)
        }
        let known = order.reduce(into: Set<String>()) { $0.formUnion($1.kinds) }
        let other = results.filter { !known.contains($0.kind) }
        if !other.isEmpty { groups.append(Group(title: "More", items: other)) }
        return groups
    }

    /// Where a result opens in the app, or nil if only the web can open it.
    static func route(_ result: SearchResult) -> Route? {
        guard let resource = result.resource else { return nil }
        switch resource.kind {
        case "card", "ticket": return .card(id: resource.id)
        case "project": return .project(id: resource.id, name: result.title)
        case "board": return .board(id: resource.id, name: result.title)
        case "user": return .person(id: resource.id)
        case "library": return .libraryItem(id: resource.id)
        case "packet": return .packet(id: resource.id, title: result.title)
        case "contact": return .contact(id: resource.id)
        case "portal_request": return .ticket(id: resource.id)
        case "studio_form": return .forms
        default:
            if let project = resource.projectId ?? result.projectId { return .project(id: project, name: result.projectName ?? "Project") }
            return nil
        }
    }
}

private struct SearchRow: View {
    let result: SearchResult

    var body: some View {
        HStack(spacing: 12) {
            if result.kind == "person" {
                Avatar(name: result.title, url: result.avatarUrl, size: 28)
            } else {
                Symbol(name: icon).foregroundStyle(Color.clusterAccent).frame(width: 28)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(result.title.replacingOccurrences(of: "\n", with: " ")).font(.cBody).lineLimit(1)
                if let detail = result.detail?.nonEmpty { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
            }
        }
    }

    private var icon: String {
        switch result.kind {
        case "project": "folder"
        case "card": "checkmark.square"
        case "ticket": "ticket"
        case "comment": "text.bubble"
        case "file": "doc"
        case "packet": "shippingbox"
        case "contact": "person.crop.rectangle"
        case "board": "cluster.board"
        case "whiteboard": "cluster.whiteboard"
        case "calendar": "calendar"
        case "timeline": "flag"
        case "release": "shippingbox.and.arrow.backward"
        case "studio_form": "doc.text"
        default: "magnifyingglass"
        }
    }
}
