import CryptoKit
import Foundation

/// What this device keeps so Cluster works without a connection: the last copy
/// of what was read, and changes waiting to be sent. One folder per person and
/// server; signing out removes the copies.
final class OfflineStore: @unchecked Sendable {
    struct Waiting: Codable, Identifiable, Equatable {
        /// Also the idempotency key, so the server applies it once however often it's sent.
        let id: String
        let method: String
        let path: String
        let body: Data
        let at: Date
        /// Why the server refused it.
        var problem: String?

        var fields: [String: Any] { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:] }
        var title: String {
            let parts = path.split(separator: "/").map(String.init)
            let kind = switch (parts.dropFirst().first ?? "", parts.last ?? "") {
            case (_, "messages"): parts.contains("tickets") ? "Ticket reply" : "Message"
            case (_, "comments"), ("entity-comments", _): "Comment"
            case (_, "move"): "Card move"
            case ("checklist", _), (_, "checklist"): "Checklist"
            default: "Notifications"
            }
            let words = (fields["body"] as? String ?? fields["text"] as? String)?.nonEmpty
            return words.map { "\(kind): \($0)" } ?? kind
        }
    }

    /// Note typing the server hasn't taken yet, and the text it was typed on.
    struct NoteDraft: Codable, Equatable {
        var base: String
        var baseTitle: String
        var text: String
        var title: String
    }

    private static let personKey = "cluster.offline.person"
    private static let keepFor: TimeInterval = 14 * 24 * 60 * 60

    private let folder: URL
    private let lock = NSLock()
    private var rows: [Waiting]
    private var sending = false
    private var openNotes: Set<String> = []

    init(server: URL, person: String, root: URL = .applicationSupportDirectory) {
        folder = root.appending(path: "Offline/\(Self.name("\(server.absoluteString) \(person)"))")
        var place = folder
        try? FileManager.default.createDirectory(at: folder.appending(path: "copies"), withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: folder.appending(path: "notes"), withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? place.setResourceValues(values)
        rows = (try? Data(contentsOf: folder.appending(path: "waiting.json"))).flatMap { try? JSONDecoder().decode([Waiting].self, from: $0) } ?? []
    }

    /// Whoever was signed in to this server last, until they sign out.
    static func last(on server: URL) -> OfflineStore? {
        guard let saved = UserDefaults.standard.dictionary(forKey: personKey) as? [String: String],
              saved["server"] == server.absoluteString, let person = saved["id"] else { return nil }
        return OfflineStore(server: server, person: person)
    }

    static func remember(server: URL, person: String) {
        UserDefaults.standard.set(["server": server.absoluteString, "id": person], forKey: personKey)
    }

    /// Signed out: the copies go. Unsent changes stay for when this person is back.
    func forget() {
        UserDefaults.standard.removeObject(forKey: Self.personKey)
        let copies = folder.appending(path: "copies")
        try? FileManager.default.removeItem(at: copies)
        try? FileManager.default.createDirectory(at: copies, withIntermediateDirectories: true)
    }

    private static func name(_ text: String) -> String {
        SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private func write(_ data: Data, to file: URL) {
        try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    // MARK: Copies

    /// What people read on the go, as on the web. Admin, vault, personnel and search answers are never kept.
    static func keeps(_ path: String) -> Bool {
        let route = String(path.prefix { $0 != "?" })
        if ["/api/me", "/api/me/preferences", "/api/setup/status"].contains(route) { return true }
        let readable = "^/api/(activity|announcements|boards|calendar|cards|chat|client-state|contacts|custom-fields|entity-comments|labels|library|my-knowledge|notifications|onboarding|packets|people|project-types|projects|schedule|studio/tickets|team|teams|tickets|time|timeline|trends|users|whiteboards|widgets|work|youtube/overview)(/|$)"
        let secret = "/(admin|management|governance|permissions|reveal|secrets?|access|sharing|audit)(/|$)"
        return route.range(of: readable, options: .regularExpression) != nil && route.range(of: secret, options: .regularExpression) == nil
    }

    private func file(_ path: String) -> URL { folder.appending(path: "copies/\(Self.name(path)).json") }

    func save(_ path: String, _ data: Data) { write(data, to: file(path)) }
    func drop(_ path: String) { try? FileManager.default.removeItem(at: file(path)) }

    private func age(_ path: String) -> TimeInterval? {
        let saved = (try? FileManager.default.attributesOfItem(atPath: file(path).path))?[.modificationDate] as? Date
        return saved.map { Date().timeIntervalSince($0) }
    }

    func has(_ path: String) -> Bool { age(path).map { $0 < Self.keepFor } ?? false }
    func copy(_ path: String) -> Data? { has(path) ? try? Data(contentsOf: file(path)) : nil }

    // MARK: Changes waiting to be sent

    var waiting: [Waiting] { lock.withLock { rows } }

    /// Ticking things off and writing to people. The clock, approvals and Admin need the server.
    static func canWait(_ method: String, _ path: String, _ body: [String: Any]?) -> Bool {
        // Nothing can point at something the server hasn't seen yet.
        guard !path.contains("/waiting-") else { return false }
        // Pictures and videos upload after their message, so those need a connection.
        if let files = body?["attachments"] as? [Any], !files.isEmpty { return false }
        // So do polls and messages for a set time.
        if body?["sendAt"] != nil || body?["poll"] != nil { return false }
        let actions = [
            "POST": "^/api/(cards/[^/?]+/(checklist|comments|move)|chat/conversations/[^/?]+/messages|studio/tickets/[^/?]+/messages|notifications/(read|dismiss|snooze|acknowledge)|entity-comments)$",
            "PATCH": "^/api/checklist/[^/?]+$",
        ]
        return actions[method].map { path.range(of: $0, options: .regularExpression) != nil } ?? false
    }

    /// Keeps a change for later and answers as the server would have.
    func wait(_ method: String, _ path: String, _ body: [String: Any], key: String) -> Data {
        var body = body
        // A move is about where the card goes, whatever else happened to it meanwhile.
        if path.hasSuffix("/move") { body["expectedRevision"] = nil }
        let row = Waiting(id: key, method: method, path: path, body: (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8), at: Date())
        change { $0.append(row) }
        let reply: [String: Any] = path.hasPrefix("/api/chat/") && path.hasSuffix("/messages") ? ["message": message(row), "uploads": [Any]()] : ["ok": true]
        return (try? JSONSerialization.data(withJSONObject: reply)) ?? Data("{}".utf8)
    }

    func sent(_ id: String) { change { $0.removeAll { $0.id == id } } }
    func refuse(_ id: String, _ reason: String) {
        change { rows in if let index = rows.firstIndex(where: { $0.id == id }) { rows[index].problem = reason } }
    }

    private func change(_ edit: (inout [Waiting]) -> Void) {
        lock.withLock {
            edit(&rows)
            if let data = try? JSONEncoder().encode(rows) { write(data, to: folder.appending(path: "waiting.json")) }
        }
    }

    /// One sender at a time; false if one is already going.
    func startSending() -> Bool { lock.withLock { if sending { return false }; sending = true; return true } }
    func stopSending() { lock.withLock { sending = false } }

    // MARK: Showing them

    private var me: [String: Any] {
        copy("/api/me").flatMap { (try? JSONSerialization.jsonObject(with: $0)) as? [String: Any] }?["user"] as? [String: Any] ?? [:]
    }

    private func message(_ row: Waiting) -> [String: Any] {
        let fields = row.fields, me = self.me
        let name = [me["preferredName"], me["displayName"], me["username"]].compactMap { ($0 as? String)?.nonEmpty }.first
        return [
            "id": "waiting-\(row.id)", "conversationId": row.path.split(separator: "/").dropFirst(3).first.map(String.init) ?? "",
            "createdAt": ClusterDate.string(row.at), "priority": fields["priority"] ?? "normal", "deleted": false, "body": fields["body"] ?? "",
            "author": ["id": me["id"] ?? "", "name": name ?? "You", "avatarUrl": me["avatarUrl"] ?? NSNull()],
            "reactions": [Any](), "attachments": [Any](), "objects": [Any](), "pendingAttachments": 0,
            "kind": fields["note"] as? Bool == true ? "note" : "message", "threadId": fields["threadId"] ?? NSNull(),
        ]
    }

    /// An answer from the server, or a copy of one, with this device's unsent changes in it.
    func withWaiting(_ path: String, _ data: Data) -> Data {
        let rows = waiting.filter { $0.problem == nil }
        guard !rows.isEmpty, !path.contains("before="), var root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return data }
        let route = String(path.prefix { $0 != "?" })
        for row in rows { apply(row, to: &root, route: route) }
        return (try? JSONSerialization.data(withJSONObject: root)) ?? data
    }

    private func apply(_ row: Waiting, to root: inout [String: Any], route: String) {
        let parts = row.path.split(separator: "/").map(String.init)
        guard parts.count >= 3 else { return }
        let fields = row.fields
        func edit(_ key: String, _ change: (inout [[String: Any]]) -> Void) {
            var list = root[key] as? [[String: Any]] ?? []
            change(&list)
            root[key] = list
        }
        switch (parts[1], parts.last!) {
        case ("cards", "checklist") where route == "/api/cards/\(parts[2])":
            edit("checklistItems") { $0.append(["id": "waiting-\(row.id)", "text": fields["text"] ?? "", "completed": false]) }
        case ("cards", "comments") where route == "/api/cards/\(parts[2])":
            let comment: [String: Any] = ["id": "waiting-\(row.id)", "body": fields["body"] ?? "", "createdAt": ClusterDate.string(row.at), "user": me]
            edit("comments") { $0.append(comment) }
        case ("cards", "move") where route == "/api/cards/\(parts[2])":
            root["listId"] = fields["listId"]
        case ("cards", "move") where route.hasPrefix("/api/boards/"):
            edit("lists") { lists in
                var moved: [String: Any]?
                for index in lists.indices {
                    guard var cards = lists[index]["cards"] as? [[String: Any]], let at = cards.firstIndex(where: { $0["id"] as? String == parts[2] }) else { continue }
                    moved = cards.remove(at: at)
                    lists[index]["cards"] = cards
                }
                guard var card = moved, let target = lists.firstIndex(where: { $0["id"] as? String == fields["listId"] as? String }) else { return }
                card["listId"] = fields["listId"]
                lists[target]["cards"] = (lists[target]["cards"] as? [[String: Any]] ?? []) + [card]
            }
        case ("checklist", _) where route.hasPrefix("/api/cards/"):
            edit("checklistItems") { items in
                for index in items.indices where items[index]["id"] as? String == parts[2] { items[index]["completed"] = fields["completed"] }
            }
        case ("chat", "messages") where route == row.path:
            edit("messages") { $0.append(message(row)) }
        case ("studio", "messages") where route + "/messages" == row.path:
            let author = (message(row)["author"] as? [String: Any])?["name"] ?? "You"
            let reply: [String: Any] = ["id": "waiting-\(row.id)", "authorKind": "studio", "author": author, "note": fields["note"] ?? false, "body": fields["body"] ?? "", "createdAt": ClusterDate.string(row.at)]
            edit("messages") { $0.append(reply) }
        case ("notifications", let change) where route == "/api/notifications/feed":
            let ids = Set(fields["ids"] as? [String] ?? [])
            edit("sections") { sections in
                for index in sections.indices {
                    var items = sections[index]["items"] as? [[String: Any]] ?? []
                    if change == "dismiss" || change == "snooze" { items.removeAll { ids.contains($0["id"] as? String ?? "") } }
                    else { for item in items.indices where ids.contains(items[item]["id"] as? String ?? "") { items[item]["read"] = fields["read"] ?? true } }
                    sections[index]["items"] = items
                }
                sections.removeAll { ($0["items"] as? [Any])?.isEmpty ?? true }
            }
        case ("notifications", "read") where route == "/api/notifications":
            let ids = Set(fields["ids"] as? [String] ?? [])
            edit("items") { items in
                for index in items.indices where ids.contains(items[index]["id"] as? String ?? "") { items[index]["read"] = fields["read"] ?? true }
            }
        case ("notifications", "dismiss") where route == "/api/notifications":
            let ids = Set(fields["ids"] as? [String] ?? [])
            edit("items") { $0.removeAll { ids.contains($0["id"] as? String ?? "") } }
        default: break
        }
    }

    // MARK: Notes

    private func noteFile(_ id: String) -> URL { folder.appending(path: "notes/\(id).json") }

    func draft(_ note: String) -> NoteDraft? {
        (try? Data(contentsOf: noteFile(note))).flatMap { try? JSONDecoder().decode(NoteDraft.self, from: $0) }
    }

    /// nil once the server has all of it.
    func keep(_ draft: NoteDraft?, for note: String) {
        if let draft, let data = try? JSONEncoder().encode(draft) { write(data, to: noteFile(note)) }
        else { try? FileManager.default.removeItem(at: noteFile(note)) }
    }

    /// An open note sends its own typing.
    func noteOpened(_ id: String) { lock.withLock { _ = openNotes.insert(id) } }
    func noteClosed(_ id: String) { lock.withLock { _ = openNotes.remove(id) } }

    var closedDrafts: [String] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder.appending(path: "notes"), includingPropertiesForKeys: nil)) ?? []
        let open = lock.withLock { openNotes }
        return files.map { $0.deletingPathExtension().lastPathComponent }.filter { !open.contains($0) }
    }
}

/// A live note as the server has it.
struct NoteSnapshot: Decodable { let text: String; let title: String; let seq: Int; var script: NoteScript? = nil }
/// What a note is when it's a scene or a video's script.
struct NoteScript: Decodable, Equatable { let id: String; let projectId: String; let kind: String; let status: String }

extension APIError {
    /// No answer from Cluster itself: no connection, or the proxy in front couldn't reach it.
    var unreachable: Bool { code == "OFFLINE" || [502, 503, 504].contains(status) || (520...530).contains(status) }
}
