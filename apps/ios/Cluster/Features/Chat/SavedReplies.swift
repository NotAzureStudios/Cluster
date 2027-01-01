import SwiftUI

/// Answers the studio wrote once, to use again in tickets.
struct SavedReply: Decodable, Identifiable, Hashable {
    let id: String
    let title: String
    let body: String
    /// The answer with this ticket's name, number and project filled in.
    let text: String
    let canEdit: Bool

    static let fields: [(key: String, label: String)] = [("name", "Their first name"), ("ticket", "Ticket number"), ("project", "Project"), ("version", "Version"), ("me", "Your name")]
    /// The first thing an answer still needs, like "{project}".
    static func unfilled(_ text: String) -> String? { text.firstMatch(of: #/\{(?:name|ticket|project|version|me)\}/#).map { String($0.0) } }
}

struct SavedRepliesSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let conversationId: String
    /// What's typed already, to save for next time.
    let draft: String
    let use: (String) -> Void
    @State private var query = ""
    @State private var editing: Draft?
    @State private var error: String?

    fileprivate struct Draft: Identifiable { var id: String; var saved: Bool; var title = ""; var body = "" }
    private struct Page: Decodable { let replies: [SavedReply] }

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/studio/ticket-replies?conversationId=\(conversationId)", as: Page.self).replies }) { all, reload in
                let shown = all.filter { query.isEmpty || $0.title.localizedCaseInsensitiveContains(query) || $0.body.localizedCaseInsensitiveContains(query) }
                List {
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    if shown.isEmpty { EmptyNote(text: all.isEmpty ? "No saved replies yet" : "Nothing like that") }
                    ForEach(shown) { entry in
                        Button {
                            use(entry.text)
                            Task { try? await model.client.call("POST", "/api/studio/ticket-replies/\(entry.id)/used") }
                            dismiss()
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(entry.title).font(.cHeadline)
                                Text(entry.text).font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .swipeActions {
                            if entry.canEdit {
                                Button("Delete", systemImage: "trash", role: .destructive) { remove(entry, reload) }
                                Button("Edit", systemImage: "pencil") { editing = Draft(id: entry.id, saved: true, title: entry.title, body: entry.body) }.tint(.clusterAccent)
                            }
                        }
                    }
                }
                .searchable(text: $query)
                .sheet(item: $editing) { SavedReplyEditor(draft: $0) { await reload() } }
            }
            .navigationTitle("Saved replies")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .primaryAction) { Button("New reply", systemImage: "plus") { editing = Draft(id: "new", saved: false, body: draft) } }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func remove(_ entry: SavedReply, _ reload: @escaping () async -> Void) {
        Task {
            do { try await model.client.call("DELETE", "/api/studio/ticket-replies/\(entry.id)"); error = nil } catch { self.error = error.localizedDescription }
            await reload()
        }
    }
}

private struct SavedReplyEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State var draft: SavedRepliesSheet.Draft
    let saved: () async -> Void
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                TextField("Name", text: $draft.title).font(.cHeadline)
                TextField("Hi {name}, thanks for writing in.", text: $draft.body, axis: .vertical).lineLimit(5...16)
                Section("Fills in by itself") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) { ForEach(SavedReply.fields, id: \.key) { field in Button("{\(field.key)}") { draft.body += "{\(field.key)}" }.glassButton().controlSize(.small).accessibilityLabel(field.label) } }
                    }
                }
            }
            .navigationTitle(draft.saved ? "Edit reply" : "New reply")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await save() } }.disabled(busy || draft.title.nonEmpty == nil || draft.body.nonEmpty == nil) }
            }
        }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            try await model.client.call(draft.saved ? "PATCH" : "POST", "/api/studio/ticket-replies" + (draft.saved ? "/\(draft.id)" : ""), ["title": draft.title, "body": draft.body])
            await saved()
            dismiss()
        } catch { self.error = error.localizedDescription }
    }
}
