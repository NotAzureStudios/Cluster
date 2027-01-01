import AVKit
import UIKit
import SwiftUI

// MARK: Review

struct ReviewAsset: Decodable, Identifiable {
    struct Comment: Decodable, Identifiable {
        struct Region: Decodable { let x: Double; let y: Double; let width: Double; let height: Double }
        struct Locator: Decodable { let type: String?; let timeSeconds: Double?; let page: Int?; let region: Region? }
        let id: String
        let body: String
        let status: String?
        let createdAt: Date?
        let parentCommentId: String?
        let user: Person?
        let locator: Locator?
    }
    let id: String
    let title: String
    let medium: String
    let status: String?
    let approvalState: String?
    let versionLabel: String?
    let versionNumber: Int
    let updatedAt: String
    let dueDate: Date?
    let mimeType: String?
    let reviewerId: String?
    let comments: [Comment]?

    var summary: String {
        var parts = [versionLabel ?? "Version \(versionNumber)", "\((comments ?? []).count) notes"]
        if let dueDate { parts.append("Due \(Format.due(dueDate))") }
        return parts.joined(separator: " · ")
    }

    var stateLabel: String {
        switch approvalState {
        case "approved": "Approved"
        case "changes", "changes_requested": "Changes asked"
        case "superseded": "Replaced"
        default: "Waiting for review"
        }
    }

    var stateColor: Color {
        switch approvalState {
        case "approved": .green
        case "changes", "changes_requested": .orange
        default: .secondary
        }
    }
}

private struct ProjectMedia: Decodable { let reviewAssets: [ReviewAsset] }
private struct ReviewSession: Decodable {
    struct Capabilities: Decodable { let approve: Bool?; let comment: Bool? }
    let asset: ReviewAsset
    let capabilities: Capabilities?
}

/// Videos, images and documents sent for review in a project.
struct ProjectReviewsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/projects/\(projectId)/media", as: ProjectMedia.self).reviewAssets }) { assets, _ in
            let current = assets.filter { $0.approvalState != "superseded" && $0.status != "archived" }
            List {
                if current.isEmpty { EmptyNote(text: "Nothing sent for review") }
                ForEach(current) { asset in
                    RouteLink(value: Route.reviewAsset(id: asset.id, title: asset.title)) {
                        HStack(spacing: 12) {
                            Image(systemName: asset.medium == "video" ? "film" : asset.medium == "image" ? "photo" : asset.medium == "audio" ? "waveform" : "doc")
                                .frame(width: 28).foregroundStyle(Color.clusterAccent)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(asset.title).font(.cBody).lineLimit(2)
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    Pill(text: asset.stateLabel, color: asset.stateColor)
                                    Text(asset.summary).font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                                }
                            }
                            Spacer(minLength: 0)
                        }
                    }
                }
            }
        }
        .navigationTitle("Review")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Watch or look at one review version, leave notes at a moment in it, and approve it or ask for changes.
struct ReviewAssetView: View {
    @Environment(AppModel.self) private var model
    let assetId: String
    let title: String

    @State private var player: AVPlayer?
    @State private var note = ""
    @State private var pinTime = true
    @State private var deciding: String?
    @State private var reason = ""
    @State private var error: String?
    @State private var busy = false
    @State private var marking = false
    @State private var region: CGRect?
    @State private var dragStart: CGPoint?
    @State private var highlighted: String?

    var body: some View {
        Loader(load: { try await model.client.get("/api/review-assets/\(assetId)/session", as: ReviewSession.self) }) { session, reload in
            let asset = session.asset
            VStack(spacing: 0) {
                media(asset)
                if asset.medium == "image" {
                    HStack {
                        Toggle(isOn: $marking) { Label(region == nil ? "Mark an area" : "Area marked", systemImage: "rectangle.dashed") }
                            .toggleStyle(.button)
                        if region != nil { Button("Clear") { region = nil } }
                        Spacer()
                    }
                    .font(.cCaption)
                    .padding(.horizontal, 16).padding(.vertical, 6)
                }
                List {
                    Section {
                        LabeledContent("Status") { Pill(text: asset.stateLabel, color: asset.stateColor) }
                        LabeledContent("Version", value: asset.versionLabel ?? "\(asset.versionNumber)")
                        if session.capabilities?.approve == true && asset.approvalState != "approved" && asset.approvalState != "superseded" {
                            HStack {
                                Button("Approve") { deciding = "approved" }.buttonStyle(.borderedProminent)
                                Button("Ask for changes") { deciding = "changes" }.buttonStyle(.bordered)
                            }
                            .disabled(busy)
                        }
                    }
                    Section("Notes") {
                        let notes = Self.sorted(asset.comments ?? [])
                        if notes.isEmpty { EmptyNote(text: "No notes yet") }
                        ForEach(notes) { comment in
                            Button {
                                if let seconds = comment.locator?.timeSeconds, let player {
                                    player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600))
                                    player.pause()
                                }
                                if comment.locator?.region != nil { highlighted = highlighted == comment.id ? nil : comment.id }
                            } label: {
                                HStack(alignment: .top, spacing: 10) {
                                    if comment.locator?.region != nil {
                                        Image(systemName: "rectangle.dashed").foregroundStyle(highlighted == comment.id ? Color.orange : Color.clusterAccent)
                                    }
                                    if let seconds = comment.locator?.timeSeconds {
                                        Text(Self.stamp(seconds)).font(.cTag).monospacedDigit()
                                            .padding(.horizontal, 6).padding(.vertical, 2)
                                            .background(Color.clusterAccent.opacity(0.14), in: Capsule())
                                            .foregroundStyle(Color.clusterAccent)
                                    }
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(comment.user?.name ?? "Someone").font(.cCaption).foregroundStyle(.secondary)
                                        Text(Format.markdown(comment.body)).font(.cCallout).foregroundStyle(.primary)
                                    }
                                    Spacer(minLength: 0)
                                    if comment.status == "resolved" { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
                                }
                            }
                        }
                    }
                }
                .safeAreaInset(edge: .bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        if player != nil {
                            Toggle("Pin to the current moment", isOn: $pinTime).font(.cCaption).padding(.horizontal, 20)
                        }
                        Composer(placeholder: region == nil ? "Add a note" : "Add a note for the marked area") { text in
                            try await addNote(text, asset)
                            region = nil
                            marking = false
                            await reload()
                        }
                    }
                }
            }
            .alert(deciding == "approved" ? "Approve this version?" : "Ask for changes?", isPresented: Binding(get: { deciding != nil }, set: { if !$0 { deciding = nil } })) {
                if deciding == "changes" { TextField("What needs to change", text: $reason) }
                Button("Cancel", role: .cancel) { reason = "" }
                Button(deciding == "approved" ? "Approve" : "Send") { if let decision = deciding { Task { await decide(decision, asset, reload) } } }
            }
        }
        .errorNotice($error)
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .onDisappear { player?.pause() }
    }

    @ViewBuilder
    private func media(_ asset: ReviewAsset) -> some View {
        if let api = model.api {
            let url = api.url(for: "/api/review-assets/\(asset.id)/file")
            if asset.medium == "video" || asset.medium == "audio" {
                Group {
                    if let player { VideoPlayer(player: player) } else { Color.black }
                }
                .aspectRatio(16 / 9, contentMode: .fit)
                .task(id: asset.id) {
                    guard player == nil else { return }
                    let item = AVPlayerItem(asset: AVURLAsset(url: url, options: [AVURLAssetHTTPCookiesKey: api.cookies]))
                    player = AVPlayer(playerItem: item)
                }
            } else if asset.medium == "image" {
                AsyncImage(url: url) { image in
                    image.resizable().scaledToFit()
                        .overlay { GeometryReader { proxy in marks(asset, proxy.size) } }
                } placeholder: { ProgressView() }
                    .frame(maxHeight: 300)
            } else {
                Link(destination: url) { Label("Open file", systemImage: "doc") }.padding()
            }
        }
    }

    /// Saved areas, the area being drawn, and the drag that draws it.
    private func marks(_ asset: ReviewAsset, _ size: CGSize) -> some View {
        let notes = (asset.comments ?? []).filter { $0.locator?.region != nil }
        return ZStack(alignment: .topLeading) {
            ForEach(notes) { comment in
                if let saved = comment.locator?.region {
                    let lit = highlighted == comment.id
                    Rectangle().stroke(lit ? Color.orange : Color.clusterAccent.opacity(0.7), lineWidth: lit ? 3 : 1.5)
                        .frame(width: saved.width * size.width, height: saved.height * size.height)
                        .offset(x: saved.x * size.width, y: saved.y * size.height)
                }
            }
            if let region {
                Rectangle().stroke(Color.orange, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
                    .background(Color.orange.opacity(0.12))
                    .frame(width: region.width * size.width, height: region.height * size.height)
                    .offset(x: region.minX * size.width, y: region.minY * size.height)
            }
            Color.clear.contentShape(Rectangle())
                .allowsHitTesting(marking)
                .gesture(DragGesture(minimumDistance: 4).onChanged { drag in
                    let start = dragStart ?? drag.startLocation
                    dragStart = start
                    let clamp = { (value: CGFloat) in min(1, max(0, value)) }
                    let x0 = clamp(start.x / size.width), y0 = clamp(start.y / size.height)
                    let x1 = clamp(drag.location.x / size.width), y1 = clamp(drag.location.y / size.height)
                    region = CGRect(x: min(x0, x1), y: min(y0, y1), width: abs(x1 - x0), height: abs(y1 - y0))
                }.onEnded { _ in
                    dragStart = nil
                    if let area = region, area.width < 0.01 || area.height < 0.01 { region = nil }
                })
        }
        .frame(width: size.width, height: size.height, alignment: .topLeading)
    }

    private func addNote(_ text: String, _ asset: ReviewAsset) async throws {
        let locator: [String: Any]
        if asset.medium == "video" || asset.medium == "audio" {
            let seconds = pinTime ? max(0, player?.currentTime().seconds ?? 0) : 0
            locator = ["type": asset.medium == "audio" ? "audio_region" : "media_time", "timeSeconds": seconds.isFinite ? seconds : 0]
        } else if asset.medium == "image" {
            if let area = region {
                locator = ["type": "image_region", "region": ["x": area.minX, "y": area.minY, "width": area.width, "height": area.height]]
            } else {
                locator = ["type": "image_region"]
            }
        } else {
            locator = ["type": "pdf_region", "page": 1]
        }
        try await model.client.call("POST", "/api/review-assets/\(asset.id)/comments", ["body": text, "locator": locator])
    }

    private func decide(_ decision: String, _ asset: ReviewAsset, _ reload: () async -> Void) async {
        busy = true
        error = nil
        defer { busy = false; reason = "" }
        var body: [String: Any] = ["decision": decision, "expectedVersionNumber": asset.versionNumber, "expectedUpdatedAt": asset.updatedAt]
        if let text = reason.nonEmpty { body["reason"] = text }
        do {
            try await model.client.call("POST", "/api/review-assets/\(asset.id)/decision", body)
            await reload()
        } catch {
            self.error = error.localizedDescription
        }
    }

    static func sorted(_ comments: [ReviewAsset.Comment]) -> [ReviewAsset.Comment] {
        comments.sorted { a, b in
            let ta = a.locator?.timeSeconds ?? .infinity, tb = b.locator?.timeSeconds ?? .infinity
            if ta != tb { return ta < tb }
            return (a.createdAt ?? .distantPast) < (b.createdAt ?? .distantPast)
        }
    }

    static func stamp(_ seconds: Double) -> String {
        let total = Int(seconds.rounded(.down))
        return total >= 3600 ? String(format: "%d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60) : String(format: "%d:%02d", total / 60, total % 60)
    }
}

// MARK: Timeline

struct TimelineItem: Decodable, Identifiable {
    struct ProjectRef: Decodable { let id: String; let name: String }
    let id: String
    let title: String
    let description: String?
    let startsAt: Date
    let endsAt: Date?
    let type: String?
    let color: String?
    let project: ProjectRef?
}

/// Upcoming milestones and deadlines, for the studio or one project.
struct StudioTimelineView: View {
    @Environment(AppModel.self) private var model
    var projectId: String? = nil
    @State private var showPast = false
    @State private var editing: TimelineItem?
    @State private var creating = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/timeline/items", as: [TimelineItem].self) }) { items, reload in
            let today = Calendar.current.startOfDay(for: .now)
            let scoped = items.filter { projectId == nil || $0.project?.id == projectId }
            let upcoming = scoped.filter { ($0.endsAt ?? $0.startsAt) >= today }.sorted { $0.startsAt < $1.startsAt }
            let past = scoped.filter { ($0.endsAt ?? $0.startsAt) < today }.sorted { $0.startsAt > $1.startsAt }
            let months = Dictionary(grouping: upcoming) { Calendar.current.dateInterval(of: .month, for: $0.startsAt)?.start ?? $0.startsAt }
            List {
                if upcoming.isEmpty { EmptyNote(text: "Nothing coming up") }
                ForEach(months.keys.sorted(), id: \.self) { month in
                    Section(month.formatted(.dateTime.month(.wide).year())) {
                        ForEach(months[month] ?? []) { item in
                            Button { editing = item } label: { TimelineRow(item: item, showProject: projectId == nil) }.tint(.primary)
                        }
                    }
                }
                if showPast && !past.isEmpty {
                    Section("Past") {
                        ForEach(past.prefix(50)) { item in
                            Button { editing = item } label: { TimelineRow(item: item, showProject: projectId == nil) }.tint(.primary)
                        }
                    }
                }
            }
            .sheet(item: $editing) { item in TimelineItemEditor(itemId: item.id) { await reload() } }
            .sheet(isPresented: $creating) { TimelineItemEditor(presetProjectId: projectId) { await reload() } }
        }
        .navigationTitle("Timeline")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Menu { Toggle("Show past", isOn: $showPast) } label: { Image(systemName: "line.3.horizontal.decrease") }
                Button("New timeline item", systemImage: "plus") { creating = true }
            }
        }
    }
}

private struct TimelineRow: View {
    let item: TimelineItem
    let showProject: Bool

    private var meta: String {
        var parts: [String] = []
        if showProject, let project = item.project?.name { parts.append(project) }
        if let type = item.type, type != "manual" { parts.append(type.replacingOccurrences(of: "_", with: " ").capitalized) }
        if let end = item.endsAt { parts.append("Until \(Format.due(end))") }
        return parts.joined(separator: " · ")
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(spacing: 0) {
                Text(item.startsAt.formatted(.dateTime.day())).font(Brand.font(18, .bold))
                Text(item.startsAt.formatted(.dateTime.weekday(.abbreviated))).font(.cCaption).foregroundStyle(.secondary)
            }
            .frame(width: 44)
            RoundedRectangle(cornerRadius: 2).fill(Color(hex: item.color) ?? .clusterAccent).frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title).font(.cBody).lineLimit(2)
                Text(meta)
                    .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                if let details = item.description?.nonEmpty { Text(details).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
            }
        }
        .padding(.vertical, 2)
    }
}

// MARK: Project files and tickets

/// The Library items that belong to one project.
struct ProjectFilesView: View {
    @Environment(AppModel.self) private var model
    let projectId: String

    var body: some View {
        Loader(load: load) { items, _ in
            List {
                if items.isEmpty { EmptyNote(text: "No files in this project") }
                ForEach(items) { item in
                    RouteLink(value: item.isFolder ? Route.folder(id: item.id, title: item.title) : Route.libraryItem(id: item.id)) {
                        LibraryRow(item: item)
                    }
                }
            }
        }
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func load() async throws -> [LibraryItem] {
        var components = URLComponents()
        components.queryItems = [
            URLQueryItem(name: "scope", value: "project"), URLQueryItem(name: "projectId", value: projectId),
            URLQueryItem(name: "section", value: "folder"), URLQueryItem(name: "includeContext", value: "0"),
            URLQueryItem(name: "sort", value: "updated-desc"), URLQueryItem(name: "limit", value: "200"), URLQueryItem(name: "status", value: "active"),
        ]
        return try await model.client.get("/api/library/workspace?\(components.percentEncodedQuery ?? "")", as: LibraryPage.self).items
    }
}

/// Tickets on a project's boards, open first.
struct ProjectTicketsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String

    private struct Row: Identifiable { let card: CardSummary; let list: String; let done: Bool; let board: String; var id: String { card.id } }

    var body: some View {
        Loader(load: load) { rows, _ in
            List {
                let open = rows.filter { !$0.done }
                let closed = rows.filter(\.done)
                if rows.isEmpty { EmptyNote(text: "No tickets in this project") }
                if !open.isEmpty { Section("Open") { ForEach(open) { row($0) } } }
                if !closed.isEmpty { Section("Done") { ForEach(closed.prefix(30)) { row($0) } } }
            }
        }
        .navigationTitle("Tickets")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func row(_ row: Row) -> some View {
        RouteLink(value: Route.card(id: row.card.id)) {
            VStack(alignment: .leading, spacing: 3) {
                Text(row.card.title).font(.cBody).lineLimit(2).strikethrough(row.done)
                HStack(spacing: 8) {
                    if let label = Priority.label(row.card.priority) { Pill(text: label, color: Priority.color(row.card.priority)) }
                    Text([row.list, row.card.assignee?.name, row.card.dueDate.map { Format.due($0) }].compactMap { $0 }.joined(separator: " · "))
                        .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                }
            }
        }
    }

    private func load() async throws -> [Row] {
        let api = model.client
        let projects = try await api.get("/api/projects", as: [Project].self)
        let boards = projects.first { $0.id == projectId }?.boards ?? []
        var rows: [Row] = []
        for summary in boards {
            guard let board = try? await api.get("/api/boards/\(summary.id)", as: Board.self) else { continue }
            for list in board.lists where list.archived != true {
                for card in list.openCards where card.workItemKind == "ticket" {
                    rows.append(Row(card: card, list: list.title, done: list.isDone == true, board: board.name))
                }
            }
        }
        return rows.sorted { ($0.card.dueDate ?? .distantFuture) < ($1.card.dueDate ?? .distantFuture) }
    }
}

// MARK: Whiteboards

private struct WhiteboardSummary: Decodable, Identifiable {
    let id: String
    let projectId: String?
    let name: String
    let description: String?
    let updatedAt: Date?
}

/// Whiteboards in a project.
struct ProjectWhiteboardsView: View {
    @Environment(AppModel.self) private var model
    let projectId: String
    @State private var creating = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/whiteboards?projectId=\(projectId)&limit=100", as: [WhiteboardSummary].self) }) { boards, reload in
            List {
                if boards.isEmpty { EmptyNote(text: "No whiteboards in this project") }
                ForEach(boards) { board in
                    RouteLink(value: Route.whiteboard(id: board.id, name: board.name)) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(board.name).font(.cBody)
                            Text([board.description?.nonEmpty, board.updatedAt.map { "Edited \(Format.relative($0))" }].compactMap { $0 }.joined(separator: " · "))
                                .font(.cCaption).foregroundStyle(.secondary).lineLimit(2)
                        }
                    }
                }
            }
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("New whiteboard", systemImage: "plus") { creating = true } } }
            .sheet(isPresented: $creating) { NewWhiteboardView(presetProjectId: projectId) { await reload() } }
        }
        .navigationTitle("Whiteboards")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// One element of a whiteboard. Every field is optional so a shape the app
/// doesn't know is skipped rather than failing the board.
private struct BoardElement: Decodable {
    struct Point: Decodable { let x: Double; let y: Double }
    let type: String?
    let x: Double?
    let y: Double?
    let width: Double?
    let height: Double?
    let x1: Double?
    let y1: Double?
    let x2: Double?
    let y2: Double?
    let points: [Point]?
    let text: String?
    let title: String?
    let stroke: String?
    let strokeWidth: Double?
    let fill: String?
    let textColor: String?
    let accent: String?
    let fontSize: Double?
    let opacity: Double?
    let dashed: Bool?

    private enum Keys: String, CodingKey { case type, x, y, width, height, x1, y1, x2, y2, points, text, title, stroke, strokeWidth, fill, textColor, accent, fontSize, opacity, dashed }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        func number(_ key: Keys) -> Double? { try? c.decodeIfPresent(Double.self, forKey: key) }
        func string(_ key: Keys) -> String? { try? c.decodeIfPresent(String.self, forKey: key) }
        type = string(.type); x = number(.x); y = number(.y); width = number(.width); height = number(.height)
        x1 = number(.x1); y1 = number(.y1); x2 = number(.x2); y2 = number(.y2)
        points = try? c.decodeIfPresent([Point].self, forKey: .points)
        text = string(.text); title = string(.title); stroke = string(.stroke); strokeWidth = number(.strokeWidth)
        fill = string(.fill); textColor = string(.textColor); accent = string(.accent); fontSize = number(.fontSize)
        opacity = number(.opacity); dashed = try? c.decodeIfPresent(Bool.self, forKey: .dashed)
    }
}

private struct WhiteboardContent: Decodable {
    let name: String
    let elements: [BoardElement]
    private enum Keys: String, CodingKey { case name, elements }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        name = (try? c.decode(String.self, forKey: .name)) ?? "Whiteboard"
        elements = (try? c.decodeIfPresent([BoardElement].self, forKey: .elements)) ?? []
    }
}

/// A whiteboard drawn read-only: pinch to zoom, drag to look around.
struct WhiteboardViewer: View {
    @Environment(AppModel.self) private var model
    let whiteboardId: String
    let name: String

    @State private var scale: CGFloat = 1
    @GestureState private var pinch: CGFloat = 1

    var body: some View {
        Loader(load: { try await model.client.get("/api/whiteboards/\(whiteboardId)", as: WhiteboardContent.self) }) { board, _ in
            let bounds = Self.bounds(board.elements)
            GeometryReader { proxy in
                let fit = min(proxy.size.width / max(bounds.width, 1), proxy.size.height / max(bounds.height, 1))
                let zoom = max(0.1, min(8, fit * scale * pinch))
                ScrollView([.horizontal, .vertical]) {
                    Canvas { context, _ in
                        context.scaleBy(x: zoom, y: zoom)
                        context.translateBy(x: -bounds.minX, y: -bounds.minY)
                        for element in board.elements { Self.draw(element, in: &context) }
                    }
                    .frame(width: bounds.width * zoom, height: bounds.height * zoom)
                    .background(Color(.systemBackground))
                }
                .gesture(MagnifyGesture().updating($pinch) { value, state, _ in state = value.magnification }.onEnded { value in
                    scale = max(0.2, min(10, scale * value.magnification))
                })
            }
            .overlay {
                if board.elements.isEmpty { ContentUnavailableView("Empty whiteboard", systemImage: "scribble") }
            }
        }
        .navigationTitle(name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Fit") { withAnimation { scale = 1 } }
            }
        }
    }

    private static func bounds(_ elements: [BoardElement]) -> CGRect {
        var rect = CGRect.null
        for element in elements {
            if let x = element.x, let y = element.y {
                rect = rect.union(CGRect(x: x, y: y, width: max(element.width ?? 120, 1), height: max(element.height ?? 40, 1)))
            }
            if let x1 = element.x1, let y1 = element.y1, let x2 = element.x2, let y2 = element.y2 {
                rect = rect.union(CGRect(x: min(x1, x2), y: min(y1, y2), width: abs(x2 - x1) + 1, height: abs(y2 - y1) + 1))
            }
            for point in element.points ?? [] { rect = rect.union(CGRect(x: point.x, y: point.y, width: 1, height: 1)) }
        }
        return rect.isNull ? CGRect(x: 0, y: 0, width: 800, height: 600) : rect.insetBy(dx: -40, dy: -40)
    }

    private static func color(_ hex: String?, _ fallback: Color) -> Color {
        guard let hex, hex != "transparent" else { return fallback }
        return Color(hex: hex) ?? fallback
    }

    private static func draw(_ element: BoardElement, in context: inout GraphicsContext) {
        let stroke = color(element.stroke, .primary)
        let style = StrokeStyle(lineWidth: element.strokeWidth ?? 2, lineCap: .round, lineJoin: .round, dash: element.dashed == true ? [8, 6] : [])
        context.opacity = element.opacity ?? 1
        switch element.type {
        case "path":
            guard let points = element.points, let first = points.first else { return }
            var path = Path()
            path.move(to: CGPoint(x: first.x, y: first.y))
            for point in points.dropFirst() { path.addLine(to: CGPoint(x: point.x, y: point.y)) }
            context.stroke(path, with: .color(stroke), style: style)
        case "line", "arrow":
            guard let x1 = element.x1, let y1 = element.y1, let x2 = element.x2, let y2 = element.y2 else { return }
            var path = Path()
            path.move(to: CGPoint(x: x1, y: y1))
            path.addLine(to: CGPoint(x: x2, y: y2))
            if element.type == "arrow" {
                let angle = atan2(y2 - y1, x2 - x1), size = 12.0
                path.move(to: CGPoint(x: x2, y: y2))
                path.addLine(to: CGPoint(x: x2 - size * cos(angle - .pi / 7), y: y2 - size * sin(angle - .pi / 7)))
                path.move(to: CGPoint(x: x2, y: y2))
                path.addLine(to: CGPoint(x: x2 - size * cos(angle + .pi / 7), y: y2 - size * sin(angle + .pi / 7)))
            }
            context.stroke(path, with: .color(stroke), style: style)
            if let label = element.text?.nonEmpty {
                context.draw(Text(label).font(.system(size: 13)), at: CGPoint(x: (x1 + x2) / 2, y: (y1 + y2) / 2 - 10))
            }
        case "text":
            guard let x = element.x, let y = element.y, let text = element.text?.nonEmpty else { return }
            context.draw(Text(text).font(.system(size: element.fontSize ?? 18)).foregroundColor(stroke), at: CGPoint(x: x, y: y), anchor: .topLeading)
        case "image":
            guard let x = element.x, let y = element.y else { return }
            let rect = CGRect(x: x, y: y, width: element.width ?? 160, height: element.height ?? 120)
            context.fill(Path(roundedRect: rect, cornerRadius: 6), with: .color(.secondary.opacity(0.15)))
            context.draw(Text(Image(systemName: "photo")).font(.system(size: 22)).foregroundColor(.secondary), at: CGPoint(x: rect.midX, y: rect.midY))
        default:
            guard let x = element.x, let y = element.y else { return }
            let rect = CGRect(x: x, y: y, width: element.width ?? 160, height: element.height ?? 90)
            let shape: Path
            switch element.type {
            case "ellipse": shape = Path(ellipseIn: rect)
            case "diamond":
                var path = Path()
                path.move(to: CGPoint(x: rect.midX, y: rect.minY)); path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
                path.addLine(to: CGPoint(x: rect.midX, y: rect.maxY)); path.addLine(to: CGPoint(x: rect.minX, y: rect.midY)); path.closeSubpath()
                shape = path
            case "terminator": shape = Path(roundedRect: rect, cornerRadius: rect.height / 2)
            default: shape = Path(roundedRect: rect, cornerRadius: element.type == "card" || element.type == "sticky" ? 10 : 4)
            }
            let fallbackFill: Color = element.type == "sticky" ? .yellow.opacity(0.35) : element.type == "card" ? Color(.secondarySystemBackground) : .clear
            context.fill(shape, with: .color(color(element.fill, fallbackFill)))
            if element.type == "card", let accent = element.accent {
                context.fill(Path(CGRect(x: rect.minX, y: rect.minY, width: 4, height: rect.height)), with: .color(color(accent, .clusterAccent)))
            }
            context.stroke(shape, with: .color(element.type == "card" ? color(element.accent, .secondary).opacity(0.5) : stroke), style: style)
            let label = [element.title?.nonEmpty, element.text?.nonEmpty].compactMap { $0 }.joined(separator: "\n")
            if !label.isEmpty {
                let resolved = context.resolve(Text(label).font(.system(size: element.fontSize ?? 14)).foregroundColor(color(element.textColor, .primary)))
                context.draw(resolved, in: rect.insetBy(dx: 8, dy: 6))
            }
        }
        context.opacity = 1
    }
}
