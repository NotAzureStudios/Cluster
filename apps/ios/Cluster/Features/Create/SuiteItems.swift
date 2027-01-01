import SwiftUI

/// What the Create suite makes that opens full-screen on its own.
enum SuiteKind: String, Identifiable, CaseIterable {
    case note, grid, deck, form, palette

    var id: String { rawValue }
    var label: String { rawValue.capitalized }
    var icon: String {
        switch self {
        case .note: "note.text"
        case .grid: "tablecells"
        case .deck: "rectangle.on.rectangle.angled"
        case .form: "list.bullet.rectangle"
        case .palette: "paintpalette"
        }
    }

    /// Makes an empty one and gives it back to open.
    @MainActor
    func create(in parentId: String?, _ client: ClusterAPI) async throws -> LibraryItem {
        let parent: Any = parentId ?? NSNull() as Any
        guard self == .palette else { return try await client.call("POST", "/api/library", ["type": rawValue, "title": "Untitled \(rawValue)", "parentId": parent], as: LibraryItem.self) }
        struct Made: Decodable { let palette: LibraryItem }
        return try await client.call("POST", "/api/library/palettes", ["title": "Untitled palette", "parentId": parent], as: Made.self).palette
    }
}

extension LibraryItem {
    /// Opens in an editor of its own, rather than as a file.
    var isCreation: Bool { ["note", "grid", "deck", "palette"].contains(type) || (["form", "board", "whiteboard"].contains(type) && originRef != nil) }
}

/// The editor for one Library item.
struct SuiteItemView: View {
    @Environment(\.dismiss) private var dismiss
    let item: LibraryItem

    var body: some View {
        switch item.type {
        case "grid": GridView(itemId: item.id, title: item.title)
        case "deck": DeckView(itemId: item.id, title: item.title)
        case "palette": PaletteView(itemId: item.id, title: item.title)
        case "form": FormBuilderView(formId: item.originRef ?? "", title: item.title)
        case "board": stack { BoardView(boardId: item.originRef ?? "", name: item.title) }
        case "whiteboard": stack { WhiteboardEditor(whiteboardId: item.originRef ?? "", name: item.title) }
        default: NoteEditor(itemId: item.id)
        }
    }

    private func stack(@ViewBuilder _ content: () -> some View) -> some View {
        NavigationStack {
            content()
                .toolbar { ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { dismiss() } } }
                .clusterRoutes()
        }
    }
}

/// Makes something new, then opens it.
struct NewSuiteItemView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let kind: SuiteKind
    var parentId: String?
    @State private var item: LibraryItem?
    @State private var error: String?

    var body: some View {
        if let item {
            SuiteItemView(item: item)
        } else {
            NavigationStack {
                Group {
                    if let error { ContentUnavailableView("Couldn't make it", systemImage: kind.icon, description: Text(error)) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
                }
                .clusterScreen()
                .toolbar { ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { dismiss() } } }
            }
            .task {
                guard item == nil, error == nil else { return }
                // On its own, so closing early doesn't leave it half made.
                let made = Task { try await kind.create(in: parentId, model.client) }
                do { item = try await made.value } catch { self.error = error.localizedDescription }
            }
        }
    }
}
