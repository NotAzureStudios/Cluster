import SwiftUI

/// A card or file something in the story points at.
struct StoryRef: Decodable, Identifiable, Hashable { let id: String; let targetType: String; let targetId: String; var key: String { "\(targetType):\(targetId)" } }
struct StoryTitle: Decodable, Hashable { let title: String; let detail: String?; let done: Bool?; let image: Bool?; let type: String? }

/// A scene of the story, or a video's script. The words themselves are a note.
struct StoryScript: Decodable, Identifiable, Hashable {
    let id: String
    let projectId: String
    let kind: String
    let noteId: String
    let title: String
    var chapterId: String?
    let summary: String?
    let status: String
    let words: Int
    let entryIds: [String]
    let lines: [String: Int]
    let links: [StoryRef]
}

/// A character, place, faction, item or piece of lore.
struct StoryEntry: Decodable, Identifiable, Hashable {
    let id: String
    /// The project it comes from, when that's another one in the series.
    let from: String?
    let kind: String
    let name: String
    let aliases: [String]
    let summary: String?
    let details: [String: String]
    let pictureItemId: String?
    let color: String?
    let revision: Int
    let links: [StoryRef]
}

struct StoryChapter: Decodable, Identifiable, Hashable { let id: String; let title: String }

struct Story: Decodable {
    var chapters: [StoryChapter]
    var scenes: [StoryScript]
    let entries: [StoryEntry]
    let titles: [String: StoryTitle]
    /// The entry just made, when one was.
    var entryId: String?

    struct Part: Identifiable { let chapter: StoryChapter?; let title: String; var scenes: [StoryScript]; var id: String { chapter?.id ?? "loose" } }
    /// Chapters in order, then the scenes that aren't in one.
    var parts: [Part] {
        let known = Set(chapters.map(\.id)), loose = scenes.filter { $0.chapterId.map { !known.contains($0) } ?? true }
        return chapters.map { chapter in Part(chapter: chapter, title: chapter.title, scenes: scenes.filter { $0.chapterId == chapter.id }) }
            + (loose.isEmpty && !chapters.isEmpty ? [] : [Part(chapter: nil, title: chapters.isEmpty ? "Scenes" : "No chapter", scenes: loose)])
    }
    func cast(_ scene: StoryScript) -> [StoryEntry] {
        scene.entryIds.compactMap { id in entries.first { $0.id == id && $0.kind == "character" } }.sorted { scene.lines[$0.id] ?? 0 > scene.lines[$1.id] ?? 0 }
    }
}

enum StoryKind: String, CaseIterable, Identifiable {
    case character, place, faction, item, lore
    var id: String { rawValue }
    static let world: [StoryKind] = [.place, .faction, .item, .lore]
    var label: String { rawValue.capitalized }
    var plural: String { self == .lore ? "Lore" : label + "s" }
    var icon: String {
        switch self {
        case .character: "person.fill"
        case .place: "mappin.and.ellipse"
        case .faction: "flag.fill"
        case .item: "shippingbox.fill"
        case .lore: "book.fill"
        }
    }
    /// What's written about one, by the name it's kept under.
    var fields: [(key: String, label: String)] { self == .character ? [("bio", "Who they are"), ("voice", "How they talk")] : [("about", "About")] }
}

/// What a project has switched on, and its reviews: enough to show its sections and ask for one.
struct ProjectParts: Decodable {
    struct Review: Decodable, Identifiable {
        struct Round: Decodable { let status: String; let subjectId: String? }
        let key: String; let label: String; let subject: String; let latest: Round?
        var id: String { key }
    }
    let modules: [String]
    let inUse: [String]
    let canContribute: Bool
    let reviews: [Review]
    func shows(_ module: String) -> Bool { modules.contains(module) || inUse.contains(module) }
}

/// A project's story. Every change answers with the whole of it.
@MainActor @Observable
final class StoryModel {
    let projectId: String
    private let client: ClusterAPI
    private(set) var story: Story?
    private(set) var canEdit = false
    var error: String?

    init(projectId: String, client: ClusterAPI) { self.projectId = projectId; self.client = client }

    func load() async {
        do {
            async let parts = try? client.get("/api/projects/\(projectId)/setup", as: ProjectParts.self)
            story = try await client.get("/api/projects/\(projectId)/story", as: Story.self)
            canEdit = await parts?.canContribute == true
            error = nil
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    /// When a change doesn't take, what's shown goes back to what's saved.
    @discardableResult
    func run(_ method: String, _ path: String, _ body: [String: Any]? = nil) async -> Story? {
        do {
            let next = try await client.call(method, path, body, as: Story.self)
            story = next
            error = nil
            return next
        } catch {
            let message = error.localizedDescription
            await load()
            self.error = message
            return nil
        }
    }

    private func saveOrder(_ chapters: [StoryChapter], _ parts: [Story.Part]) async {
        let scenes = parts.flatMap { part in part.scenes.map { scene in var scene = scene; scene.chapterId = part.chapter?.id; return scene } }
        story?.chapters = chapters
        story?.scenes = scenes
        await run("PUT", "/api/projects/\(projectId)/story/order", ["chapters": chapters.map(\.id), "scenes": scenes.map { ["id": $0.id, "chapterId": $0.chapterId ?? NSNull()] as [String: Any] }])
    }
    func move(in partId: String, from: IndexSet, to: Int) async {
        guard let story else { return }
        var parts = story.parts
        guard let index = parts.firstIndex(where: { $0.id == partId }) else { return }
        parts[index].scenes.move(fromOffsets: from, toOffset: to)
        await saveOrder(story.chapters, parts)
    }
    func move(_ scene: StoryScript, to chapter: StoryChapter) async {
        guard let story else { return }
        var parts = story.parts
        for index in parts.indices { parts[index].scenes.removeAll { $0.id == scene.id } }
        guard let index = parts.firstIndex(where: { $0.chapter?.id == chapter.id }) else { return }
        parts[index].scenes.append(scene)
        await saveOrder(story.chapters, parts)
    }
    func moveChapter(_ chapter: StoryChapter, by step: Int) async {
        guard let story, let index = story.chapters.firstIndex(of: chapter), story.chapters.indices.contains(index + step) else { return }
        var chapters = story.chapters
        chapters.swapAt(index, index + step)
        await saveOrder(chapters, chapters.compactMap { chapter in story.parts.first { $0.chapter?.id == chapter.id } } + story.parts.filter { $0.chapter == nil })
    }

    func addScene(to chapter: StoryChapter?) async -> StoryScript? {
        let made = await StoryActions(client: client).add("scene", title: "", to: projectId, chapter: chapter?.id)
        if case .failure(let failure) = made { error = failure.localizedDescription }
        await load()
        return try? made.get()
    }
    func trash(_ scene: StoryScript) async {
        do { try await StoryActions(client: client).trash(scene); await load() } catch { let message = error.localizedDescription; await load(); self.error = message }
    }
    func summarize(_ scene: StoryScript, _ text: String) async {
        do { try await client.call("PATCH", "/api/project-scripts/\(scene.id)", ["summary": (text.nonEmpty as Any?) ?? NSNull()]); await load() } catch { self.error = error.localizedDescription }
    }
}

/// What scenes and scripts have in common.
@MainActor
struct StoryActions {
    let client: ClusterAPI
    private struct Made: Decodable { let script: StoryScript }
    struct Cards: Decodable { let boardId: String; let boardName: String; let cardIds: [String] }

    func add(_ kind: String, title: String, to projectId: String, chapter: String? = nil) async -> Result<StoryScript, any Error> {
        do { return .success(try await client.call("POST", "/api/projects/\(projectId)/scripts", ["kind": kind, "title": title, "chapterId": (chapter as Any?) ?? NSNull()], as: Made.self).script) } catch { return .failure(error) }
    }
    func trash(_ script: StoryScript) async throws {
        let item = try await client.fresh("/api/library/\(script.noteId)", as: LibraryItem.self)
        try await LibraryActions(client: client).trash(item, preview: nil)
    }
    func cards(from scriptId: String, _ cards: [[String: String]]) async throws -> Cards { try await client.call("POST", "/api/project-scripts/\(scriptId)/cards", ["cards": cards], as: Cards.self) }

    /// Puts a photo in the Library and says what it's called there.
    func store(_ photo: Data, name: String, projectId: String) async throws -> String {
        let file = FileManager.default.temporaryDirectory.appending(path: "\(name) \(Format.fileStamp()).jpg")
        try (UIImage(data: photo)?.jpegData(compressionQuality: 0.88) ?? photo).write(to: file)
        let upload = try await client.upload(file, name: file.lastPathComponent, mimeType: "image/jpeg") { _ in }
        struct Started: Decodable { struct Receipt: Decodable { let operationId: String }; let receipt: Receipt }
        let started = try await client.call("POST", "/api/library/transfers/finalize", ["uploadId": upload, "projectId": projectId, "originalName": file.lastPathComponent, "mimeType": "image/jpeg", "conflictPolicy": "rename", "classification": "internal", "tags": [String]()], as: Started.self)
        struct State: Decodable {
            struct Operation: Decodable { struct Result: Decodable { struct Receipt: Decodable { let itemId: String? }; let receipt: Receipt? }; let result: Result? }
            let operation: Operation
        }
        for _ in 0..<20 {
            try await Task.sleep(for: .milliseconds(700))
            if let id = try? await client.fresh("/api/library/transfers/\(started.receipt.operationId)", as: State.self).operation.result?.receipt?.itemId { return id }
        }
        throw APIError(status: 0, code: "PICTURE", message: "The picture is in the Library, but it's taking a while. Pick it from there in a moment.")
    }
}
