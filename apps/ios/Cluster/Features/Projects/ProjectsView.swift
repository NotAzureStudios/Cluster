import SwiftUI

struct ProjectsView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var path = SplitPath()
    @State private var creating = false
    @State private var version = 0
    /// "all", "studio" for projects without a channel, or a channel.
    @AppStorage("projects.place") private var place = "all"

    var body: some View {
        SplitStack(path: $path, nothing: "No project open", symbol: "folder") {
            // Channels loads with the projects: a separate task could be cancelled while the tab settles.
            Loader(key: version, load: {
                async let channels = try? model.client.get("/api/youtube/overview", as: ChannelOverview.self)
                let projects = try await model.client.get("/api/projects", as: [Project].self).filter { $0.archived != true }
                let overview = await channels
                return (projects: projects, channels: overview?.channels)
            }) { loaded, _ in
                let channels = loaded.channels
                let here = chosen(among: channels ?? [])
                let projects = loaded.projects.filter { belongs($0, to: here) }
                let shown = query.nonEmpty.map { term in projects.filter { $0.name.localizedCaseInsensitiveContains(term) || ($0.clientName ?? "").localizedCaseInsensitiveContains(term) } } ?? projects
                List {
                    if query.isEmpty {
                        // Studio-wide places in one row of tiles, so the projects start near the top.
                        Section {
                            ShortcutGrid(columns: channels == nil ? 3 : 4) {
                                if channels != nil { ShortcutTile(title: "Channels", symbol: "play.rectangle", route: .channels) }
                                ShortcutTile(title: "Timeline", symbol: "flag.pattern.checkered", route: .timeline(projectId: nil))
                                ShortcutTile(title: "Reviews", symbol: "arrow.triangle.pull", route: .codeReviews)
                                ShortcutTile(title: "Trends", symbol: "chart.xyaxis.line", route: .trends)
                            }
                        }
                    }
                    if let channels, !channels.isEmpty {
                        Picker("Show", selection: Binding(get: { here }, set: { place = $0 })) {
                            Text("Every project").tag("all")
                            Text("Studio").tag("studio")
                            ForEach(channels) { Text($0.name).tag($0.id) }
                        }
                    }
                    if shown.isEmpty { EmptyNote(text: query.isEmpty ? "No projects yet" : "No matches") }
                    ForEach(shown.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }) { project in
                        RouteLink(value: Route.project(id: project.id, name: project.name)) { ProjectRow(project: project) }
                    }
                }
                .searchable(text: $query, prompt: "Search projects")
            }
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

extension ProjectsView {
    /// The place picked last, unless its channel has gone.
    private func chosen(among channels: [YouTubeChannel]) -> String {
        if channels.isEmpty { return "all" }
        return place == "studio" || channels.contains(where: { $0.id == place }) ? place : "all"
    }

    private func belongs(_ project: Project, to place: String) -> Bool {
        switch place {
        case "all": true
        case "studio": project.channelId == nil
        default: project.channelId == place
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
                if !detail.isEmpty { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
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
                                Text(Format.plain(description)).font(.cSubhead).foregroundStyle(.secondary).lineLimit(3)
                            }
                            if let target = snapshot.project?.targetDate {
                                Label("Due \(ClusterDate.calendarDay(target).formatted(date: .abbreviated, time: .omitted))", systemImage: "flag").font(.cCaption)
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 4)) {
                        Counter("\(counts.open)", "Open")
                        Counter("\(counts.completed)", "Done")
                        Counter("\(counts.overdue)", "Overdue", color: counts.overdue > 0 ? .red : .primary)
                        Counter("\(counts.blocked)", "Blocked", color: counts.blocked > 0 ? .red : .primary)
                    }
                }
                // The boards first: they're what you open a project for.
                Section("Boards") {
                    let boards = snapshot.project?.boards ?? []
                    if boards.isEmpty { EmptyNote(text: "No boards") }
                    ForEach(boards) { board in
                        RouteLink(value: Route.board(id: board.id, name: board.name)) {
                            Label { Text(board.name) } icon: { Symbol(name: "cluster.board") }
                        }
                    }
                }
                // Everything else in the project as tiles: three rows instead of nine.
                Section {
                    ShortcutGrid(columns: 3) {
                        if snapshot.parts?.shows("story") == true { ShortcutTile(title: "Story", symbol: "book", route: .story(projectId: projectId, name: name)) }
                        if snapshot.parts?.shows("script") == true { ShortcutTile(title: "Script", symbol: "doc.text", route: .scripts(projectId: projectId, name: name)) }
                        ShortcutTile(title: "Health", symbol: "heart.text.square", route: .projectHealth(id: projectId))
                        ShortcutTile(title: "Tickets", symbol: "ticket", route: .projectTickets(id: projectId))
                        ShortcutTile(title: "Builds and QA", symbol: "hammer", route: .builds(projectId: projectId))
                        ShortcutTile(title: "Code reviews", symbol: "arrow.triangle.pull", route: .projectCodeReviews(id: projectId))
                        ShortcutTile(title: "Review", symbol: "film", route: .reviews(projectId: projectId))
                        ShortcutTile(title: "Timeline", symbol: "flag.pattern.checkered", route: .timeline(projectId: projectId))
                        ShortcutTile(title: "Planning", symbol: "person.3", route: .planningSessions(projectId: projectId))
                        ShortcutTile(title: "Files", symbol: "folder", route: .projectFiles(id: projectId))
                        ShortcutTile(title: "Whiteboards", symbol: "scribble.variable", route: .projectWhiteboards(id: projectId))
                    }
                }
                CustomFieldsSection(entity: "project", entityId: projectId)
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

