import SwiftUI

/// A project's story: its scenes in chapters, and who and what is in them.
struct StoryView: View {
    @Environment(AppModel.self) private var app
    let projectId: String
    let name: String
    @State private var model: StoryModel?

    var body: some View {
        Group {
            if let model { StoryPages(model: model) } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .clusterScreen()
        .navigationTitle("Story")
        .navigationBarTitleDisplayMode(.inline)
        .task { if model == nil { let made = StoryModel(projectId: projectId, client: app.client); model = made; await made.load() } }
    }
}

private struct StoryPages: View {
    @Bindable var model: StoryModel
    @State private var page = "outline"
    @State private var open: OpenNote?
    @State private var entry: StoryEntry?
    @State private var naming: Naming?
    @State private var typed = ""
    @State private var trashing: StoryScript?
    @State private var linking: StoryScript?
    @State private var summing: StoryScript?

    struct OpenNote: Identifiable { let id: String }
    enum Naming { case chapter, rename(StoryChapter), entry(StoryKind) }

    var body: some View {
        List {
            Picker("Show", selection: $page) { Text("Outline").tag("outline"); Text("Characters").tag("characters"); Text("World").tag("world") }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            if let error = model.error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            if let story = model.story {
                switch page {
                case "outline": outline(story)
                case "characters": entries([.character], story)
                default: entries(StoryKind.world, story)
                }
            } else if model.error == nil { ProgressView().frame(maxWidth: .infinity) }
        }
        .listSectionSpacing(.compact)
        .refreshable { await Task { await model.load() }.value }
        .toolbar {
            if model.canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        switch page {
                        case "outline":
                            Button("Scene", systemImage: "doc.text") { add(to: model.story?.chapters.last) }
                            Button("Chapter", systemImage: "books.vertical") { ask(.chapter, "Chapter \((model.story?.chapters.count ?? 0) + 1)") }
                        case "characters": Button("Character", systemImage: StoryKind.character.icon) { ask(.entry(.character)) }
                        default: ForEach(StoryKind.world) { kind in Button(kind.label, systemImage: kind.icon) { ask(.entry(kind)) } }
                        }
                    } label: { Image(systemName: "plus") }
                        .accessibilityLabel("Add to the story")
                }
            }
        }
        .alert(title, isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } })) {
            TextField("Name", text: $typed)
            Button("Save") { save() }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Move \(trashing?.title ?? "") to Trash? You can restore it from the Library.", isPresented: Binding(get: { trashing != nil }, set: { if !$0 { trashing = nil } }), titleVisibility: .visible) {
            Button("Move to Trash", role: .destructive) { if let scene = trashing { Task { await model.trash(scene) } } }
        }
        .fullScreenCover(item: $open, onDismiss: { Task { await model.load() } }) { NoteEditor(itemId: $0.id) }
        .sheet(item: $entry) { StoryEntryView(model: model, entryId: $0.id) { scene in entry = nil; open = OpenNote(id: scene.noteId) } }
        .sheet(item: $linking) { scene in StoryLinksSheet(owner: ["scriptId": scene.id], title: scene.title, canEdit: model.canEdit) { model.story.map { ($0.scenes.first { $0.id == scene.id }?.links ?? [], $0.titles) } ?? ([], [:]) } changed: { await model.load() } }
        .sheet(item: $summing) { scene in SummarySheet(title: scene.title, text: scene.summary ?? "") { text in Task { await model.summarize(scene, text) } } }
    }

    // MARK: Scenes

    @ViewBuilder private func outline(_ story: Story) -> some View {
        ForEach(story.parts) { part in
            Section {
                ForEach(part.scenes) { scene in
                    Button { open = OpenNote(id: scene.noteId) } label: { SceneRow(scene: scene, cast: story.cast(scene)) }
                        .buttonStyle(.plain)
                        .swipeActions { if model.canEdit { Button("Trash", systemImage: "trash", role: .destructive) { trashing = scene } } }
                        .contextMenu { sceneMenu(scene, story) }
                }
                .onMove(perform: model.canEdit ? { from, to in Task { await model.move(in: part.id, from: from, to: to) } } : nil)
                if model.canEdit { Button("Scene", systemImage: "plus") { add(to: part.chapter) }.font(.cCallout) } else if part.scenes.isEmpty { EmptyNote(text: "No scenes yet") }
            } header: {
                HStack {
                    Text(part.title)
                    Spacer()
                    if model.canEdit, let chapter = part.chapter {
                        Menu { chapterMenu(chapter, story) } label: { Image(systemName: "ellipsis").frame(width: 32, height: 24) }.accessibilityLabel("\(chapter.title) actions")
                    }
                }
            }
        }
    }

    @ViewBuilder private func sceneMenu(_ scene: StoryScript, _ story: Story) -> some View {
        Button("Open", systemImage: "doc.text") { open = OpenNote(id: scene.noteId) }
        if model.canEdit { Button("What happens", systemImage: "text.alignleft") { summing = scene } }
        Button(scene.links.isEmpty ? "Link a card or file" : "Linked (\(scene.links.count))", systemImage: "link") { linking = scene }
        if model.canEdit {
            let others = story.chapters.filter { $0.id != scene.chapterId }
            if !others.isEmpty { Menu("Move to", systemImage: "arrow.right") { ForEach(others) { chapter in Button(chapter.title) { Task { await model.move(scene, to: chapter) } } } } }
            Divider()
            Button("Move to Trash", systemImage: "trash", role: .destructive) { trashing = scene }
        }
    }

    @ViewBuilder private func chapterMenu(_ chapter: StoryChapter, _ story: Story) -> some View {
        Button("Rename", systemImage: "pencil") { ask(.rename(chapter), chapter.title) }
        Button("Move up", systemImage: "arrow.up") { Task { await model.moveChapter(chapter, by: -1) } }.disabled(story.chapters.first == chapter)
        Button("Move down", systemImage: "arrow.down") { Task { await model.moveChapter(chapter, by: 1) } }.disabled(story.chapters.last == chapter)
        Divider()
        Button("Delete chapter, keep its scenes", systemImage: "trash", role: .destructive) { Task { await model.run("DELETE", "/api/story-chapters/\(chapter.id)") } }
    }

    private func add(to chapter: StoryChapter?) { Task { if let made = await model.addScene(to: chapter) { open = OpenNote(id: made.noteId) } } }

    // MARK: Characters and world

    @ViewBuilder private func entries(_ kinds: [StoryKind], _ story: Story) -> some View {
        let all = story.entries.filter { entry in kinds.contains { $0.rawValue == entry.kind } }
        if all.isEmpty { EmptyNote(text: kinds.count > 1 ? "Nothing in the world yet" : "No characters yet") }
        ForEach(kinds) { kind in
            let mine = all.filter { $0.kind == kind.rawValue }
            if !mine.isEmpty {
                Section(kinds.count > 1 ? kind.plural : "") {
                    ForEach(mine) { item in
                        Button { entry = item } label: {
                            HStack(spacing: 12) {
                                StoryPicture(entry: item)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(item.name).font(.cBody)
                                    if let about = [item.from.map { "From \($0)" }, item.summary].compactMap({ $0?.nonEmpty }).joined(separator: " · ").nonEmpty { Text(about).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
                                }
                                Spacer(minLength: 0)
                                let scenes = story.scenes.filter { $0.entryIds.contains(item.id) }.count
                                if scenes > 0 { Text("\(scenes)").font(.cCaption).foregroundStyle(.secondary).accessibilityLabel("In \(scenes) \(scenes == 1 ? "scene" : "scenes")") }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    // MARK: Naming

    private var title: String {
        switch naming {
        case .chapter: "New chapter"
        case .rename: "Rename chapter"
        case .entry(let kind): "New \(kind.label.lowercased())"
        case nil: ""
        }
    }
    private func ask(_ what: Naming, _ start: String = "") { typed = start; naming = what }
    private func save() {
        guard let what = naming, let name = typed.nonEmpty else { return }
        Task {
            switch what {
            case .chapter: await model.run("POST", "/api/projects/\(model.projectId)/story/chapters", ["title": name])
            case .rename(let chapter): if name != chapter.title { await model.run("PATCH", "/api/story-chapters/\(chapter.id)", ["title": name]) }
            case .entry(let kind):
                let story = await model.run("POST", "/api/projects/\(model.projectId)/story/entries", ["kind": kind.rawValue, "name": name])
                entry = story?.entries.first { $0.id == story?.entryId }
            }
        }
    }
}

private struct SceneRow: View {
    let scene: StoryScript
    let cast: [StoryEntry]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(scene.title).font(.cHeadline)
                Spacer(minLength: 4)
                ScriptState(status: scene.status)
            }
            if let summary = scene.summary?.nonEmpty { Text(summary).font(.cFootnote).foregroundStyle(.secondary).lineLimit(3) }
            if !cast.isEmpty || scene.words > 0 || !scene.links.isEmpty {
                HStack(spacing: 8) {
                    HStack(spacing: -7) { ForEach(cast.prefix(6)) { StoryPicture(entry: $0, size: 24) } }
                    Spacer(minLength: 0)
                    if !scene.links.isEmpty { Label("\(scene.links.count)", systemImage: "link") }
                    if scene.words > 0 { Text(scene.words == 1 ? "1 word" : "\(scene.words.formatted()) words") }
                }
                .font(.cCaption)
                .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
    }
}

struct ScriptState: View {
    let status: String
    var body: some View {
        if status != "draft" {
            Image(systemName: status == "locked" ? "lock.fill" : "clock").font(.system(size: 13)).foregroundStyle(status == "locked" ? Color.secondary : .orange)
                .accessibilityLabel(status == "locked" ? "Locked" : "In review")
        }
    }
}

/// A character's or place's picture, or the icon for what it is until it has one.
struct StoryPicture: View {
    @Environment(AppModel.self) private var model
    let entry: StoryEntry
    var size: CGFloat = 40

    var body: some View {
        let tint = Color(hex: entry.color) ?? .clusterAccent
        ZStack {
            tint.opacity(0.22)
            Image(systemName: StoryKind(rawValue: entry.kind)?.icon ?? "circle").font(.system(size: size * 0.42)).foregroundStyle(tint)
            if let id = entry.pictureItemId { AsyncImage(url: model.client.url(for: "/api/library/\(id)/derivative/thumbnail")) { $0.resizable().scaledToFill() } placeholder: { Color.clear } }
        }
        .frame(width: size, height: size)
        .background(Color(.systemBackground))
        .clipShape(RoundedRectangle(cornerRadius: entry.kind == "character" ? size / 2 : size * 0.26, style: .continuous))
        .accessibilityHidden(true)
    }
}

/// A scene in a few words.
private struct SummarySheet: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    @State var text: String
    let save: (String) -> Void

    var body: some View {
        NavigationStack {
            Form { TextField("What happens", text: $text, axis: .vertical).lineLimit(4...12) }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Save") { save(String(text.prefix(600))); dismiss() } }
                }
        }
        .presentationDetents([.medium])
    }
}

/// The cards and files something in the story is about.
struct StoryLinksSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// `scriptId` or `entryId`.
    let owner: [String: String]
    let title: String
    let canEdit: Bool
    let links: () -> ([StoryRef], [String: StoryTitle])
    let changed: () async -> Void
    @State private var picking = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                StoryLinkRows(links: links().0, titles: links().1, remove: canEdit ? { link in run { try await model.client.call("DELETE", "/api/story-links/\(link.id)") } } : nil)
                if links().0.isEmpty { EmptyNote(text: "Nothing linked yet") }
                if canEdit { Button("Link a card or file", systemImage: "plus") { picking = true } }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .clusterRoutes()
            .sheet(isPresented: $picking) { ShareObjectSheet(title: "Link", only: ["card", "library"]) { object in run { try await model.client.call("POST", "/api/story-links", owner.merging(["targetType": object.kind, "targetId": object.id]) { $1 }) } } }
        }
        .presentationDetents([.medium, .large])
    }

    private func run(_ work: @escaping () async throws -> Void) { Task { do { try await work(); error = nil } catch { self.error = error.localizedDescription }; await changed() } }
}

struct StoryLinkRows: View {
    let links: [StoryRef]
    let titles: [String: StoryTitle]
    var remove: ((StoryRef) -> Void)?

    var body: some View {
        ForEach(links.filter { titles[$0.key] != nil }) { link in
            if let target = titles[link.key] {
                NavigationLink(value: link.targetType == "card" ? Route.card(id: link.targetId) : Route.libraryItem(id: link.targetId)) {
                    HStack(spacing: 10) {
                        Image(systemName: link.targetType == "card" ? target.done == true ? "checkmark.circle.fill" : "rectangle.portrait.on.rectangle.portrait" : target.image == true ? "photo" : "doc").foregroundStyle(Color.clusterAccent).frame(width: 22)
                        Text(target.title).strikethrough(target.done == true).lineLimit(2)
                        Spacer(minLength: 0)
                        if let detail = target.detail { Text(detail).font(.cCaption).foregroundStyle(.secondary) }
                    }
                }
                .swipeActions { if let remove { Button("Unlink", systemImage: "minus.circle", role: .destructive) { remove(link) } } }
            }
        }
    }
}
