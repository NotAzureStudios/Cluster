import SwiftUI

// MARK: Timeline items

/// Make, change or delete a timeline item, like a milestone or a deadline.
struct TimelineItemEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// The item to change, or nil for a new one.
    var itemId: String? = nil
    var presetProjectId: String? = nil
    var saved: () async -> Void = {}

    static let types = [("milestone", "Milestone"), ("deadline", "Deadline"), ("release", "Release"), ("playtest", "Playtest"), ("meeting", "Meeting"), ("note", "Note")]

    @State private var projects: [Project] = []
    @State private var projectId = ""
    @State private var title = ""
    @State private var details = ""
    @State private var type = "milestone"
    @State private var starts = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: .now.addingTimeInterval(86_400)) ?? .now
    @State private var hasEnd = false
    @State private var ends = Date.now.addingTimeInterval(2 * 86_400)
    @State private var color = NewProjectView.colors[0]
    @State private var link = ""
    @State private var revision: Int?
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingDelete = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title).font(.cHeadline)
                    Picker("Kind", selection: $type) { ForEach(Self.types, id: \.0) { Text($0.1).tag($0.0) } }
                    Picker("Project", selection: $projectId) {
                        Text("Whole studio").tag("")
                        ForEach(projects) { Text($0.name).tag($0.id) }
                    }
                }
                Section {
                    DatePicker("Starts", selection: $starts)
                    Toggle("Ends later", isOn: $hasEnd.animation())
                    if hasEnd { DatePicker("Ends", selection: $ends, in: starts...) }
                }
                Section("Color") { ColorRow(color: $color) }
                Section {
                    TextField("Notes", text: $details, axis: .vertical).lineLimit(2...8)
                    TextField("Link", text: $link).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                if itemId != nil {
                    Section { Button("Delete", role: .destructive) { confirmingDelete = true } }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .disabled(!loaded)
            .clusterScreen()
            .navigationTitle(itemId == nil ? "New timeline item" : "Edit timeline item")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(busy || !loaded || title.nonEmpty == nil)
                }
            }
            .task { await load() }
            .confirmationDialog("Delete \(title)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
    }

    private func load() async {
        projects = ((try? await model.client.get("/api/projects", as: [Project].self)) ?? []).filter { $0.archived != true }
        if let itemId, let raw = try? await model.client.json("/api/timeline/items/\(itemId)") {
            title = raw["title"] as? String ?? ""
            details = raw["description"] as? String ?? ""
            type = raw["type"] as? String ?? "milestone"
            projectId = raw["projectId"] as? String ?? ""
            if let text = raw["startsAt"] as? String, let date = ClusterDate.parse(text) { starts = date }
            if let text = raw["endsAt"] as? String, let date = ClusterDate.parse(text) { hasEnd = true; ends = date }
            color = raw["color"] as? String ?? color
            link = raw["externalUrl"] as? String ?? ""
            revision = (raw["revision"] as? NSNumber)?.intValue
        } else if projectId.isEmpty {
            projectId = presetProjectId ?? ""
        }
        loaded = true
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        var body: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespaces), "type": type, "startsAt": ClusterDate.string(starts), "color": color,
        ]
        body["projectId"] = projectId.isEmpty ? NSNull() : projectId as Any
        body["description"] = details.nonEmpty.map { $0 as Any } ?? NSNull()
        body["endsAt"] = hasEnd ? ClusterDate.string(max(ends, starts)) as Any : NSNull()
        body["externalUrl"] = link.nonEmpty.map { $0 as Any } ?? NSNull()
        do {
            if let itemId {
                if let revision { body["expectedRevision"] = revision }
                try await model.client.call("PUT", "/api/timeline/items/\(itemId)", body)
            } else {
                try await model.client.call("POST", "/api/timeline/items", body)
            }
            await saved()
            dismiss()
        } catch let failure as APIError where failure.status == 409 {
            error = "Someone else changed this item. Close and reopen it, then try again."
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        guard let itemId else { return }
        do {
            var body: [String: Any] = [:]
            if let revision { body["expectedRevision"] = revision }
            try await model.client.call("DELETE", "/api/timeline/items/\(itemId)", body)
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The studio's color choices in one row.
struct ColorRow: View {
    @Binding var color: String

    var body: some View {
        HStack(spacing: 0) {
            ForEach(NewProjectView.colors, id: \.self) { hex in
                Button { color = hex } label: {
                    Circle().fill(Color(hex: hex) ?? .clusterAccent).frame(width: 26, height: 26)
                        .overlay { if color.lowercased() == hex { Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.white) } }
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(hex)
            }
        }
    }
}

// MARK: Schedule blocks

/// Make, change or delete a block on someone's schedule: work, focus, a meeting, availability, time off or time away.
struct ScheduleBlockEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var blockId: String? = nil
    var saved: () async -> Void = {}

    static let types = [("work", "Work"), ("focus", "Focus"), ("meeting", "Meeting"), ("availability", "Available"), ("time-off", "Time off"), ("unavailable", "Away")]
    static let kinds = [("standard", "Standard"), ("shoot", "Shoot"), ("review", "Review"), ("release", "Release"), ("delivery", "Delivery"), ("maintenance", "Maintenance")]
    static let statuses = [("tentative", "Tentative"), ("confirmed", "Confirmed"), ("cancelled", "Cancelled")]

    @State private var projects: [Project] = []
    @State private var people: [Profile] = []
    @State private var resources: [ScheduleResource] = []
    @State private var title = ""
    @State private var details = ""
    @State private var type = "work"
    @State private var kind = "standard"
    @State private var status = "confirmed"
    @State private var ownerId = ""
    @State private var projectId = ""
    @State private var participants: Set<String> = []
    @State private var rooms: Set<String> = []
    @State private var starts = Calendar.current.date(bySettingHour: 9, minute: 0, second: 0, of: .now.addingTimeInterval(86_400)) ?? .now
    @State private var ends = Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: .now.addingTimeInterval(86_400)) ?? .now
    @State private var repeats = false
    @State private var frequency = "weekly"
    @State private var occurrences = 4
    @State private var color = NewProjectView.colors[0]
    @State private var revision: Int?
    @State private var loaded = false
    @State private var busy = false
    @State private var error: String?
    @State private var conflict: String?
    @State private var info: String?
    @State private var confirmingDelete = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title).font(.cHeadline)
                    Picker("Kind", selection: $type) { ForEach(Self.types, id: \.0) { Text($0.1).tag($0.0) } }
                    Picker("Whose schedule", selection: $ownerId) {
                        ForEach(people) { Text($0.name).tag($0.id) }
                    }
                    Picker("Project", selection: $projectId) {
                        Text("None").tag("")
                        ForEach(projects) { Text($0.name).tag($0.id) }
                    }
                }
                Section {
                    DatePicker("Starts", selection: $starts)
                    DatePicker("Ends", selection: $ends, in: starts...)
                    if blockId == nil {
                        Toggle("Repeats", isOn: $repeats.animation())
                        if repeats {
                            Picker("Every", selection: $frequency) { Text("Day").tag("daily"); Text("Week").tag("weekly") }
                            Stepper("\(occurrences) times", value: $occurrences, in: 2...12)
                        }
                    }
                } footer: {
                    if type == "time-off" { Text("Time off can need a manager's approval. Requests can cover up to 7 days.") }
                }
                Section {
                    Picker("Window", selection: $kind) { ForEach(Self.kinds, id: \.0) { Text($0.1).tag($0.0) } }
                    Picker("Status", selection: $status) { ForEach(Self.statuses, id: \.0) { Text($0.1).tag($0.0) } }
                    NavigationLink {
                        MultiPick(title: "People", items: people.map { ($0.id, $0.name, $0.role.nonEmpty) }, selection: $participants)
                    } label: { LabeledContent("Also on it", value: participants.isEmpty ? "No one" : "\(participants.count)") }
                    if !resources.isEmpty {
                        NavigationLink {
                            MultiPick(title: "Rooms and equipment", items: resources.map { ($0.id, $0.name, $0.location) }, selection: $rooms)
                        } label: { LabeledContent("Rooms and equipment", value: rooms.isEmpty ? "None" : "\(rooms.count)") }
                    }
                }
                Section("Color") { ColorRow(color: $color) }
                Section { TextField("Notes", text: $details, axis: .vertical).lineLimit(2...6) }
                if blockId != nil {
                    Section { Button("Delete", role: .destructive) { confirmingDelete = true } }
                }
                if let info { Section { Text(info).font(.cFootnote).foregroundStyle(.secondary) } }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .disabled(!loaded)
            .clusterScreen()
            .navigationTitle(blockId == nil ? "New schedule block" : "Edit schedule block")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save(allowConflicts: false) } }.disabled(busy || !loaded || title.nonEmpty == nil || ends <= starts)
                }
            }
            .task { await load() }
            .onChange(of: starts) { old, new in ends = max(new.addingTimeInterval(900), ends.addingTimeInterval(new.timeIntervalSince(old))) }
            .confirmationDialog("Scheduling conflict", isPresented: Binding(get: { conflict != nil }, set: { if !$0 { conflict = nil } }), titleVisibility: .visible) {
                Button("Save anyway") { Task { await save(allowConflicts: true) } }
            } message: { Text(conflict ?? "") }
            .confirmationDialog("Delete \(title)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
    }

    private func load() async {
        async let list = try? model.client.get("/api/projects", as: [Project].self)
        async let everyone = Assignable.load(model)
        async let rooms = try? model.client.get("/api/schedule/resources", as: [ScheduleResource].self)
        projects = (await list ?? []).filter { $0.archived != true }
        people = await everyone
        resources = (await rooms ?? []).filter { $0.status != "retired" }
        ownerId = model.user?.id ?? ""
        if let blockId, let raw = try? await model.client.json("/api/schedule/blocks/\(blockId)") {
            let block = (raw["block"] as? [String: Any]) ?? raw
            title = block["title"] as? String ?? ""
            details = block["description"] as? String ?? ""
            type = block["type"] as? String ?? "work"
            kind = block["windowKind"] as? String ?? "standard"
            status = block["status"] as? String ?? "confirmed"
            ownerId = block["userId"] as? String ?? ownerId
            projectId = block["projectId"] as? String ?? ""
            color = block["color"] as? String ?? color
            participants = Set(block["participantIds"] as? [String] ?? [])
            self.rooms = Set(((block["resources"] as? [[String: Any]]) ?? (block["resourceReservations"] as? [[String: Any]]) ?? []).compactMap { $0["resourceId"] as? String })
            if let text = block["startsAt"] as? String, let date = ClusterDate.parse(text) { starts = date }
            if let text = block["endsAt"] as? String, let date = ClusterDate.parse(text) { ends = date }
            revision = (block["revision"] as? NSNumber)?.intValue
        }
        if !people.contains(where: { $0.id == ownerId }), let me = model.user?.id { ownerId = me }
        loaded = true
    }

    private func save(allowConflicts: Bool) async {
        busy = true
        error = nil
        info = nil
        defer { busy = false }
        var body: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespaces), "startsAt": ClusterDate.string(starts), "endsAt": ClusterDate.string(ends),
            "type": type, "windowKind": kind, "status": status, "color": color, "allowConflicts": allowConflicts,
            "participantIds": Array(participants), "resources": rooms.map { ["resourceId": $0, "quantity": 1] },
            "timezone": TimeZone.current.identifier,
        ]
        body["userId"] = ownerId.isEmpty ? NSNull() : ownerId as Any
        body["projectId"] = projectId.isEmpty ? NSNull() : projectId as Any
        body["description"] = details.nonEmpty.map { $0 as Any } ?? NSNull()
        if blockId == nil && repeats { body["recurrence"] = ["frequency": frequency, "occurrences": occurrences] }
        struct Result: Decodable { let pendingApproval: Bool? }
        do {
            let result: Result
            if let blockId {
                if let revision { body["expectedRevision"] = revision }
                result = try await model.client.call("PUT", "/api/schedule/blocks/\(blockId)", body, as: Result.self)
            } else {
                result = try await model.client.call("POST", "/api/schedule/blocks", body, as: Result.self)
            }
            await saved()
            if result.pendingApproval == true {
                info = "Sent for approval. It shows on the schedule once a manager approves it."
            } else {
                dismiss()
            }
        } catch let failure as APIError where failure.status == 409 && !allowConflicts && failure.code != "REVISION_CONFLICT" {
            conflict = failure.message
        } catch let failure as APIError where failure.code == "REVISION_CONFLICT" {
            error = "Someone else changed this block. Close and reopen it, then try again."
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        guard let blockId else { return }
        do {
            try await model.client.call("DELETE", "/api/schedule/blocks/\(blockId)")
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Planning sessions

struct PlanningSession: Identifiable {
    let id: String
    let revision: Int?
    let name: String
    let goal: String
    let start: String
    let end: String
    let capacity: String
    let status: String
    let createdAt: String?

    var statusLabel: String {
        switch status {
        case "active": "Active"
        case "review": "In review"
        case "closed": "Closed"
        default: "Planned"
        }
    }
}

private struct WorkflowRecords: Decodable {
    struct Record: Decodable { let entityId: String?; let revision: Int?; let payload: [String: JSONValue]? }
    let records: [Record]
}

/// A project's planning sessions, the web's "Meeting" in Create: a named stretch with a goal, dates and capacity.
struct PlanningSessionsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    @State private var editing: PlanningSession?
    @State private var creating = false

    var body: some View {
        Loader(load: load) { sessions, reload in
            List {
                if sessions.isEmpty { EmptyNote(text: "No planning sessions yet") }
                ForEach(sessions) { session in
                    Button { editing = session } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(session.name).font(.cBody).foregroundStyle(.primary)
                                Text("\(session.start) to \(session.end)" + (session.goal.isEmpty ? "" : " · \(session.goal)"))
                                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 0)
                            Pill(text: session.statusLabel, color: session.status == "active" ? .green : .secondary)
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("New planning session", systemImage: "plus") { creating = true }
                }
            }
            .sheet(item: $editing) { session in PlanningSessionEditor(projectId: projectId, session: session) { await reload() } }
            .sheet(isPresented: $creating) { PlanningSessionEditor(projectId: projectId, session: nil) { await reload() } }
        }
        .navigationTitle("Planning sessions")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> [PlanningSession] {
        let list = try await model.client.get("/api/projects/\(projectId)/workflows/meeting", as: WorkflowRecords.self)
        return list.records.compactMap { record in
            guard let payload = record.payload, let id = payload["id"]?.string ?? record.entityId else { return nil }
            return PlanningSession(id: id, revision: record.revision, name: payload["name"]?.string ?? "Untitled", goal: payload["goal"]?.string ?? "",
                                   start: payload["start"]?.string ?? "", end: payload["end"]?.string ?? "", capacity: payload["capacity"]?.string ?? "40",
                                   status: payload["status"]?.string ?? "planned", createdAt: payload["createdAt"]?.string)
        }
        .sorted { $0.start > $1.start }
    }
}

struct PlanningSessionEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectId: String
    let session: PlanningSession?
    let saved: () async -> Void

    @State private var name = ""
    @State private var goal = ""
    @State private var start = Date.now
    @State private var end = Date.now.addingTimeInterval(14 * 86_400)
    @State private var capacity = 40
    @State private var status = "planned"
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingDelete = false

    private static let day: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "yyyy-MM-dd"
        formatter.locale = Locale(identifier: "en_US_POSIX")
        return formatter
    }()

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name).font(.cHeadline)
                    TextField("Goal or outcome", text: $goal, axis: .vertical).lineLimit(2...6)
                }
                Section {
                    DatePicker("Starts", selection: $start, displayedComponents: .date)
                    DatePicker("Ends", selection: $end, in: start..., displayedComponents: .date)
                    Stepper("Capacity: \(capacity) points", value: $capacity, in: 0...999, step: 5)
                    Picker("Status", selection: $status) {
                        Text("Planned").tag("planned")
                        Text("Active").tag("active")
                        Text("In review").tag("review")
                        Text("Closed").tag("closed")
                    }
                }
                if session != nil {
                    Section { Button("Delete", role: .destructive) { confirmingDelete = true } }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle(session == nil ? "New planning session" : "Edit planning session")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save() } }.disabled(busy || name.nonEmpty == nil)
                }
            }
            .onAppear {
                guard let session else { return }
                name = session.name
                goal = session.goal
                start = Self.day.date(from: session.start) ?? start
                end = Self.day.date(from: session.end) ?? end
                capacity = Int(session.capacity) ?? 40
                status = session.status
            }
            .confirmationDialog("Delete \(name)?", isPresented: $confirmingDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { Task { await delete() } }
            }
        }
    }

    private func save() async {
        busy = true
        error = nil
        defer { busy = false }
        let id = session?.id ?? Delivery.newId("meeting")
        let payload: [String: Any] = [
            "id": id, "projectId": projectId, "name": name.trimmingCharacters(in: .whitespaces), "goal": goal,
            "start": Self.day.string(from: start), "end": Self.day.string(from: end), "capacity": String(capacity), "status": status,
            "createdAt": session?.createdAt ?? Delivery.iso(.now),
        ]
        var body: [String: Any] = ["payload": payload]
        if let revision = session?.revision { body["expectedRevision"] = revision }
        do {
            try await model.client.call("PUT", "/api/projects/\(projectId)/workflows/meeting/\(id)", body)
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func delete() async {
        guard let session else { return }
        do {
            let query = session.revision.map { "?expectedRevision=\($0)" } ?? ""
            try await model.client.call("DELETE", "/api/projects/\(projectId)/workflows/meeting/\(session.id)\(query)")
            await saved()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
