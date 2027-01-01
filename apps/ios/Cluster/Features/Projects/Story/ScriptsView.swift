import SwiftUI

/// What a video says and shows. Usually one script; a project can have more.
struct ScriptsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let name: String
    @State private var open: Opened?
    @State private var shots: Shots?
    @State private var linking: StoryScript?
    @State private var trashing: StoryScript?
    @State private var notice: String?
    @State private var error: String?
    @State private var busy = false

    private struct Opened: Identifiable { let id: String }
    private struct Shots: Identifiable { let id: String; let markdown: String; let made: Set<String> }
    private struct Page: Decodable { let scripts: [StoryScript]; let titles: [String: StoryTitle] }
    private struct Loaded { let page: Page; let canEdit: Bool }

    var body: some View {
        Loader(load: load) { loaded, reload in
            let page = loaded.page
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                if page.scripts.isEmpty { EmptyNote(text: "No script yet") }
                ForEach(page.scripts) { script in
                    Button { open = Opened(id: script.noteId) } label: {
                        VStack(alignment: .leading, spacing: 4) {
                            HStack { Text(script.title).font(.cHeadline); Spacer(minLength: 4); ScriptState(status: script.status) }
                            let cards = script.links.filter { $0.targetType == "card" }.compactMap { page.titles[$0.key] }
                            Text([script.words > 0 ? "\(ScriptText.clock(script.words)) spoken" : "Empty", cards.isEmpty ? nil : "\(cards.filter { $0.done == true }.count) of \(cards.count) cards done"].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption).foregroundStyle(.secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .swipeActions { if loaded.canEdit { Button("Trash", systemImage: "trash", role: .destructive) { trashing = script } } }
                    .contextMenu {
                        if loaded.canEdit { Button("Shots to cards", systemImage: "rectangle.stack.badge.plus") { Task { await pickShots(script, page.titles) } } }
                        Button(script.links.isEmpty ? "Link a card or file" : "Linked (\(script.links.count))", systemImage: "link") { linking = script }
                        if loaded.canEdit { Button("Move to Trash", systemImage: "trash", role: .destructive) { trashing = script } }
                    }
                }
                if loaded.canEdit { Button(page.scripts.isEmpty ? "Start the script" : "Another script", systemImage: "plus") { Task { await add(page.scripts.count, reload) } }.disabled(busy) }
            }
            .fullScreenCover(item: $open, onDismiss: { Task { await reload() } }) { NoteEditor(itemId: $0.id) }
            .sheet(item: $shots) { picked in ShotsSheet(scriptId: picked.id, markdown: picked.markdown, made: picked.made) { message in notice = message; Task { await reload() } } }
            .sheet(item: $linking) { script in StoryLinksSheet(owner: ["scriptId": script.id], title: script.title, canEdit: loaded.canEdit) { (loaded.page.scripts.first { $0.id == script.id }?.links ?? [], loaded.page.titles) } changed: { await reload() } }
            .confirmationDialog("Move \(trashing?.title ?? "") to Trash? You can restore it from the Library.", isPresented: Binding(get: { trashing != nil }, set: { if !$0 { trashing = nil } }), titleVisibility: .visible) {
                Button("Move to Trash", role: .destructive) {
                    guard let script = trashing else { return }
                    Task { do { try await StoryActions(client: model.client).trash(script); error = nil } catch { self.error = error.localizedDescription }; await reload() }
                }
            }
        }
        .navigationTitle("Script")
        .navigationBarTitleDisplayMode(.inline)
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {}
    }

    private func load() async throws -> Loaded {
        async let parts = try? model.client.get("/api/projects/\(projectId)/setup", as: ProjectParts.self)
        let page = try await model.client.get("/api/projects/\(projectId)/scripts", as: Page.self)
        return Loaded(page: page, canEdit: await parts?.canContribute == true)
    }
    private func add(_ count: Int, _ reload: @escaping () async -> Void) async {
        busy = true
        defer { busy = false }
        switch await StoryActions(client: model.client).add("video", title: count == 0 ? name : "Script \(count + 1)", to: projectId) {
        case .success(let script): error = nil; await reload(); open = Opened(id: script.noteId)
        case .failure(let failure): error = failure.localizedDescription
        }
    }
    private func pickShots(_ script: StoryScript, _ titles: [String: StoryTitle]) async {
        do {
            let note = try await model.client.fresh("/api/library/\(script.noteId)/live", as: NoteSnapshot.self)
            shots = Shots(id: script.id, markdown: note.text, made: Set(script.links.filter { $0.targetType == "card" }.compactMap { titles[$0.key]?.title }))
            error = nil
        } catch { self.error = error.localizedDescription }
    }
}
