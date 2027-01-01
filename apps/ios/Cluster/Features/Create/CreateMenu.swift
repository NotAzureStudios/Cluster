import SwiftUI

/// Everything the web's Create menu makes, from one button.
enum CreateKind: String, Identifiable, CaseIterable {
    case project, card, ticket, bug, event, timeline, schedule, meeting, build, whiteboard, packet

    var id: String { rawValue }

    var label: String {
        switch self {
        case .project: "Project"
        case .card: "Card"
        case .ticket: "Ticket"
        case .bug: "Bug"
        case .event: "Calendar event"
        case .timeline: "Timeline item"
        case .schedule: "Schedule block"
        case .meeting: "Planning session"
        case .build: "Build"
        case .whiteboard: "Whiteboard"
        case .packet: "Packet"
        }
    }

    var icon: String {
        switch self {
        case .project: "folder.badge.plus"
        case .card: "rectangle.on.rectangle"
        case .ticket: "ticket"
        case .bug: "ladybug"
        case .event: "calendar.badge.plus"
        case .timeline: "flag.pattern.checkered"
        case .schedule: "clock.badge"
        case .meeting: "person.3"
        case .build: "hammer"
        case .whiteboard: "scribble.variable"
        case .packet: "shippingbox"
        }
    }

    static let plan: [CreateKind] = [.project, .timeline, .whiteboard]
    static let coordinate: [CreateKind] = [.event, .schedule, .meeting, .packet]
    static let deliver: [CreateKind] = [.card, .ticket, .bug, .build]
}

/// The + button and the sheet for whatever was picked.
struct CreateMenuButton: View {
    /// Adds "Scan a label" at the top, for the screen that shows the scanner.
    var scan: (() -> Void)? = nil
    @State private var picked: CreateKind?
    @State private var making: SuiteKind?

    var body: some View {
        Menu {
            if let scan {
                Button("Scan a label", systemImage: "qrcode.viewfinder", action: scan)
            }
            Section("Write and make") { ForEach(SuiteKind.allCases) { kind in Button(kind.label, systemImage: kind.icon) { making = kind } } }
            Section("Plan") { buttons(CreateKind.plan) }
            Section("Coordinate") { buttons(CreateKind.coordinate) }
            Section("Deliver") { buttons(CreateKind.deliver) }
        } label: {
            Image(systemName: "plus")
        }
        .accessibilityLabel("Create")
        .sheet(item: $picked) { kind in CreateSheet(kind: kind) }
        .fullScreenCover(item: $making) { NewSuiteItemView(kind: $0) }
    }

    @ViewBuilder
    private func buttons(_ kinds: [CreateKind]) -> some View {
        ForEach(kinds) { kind in
            Button(kind.label, systemImage: kind.icon) { picked = kind }
        }
    }
}

struct CreateSheet: View {
    let kind: CreateKind

    var body: some View {
        switch kind {
        case .project: NewProjectView { _ in }
        case .card: NewCardView()
        case .ticket: NewTicketView(bug: false)
        case .bug: NewTicketView(bug: true)
        case .event: NewEventView { }
        case .timeline: TimelineItemEditor()
        case .schedule: ScheduleBlockEditor()
        case .meeting: ProjectFirst(title: "New planning session") { projectId in
            PlanningSessionEditor(projectId: projectId, session: nil) {}
        }
        case .build: ProjectFirst(title: "New build") { projectId in NewBuildView(projectId: projectId) }
        case .whiteboard: NewWhiteboardView()
        case .packet: NewPacketView()
        }
    }
}

// MARK: Where new work goes

/// Pick a project, then fill in what needs one.
struct ProjectFirst<Content: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let title: String
    @ViewBuilder let content: (String) -> Content
    @State private var picked: String?

    var body: some View {
        if let picked {
            content(picked)
        } else {
            NavigationStack {
                Loader(load: { try await model.client.get("/api/projects", as: [Project].self).filter { $0.archived != true } }) { projects, _ in
                    List(projects) { project in
                        Button(project.name) { picked = project.id }.tint(.primary)
                    }
                }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            }
        }
    }
}

/// A project, one of its boards and a column, chosen in that order.
struct BoardDestination: View {
    @Environment(AppModel.self) private var model
    @Binding var projectId: String
    @Binding var boardId: String
    @Binding var listId: String
    /// Leave out the done column, as tickets must start open.
    var openOnly = false

    @State private var projects: [Project] = []
    @State private var board: Board?

    var body: some View {
        Section {
            Picker("Project", selection: $projectId) {
                Text("Choose").tag("")
                ForEach(projects) { Text($0.name).tag($0.id) }
            }
            let boards = projects.first { $0.id == projectId }?.boards ?? []
            if !boards.isEmpty {
                Picker("Board", selection: $boardId) {
                    ForEach(boards) { Text($0.name).tag($0.id) }
                }
            }
            if let board {
                Picker("Column", selection: $listId) {
                    ForEach(board.openLists.filter { !openOnly || $0.isDone != true }) { Text($0.title).tag($0.id) }
                }
            }
        }
        .task {
            projects = ((try? await model.client.get("/api/projects", as: [Project].self)) ?? []).filter { $0.archived != true && !($0.boards ?? []).isEmpty }
            if projectId.isEmpty, let first = projects.first { projectId = first.id }
        }
        .onChange(of: projectId, initial: true) { _, id in
            let boards = projects.first { $0.id == id }?.boards ?? []
            if !boards.contains(where: { $0.id == boardId }) { boardId = boards.first?.id ?? "" }
        }
        .task(id: boardId) {
            guard !boardId.isEmpty else { board = nil; return }
            board = try? await model.client.get("/api/boards/\(boardId)", as: Board.self)
            let lists = board?.openLists.filter { !openOnly || $0.isDone != true } ?? []
            if !lists.contains(where: { $0.id == listId }) { listId = lists.first?.id ?? "" }
        }
    }
}

/// Everyone who can be given work, sorted by name.
@MainActor
enum Assignable {
    static func load(_ model: AppModel) async -> [Profile] {
        let everyone = (try? await model.client.get("/api/users", as: [Profile].self)) ?? []
        return everyone.filter { $0.archived != true && ($0.accountType ?? "employee") != "client" }
            .sorted { $0.name.localizedCompare($1.name) == .orderedAscending }
    }
}

// MARK: Cards

/// A new card with everything the web's Create form asks for.
struct NewCardView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var presetProjectId: String = ""

    @State private var projectId = ""
    @State private var boardId = ""
    @State private var listId = ""
    @State private var fields = CardFields()
    @State private var people: [Profile] = []
    @State private var busy = false
    @State private var error: String?
    @State private var created: String?

    var body: some View {
        NavigationStack {
            Form {
                Section { TextField("Card title", text: $fields.title, axis: .vertical).font(.cHeadline) }
                BoardDestination(projectId: $projectId, boardId: $boardId, listId: $listId)
                CardFieldsForm(fields: $fields, people: people)
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("New card")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Creating…" : "Create") { Task { await create() } }
                        .disabled(busy || fields.title.nonEmpty == nil || listId.isEmpty)
                }
            }
            .task {
                if projectId.isEmpty { projectId = presetProjectId }
                people = await Assignable.load(model)
            }
            .navigationDestination(item: $created) { id in
                // No way back to the filled-in form: Create again would make a second one.
                CardDetailView(cardId: id)
                    .navigationBarBackButtonHidden()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            }
            .clusterRoutes()
        }
    }

    private func create() async {
        busy = true
        error = nil
        defer { busy = false }
        var body = fields.payload(creating: true)
        body["listId"] = listId
        struct Created: Decodable { let id: String }
        do {
            created = try await model.client.call("POST", "/api/cards", body, as: Created.self).id
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// The parts of a card that the create and edit forms share.
struct CardFields {
    var title = ""
    var details = ""
    var priority = "medium"
    var hasStart = false
    var start = Date.now
    var hasDue = false
    var due = Calendar.current.date(byAdding: .day, value: 7, to: .now) ?? .now
    var assigneeId = ""
    var labels = ""
    var hasEstimate = false
    var estimate = 1
    var criteria = ""
    var link = ""

    func payload(creating: Bool) -> [String: Any] {
        let day = { (date: Date) in ClusterDate.string(Calendar.current.startOfDay(for: date).addingTimeInterval(12 * 3600)) }
        var body: [String: Any] = [
            "title": title.trimmingCharacters(in: .whitespacesAndNewlines),
            "description": details,
            "priority": priority,
            "labels": labels.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
        ]
        body["dueDate"] = hasDue ? day(due) as Any : NSNull()
        body["startDate"] = hasStart ? day(start) as Any : NSNull()
        body["assigneeId"] = assigneeId.isEmpty ? NSNull() : assigneeId as Any
        body["estimatePoints"] = hasEstimate ? estimate as Any : NSNull()
        body["completionCriteria"] = criteria.nonEmpty.map { $0 as Any } ?? NSNull()
        body["externalUrl"] = link.nonEmpty.map { $0 as Any } ?? NSNull()
        return body
    }
}

struct CardFieldsForm: View {
    @Binding var fields: CardFields
    let people: [Profile]
    var currentAssignee: Person? = nil

    var body: some View {
        Section {
            Picker("Priority", selection: $fields.priority) {
                Text("Low").tag("low")
                Text("Medium").tag("medium")
                Text("High").tag("high")
                Text("Urgent").tag("urgent")
            }
            Picker("Assignee", selection: $fields.assigneeId) {
                Text("Unassigned").tag("")
                ForEach(people) { Text($0.name).tag($0.id) }
                if let current = currentAssignee, !people.contains(where: { $0.id == current.id }) { Text(current.name).tag(current.id) }
            }
            Toggle("Start date", isOn: $fields.hasStart.animation())
            if fields.hasStart { DatePicker("Starts", selection: $fields.start, displayedComponents: .date) }
            Toggle("Due date", isOn: $fields.hasDue.animation())
            if fields.hasDue { DatePicker("Due", selection: $fields.due, displayedComponents: .date) }
            Toggle("Estimate", isOn: $fields.hasEstimate.animation())
            if fields.hasEstimate { Stepper("\(fields.estimate) point\(fields.estimate == 1 ? "" : "s")", value: $fields.estimate, in: 0...999) }
        }
        Section("Details") {
            TextField("Description", text: $fields.details, axis: .vertical).lineLimit(3...12)
            TextField("Labels, separated by commas", text: $fields.labels).textInputAutocapitalization(.never)
            TextField("Done when…", text: $fields.criteria, axis: .vertical).lineLimit(1...4)
            TextField("Link", text: $fields.link).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
        }
    }
}

// MARK: Tickets and bugs

/// A project ticket, or a bug with how to reproduce it, written the way the web writes them.
struct NewTicketView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let bug: Bool
    var presetProjectId: String = ""

    static let types = ["Task", "Feature", "Improvement", "Support", "Incident", "Security", "Access Request", "Infrastructure", "Build Issue", "Documentation", "Client Feedback", "Discussion"]

    @State private var projectId = ""
    @State private var boardId = ""
    @State private var listId = ""
    @State private var type = "Task"
    @State private var environment = ""
    @State private var steps = ""
    @State private var expected = ""
    @State private var actual = ""
    @State private var fields = CardFields()
    @State private var people: [Profile] = []
    @State private var busy = false
    @State private var error: String?
    @State private var created: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(bug ? "Bug title" : "Ticket title", text: $fields.title, axis: .vertical).font(.cHeadline)
                    if !bug {
                        Picker("Type", selection: $type) { ForEach(Self.types, id: \.self) { Text($0).tag($0) } }
                    }
                }
                BoardDestination(projectId: $projectId, boardId: $boardId, listId: $listId, openOnly: true)
                if bug {
                    Section("What happened") {
                        TextField("Where it happened, like build 1.4 on iPhone", text: $environment)
                        TextField("Steps to reproduce", text: $steps, axis: .vertical).lineLimit(3...10)
                        TextField("What you expected", text: $expected, axis: .vertical).lineLimit(1...6)
                        TextField("What happened instead", text: $actual, axis: .vertical).lineLimit(1...6)
                    }
                }
                CardFieldsForm(fields: $fields, people: people)
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle(bug ? "New bug" : "New ticket")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Creating…" : "Create") { Task { await create() } }
                        .disabled(busy || fields.title.nonEmpty == nil || listId.isEmpty)
                }
            }
            .task {
                if projectId.isEmpty { projectId = presetProjectId }
                people = await Assignable.load(model)
            }
            .navigationDestination(item: $created) { id in
                // No way back to the filled-in form: Create again would make a second one.
                CardDetailView(cardId: id)
                    .navigationBarBackButtonHidden()
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            }
            .clusterRoutes()
        }
    }

    private func create() async {
        busy = true
        error = nil
        defer { busy = false }
        let slug = type.lowercased().replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression).trimmingCharacters(in: CharacterSet(charactersIn: "-"))
        var labels = [bug ? "bug" : "ticket", bug ? "qa" : slug]
        for label in fields.labels.split(separator: ",").map({ $0.trimmingCharacters(in: .whitespaces) }) where !label.isEmpty && !labels.contains(label) {
            labels.append(label)
        }
        let description: String
        if bug {
            description = ["Type: Bug",
                           environment.nonEmpty.map { "Environment: \($0)" },
                           steps.nonEmpty.map { "Reproduction steps:\n\($0)" },
                           expected.nonEmpty.map { "Expected:\n\($0)" },
                           actual.nonEmpty.map { "Actual:\n\($0)" },
                           fields.details.nonEmpty].compactMap { $0 }.joined(separator: "\n\n")
        } else {
            description = ["Type: \(type)", fields.details.nonEmpty].compactMap { $0 }.joined(separator: "\n\n")
        }
        var body = fields.payload(creating: true)
        body["projectId"] = projectId
        body["boardId"] = boardId
        body["listId"] = listId
        body["description"] = description
        body["labels"] = labels
        // The ticket form takes these four; the rest go on with an edit after.
        var follow: [String: Any] = [:]
        for key in ["startDate", "estimatePoints", "completionCriteria", "externalUrl"] {
            if let value = body.removeValue(forKey: key), !(value is NSNull) { follow[key] = value }
        }
        struct Created: Decodable { let id: String }
        do {
            let ticket = try await model.client.call("POST", "/api/tickets", body, as: Created.self)
            if !follow.isEmpty { try? await model.client.call("PATCH", "/api/cards/\(ticket.id)", follow) }
            created = ticket.id
        } catch {
            self.error = error.localizedDescription
        }
    }
}

// MARK: Project settings

private struct ProjectSettingsData: Decodable {
    let id: String
    let name: String
    let description: String?
    let objective: String?
    let clientName: String?
    let status: String?
    let priority: String?
    let startDate: Date?
    let targetDate: Date?
    let color: String?
    let tags: [String]?
    let healthNote: String?
    let revision: Int?

    private enum Keys: String, CodingKey { case id, name, description, objective, clientName, status, priority, startDate, targetDate, color, tags, healthNote, revision }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        description = try? c.decodeIfPresent(String.self, forKey: .description)
        objective = try? c.decodeIfPresent(String.self, forKey: .objective)
        clientName = try? c.decodeIfPresent(String.self, forKey: .clientName)
        status = try? c.decodeIfPresent(String.self, forKey: .status)
        priority = try? c.decodeIfPresent(String.self, forKey: .priority)
        startDate = try? c.decodeIfPresent(Date.self, forKey: .startDate)
        targetDate = try? c.decodeIfPresent(Date.self, forKey: .targetDate)
        color = try? c.decodeIfPresent(String.self, forKey: .color)
        healthNote = try? c.decodeIfPresent(String.self, forKey: .healthNote)
        revision = try? c.decodeIfPresent(Int.self, forKey: .revision)
        // Older servers send tags as a JSON string.
        if let list = try? c.decodeIfPresent([String].self, forKey: .tags) {
            tags = list
        } else if let text = try? c.decodeIfPresent(String.self, forKey: .tags), let data = text.data(using: .utf8) {
            tags = (try? JSONDecoder().decode([String].self, from: data)) ?? []
        } else {
            tags = nil
        }
    }
}

/// A project's name, status, dates, color and notes.
struct ProjectSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let projectId: String
    let saved: () async -> Void

    @State private var loaded: ProjectSettingsData?
    @State private var name = ""
    @State private var details = ""
    @State private var objective = ""
    @State private var client = ""
    @State private var status = "active"
    @State private var priority = "medium"
    @State private var hasStart = false
    @State private var start = Date.now
    @State private var hasTarget = false
    @State private var target = Date.now
    @State private var color = NewProjectView.colors[0]
    @State private var tags = ""
    @State private var health = ""
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingArchive = false

    private static let statuses = [("active", "Active"), ("on_hold", "On hold"), ("paused", "Paused"), ("completed", "Completed"), ("cancelled", "Cancelled")]

    var body: some View {
        NavigationStack {
            Form {
                if loaded == nil && error == nil {
                    ProgressView()
                } else {
                    Section {
                        TextField("Project name", text: $name).font(.cHeadline)
                        TextField("Description", text: $details, axis: .vertical).lineLimit(2...8)
                        TextField("Goal", text: $objective, axis: .vertical).lineLimit(1...4)
                        TextField("Client", text: $client)
                    }
                    Section {
                        Picker("Status", selection: $status) { ForEach(Self.statuses, id: \.0) { Text($0.1).tag($0.0) } }
                        Picker("Priority", selection: $priority) {
                            Text("Low").tag("low")
                            Text("Medium").tag("medium")
                            Text("High").tag("high")
                            Text("Urgent").tag("urgent")
                        }
                        Toggle("Start date", isOn: $hasStart.animation())
                        if hasStart { DatePicker("Starts", selection: $start, displayedComponents: .date) }
                        Toggle("Target date", isOn: $hasTarget.animation())
                        if hasTarget { DatePicker("Target", selection: $target, displayedComponents: .date) }
                    }
                    Section("Color") {
                        HStack(spacing: 0) {
                            ForEach(NewProjectView.colors, id: \.self) { hex in
                                Button { color = hex } label: {
                                    Circle().fill(Color(hex: hex) ?? .clusterAccent).frame(width: 26, height: 26)
                                        .overlay { if color.lowercased() == hex { Image(systemName: "checkmark").font(.caption.bold()).foregroundStyle(.white) } }
                                        .frame(maxWidth: .infinity)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    Section("Notes") {
                        TextField("Tags, separated by commas", text: $tags).textInputAutocapitalization(.never)
                        TextField("How it's going", text: $health, axis: .vertical).lineLimit(1...4)
                    }
                    Section {
                        Button("Archive project", role: .destructive) { confirmingArchive = true }
                    }
                }
                if let error { Section { Text(error).font(.cFootnote).foregroundStyle(.red) } }
            }
            .clusterScreen()
            .navigationTitle("Project settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? "Saving…" : "Save") { Task { await save([:]) } }.disabled(busy || loaded == nil || name.nonEmpty == nil)
                }
            }
            .task { await load() }
            .confirmationDialog("Archive \(name)?", isPresented: $confirmingArchive, titleVisibility: .visible) {
                Button("Archive", role: .destructive) { Task { await save(["archived": true]) } }
            } message: {
                Text("It leaves the project list for everyone. An admin can bring it back on the web.")
            }
        }
    }

    private func load() async {
        do {
            guard let project = try await model.client.get("/api/projects", as: [ProjectSettingsData].self).first(where: { $0.id == projectId }) else {
                error = "This project couldn't be found."
                return
            }
            loaded = project
            name = project.name
            details = project.description ?? ""
            objective = project.objective ?? ""
            client = project.clientName ?? ""
            status = project.status ?? "active"
            priority = project.priority ?? "medium"
            hasStart = project.startDate != nil
            start = project.startDate.map(ClusterDate.calendarDay) ?? .now
            hasTarget = project.targetDate != nil
            target = project.targetDate.map(ClusterDate.calendarDay) ?? Calendar.current.date(byAdding: .month, value: 1, to: .now) ?? .now
            color = project.color ?? NewProjectView.colors[0]
            tags = (project.tags ?? []).joined(separator: ", ")
            health = project.healthNote ?? ""
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func save(_ extra: [String: Any]) async {
        busy = true
        error = nil
        defer { busy = false }
        var body: [String: Any] = extra
        if extra.isEmpty {
            body = [
                "name": name.trimmingCharacters(in: .whitespaces), "description": details, "objective": objective, "clientName": client,
                "status": status, "priority": priority, "color": color.lowercased(), "healthNote": health,
                "tags": tags.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty },
            ]
            body["startDate"] = hasStart ? Delivery.iso(Calendar.current.startOfDay(for: start)) as Any : NSNull()
            body["targetDate"] = hasTarget ? Delivery.iso(Calendar.current.startOfDay(for: target)) as Any : NSNull()
        }
        if let revision = loaded?.revision { body["expectedRevision"] = revision }
        do {
            try await model.client.call("PATCH", "/api/projects/\(projectId)", body)
            await saved()
            dismiss()
        } catch let failure as APIError where failure.status == 409 {
            error = "Someone else changed this project. Close and reopen settings, then try again."
        } catch {
            self.error = error.localizedDescription
        }
    }
}
