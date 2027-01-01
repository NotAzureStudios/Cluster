import PhotosUI
import SwiftUI

/// One character, place, faction, item or piece of lore.
struct StoryEntryView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let model: StoryModel
    let entryId: String
    let openScene: (StoryScript) -> Void

    private struct Draft: Equatable { var name = "", summary = "", aliases: [String] = [], details: [String: String] = [:] }
    @State private var draft = Draft()
    @State private var saved = Draft()
    @State private var ready = false
    @State private var alias = ""
    @State private var photo: PhotosPickerItem?
    @State private var pickingPhoto = false
    @State private var pickingFile = false
    @State private var linking = false
    @State private var storing = false
    @State private var deleting = false
    @State private var error: String?

    private var entry: StoryEntry? { model.story?.entries.first { $0.id == entryId } }

    var body: some View {
        NavigationStack {
            Group { if let entry { page(entry, edits: model.canEdit && entry.from == nil) } else { EmptyNote(text: "This isn't there any more") } }
                .navigationTitle(StoryKind(rawValue: entry?.kind ?? "")?.label ?? "")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { Task { await save(); if error == nil { dismiss() } } } } }
                .clusterRoutes()
        }
        .interactiveDismissDisabled(draft != saved)
        .onAppear { if !ready, let entry { draft = Self.draft(entry); saved = draft; ready = true } }
        // What's typed saves itself after a short pause.
        .task(id: draft) { guard ready, draft != saved else { return }; try? await Task.sleep(for: .seconds(1.2)); if !Task.isCancelled { await Task { await save() }.value } }
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in if let item { photo = nil; Task { await store(item) } } }
        .sheet(isPresented: $pickingFile) { ShareObjectSheet(title: "Picture", only: ["library"]) { object in Task { await patch(["pictureItemId": object.id]) } } }
        .sheet(isPresented: $linking) { ShareObjectSheet(title: "Link", only: ["card", "library"]) { object in link(object) } }
        .confirmationDialog("Delete \(entry?.name ?? "")? Scenes keep the name in their text.", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { if await model.run("DELETE", "/api/story-entries/\(entryId)") != nil { dismiss() } else { error = model.error } } }
        }
    }

    private static func draft(_ entry: StoryEntry) -> Draft { Draft(name: entry.name, summary: entry.summary ?? "", aliases: entry.aliases, details: entry.details) }

    private func page(_ entry: StoryEntry, edits: Bool) -> some View {
        let kind = StoryKind(rawValue: entry.kind) ?? .lore, scenes = model.story?.scenes.filter { $0.entryIds.contains(entry.id) } ?? []
        return List {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            Section {
                HStack(alignment: .top, spacing: 14) {
                    Menu {
                        Button("Photos", systemImage: "photo.on.rectangle") { pickingPhoto = true }
                        Button("From the Library", systemImage: "books.vertical") { pickingFile = true }
                        if entry.pictureItemId != nil { Button("Remove picture", systemImage: "trash", role: .destructive) { Task { await patch(["pictureItemId": NSNull()]) } } }
                    } label: { StoryPicture(entry: entry, size: 76).overlay { if storing { ProgressView() } } }
                        .disabled(!edits || storing)
                        .accessibilityLabel(entry.pictureItemId == nil ? "Add a picture" : "Change picture")
                    VStack(alignment: .leading, spacing: 6) {
                        TextField("Name", text: $draft.name).font(.cTitle).disabled(!edits)
                        if edits || entry.summary != nil { TextField(kind == .character ? "Who they are, in a line" : "What it is, in a line", text: $draft.summary, axis: .vertical).font(.cFootnote).foregroundStyle(.secondary).disabled(!edits) }
                        if let from = entry.from { Text("From \(from)").font(.cCaption).foregroundStyle(.secondary) }
                    }
                }
                if edits { ColorPicker("Color in scenes", selection: Binding(get: { Color(hex: entry.color) ?? .clusterAccent }, set: { color in recolor(UIColor(color).hex) }), supportsOpacity: false) }
            }
            if edits || !draft.aliases.isEmpty {
                Section("Also called") {
                    ForEach(draft.aliases, id: \.self) { Text($0) }.onDelete(perform: edits ? { draft.aliases.remove(atOffsets: $0) } : nil)
                    if edits && draft.aliases.count < 12 { TextField("Another name", text: $alias).onSubmit { addAlias() } }
                }
            }
            ForEach(kind.fields, id: \.key) { field in
                if edits || draft.details[field.key]?.nonEmpty != nil {
                    Section(field.label) { TextField(field.label, text: Binding(get: { draft.details[field.key] ?? "" }, set: { draft.details[field.key] = $0 }), axis: .vertical).lineLimit(3...24).disabled(!edits) }
                }
            }
            Section("Scenes") {
                if scenes.isEmpty { Text("Shows up here once a scene mentions \(entry.name).").font(.cFootnote).foregroundStyle(.secondary) }
                ForEach(scenes) { scene in
                    Button { Task { await save(); openScene(scene) } } label: {
                        HStack { Text(scene.title); Spacer(); if let lines = scene.lines[entry.id] { Text(lines == 1 ? "1 line" : "\(lines) lines").font(.cCaption).foregroundStyle(.secondary) } }.contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            Section("Linked") {
                StoryLinkRows(links: entry.links, titles: model.story?.titles ?? [:], remove: edits ? { link in Task { await linked { try await app.client.call("DELETE", "/api/story-links/\(link.id)") } } } : nil)
                if edits { Button("Link a card or file", systemImage: "plus") { linking = true } } else if entry.links.isEmpty { EmptyNote(text: "Nothing linked") }
            }
            if edits { Section { Button("Delete \(kind.label.lowercased())", role: .destructive) { deleting = true } } }
        }
    }

    private func addAlias() {
        if let name = alias.nonEmpty, !draft.aliases.contains(name) { draft.aliases.append(String(name.prefix(80))) }
        alias = ""
    }

    private func save() async {
        addAlias()
        guard ready, draft != saved, draft.name.nonEmpty != nil else { return }
        let sending = draft
        var body: [String: Any] = [:]
        if sending.name != saved.name { body["name"] = sending.name }
        if sending.summary != saved.summary { body["summary"] = (sending.summary.nonEmpty as Any?) ?? NSNull() }
        if sending.aliases != saved.aliases { body["aliases"] = sending.aliases }
        if sending.details != saved.details { body["details"] = (entry?.details ?? [:]).merging(sending.details) { $1 } }
        if await patch(body) { saved = sending }
    }

    /// Picking a color sends one change, not one for every step of the drag.
    @State private var recoloring: Task<Void, Never>?
    private func recolor(_ hex: String) {
        recoloring?.cancel()
        recoloring = Task { try? await Task.sleep(for: .milliseconds(500)); if !Task.isCancelled { await patch(["color": hex]) } }
    }

    @discardableResult
    private func patch(_ body: [String: Any]) async -> Bool {
        let done = await model.run("PATCH", "/api/story-entries/\(entryId)", body.merging(["expectedRevision": entry?.revision ?? 1]) { $1 }) != nil
        error = done ? nil : model.error
        return done
    }
    private func link(_ object: ChatObject) { Task { await linked { try await app.client.call("POST", "/api/story-links", ["entryId": entryId, "targetType": object.kind, "targetId": object.id]) } } }
    private func linked(_ work: () async throws -> Void) async {
        do { try await work(); error = nil } catch { self.error = error.localizedDescription }
        await model.load()
    }
    private func store(_ item: PhotosPickerItem) async {
        storing = true
        defer { storing = false }
        do {
            guard let data = try await item.loadTransferable(type: Data.self) else { throw APIError(status: 0, code: "PHOTO", message: "Couldn't read that picture.") }
            await patch(["pictureItemId": try await StoryActions(client: app.client).store(data, name: entry?.name.replacingOccurrences(of: "/", with: "-") ?? "Picture", projectId: model.projectId)])
        } catch { self.error = error.localizedDescription }
    }
}
