import SwiftUI

struct ProjectsView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var path = NavigationPath()
    @State private var creating = false
    @State private var version = 0
    /// Connected channels, or nil when Channels is off for you.
    @State private var channels: Int?

    var body: some View {
        NavigationStack(path: $path) {
            Loader(load: { try await model.client.get("/api/projects", as: [Project].self).filter { $0.archived != true } }) { projects, _ in
                let shown = query.nonEmpty.map { term in projects.filter { $0.name.localizedCaseInsensitiveContains(term) || ($0.clientName ?? "").localizedCaseInsensitiveContains(term) } } ?? projects
                List {
                    if query.isEmpty, let channels {
                        Section {
                            NavigationLink(value: Route.channels) {
                                LabeledContent {
                                    Text(channels == 1 ? "1 channel" : "\(channels) channels")
                                } label: {
                                    Label("Channels", systemImage: "play.rectangle")
                                }
                            }
                        }
                    }
                    if shown.isEmpty { EmptyNote(text: query.isEmpty ? "No projects yet" : "No matches") }
                    ForEach(shown.sorted { $0.name.localizedCompare($1.name) == .orderedAscending }) { project in
                        NavigationLink(value: Route.project(id: project.id, name: project.name)) { ProjectRow(project: project) }
                    }
                }
                .searchable(text: $query, prompt: "Search projects")
            }
            .id(version)
            .task {
                // One retry: a dropped request shouldn't hide Channels until the next launch.
                for attempt in 0..<2 where channels == nil {
                    if attempt > 0 { try? await Task.sleep(for: .seconds(2)) }
                    channels = (try? await model.client.get("/api/youtube/overview", as: ChannelOverview.self))?.channels.count
                }
            }
            .navigationTitle("Projects")
            .toolbar {
                if model.user?.isAdmin == true {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { creating = true } label: { Image(systemName: "plus") }
                            .accessibilityLabel("New project")
                    }
                }
            }
            .sheet(isPresented: $creating) {
                NewProjectView { project in
                    version += 1
                    path.append(Route.project(id: project.id, name: project.name))
                }
            }
            .clusterRoutes()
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
}

struct ProjectDetailView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    let name: String

    var body: some View {
        Loader(load: load) { snapshot, _ in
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
                                Text(description).font(.cFootnote).foregroundStyle(.secondary).lineLimit(3)
                            }
                            if let target = snapshot.project?.targetDate {
                                Label("Due \(target.formatted(date: .abbreviated, time: .omitted))", systemImage: "flag").font(.cCaption)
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
                Section("Boards") {
                    let boards = snapshot.project?.boards ?? []
                    if boards.isEmpty { EmptyNote(text: "No boards") }
                    ForEach(boards) { board in
                        NavigationLink(value: Route.board(id: board.id, name: board.name)) {
                            Label(board.name, systemImage: "rectangle.split.3x1")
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
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> ProjectSnapshot {
        let api = model.client
        async let projects = api.get("/api/projects", as: [Project].self)
        async let overview = api.get("/api/projects/\(projectId)/overview", as: ProjectOverview.self)
        let (list, summary) = try await (projects, overview)
        return ProjectSnapshot(project: list.first { $0.id == projectId }, overview: summary)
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
