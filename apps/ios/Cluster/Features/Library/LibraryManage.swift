import SwiftUI

/// Folder icons stored as Cluster icon ids, shown with the nearest SF Symbol.
enum FolderLook {
    static let colors = NewProjectView.colors
    static let icons: [(id: String, symbol: String)] = [
        ("icon:tabler:folder", "folder.fill"), ("icon:tabler:star", "star.fill"), ("icon:tabler:photo", "photo"),
        ("icon:tabler:video", "film"), ("icon:tabler:headphones", "headphones"), ("icon:tabler:code", "chevron.left.forwardslash.chevron.right"),
        ("icon:tabler:book", "book.closed"), ("icon:tabler:device-gamepad-2", "gamecontroller"), ("icon:tabler:palette", "paintpalette"),
        ("icon:tabler:notes", "note.text"), ("icon:tabler:mail", "envelope"), ("icon:tabler:users", "person.2"),
        ("icon:tabler:calendar", "calendar"), ("icon:tabler:lock", "lock"), ("icon:tabler:chart-bar", "chart.bar"),
        ("icon:tabler:archive", "archivebox"), ("icon:tabler:world", "globe"), ("icon:tabler:cube", "cube"),
        ("icon:tabler:tool", "wrench.and.screwdriver"), ("icon:tabler:sparkles", "sparkles"), ("icon:tabler:files", "doc.on.doc"),
    ]
    static func symbol(_ id: String?) -> String { icons.first { $0.id == id }?.symbol ?? "folder.fill" }
}

/// Library edits for one item, shared by every place that lists items.
struct LibraryActions {
    let client: ClusterAPI

    func rename(_ item: LibraryItem, to title: String) async throws {
        var body: [String: Any] = ["title": title]
        if let revision = item.revision { body["expectedRevision"] = revision }
        try await client.call("PATCH", "/api/library/\(item.id)", body)
    }

    /// Files move at once; folders go through the server's reviewed tree move.
    func move(_ item: LibraryItem, to parentId: String?) async throws {
        let parent: Any = parentId.map { $0 as Any } ?? NSNull()
        let revision = item.revision ?? 1
        if item.isFolder {
            struct Preview: Decodable { let digest: String }
            let roots = [["id": item.id, "revision": revision]]
            let preview = try await client.call("POST", "/api/library/bulk/hierarchy/move/preview", ["roots": roots, "parentId": parent], as: Preview.self)
            try await client.call("POST", "/api/library/bulk/hierarchy/move", ["roots": roots, "parentId": parent, "digest": preview.digest, "requestKey": UUID().uuidString.lowercased()])
        } else {
            try await client.call("POST", "/api/library/bulk", ["ids": [item.id], "action": "move", "parentId": parent, "expectedRevisions": [item.id: revision]])
        }
    }

    struct TrashPreview: Decodable { let affected: Int; let digest: String }

    /// For a folder: how many items go with it, before confirming.
    func previewTrash(_ item: LibraryItem) async throws -> TrashPreview? {
        guard item.isFolder else { return nil }
        return try await client.call("POST", "/api/library/bulk/hierarchy/lifecycle/preview",
                                     ["roots": [["id": item.id, "revision": item.revision ?? 1]], "action": "trash"], as: TrashPreview.self)
    }

    func trash(_ item: LibraryItem, preview: TrashPreview?) async throws {
        if let preview {
            try await client.call("POST", "/api/library/bulk/hierarchy/lifecycle", [
                "roots": [["id": item.id, "revision": item.revision ?? 1]], "action": "trash",
                "digest": preview.digest, "requestKey": UUID().uuidString.lowercased(),
            ])
        } else {
            try await client.call("POST", "/api/library/bulk", ["ids": [item.id], "action": "trash", "expectedRevisions": [item.id: item.revision ?? 1]])
        }
    }
}

/// New folder, or a folder's name and look.
struct FolderSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let parentId: String?
    var editing: LibraryItem?
    let done: () -> Void

    @State private var name = ""
    @State private var color: String?
    @State private var icon = "icon:tabler:folder"
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    HStack(spacing: 14) {
                        let tint = Color(hex: color) ?? .clusterAccent
                        ZStack {
                            RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tint.opacity(0.18))
                            Image(systemName: FolderLook.symbol(icon)).font(.system(size: 22, weight: .medium)).foregroundStyle(tint)
                        }
                        .frame(width: 52, height: 52)
                        TextField("Folder name", text: $name).font(.cHeadline)
                    }
                    .listRowBackground(Color.clear)
                }
                Section("Color") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 12) {
                        swatch(nil)
                        ForEach(FolderLook.colors, id: \.self) { swatch($0) }
                    }
                    .padding(.vertical, 4)
                }
                Section("Icon") {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 6), spacing: 12) {
                        ForEach(FolderLook.icons, id: \.id) { entry in
                            Button { icon = entry.id } label: {
                                Image(systemName: entry.symbol)
                                    .font(.system(size: 18))
                                    .frame(width: 40, height: 40)
                                    .foregroundStyle(icon == entry.id ? Color.white : .primary)
                                    .background(icon == entry.id ? (Color(hex: color) ?? .clusterAccent) : Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(String(entry.id.split(separator: ":").last ?? ""))
                            .accessibilityAddTraits(icon == entry.id ? .isSelected : [])
                        }
                    }
                    .padding(.vertical, 4)
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle(editing == nil ? "New folder" : "Edit folder")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(editing == nil ? "Create" : "Save") { Task { await save() } }.disabled(name.nonEmpty == nil || busy)
                }
            }
            .onAppear {
                guard let editing else { return }
                name = editing.title
                color = editing.folderColor
                icon = editing.folderIcon ?? icon
            }
        }
    }

    private func swatch(_ hex: String?) -> some View {
        Button { color = hex } label: {
            Circle()
                .fill(hex.flatMap { Color(hex: $0) } ?? Color.secondary.opacity(0.18))
                .frame(width: 30, height: 30)
                .overlay {
                    if color == hex { Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(hex == nil ? Color.primary : .white) }
                    else if hex == nil { Image(systemName: "circle.slash").font(.caption).foregroundStyle(.secondary) }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(hex ?? "Default color")
    }

    private func save() async {
        guard let name = name.nonEmpty else { return }
        busy = true
        defer { busy = false }
        do {
            if let editing {
                // The server replaces metadata whole: start from what's stored.
                struct Stored: Decodable { let metadata: [String: AnyCodable]?; let revision: Int }
                let stored = try await model.client.get("/api/library/\(editing.id)", as: Stored.self)
                var metadata = (stored.metadata ?? [:]).mapValues(\.value)
                metadata["folderColor"] = color ?? NSNull()
                metadata["folderIcon"] = icon
                try await model.client.call("PATCH", "/api/library/\(editing.id)", ["title": name, "metadata": metadata, "expectedRevision": stored.revision])
            } else {
                var metadata: [String: Any] = ["folderIcon": icon]
                if let color { metadata["folderColor"] = color }
                try await model.client.call("POST", "/api/library", ["type": "folder", "title": name, "parentId": parentId.map { $0 as Any } ?? NSNull(), "metadata": metadata])
            }
            dismiss()
            done()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Any JSON value, kept as Foundation objects so it can be sent back unchanged.
struct AnyCodable: Decodable {
    let value: Any
    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { value = NSNull() }
        else if let bool = try? container.decode(Bool.self) { value = bool }
        else if let number = try? container.decode(Double.self) { value = number }
        else if let text = try? container.decode(String.self) { value = text }
        else if let list = try? container.decode([AnyCodable].self) { value = list.map(\.value) }
        else { value = try container.decode([String: AnyCodable].self).mapValues(\.value) }
    }
}

/// Browse folders and pick where an item goes.
struct MoveSheet: View {
    @Environment(\.dismiss) private var dismiss
    let item: LibraryItem
    let move: (String?) async throws -> Void

    var body: some View {
        NavigationStack {
            FolderBrowser(folderId: nil, title: "Library", moving: item, move: { parent in
                try await move(parent)
                dismiss()
            })
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }
}

private struct FolderBrowser: View {
    @Environment(AppModel.self) private var model
    let folderId: String?
    let title: String
    let moving: LibraryItem
    let move: (String?) async throws -> Void
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        Loader(load: load) { folders, _ in
            List {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                if folders.isEmpty { EmptyNote(text: "No folders here") }
                ForEach(folders) { folder in
                    NavigationLink {
                        FolderBrowser(folderId: folder.id, title: folder.title, moving: moving, move: move)
                    } label: { LibraryRow(item: folder) }
                }
            }
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            Button {
                busy = true
                Task {
                    do { try await move(folderId) } catch { self.error = error.localizedDescription }
                    busy = false
                }
            } label: {
                Text(busy ? "Moving…" : "Move \(moving.title) here").frame(maxWidth: .infinity)
            }
            .glassButton(prominent: true)
            .controlSize(.large)
            .disabled(busy)
            .padding()
        }
    }

    private func load() async throws -> [LibraryItem] {
        var components = URLComponents()
        components.queryItems = [
            .init(name: "section", value: "folder"), .init(name: "scope", value: "folder"), .init(name: "parentId", value: folderId ?? "root"),
            .init(name: "status", value: "active"), .init(name: "limit", value: "200"), .init(name: "includeContext", value: "0"),
        ]
        let page = try await model.client.get("/api/library/workspace?\(components.percentEncodedQuery ?? "")", as: LibraryPage.self)
        // A folder can't go inside itself.
        return page.items.filter { $0.isFolder && $0.id != moving.id }.sorted { $0.title.localizedCompare($1.title) == .orderedAscending }
    }
}

/// Who can use a folder, and how much.
struct FolderAccessView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let folder: LibraryItem

    private struct Grant: Decodable, Identifiable { let kind: String; let subjectId: String; let name: String; let access: String; var id: String { kind + subjectId } }
    private struct Subject: Decodable, Identifiable { let id: String; let name: String? ; let displayName: String?; let preferredName: String?; let username: String?
        var label: String { preferredName?.nonEmpty ?? displayName?.nonEmpty ?? name ?? username ?? id }
    }
    private struct Access: Decodable { let users: [Subject]; let teams: [Subject]; let departments: [Subject]; let grants: [Grant] }
    static let levels = [("view", "Can view"), ("contribute", "Can add"), ("edit", "Can edit"), ("manage", "Can manage")]

    @State private var adding = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/library/\(folder.id)/permissions", as: Access.self) }) { access, reload in
                List {
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    Section {
                        if access.grants.isEmpty { EmptyNote(text: "Only people with Library access can see this folder") }
                        ForEach(access.grants) { grant in
                            HStack {
                                Image(systemName: grant.kind == "user" ? "person" : grant.kind == "team" ? "person.3" : "building.2").foregroundStyle(.secondary).frame(width: 24)
                                Text(grant.name).font(.cBody)
                                Spacer()
                                Menu {
                                    ForEach(Self.levels, id: \.0) { level in
                                        Button(level.1) { Task { await set(grant.kind, grant.subjectId, level.0, reload) } }
                                    }
                                    Divider()
                                    Button("Remove", role: .destructive) { Task { await remove(grant, reload) } }
                                } label: {
                                    Text(Self.levels.first { $0.0 == grant.access }?.1 ?? grant.access).font(.cFootnote)
                                }
                            }
                        }
                    } footer: { Text("Access here adds to what people already have.") }
                    Section {
                        Menu {
                            Menu("Person") { ForEach(access.users) { subject in Button(subject.label) { Task { await set("user", subject.id, "view", reload) } } } }
                            Menu("Team") { ForEach(access.teams) { subject in Button(subject.label) { Task { await set("team", subject.id, "view", reload) } } } }
                            Menu("Department") { ForEach(access.departments) { subject in Button(subject.label) { Task { await set("department", subject.id, "view", reload) } } } }
                        } label: { Label("Add people", systemImage: "person.badge.plus") }
                    }
                }
            }
            .navigationTitle("Share \(folder.title)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    private func set(_ kind: String, _ subject: String, _ access: String, _ reload: () async -> Void) async {
        do { try await model.client.call("PUT", "/api/library/\(folder.id)/permissions/\(kind)/\(subject)", ["access": access]); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }

    private func remove(_ grant: Grant, _ reload: () async -> Void) async {
        do { try await model.client.call("DELETE", "/api/library/\(folder.id)/permissions/\(grant.kind)/\(grant.subjectId)"); error = nil }
        catch { self.error = error.localizedDescription }
        await reload()
    }
}
