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
    var title = "Audience"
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
            Text(title)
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

// MARK: Making and changing a packet

/// Starts a packet, blank or from one with its pages already laid out.
struct NewPacketView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var saved: (String) async -> Void = { _ in }

    private struct Starters: Decodable {
        struct Starter: Decodable, Identifiable { let key: String; let title: String; let kind: String; let color: String; var id: String { key } }
        let starters: [Starter]
    }
    private struct Created: Decodable { let id: String }
    @State private var starters: [Starters.Starter] = []
    @State private var chosen: String?
    @State private var title = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                Section { TextField("Name", text: $title).font(.cHeadline) }
                Section("Start from") {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            cover(nil) {
                                ZStack { Color.primary.opacity(0.08); Image(systemName: "plus").font(.title2).foregroundStyle(.secondary) }
                                    .aspectRatio(4.0 / 5.0, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            }
                            .accessibilityLabel("Blank")
                            ForEach(starters) { starter in
                                cover(starter) { PacketCover(title: starter.title, kind: starter.kind, color: starter.color) }.accessibilityLabel(starter.title)
                            }
                        }
                        .padding(3)
                    }
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            .navigationTitle("New packet")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Create") { Task { await create() } }.disabled(busy || title.trimmingCharacters(in: .whitespaces).isEmpty) }
            }
            .task { starters = (try? await model.client.get("/api/packets/starters", as: Starters.self).starters) ?? [] }
        }
    }

    private func cover<Front: View>(_ starter: Starters.Starter?, @ViewBuilder label: () -> Front) -> some View {
        Button {
            if title.isEmpty || starters.contains(where: { $0.title == title }) { title = starter?.title ?? "" }
            chosen = starter?.key
        } label: {
            label().frame(width: 112).overlay { if chosen == starter?.key { RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.clusterAccent, lineWidth: 3) } }
        }
        .buttonStyle(.plain)
    }

    private func create() async {
        busy = true
        defer { busy = false }
        var body: [String: Any] = ["title": title.trimmingCharacters(in: .whitespaces)]
        if let chosen { body["starter"] = chosen }
        do {
            let created = try await model.client.call("POST", "/api/packets", body, as: Created.self)
            await saved(created.id)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct PacketDraft: Decodable {
    struct Front: Decodable { let title: String; let description: String?; let kind: String }
    struct Settings: Decodable {
        struct Audience: Decodable { struct Target: Decodable { let kind: String; let id: String? }; let mode: String; let targets: [Target] }
        let audience: Audience
        let required: Bool
        let dueDays: Int?
    }
    let packet: Front
    let settings: Settings
    let live: Bool
    let parts: [PacketPart]
}

/// A packet's parts, in order, and who it's for. Each change is saved as it's made; people see it once you publish.
struct PacketEditor: View {
    @Environment(AppModel.self) private var model
    let packetId: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/packets/\(packetId)/edit", as: PacketDraft.self) }) { draft, reload in
            PacketForm(packetId: packetId, draft: draft, reload: reload)
        }
        .navigationTitle("Edit packet")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct PacketForm: View {
    @Environment(AppModel.self) private var model
    let packetId: String
    let draft: PacketDraft
    let reload: () async -> Void

    @State private var title: String
    @State private var details: String
    @State private var kind: String
    @State private var mode: String
    @State private var targets: [AudienceTarget]
    @State private var required: Bool
    @State private var dueDays: String
    @State private var parts: [PacketPart]
    @State private var editing = EditMode.inactive
    @State private var publishing = false
    @State private var busy = false
    @State private var error: String?

    init(packetId: String, draft: PacketDraft, reload: @escaping () async -> Void) {
        self.packetId = packetId
        self.draft = draft
        self.reload = reload
        _title = State(initialValue: draft.packet.title)
        _details = State(initialValue: draft.packet.description ?? "")
        _kind = State(initialValue: draft.packet.kind)
        _mode = State(initialValue: draft.settings.audience.mode)
        _targets = State(initialValue: draft.settings.audience.targets.compactMap { target in target.id.map { AudienceTarget(kind: target.kind, id: $0) } })
        _required = State(initialValue: draft.settings.required)
        _dueDays = State(initialValue: draft.settings.dueDays.map(String.init) ?? "")
        _parts = State(initialValue: draft.parts)
    }

    private var changed: Bool {
        title != draft.packet.title || details != (draft.packet.description ?? "") || kind != draft.packet.kind || required != draft.settings.required
            || dueDays != (draft.settings.dueDays.map(String.init) ?? "") || mode != draft.settings.audience.mode
            || targets != draft.settings.audience.targets.compactMap { target in target.id.map { AudienceTarget(kind: target.kind, id: $0) } }
    }
    private var valid: Bool { !title.trimmingCharacters(in: .whitespaces).isEmpty && (mode == "all" || !targets.isEmpty) && (dueDays.isEmpty || Int(dueDays) != nil) }

    var body: some View {
        Form {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            Section {
                TextField("Name", text: $title).font(.cHeadline)
                TextField("What it's about", text: $details, axis: .vertical).lineLimit(1...6)
                Picker("Kind", selection: $kind) { ForEach(PacketKind.all, id: \.key) { Text($0.label).tag($0.key) } }
            }
            Section {
                ForEach(parts) { part in
                    HStack(spacing: 10) {
                        Image(systemName: part.problem != nil ? "exclamationmark.triangle" : part.isSection ? "text.alignleft" : part.symbol).foregroundStyle(part.problem != nil ? Color.orange : .secondary).frame(width: 22)
                        VStack(alignment: .leading) {
                            Text(part.title.nonEmpty ?? "Untitled").font(part.isSection ? .cHeadline : .cBody)
                            if let problem = part.problem { Text(problem).font(.cCaption).foregroundStyle(.secondary) }
                        }
                    }
                }
                .onMove { from, to in
                    parts.move(fromOffsets: from, toOffset: to)
                    let ids = parts.map(\.id)
                    Task { await send("PUT", "/parts/order", ["ids": ids]) }
                }
                .onDelete { spots in
                    let gone = spots.map { parts[$0].id }
                    parts.remove(atOffsets: spots)
                    Task { for id in gone { await send("DELETE", "/parts/\(id)") } }
                }
                if parts.isEmpty { EmptyNote(text: "Nothing in here yet") }
            } header: {
                HStack { Text("Parts"); Spacer(); Button(editing == .active ? "Done" : "Reorder") { withAnimation { editing = editing == .active ? .inactive : .active } }.font(.cCaption) }
            } footer: {
                Text("Add notes, files and boards on the web or in the desktop app.")
            }
            AudienceSection(mode: $mode, targets: $targets)
            Section {
                Toggle("Required", isOn: $required)
                if required { LabeledContent("Due after") { TextField("Days", text: $dueDays).keyboardType(.numberPad).multilineTextAlignment(.trailing) } }
            }
        }
        .environment(\.editMode, $editing)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if changed { Button("Save") { Task { await save() } }.disabled(!valid || busy) } else { Button("Publish") { publishing = true } }
            }
        }
        .sheet(isPresented: $publishing) { PublishPacketSheet(packetId: packetId) { await reload() } }
    }

    private func send(_ method: String, _ path: String, _ body: [String: Any]? = nil) async {
        do { try await model.client.call(method, "/api/packets/\(packetId)\(path)", body); error = nil } catch { self.error = error.localizedDescription }
    }

    private func save() async {
        busy = true
        defer { busy = false }
        await send("PATCH", "", [
            "title": title.trimmingCharacters(in: .whitespaces), "description": details.trimmingCharacters(in: .whitespacesAndNewlines), "kind": kind,
            "audience": ["mode": mode, "targets": mode == "all" ? [] : targets.map { ["kind": $0.kind, "id": $0.id] }] as [String: Any],
            "required": required, "dueDays": Int(dueDays).map { $0 as Any } ?? NSNull(),
        ])
        if error == nil { await reload() }
    }
}

/// Publishes a packet, with what's different since last time.
struct PublishPacketSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let packetId: String
    var published: () async -> Void = {}

    private struct Preview: Decodable {
        struct Problem: Decodable { let partId: String; let title: String; let reason: String }
        let version: Int
        let problems: [Problem]
        let changes: [PacketChange]
        let reordered: Bool
        let parts: Int
        let readers: Int
        let finished: Int
    }
    @State private var preview: Preview?
    @State private var note = ""
    @State private var again = false
    @State private var busy = false
    @State private var error: String?

    private var nothingNew: Bool { (preview?.version ?? 1) > 1 && preview?.changes.isEmpty == true && preview?.reordered == false }

    var body: some View {
        NavigationStack {
            Form {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                if let preview {
                    if !preview.problems.isEmpty {
                        Section("Fix these first") { ForEach(preview.problems, id: \.partId) { problem in VStack(alignment: .leading) { Text(problem.title).font(.cBody); Text(problem.reason).font(.cCaption).foregroundStyle(.secondary) } } }
                    } else if preview.parts == 0 { Text("Add something to read first.") }
                    else if nothingNew { Text("Nothing has changed since you last published.") }
                    else if preview.version == 1 { Text("\(preview.parts) part\(preview.parts == 1 ? "" : "s"), for \(preview.readers) \(preview.readers == 1 ? "person" : "people").") }
                    else {
                        Section { ForEach(preview.changes, id: \.self) { PacketChangeRow(change: $0) }; TextField("Say what changed, optional", text: $note, axis: .vertical) }
                        if preview.finished > 0 { Section { Toggle("Ask people to go through what changed", isOn: $again) } footer: { Text("\(preview.finished) already finished. Off, they stay finished.") } }
                    }
                } else if error == nil { ProgressView() }
            }
            .navigationTitle("Publish")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Publish") { Task { await publish() } }.disabled(busy || preview == nil || preview?.problems.isEmpty == false || preview?.parts == 0 || nothingNew) }
            }
            .task { do { preview = try await model.client.get("/api/packets/\(packetId)/publish", as: Preview.self) } catch { self.error = error.localizedDescription } }
        }
    }

    private func publish() async {
        busy = true
        defer { busy = false }
        do {
            try await model.client.call("POST", "/api/packets/\(packetId)/publish", ["note": note, "again": again])
            await published()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Who's done, who's partway and who's late.
struct PacketPeopleView: View {
    @Environment(AppModel.self) private var model
    let packetId: String
    @State private var said: String?

    private static let groups = [("late", "Late"), ("partway", "Partway"), ("waiting", "Not started"), ("done", "Done")]

    var body: some View {
        Loader(load: { try await model.client.get("/api/packets/\(packetId)/people", as: PacketTracking.self) }) { tracking, reload in
            let left = tracking.people.filter { $0.asked && $0.state != "done" }.count
            List {
                if let said { Text(said).font(.cFootnote).foregroundStyle(.secondary) }
                if tracking.people.isEmpty { EmptyNote(text: "Nobody has opened this yet") }
                ForEach(Self.groups, id: \.0) { state, label in
                    let people = tracking.people.filter { $0.state == state }
                    if !people.isEmpty {
                        Section("\(label) · \(people.count)") {
                            ForEach(people) { person in
                                HStack(spacing: 12) {
                                    Avatar(name: person.name, url: person.avatarUrl)
                                    VStack(alignment: .leading) {
                                        Text(person.name).font(.cBody)
                                        if let detail = detail(person, of: tracking.parts.count) { Text(detail).font(.cCaption).foregroundStyle(.secondary) }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .toolbar {
                if left > 0 { ToolbarItem(placement: .topBarTrailing) { Button("Remind \(left)") { Task { await remind(); await reload() } } } }
            }
        }
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func detail(_ person: PacketTracking.Person, of total: Int) -> String? {
        if let at = person.finishedAt { return Format.relative(at) }
        let progress = person.done.isEmpty ? nil : "\(person.done.count) of \(total)"
        return [progress, person.dueAt.map { "Due \(Format.due($0))" }].compactMap { $0 }.joined(separator: " · ").nonEmpty
    }

    private struct Sent: Decodable { let sent: Int }
    private func remind() async {
        do {
            let sent = try await model.client.call("POST", "/api/packets/\(packetId)/remind", [:], as: Sent.self).sent
            said = sent == 0 ? "They were reminded less than an hour ago." : "Reminded \(sent) \(sent == 1 ? "person" : "people")."
        } catch {
            said = error.localizedDescription
        }
    }
}
