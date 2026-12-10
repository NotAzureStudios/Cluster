import SwiftUI

/// Starts a project with its board and Library folder, led by you unless you pick someone.
struct NewProjectView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let created: (Project) -> Void

    private struct ProjectType: Decodable, Identifiable, Hashable { let id: String; let label: String; let starterBoardName: String? }
    private struct Types: Decodable { let types: [ProjectType] }
    static let colors = ["#57c1ff", "#7aa8ff", "#a78bfa", "#f472b6", "#f87171", "#fb923c", "#facc15", "#4ade80", "#2dd4bf", "#94a3b8"]

    @State private var name = ""
    @State private var description = ""
    @State private var types: [ProjectType] = []
    @State private var type = "general"
    @State private var color = colors[0]
    @State private var hasTarget = false
    @State private var target = Calendar.current.date(byAdding: .month, value: 1, to: .now) ?? .now
    @State private var lead: Profile?
    @State private var people: [Profile] = []
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Project name", text: $name).font(.cHeadline)
                    TextField("Description", text: $description, axis: .vertical).lineLimit(2...6)
                }
                Section {
                    if !types.isEmpty {
                        Picker("Type", selection: $type) { ForEach(types) { Text($0.label).tag($0.id) } }
                    }
                    Picker("Lead", selection: $lead) {
                        ForEach(people) { Text($0.name).tag(Optional($0)) }
                    }
                    Toggle("Target date", isOn: $hasTarget.animation())
                    if hasTarget { DatePicker("Target", selection: $target, displayedComponents: .date) }
                }
                Section("Color") {
                    HStack(spacing: 0) {
                        ForEach(Self.colors, id: \.self) { hex in
                            Button { color = hex } label: {
                                Circle().fill(Color(hex: hex) ?? .clusterAccent)
                                    .frame(width: 26, height: 26)
                                    .overlay { if color == hex { Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.white) } }
                                    .frame(maxWidth: .infinity)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(hex)
                            .accessibilityAddTraits(color == hex ? .isSelected : [])
                        }
                    }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("New project")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Creating…" : "Create") { Task { await create() } }
                        .disabled(name.nonEmpty == nil || lead == nil || busy)
                }
            }
            .task { await load() }
        }
    }

    private func load() async {
        async let fetchedTypes = try? model.client.get("/api/project-types", as: Types.self).types
        async let fetchedPeople = try? model.client.get("/api/users", as: [Profile].self)
        types = await fetchedTypes ?? []
        people = (await fetchedPeople ?? []).filter { $0.archived != true && $0.accountType != "client" }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        lead = people.first { $0.id == model.user?.id } ?? people.first
        if !types.contains(where: { $0.id == type }), let first = types.first { type = first.id }
    }

    private func create() async {
        guard let name = name.nonEmpty, let lead else { return }
        busy = true
        defer { busy = false }
        var body: [String: Any] = [
            "name": name, "projectType": type, "status": "active", "color": color, "memberIds": [lead.id],
            "createDefaultBoard": true, "boardName": types.first { $0.id == type }?.starterBoardName ?? "Project Delivery",
            "createLibraryFolder": true,
        ]
        if let text = description.nonEmpty { body["description"] = text }
        if hasTarget { body["targetDate"] = ClusterDate.string(Calendar.current.startOfDay(for: target)) }
        do {
            let project = try await model.client.call("POST", "/api/projects", body, as: Project.self)
            dismiss()
            created(project)
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Adds a calendar event or meeting.
struct NewEventView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let created: () -> Void

    init(day: Date = .now, created: @escaping () -> Void) {
        self.created = created
        let calendar = Calendar.current
        let hour = min(calendar.component(.hour, from: .now) + 1, 23)
        let start = calendar.date(bySettingHour: hour, minute: 0, second: 0, of: day) ?? day
        _starts = State(initialValue: start)
        _ends = State(initialValue: start.addingTimeInterval(3600))
    }

    static let types = ["meeting", "review", "deadline", "release", "milestone", "focus", "client", "production", "publishing", "other"]
    static let visibilities = [("participants", "Invited people"), ("project", "Project members"), ("studio", "Whole studio"), ("private", "Only me")]
    static let reminders: [(Int?, String)] = [(nil, "None"), (0, "At start"), (10, "10 minutes before"), (30, "30 minutes before"), (60, "1 hour before"), (1440, "1 day before")]

    @State private var title = ""
    @State private var type = "meeting"
    @State private var allDay = false
    @State private var starts: Date
    @State private var ends: Date
    @State private var location = ""
    @State private var project: Project?
    @State private var projects: [Project] = []
    @State private var people: [Profile] = []
    @State private var invited: Set<String> = []
    @State private var visibility = "participants"
    @State private var reminder: Int? = 10
    @State private var notes = ""
    @State private var busy = false
    @State private var error: String?
    @State private var conflict: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title).font(.cHeadline)
                    Picker("Type", selection: $type) { ForEach(Self.types, id: \.self) { Text($0.capitalized).tag($0) } }
                    TextField("Location or link", text: $location)
                }
                Section {
                    Toggle("All day", isOn: $allDay.animation())
                    DatePicker("Starts", selection: $starts, displayedComponents: allDay ? .date : [.date, .hourAndMinute])
                    DatePicker("Ends", selection: $ends, in: starts..., displayedComponents: allDay ? .date : [.date, .hourAndMinute])
                }
                Section {
                    Picker("Project", selection: $project) {
                        Text("None").tag(Project?.none)
                        ForEach(projects) { Text($0.name).tag(Optional($0)) }
                    }
                    NavigationLink {
                        PeoplePicker(people: people.filter { $0.id != model.user?.id }, selected: $invited)
                    } label: {
                        LabeledContent("People", value: invited.isEmpty ? "None" : "\(invited.count)")
                    }
                    Picker("Visible to", selection: $visibility) { ForEach(Self.visibilities, id: \.0) { Text($0.1).tag($0.0) } }
                    Picker("Reminder", selection: $reminder) { ForEach(Self.reminders, id: \.1) { Text($0.1).tag($0.0) } }
                }
                Section { TextField("Notes", text: $notes, axis: .vertical).lineLimit(3...8) }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("New event")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Add") { Task { await save(allowConflicts: false) } }
                        .disabled(title.nonEmpty == nil || busy)
                }
            }
            .onChange(of: starts) { old, new in
                // Keep the length when the start moves.
                ends = max(new, ends.addingTimeInterval(new.timeIntervalSince(old)))
            }
            .confirmationDialog("Scheduling conflict", isPresented: Binding(get: { conflict != nil }, set: { if !$0 { conflict = nil } }), titleVisibility: .visible) {
                Button("Add anyway") { Task { await save(allowConflicts: true) } }
            } message: {
                Text(conflict ?? "")
            }
            .task { await load() }
        }
    }

    private func load() async {
        async let fetchedProjects = try? model.client.get("/api/projects", as: [Project].self)
        async let fetchedPeople = try? model.client.get("/api/users", as: [Profile].self)
        projects = (await fetchedProjects ?? []).filter { $0.archived != true }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
        people = (await fetchedPeople ?? []).filter { $0.archived != true }.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
    }

    private func save(allowConflicts: Bool) async {
        guard let title = title.nonEmpty else { return }
        busy = true
        defer { busy = false }
        let calendar = Calendar.current
        let start = allDay ? calendar.startOfDay(for: starts) : starts
        let end = allDay ? calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: ends)) ?? ends : ends
        let meeting = type == "meeting" && !allDay
        var body: [String: Any] = [
            "title": title, "eventType": type, "allDay": allDay,
            "startsAt": ClusterDate.string(start), "endsAt": ClusterDate.string(end),
            "timezone": TimeZone.current.identifier, "visibility": visibility == "project" && project == nil ? "studio" : visibility,
            "attendeeIds": Array(invited), "reminderAudience": invited.isEmpty ? "owner" : "participants",
            "projectId": project.map { $0.id as Any } ?? NSNull(), "reminderMinutes": reminder.map { $0 as Any } ?? NSNull(),
        ]
        if let place = location.nonEmpty { body["location"] = place }
        if let text = notes.nonEmpty { body["notes"] = text }
        if meeting { body["meeting"] = ["agenda": NSNull(), "resources": [Any](), "allowConflicts": allowConflicts] }
        do {
            try await model.client.call("POST", "/api/calendar/events", body)
            dismiss()
            created()
        } catch let failure as APIError where failure.code == "MEETING_SCHEDULER_CONFLICT" && !allowConflicts {
            conflict = failure.message
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Picks any number of people, searchable.
struct PeoplePicker: View {
    let people: [Profile]
    @Binding var selected: Set<String>
    @State private var query = ""

    var body: some View {
        let shown = query.nonEmpty.map { term in people.filter { $0.name.localizedCaseInsensitiveContains(term) } } ?? people
        List(shown) { person in
            Button {
                if selected.contains(person.id) { selected.remove(person.id) } else { selected.insert(person.id) }
            } label: {
                HStack(spacing: 12) {
                    Avatar(name: person.name, url: person.avatarUrl, accent: person.personalAccentColor, size: 30)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(person.name).font(.cBody).foregroundStyle(.primary)
                        if !person.role.isEmpty { Text(person.role).font(.cCaption).foregroundStyle(.secondary) }
                    }
                    Spacer()
                    if selected.contains(person.id) { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent).fontWeight(.semibold) }
                }
            }
            .accessibilityAddTraits(selected.contains(person.id) ? .isSelected : [])
        }
        .clusterScreen()
        .searchable(text: $query, prompt: "Search people")
        .navigationTitle("People")
        .navigationBarTitleDisplayMode(.inline)
    }
}
