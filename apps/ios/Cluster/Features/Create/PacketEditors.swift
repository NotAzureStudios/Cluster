import SwiftUI

// MARK: Who a packet is for

/// The studio's departments, teams, roles, projects and people, as the web's audience picker lists them.
struct AudienceCatalog: Decodable {
    struct Option: Decodable, Identifiable, Hashable { let id: String; let label: String; let detail: String? }
    let departments: [Option]
    let teams: [Option]
    let roles: [Option]
    let projects: [Option]
    let users: [Option]

    static let kinds: [(key: String, label: String)] = [("department", "Departments"), ("team", "Teams"), ("role", "Roles"), ("project", "Projects"), ("user", "People")]

    func options(_ kind: String) -> [Option] {
        switch kind {
        case "department": departments
        case "team": teams
        case "role": roles
        case "project": projects
        default: users
        }
    }

    func label(kind: String, id: String) -> String { options(kind).first { $0.id == id }?.label ?? "Unknown" }
}

struct AudienceTarget: Hashable { var kind: String; var id: String }

/// Whole studio, only some groups, or everyone except some groups.
struct AudienceSection: View {
    @Environment(AppModel.self) private var model
    @Binding var mode: String
    @Binding var targets: [AudienceTarget]
    @State private var catalog: AudienceCatalog?

    var body: some View {
        Section {
            Picker("For", selection: $mode) {
                Text("Whole studio").tag("all")
                Text("Only these").tag("include")
                Text("Everyone except").tag("exclude")
            }
            if mode != "all" {
                ForEach(targets, id: \.self) { target in
                    LabeledContent(catalog?.label(kind: target.kind, id: target.id) ?? "…", value: AudienceCatalog.kinds.first { $0.key == target.kind }.map { String($0.label.dropLast()) } ?? "")
                }
                .onDelete { targets.remove(atOffsets: $0) }
                if let catalog {
                    NavigationLink("Choose groups and people") { AudienceTargetPicker(catalog: catalog, targets: $targets) }
                }
            }
        } header: {
            Text("Audience")
        } footer: {
            if mode != "all", targets.isEmpty { Text("Choose at least one group or person, or use Whole studio.") }
        }
        .task { if catalog == nil { catalog = try? await model.client.get("/api/studio-audience/options", as: AudienceCatalog.self) } }
    }
}

private struct AudienceTargetPicker: View {
    let catalog: AudienceCatalog
    @Binding var targets: [AudienceTarget]
    @State private var kind = "department"
    @State private var query = ""

    var body: some View {
        List {
            Picker("Kind", selection: $kind) { ForEach(AudienceCatalog.kinds, id: \.key) { Text($0.label).tag($0.key) } }
                .pickerStyle(.menu)
            let options = catalog.options(kind).filter { query.isEmpty || $0.label.localizedCaseInsensitiveContains(query) }
            if options.isEmpty { EmptyNote(text: "Nothing to choose here") }
            ForEach(options) { option in
                let target = AudienceTarget(kind: kind, id: option.id)
                Button {
                    if let index = targets.firstIndex(of: target) { targets.remove(at: index) } else { targets.append(target) }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(option.label).foregroundStyle(.primary)
                            if let detail = option.detail { Text(detail).font(.cCaption).foregroundStyle(.secondary) }
                        }
                        Spacer()
                        if targets.contains(target) { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent) }
                    }
                }
            }
        }
        .searchable(text: $query)
        .navigationTitle("Audience")
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: Packet settings

private struct CompletionForms: Decodable {
    struct Form: Decodable, Identifiable { let id: String; let title: String; let version: Int? }
    let forms: [Form]
}

/// Makes a packet, or changes one's details, audience and how it's completed.
/// Contents live in the packet's Library folder.
struct PacketEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The packet as the server sends it, or nil for a new one.
    let packet: [String: Any]?
    var saved: (String) async -> Void = { _ in }

    static let kinds = [("knowledge", "Knowledge"), ("training", "Training"), ("onboarding", "Onboarding"), ("policy", "Policy"), ("procedure", "Procedure"), ("handoff", "Handoff")]
    static let completions = [("none", "Nothing needed"), ("read", "Mark as read"), ("acknowledge", "Acknowledge"), ("form", "Fill in a form")]

    @State private var title = ""
    @State private var details = ""
    @State private var kind = "knowledge"
    @State private var version = "1.0"
    @State private var mode = "all"
    @State private var targets: [AudienceTarget] = []
    @State private var completion = "none"
    @State private var formId = ""
    @State private var required = false
    @State private var dueDays = ""
    @State private var recertifyDays = ""
    @State private var record = false
    @State private var forms: [CompletionForms.Form] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?

    private var valid: Bool {
        !title.trimmingCharacters(in: .whitespaces).isEmpty
            && (mode == "all" || !targets.isEmpty)
            && (completion != "form" || !formId.isEmpty)
            && (dueDays.isEmpty || Int(dueDays) != nil)
            && (recertifyDays.isEmpty || Int(recertifyDays) != nil)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                Section {
                    TextField("Packet name", text: $title).font(.cHeadline)
                    TextField("What it covers", text: $details, axis: .vertical).lineLimit(2...6)
                    Picker("Kind", selection: $kind) { ForEach(Self.kinds, id: \.0) { Text($0.1).tag($0.0) } }
                    TextField("Version", text: $version)
                }
                AudienceSection(mode: $mode, targets: $targets)
                Section {
                    Picker("To complete", selection: $completion) { ForEach(Self.completions, id: \.0) { Text($0.1).tag($0.0) } }
                    if completion == "form" {
                        Picker("Form", selection: $formId) {
                            Text("Choose").tag("")
                            ForEach(forms) { Text($0.title).tag($0.id) }
                        }
                    }
                    if completion != "none" {
                        Toggle("Required", isOn: $required)
                        LabeledContent("Due after") { TextField("Days", text: $dueDays).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                        LabeledContent("Redo every") { TextField("Days", text: $recertifyDays).keyboardType(.numberPad).multilineTextAlignment(.trailing) }
                        Toggle("Add to people's records", isOn: $record)
                    }
                } header: {
                    Text("Completion")
                } footer: {
                    if completion == "form", forms.isEmpty { Text("Publish a reusable form on the web first, then pick it here.") }
                }
                if let packet, let id = packet["id"] as? String {
                    Section {
                        NavigationLink { LibraryFolderView(folderId: id, title: title) } label: { Label("Contents", systemImage: "folder") }
                    } footer: {
                        Text("Changes to the contents reach people when you publish a new version.")
                    }
                }
            }
            .navigationTitle(packet == nil ? "New packet" : "Packet settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(packet == nil ? "Create" : "Save") { Task { await save() } }.disabled(!valid || busy)
                }
            }
            .task { await prepare() }
        }
    }

    private func prepare() async {
        guard !loaded else { return }
        loaded = true
        if let packet {
            title = packet["title"] as? String ?? ""
            details = packet["description"] as? String ?? ""
            let definition = packet["packetDefinition"] as? [String: Any] ?? [:]
            kind = definition["kind"] as? String ?? "knowledge"
            version = definition["versionLabel"] as? String ?? "1.0"
            completion = definition["completionMode"] as? String ?? "none"
            formId = definition["completionFormId"] as? String ?? ""
            required = definition["required"] as? Bool ?? false
            dueDays = (definition["dueDays"] as? Int).map(String.init) ?? ""
            recertifyDays = (definition["recertifyDays"] as? Int).map(String.init) ?? ""
            record = definition["recordCompletion"] as? Bool ?? false
            let audience = definition["audience"] as? [String: Any] ?? [:]
            mode = audience["mode"] as? String ?? "all"
            targets = (audience["targets"] as? [[String: Any]] ?? []).compactMap { entry in
                guard let kind = entry["kind"] as? String, let id = entry["id"] as? String else { return nil }
                return AudienceTarget(kind: kind, id: id)
            }
        }
        forms = (try? await model.client.get("/api/packets/completion-forms", as: CompletionForms.self).forms) ?? []
    }

    private func payload() -> [String: Any] {
        [
            "title": title.trimmingCharacters(in: .whitespaces),
            "description": details.trimmingCharacters(in: .whitespacesAndNewlines),
            "kind": kind,
            "versionLabel": version.trimmingCharacters(in: .whitespaces).isEmpty ? "1.0" : version.trimmingCharacters(in: .whitespaces),
            "audience": ["mode": mode, "targets": mode == "all" ? [] : targets.map { ["kind": $0.kind, "id": $0.id] }] as [String: Any],
            "completionMode": completion,
            "completionFormId": completion == "form" && !formId.isEmpty ? formId as Any : NSNull(),
            "required": required,
            "dueDays": Int(dueDays).map { $0 as Any } ?? NSNull(),
            "recertifyDays": Int(recertifyDays).map { $0 as Any } ?? NSNull(),
            "recordCompletion": record,
        ]
    }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            if let id = packet?["id"] as? String {
                try await model.client.call("PATCH", "/api/packets/\(id)/definition", payload())
                await saved(id)
            } else {
                let created = try await model.client.call("POST", "/api/packets", payload(), as: CreatedPacket.self)
                await saved(created.id)
            }
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private struct CreatedPacket: Decodable { let id: String }
}

// MARK: Publishing

private struct PublishPreview: Decodable {
    let versionLabel: String
    let sourceCount: Int
    let eligibleNotes: Int
    let eligibleTextFiles: Int
    let eligibleImages: Int
    let eligibleAudioPreviews: Int
    let candidateSourcePdfs: Int
    let pendingDerivatives: Int
}

private struct PublishPreviewResponse: Decodable { let preview: PublishPreview }

/// Freezes the packet's contents as a new version and sends it to its audience.
struct PublishPacketSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let packet: [String: Any]
    var published: () async -> Void = {}

    @State private var preview: PublishPreview?
    @State private var version = ""
    @State private var notes = "none"
    @State private var images = false
    @State private var sourcePdfs = false
    @State private var audio = false
    @State private var watermark = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirming = false

    private var packetId: String { packet["id"] as? String ?? "" }
    private var currentVersion: String { (packet["packetDefinition"] as? [String: Any])?["versionLabel"] as? String ?? "1.0" }
    private var visual: Bool { notes == "pdf" || images || sourcePdfs }

    var body: some View {
        NavigationStack {
            Form {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                Section {
                    TextField("Version", text: $version)
                } footer: {
                    Text("Each version needs its own label. The last one was \(currentVersion).")
                }
                if let preview {
                    Section("What goes out") {
                        LabeledContent("Items", value: "\(preview.sourceCount)")
                        if preview.pendingDerivatives > 0 {
                            Text("\(preview.pendingDerivatives) items can't be downloaded from this version and will be listed only.").font(.cFootnote).foregroundStyle(.secondary)
                        }
                    }
                    Section {
                        Picker("Notes and text files", selection: $notes) {
                            Text("List only").tag("none")
                            Text("As text").tag("text")
                            Text("As PDF").tag("pdf")
                        }
                        .disabled(preview.eligibleNotes + preview.eligibleTextFiles == 0)
                        Toggle("Images (\(preview.eligibleImages))", isOn: $images).disabled(preview.eligibleImages == 0)
                        Toggle("PDF files (\(preview.candidateSourcePdfs))", isOn: $sourcePdfs).disabled(preview.candidateSourcePdfs == 0)
                        Toggle("Audio previews (\(preview.eligibleAudioPreviews))", isOn: $audio).disabled(preview.eligibleAudioPreviews == 0)
                        if visual { TextField("Watermark, optional", text: $watermark) }
                    } header: {
                        Text("Downloadable copies")
                    } footer: {
                        Text("People get copies of these instead of access to your Library.")
                    }
                } else if error == nil {
                    ProgressView()
                }
            }
            .navigationTitle("Publish")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Publish") { confirming = true }
                        .disabled(preview == nil || busy || version.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .confirmationDialog("Publish version \(version.trimmingCharacters(in: .whitespaces))?", isPresented: $confirming, titleVisibility: .visible) {
                Button("Publish") { Task { await publish() } }
            } message: {
                Text("Everyone this packet is for gets the new version.")
            }
            .task { await load() }
        }
    }

    private func load() async {
        version = Self.next(after: currentVersion)
        do { preview = try await model.client.get("/api/packets/\(packetId)/releases/preview", as: PublishPreviewResponse.self).preview }
        catch { self.error = error.localizedDescription }
    }

    /// 1.0 becomes 1.1, 2 becomes 3, anything else stays for the author to change.
    static func next(after label: String) -> String {
        var parts = label.split(separator: ".").map(String.init)
        guard let last = parts.last, let number = Int(last) else { return label }
        parts[parts.count - 1] = String(number + 1)
        return parts.joined(separator: ".")
    }

    private func publish() async {
        busy = true
        defer { busy = false }
        let label = version.trimmingCharacters(in: .whitespaces)
        do {
            if label != currentVersion {
                // The web saves the new label on the packet, then publishes.
                var definition = packet["packetDefinition"] as? [String: Any] ?? [:]
                definition["versionLabel"] = label
                var body: [String: Any] = ["versionLabel": label]
                for key in ["kind", "audience", "completionMode", "required", "recordCompletion"] { if let value = definition[key] { body[key] = value } }
                for key in ["completionFormId", "dueDays", "recertifyDays"] { body[key] = definition[key] ?? NSNull() }
                if let title = packet["title"] as? String { body["title"] = title }
                if let description = packet["description"] as? String { body["description"] = description }
                try await model.client.call("PATCH", "/api/packets/\(packetId)/definition", body)
            }
            var body: [String: Any] = [
                "textDerivatives": notes == "text", "pdfDerivatives": notes == "pdf",
                "imageDerivatives": images, "sourcePdfDerivatives": sourcePdfs, "audioDerivatives": audio,
            ]
            if visual { body["watermarkLabel"] = watermark.trimmingCharacters(in: .whitespaces) }
            try await model.client.call("POST", "/api/packets/\(packetId)/releases", body)
            await published()
            dismiss()
        } catch let failure as APIError where failure.code == "PACKET_RELEASE_EXISTS" {
            error = "Version \(label) is already published. Pick another label."
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Author tools on a packet

/// Settings, contents and Publish for people who can edit the packet.
struct PacketAuthorMenu: View {
    @Environment(AppModel.self) private var model
    let packetId: String
    var changed: () async -> Void

    @State private var packet: [String: Any]?
    @State private var sheet: Sheet?

    private enum Sheet: String, Identifiable { case settings, publish; var id: String { rawValue } }

    var body: some View {
        Group {
            if let packet, packet["canAuthor"] as? Bool == true {
                Menu {
                    Button("Publish a new version", systemImage: "paperplane") { sheet = .publish }
                    Button("Packet settings", systemImage: "slider.horizontal.3") { sheet = .settings }
                    NavigationLink { LibraryFolderView(folderId: packetId, title: packet["title"] as? String ?? "Contents") } label: { Label("Edit contents", systemImage: "folder") }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .accessibilityLabel("Packet tools")
            }
        }
        .task { await fetch() }
        .sheet(item: $sheet) { which in
            if let packet {
                switch which {
                case .settings: PacketEditor(packet: packet) { _ in await fetch(); await changed() }
                case .publish: PublishPacketSheet(packet: packet) { await fetch(); await changed() }
                }
            }
        }
    }

    private func fetch() async {
        let list = try? await model.client.json("/api/packets")
        packet = (list?["packets"] as? [[String: Any]])?.first { $0["id"] as? String == packetId }
    }
}
