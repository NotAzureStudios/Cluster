import AppIntents
import Foundation
import WidgetKit

/// Actions shared by Siri, Shortcuts, the Action button, Control Center and
/// interactive widgets. Ones that need Face ID or a screen open the app; the
/// rest run in the background with the app's shared session.

/// What the app does when an intent opens it. Set by the app at launch; nil in
/// the widget extension, where intents that open the app never run.
@MainActor
enum IntentBridge {
    static var openURL: ((URL) -> Void)?
    static var toggleClock: (() async throws -> String)?
}

private func sharedAPI() throws -> ClusterAPI {
    guard let session = SharedStore.load() else { throw IntentFailure.signedOut }
    return ClusterAPI(baseURL: session.server, cookies: session.cookies)
}

enum IntentFailure: Error, CustomLocalizedStringResourceConvertible {
    case signedOut, notOpen
    var localizedStringResource: LocalizedStringResource {
        switch self {
        case .signedOut: "Open Cluster and sign in first."
        case .notOpen: "Open Cluster to do that."
        }
    }
}

// MARK: Open the app somewhere

@MainActor
private func open(_ link: String) throws {
    guard let url = URL(string: link), let openURL = IntentBridge.openURL else { throw IntentFailure.notOpen }
    openURL(url)
}

struct ScanLabelIntent: AppIntent {
    static let title: LocalizedStringResource = "Scan an Inventory Label"
    static let description = IntentDescription("Opens the camera to scan an inventory label.")
    static let openAppWhenRun = true
    @MainActor func perform() async throws -> some IntentResult { try open("cluster://scan"); return .result() }
}

struct NewNoteIntent: AppIntent {
    static let title: LocalizedStringResource = "New Note"
    static let description = IntentDescription("Starts a new note in your Library.")
    static let openAppWhenRun = true
    @MainActor func perform() async throws -> some IntentResult { try open("cluster://note/new"); return .result() }
}

struct OpenInboxIntent: AppIntent {
    static let title: LocalizedStringResource = "Open Inbox"
    static let description = IntentDescription("Shows your Cluster notifications.")
    static let openAppWhenRun = true
    @MainActor func perform() async throws -> some IntentResult { try open("cluster://inbox"); return .result() }
}

struct SearchClusterIntent: AppIntent {
    static let title: LocalizedStringResource = "Search Cluster"
    static let description = IntentDescription("Searches projects, tasks, people, files and more.")
    static let openAppWhenRun = true
    @Parameter(title: "Search for") var query: String?
    @MainActor func perform() async throws -> some IntentResult {
        var link = URLComponents(string: "cluster://search")!
        if let query, !query.isEmpty { link.queryItems = [URLQueryItem(name: "q", value: query)] }
        try open(link.url!.absoluteString)
        return .result()
    }
}

// MARK: Time clock

/// Clocks in or out. Opens Cluster so Face ID (or the PIN) can confirm it.
struct ToggleClockIntent: SetValueIntent {
    static let title: LocalizedStringResource = "Clock In or Out"
    static let description = IntentDescription("Starts or stops your work timer. Face ID confirms it.")
    static let openAppWhenRun = true
    @Parameter(title: "Clocked in", default: true) var value: Bool

    init() {}
    init(value: Bool) { self.value = value }

    @MainActor func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let toggle = IntentBridge.toggleClock else { throw IntentFailure.notOpen }
        let message = try await toggle()
        return .result(dialog: IntentDialog(stringLiteral: message))
    }
}

/// Whether you're clocked in now, for the control's state.
enum ClockState {
    static func active() async -> TimeEntry? {
        guard let api = try? sharedAPI() else { return nil }
        return (try? await api.get("/api/time/active", as: ActiveTime.self))?.active
    }
}

// MARK: Tasks

struct TaskEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Task"
    static let defaultQuery = TaskQuery()
    let id: String
    let title: String
    let project: String?
    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(title)", subtitle: project.map { "\($0)" })
    }
}

struct TaskQuery: EntityQuery {
    func entities(for identifiers: [String]) async throws -> [TaskEntity] {
        try await open().filter { identifiers.contains($0.id) }
    }
    func suggestedEntities() async throws -> [TaskEntity] { try await open() }

    private func open() async throws -> [TaskEntity] {
        try await sharedAPI().get("/api/team/assignments?scope=mine", as: [Assignment].self).flatMap(\.cards)
            .filter { $0.done != true }
            .sorted { ($0.dueDate ?? .distantFuture) < ($1.dueDate ?? .distantFuture) }
            .map { TaskEntity(id: $0.id, title: $0.title, project: $0.projectName) }
    }
}

/// Moves a card to its board's done column.
struct CompleteTaskIntent: AppIntent {
    static let title: LocalizedStringResource = "Complete Task"
    static let description = IntentDescription("Moves one of your Cluster tasks to Done.")
    @Parameter(title: "Task") var task: TaskEntity

    init() {}
    init(task: TaskEntity) { self.task = task }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await TaskCompletion.complete(cardId: task.id)
        WidgetCenter.shared.reloadTimelines(ofKind: "UpNext")
        return .result(dialog: "Done: \(task.title)")
    }
}

/// The widget's tick: carries only the card id.
struct CompleteCardIntent: AppIntent {
    static let title: LocalizedStringResource = "Complete Card"
    static let isDiscoverable = false
    @Parameter(title: "Card") var cardId: String

    init() {}
    init(cardId: String) { self.cardId = cardId }

    func perform() async throws -> some IntentResult {
        try await TaskCompletion.complete(cardId: cardId)
        return .result()
    }
}

enum TaskCompletion {
    enum Failure: Error, CustomLocalizedStringResourceConvertible {
        case noDoneColumn
        var localizedStringResource: LocalizedStringResource { "That board has no Done column." }
    }

    static func complete(cardId: String) async throws {
        let api = try sharedAPI()
        let card = try await api.get("/api/cards/\(cardId)", as: CardDetail.self)
        guard card.list?.isDone != true else { return }
        guard let boardId = card.list?.boardId else { throw Failure.noDoneColumn }
        let board = try await api.get("/api/boards/\(boardId)", as: Board.self)
        guard let done = board.openLists.last(where: { $0.isDone == true }) else { throw Failure.noDoneColumn }
        try await api.call("POST", "/api/cards/\(cardId)/move", ["listId": done.id, "expectedRevision": card.revision ?? 1])
    }
}

// MARK: What's next

struct WhatsNextIntent: AppIntent {
    static let title: LocalizedStringResource = "What's Next"
    static let description = IntentDescription("Tells you what's due and your next event.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let snapshot = await WidgetSnapshot.load()
        guard snapshot.signedIn else { throw IntentFailure.signedOut }
        var parts: [String] = []
        if snapshot.overdue > 0 { parts.append(snapshot.overdue == 1 ? "1 task is overdue." : "\(snapshot.overdue) tasks are overdue.") }
        if snapshot.dueToday > 0 { parts.append(snapshot.dueToday == 1 ? "1 task is due today." : "\(snapshot.dueToday) tasks are due today.") }
        if let first = snapshot.tasks.first { parts.append("Up next: \(first.title).") }
        if let event = snapshot.nextEvent { parts.append("Then \(event.title) at \(event.startsAt.formatted(date: .omitted, time: .shortened)).") }
        return .result(dialog: IntentDialog(stringLiteral: parts.isEmpty ? "Nothing's due. You're all caught up." : parts.joined(separator: " ")))
    }
}
