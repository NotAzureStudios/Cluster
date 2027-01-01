import SwiftUI

struct ProjectsView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var path = SplitPath()
    @State private var creating = false
    @State private var version = 0

    var body: some View {
        SplitStack(path: $path, nothing: "No project open", symbol: "folder") {
            // Channels loads with the projects: a separate task could be cancelled while the tab settles.
            Loader(load: {
                async let channels = try? model.client.get("/api/youtube/overview", as: ChannelOverview.self)
                let projects = try await model.client.get("/api/projects", as: [Project].self).filter { $0.archived != true }
                let overview = await channels
                return (projects: projects, channels: overview?.channels.count)
            }) { loaded, _ in
                let projects = loaded.projects, channels = loaded.channels
                let shown = query.nonEmpty.map { term in projects.filter { $0.name.localizedCaseInsensitiveContains(term) || ($0.clientName ?? "").localizedCaseInsensitiveContains(term) } } ?? projects
                List {
                    if query.isEmpty {
                        Section {
                            if let channels {
                                RouteLink(value: Route.channels) {
                                    LabeledContent {
                                        Text(channels == 1 ? "1 channel" : "\(channels) channels")
                                    } label: {
                                        Label("Channels", systemImage: "play.rectangle")
                                    }
                                }
                            }
                            RouteLink(value: Route.timeline(projectId: nil)) {
                                Label("Timeline", systemImage: "flag.pattern.checkered")
                            }
                            RouteLink(value: Route.codeReviews) {
                                Label("Code reviews", systemImage: "arrow.triangle.pull")
                            }
                            RouteLink(value: Route.trends) {
                                Label("Trends", systemImage: "chart.xyaxis.line")
                            }
                        }
                    }
                    if shown.isEmpty { EmptyNote(text: query.isEmpty ? "No projects yet" : "No matches") }
                    ForEach(shown.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }) { project in
                        RouteLink(value: Route.project(id: project.id, name: project.name)) { ProjectRow(project: project) }
                    }
                }
                .searchable(text: $query, prompt: "Search projects")
            }
            .id(version)
            .navigationTitle("Projects")
            .toolbar {
                if model.user?.isAdmin == true {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("New project", systemImage: "plus") { creating = true }
                    }
                }
            }
            .sheet(isPresented: $creating) {
                NewProjectView { project in
                    version += 1
                    path.open(.project(id: project.id, name: project.name))
                }
            }
        }
    }
}

struct ProjectBadge: View {
    let name: String
    let color: String?
    var size: CGFloat = 36
    var body: some View {
        let tint = Color(hex: color) ?? .clusterAccent
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
            .fill(tint.opacity(0.2))
            .overlay(Text(String(name.prefix(1)).uppercased()).font(Brand.font(size * 0.45, .bold)).foregroundStyle(tint))
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct ProjectRow: View {
    let project: Project
    var body: some View {
        HStack(spacing: 12) {
            ProjectBadge(name: project.name, color: project.color)
            VStack(alignment: .leading, spacing: 3) {
                Text(project.name).font(.cHeadline).lineLimit(1)
                let detail = [project.clientName, project.projectType.map(Self.typeLabel), project.status.map(Self.typeLabel)]
                    .compactMap { $0?.nonEmpty }
                    .joined(separator: " · ")
                if !detail.isEmpty { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
        .padding(.vertical, 2)
    }

    static func typeLabel(_ raw: String) -> String {
        raw.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ").capitalized
    }
}

private struct ProjectSnapshot {
    let project: Project?
    let overview: ProjectOverview
    let parts: ProjectParts?
}

struct ProjectDetailView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let name: String
    @State private var creating: CreateKind?
    @State private var showingSettings = false

    /// The notes at a glance: ticks and bullets instead of their Markdown.
    private static func brief(_ notes: String) -> String {
        notes.replacing(#/(?m)^\s*[-*] \[[xX]\] /#, with: "✓ ").replacing(#/(?m)^\s*[-*] \[ \] /#, with: "○ ")
            .replacing(#/(?m)^\s*[-*] /#, with: "• ").replacing(#/(?m)^#{1,6} /#, with: "")
    }

    var body: some View {
        Loader(load: load) { snapshot, reload in
            let counts = snapshot.overview.cards
            List {
                Section {
                    HStack(spacing: 16) {
                        Gauge(value: Double(snapshot.overview.progress), in: 0...100) {
                            EmptyView()
                        } currentValueLabel: {
                            Text("\(snapshot.overview.progress)%").font(Brand.font(13, .bold))
                        }
                        .gaugeStyle(.accessoryCircularCapacity)
                        .tint(Color(hex: snapshot.project?.color) ?? .clusterAccent)
                        VStack(alignment: .leading, spacing: 4) {
                            if let description = snapshot.project?.description?.nonEmpty {
                                Text(Format.markdown(Self.brief(description))).font(.cFootnote).foregroundStyle(.secondary).lineLimit(3)
                            }
                            if let target = snapshot.project?.targetDate {
                                Label("Due \(ClusterDate.calendarDay(target).formatted(date: .abbreviated, time: .omitted))", systemImage: "flag").font(.cCaption)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4)) {
                        Stat(value: counts.open, label: "Open")
                        Stat(value: counts.completed, label: "Done")
                        Stat(value: counts.overdue, label: "Overdue", alert: counts.overdue > 0)
                        Stat(value: counts.blocked, label: "Blocked", alert: counts.blocked > 0)
                    }
                }
                Section {
                    if snapshot.parts?.shows("story") == true { RouteLink(value: Route.story(projectId: projectId, name: name)) { Label("Story", systemImage: "book") } }
                    if snapshot.parts?.shows("script") == true { RouteLink(value: Route.scripts(projectId: projectId, name: name)) { Label("Script", systemImage: "doc.text") } }
                    RouteLink(value: Route.projectHealth(id: projectId)) { Label("Health", systemImage: "heart.text.square") }
                    RouteLink(value: Route.projectTickets(id: projectId)) { Label("Tickets", systemImage: "ticket") }
                    RouteLink(value: Route.builds(projectId: projectId)) { Label("Builds and QA", systemImage: "hammer") }
                    RouteLink(value: Route.projectCodeReviews(id: projectId)) { Label("Code reviews", systemImage: "arrow.triangle.pull") }
                    RouteLink(value: Route.reviews(projectId: projectId)) { Label("Review", systemImage: "film") }
                    RouteLink(value: Route.timeline(projectId: projectId)) { Label("Timeline", systemImage: "flag.pattern.checkered") }
                    RouteLink(value: Route.planningSessions(projectId: projectId)) { Label("Planning sessions", systemImage: "person.3") }
                    RouteLink(value: Route.projectFiles(id: projectId)) { Label("Files", systemImage: "folder") }
                    RouteLink(value: Route.projectWhiteboards(id: projectId)) { Label("Whiteboards", systemImage: "scribble.variable") }
                }
                CustomFieldsSection(entity: "project", entityId: projectId)
                Section("Boards") {
                    let boards = snapshot.project?.boards ?? []
                    if boards.isEmpty { EmptyNote(text: "No boards") }
                    ForEach(boards) { board in
                        RouteLink(value: Route.board(id: board.id, name: board.name)) {
                            Label { Text(board.name) } icon: { Symbol(name: "cluster.board") }
                        }
                    }
                }
                Section("Activity") {
                    if snapshot.overview.activity.isEmpty { EmptyNote(text: "No recent activity") }
                    ForEach(snapshot.overview.activity) { item in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.title ?? "Update").font(.cBody)
                            let who = item.user?.displayName ?? item.user?.username
                            Text([who, item.message?.nonEmpty, Format.relative(item.createdAt).nonEmpty].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Menu {
                        Button("Card", systemImage: "rectangle.on.rectangle") { creating = .card }
                        Button("Ticket", systemImage: "ticket") { creating = .ticket }
                        Button("Bug", systemImage: "ladybug") { creating = .bug }
                    } label: { Image(systemName: "plus") }
                    .accessibilityLabel("Add to this project")
                    Button("Settings", systemImage: "gearshape") { showingSettings = true }
                }
            }
            .sheet(item: $creating) { kind in
                switch kind {
                case .ticket: NewTicketView(bug: false, presetProjectId: projectId)
                case .bug: NewTicketView(bug: true, presetProjectId: projectId)
                default: NewCardView(presetProjectId: projectId)
                }
            }
            .sheet(isPresented: $showingSettings) {
                ProjectSettingsView(projectId: projectId) { await reload() }
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> ProjectSnapshot {
        let api = model.client
        async let projects = api.get("/api/projects", as: [Project].self)
        async let overview = api.get("/api/projects/\(projectId)/overview", as: ProjectOverview.self)
        async let parts = try? api.get("/api/projects/\(projectId)/setup", as: ProjectParts.self)
        let (list, summary) = try await (projects, overview)
        return ProjectSnapshot(project: list.first { $0.id == projectId }, overview: summary, parts: await parts)
    }
}

private struct Stat: View {
    let value: Int
    let label: String
    var alert = false
    var body: some View {
        VStack(spacing: 2) {
            Text("\(value)").font(Brand.font(20, .bold)).foregroundStyle(alert ? Color.red : Color.primary)
            Text(label).font(.cCaption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}
