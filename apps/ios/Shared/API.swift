import Foundation

struct APIError: LocalizedError, Equatable {
    let status: Int
    let code: String?
    let message: String
    /// What the server wants before it carries on, when it asks who you are.
    var confirmation: Confirmation?
    var errorDescription: String? { message }

    static func decoding(_ status: Int, _ data: Data) -> APIError {
        struct Body: Decodable { let error: String?; let code: String?; let reauthenticationPurpose: String?; let reauthenticationReasonMode: String?; let pinAllowed: Bool?; let passwordAllowed: Bool?; let passkeyAvailable: Bool? }
        let body = try? JSONDecoder().decode(Body.self, from: data)
        let fallback = status == 0 ? "Couldn't reach the server." : HTTPURLResponse.localizedString(forStatusCode: status).capitalized
        let needs = body?.code == "AUTH_REAUTH_REQUIRED" ? body?.reauthenticationPurpose.map {
            Confirmation(purpose: $0, pinAllowed: body?.pinAllowed == true, passwordAllowed: body?.passwordAllowed == true,
                         passkeyAvailable: body?.passkeyAvailable == true, reasonRequired: body?.reauthenticationReasonMode == "required")
        } : nil
        return APIError(status: status, code: body?.code, message: body?.error?.nonEmpty ?? fallback, confirmation: needs)
    }
}

/// How the server wants to know it's you, for one kind of action.
struct Confirmation: Equatable, Sendable {
    let purpose: String
    let pinAllowed: Bool
    let passwordAllowed: Bool
    let passkeyAvailable: Bool
    let reasonRequired: Bool
    /// A PIN, a password or Face ID will do. Otherwise only a passkey does.
    var typed: Bool { pinAllowed || passwordAllowed }
}

/// Talks to one Cluster server the way the web app does: a session cookie,
/// a CSRF token on writes and an idempotency key on retryable writes. It
/// identifies as a native client, so the server skips browser origin checks.
final class ClusterAPI: @unchecked Sendable {
    let baseURL: URL
    var onSignedOut: (@Sendable () -> Void)?
    /// Asks who you are when the server wants to know. Returning lets what was asked for carry on.
    var onConfirm: (@Sendable (Confirmation) async throws -> Void)?
    /// What's kept for working offline, while someone's signed in. Widgets keep nothing.
    var offline: OfflineStore?
    /// Called when the server stops answering, and when it's back.
    var onReach: (@Sendable (Bool) -> Void)?
    private var reachable = true
    private let session: URLSession
    private let lock = NSLock()
    private var csrfToken: String?

    /// Sign-in steps run before there is a session, so they can't fetch a CSRF
    /// token (/api/auth/csrf answers 401 "Login required."). The server skips
    /// its CSRF check for exactly these routes (CSRF_EXEMPT_PATHS).
    static let signInRoutes: Set<String> = [
        "/api/auth/login", "/api/auth/mfa/challenge",
        "/api/auth/passkeys/login/start", "/api/auth/passkeys/login/verify",
        "/api/auth/mfa/passkeys/challenge",
        "/api/auth/biometric/login/start", "/api/auth/biometric/login/verify",
    ]
    static let csrfExempt: Set<String> = signInRoutes
    /// Routes that start or end a session, so the cached CSRF token is dropped.
    static let sessionChanging: Set<String> = signInRoutes.union(["/api/auth/logout", "/api/auth/reauth"])

    static let deviceID: String = {
        let key = "cluster.deviceId"
        if let existing = UserDefaults.standard.string(forKey: key) { return existing }
        let created = UUID().uuidString.lowercased()
        UserDefaults.standard.set(created, forKey: key)
        return created
    }()

    /// Which device this says it is. The server ends a session that a second device turns up with.
    let device: String?

    /// `cookies` gives a private, in-memory session (widgets), which says it's `device`:
    /// the app the session came from. Otherwise the app's shared cookie store is used.
    init(baseURL: URL, cookies: [HTTPCookie]? = nil, device: String? = nil) {
        self.baseURL = baseURL
        self.device = cookies == nil ? Self.deviceID : device
        let configuration = cookies == nil ? URLSessionConfiguration.default : URLSessionConfiguration.ephemeral
        if let cookies {
            configuration.httpCookieStorage?.cookieAcceptPolicy = .always
            cookies.forEach { configuration.httpCookieStorage?.setCookie($0) }
        } else {
            configuration.httpCookieStorage = .shared
        }
        configuration.httpCookieAcceptPolicy = .always
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        #if DEBUG
        if Demo.isOn { configuration.protocolClasses = [DemoURLProtocol.self] }
        #endif
        session = URLSession(configuration: configuration)
    }

    /// "studio.example.com" → https://studio.example.com. An explicit
    /// http:// is kept for servers on a LAN.
    static func normalize(_ input: String) throws -> URL {
        var raw = input.trimmingCharacters(in: .whitespacesAndNewlines)
        while raw.hasSuffix("/") { raw.removeLast() }
        if !raw.lowercased().hasPrefix("http://") && !raw.lowercased().hasPrefix("https://") { raw = "https://" + raw }
        guard let url = URL(string: raw), let host = url.host, !host.isEmpty else {
            throw APIError(status: 0, code: "BAD_ADDRESS", message: "Enter your server's address, like studio.example.com.")
        }
        return url
    }

    /// Confirms an address is a Cluster server before saving it.
    static func probe(_ url: URL) async throws {
        struct Live: Decodable { let live: Bool? }
        var request = URLRequest(url: url.appending(path: "health/live"))
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 12
        let data: Data
        do { (data, _) = try await URLSession.shared.data(for: request) }
        catch { throw APIError(status: 0, code: "UNREACHABLE", message: "Couldn't reach that server. Check the address and your connection.") }
        guard (try? JSONDecoder().decode(Live.self, from: data))?.live == true else {
            throw APIError(status: 0, code: "NOT_CLUSTER", message: "That address isn't a Cluster server.")
        }
    }

    func url(for path: String) -> URL {
        if let absolute = URL(string: path), absolute.scheme != nil { return absolute }
        return URL(string: path, relativeTo: baseURL)?.absoluteURL ?? baseURL
    }

    func get<T: Decodable>(_ path: String, as type: T.Type = T.self) async throws -> T {
        try decode(try await send("GET", path, nil), as: T.self)
    }

    /// Straight from the server, never a kept copy.
    func fresh<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        try decode(try await deliver("GET", path, nil), as: T.self)
    }

    func call<T: Decodable>(_ method: String, _ path: String, _ body: [String: Any]? = nil, as type: T.Type) async throws -> T {
        try decode(try await send(method, path, body), as: T.self)
    }

    /// The reply as plain JSON, for edits that send back every field the
    /// server gave (so nothing the app doesn't show is lost).
    func json(_ path: String) async throws -> [String: Any] {
        let data = try await send("GET", path, nil)
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw APIError(status: 0, code: "DECODE", message: "The server's reply couldn't be read. Update the app or the server.")
        }
        return object
    }

    /// The server's own words for code that reads them itself. `kept` allows the offline copy.
    func text(_ method: String, _ path: String, _ body: String? = nil, kept: Bool = false) async throws -> String {
        let fields = try body.map { try JSONSerialization.jsonObject(with: Data($0.utf8)) as? [String: Any] ?? [:] }
        return String(decoding: try await (kept ? send(method, path, fields) : deliver(method, path, fields)), as: UTF8.self)
    }

    func call(_ method: String, _ path: String, _ body: [String: Any]? = nil, headers: [String: String] = [:]) async throws {
        _ = try await send(method, path, body, headers: headers)
    }

    func decode<T: Decodable>(_ data: Data, as type: T.Type) throws -> T {
        do { return try JSONDecoder.cluster.decode(T.self, from: data) }
        catch {
            #if DEBUG
            print("Cluster decode \(T.self) failed:", error)
            #endif
            throw APIError(status: 0, code: "DECODE", message: "The server's reply couldn't be read. Update the app or the server.")
        }
    }

    private func makeRequest(_ method: String, _ path: String) -> URLRequest {
        var request = URLRequest(url: url(for: path))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("ios", forHTTPHeaderField: "X-Cluster-Client-Host")
        request.setValue("2", forHTTPHeaderField: "X-Cluster-Client-Protocol")
        if let device { request.setValue(device, forHTTPHeaderField: "X-Cluster-Device-Id") }
        request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-Client-Request-Id")
        return request
    }

    /// Reads fall back to the last copy, and changes that can wait do, when the server can't be reached.
    private func send(_ method: String, _ path: String, _ body: [String: Any]?, raw: Data? = nil,
                      headers: [String: String] = [:]) async throws -> Data {
        guard let offline, raw == nil else { return try await deliver(method, path, body, raw: raw, headers: headers) }
        let keeps = method == "GET" && OfflineStore.keeps(path)
        let waits = OfflineStore.canWait(method, path, body)
        let key = UUID().uuidString.lowercased()
        do {
            let data = try await deliver(method, path, body, headers: headers, key: key, timeout: waits || (keeps && offline.has(path)) ? 12 : nil)
            reached(true)
            guard keeps else { return data }
            offline.save(path, data)
            return offline.withWaiting(path, data)
        } catch let failure as APIError {
            guard failure.unreachable else {
                if failure.status != 0 { reached(true) }
                if keeps, [403, 404].contains(failure.status) { offline.drop(path) }
                throw failure
            }
            reached(false)
            if keeps, let copy = offline.copy(path) { return offline.withWaiting(path, copy) }
            if waits { return offline.wait(method, path, body ?? [:], key: key) }
            throw failure
        }
    }

    private func reached(_ answer: Bool) {
        guard lock.withLock({ let changed = reachable != answer; reachable = answer; return changed }) else { return }
        onReach?(answer)
    }

    /// Sends what waited, oldest first. Stops if the server goes away again.
    func sendWaiting() async {
        guard let offline, offline.startSending() else { return }
        defer { offline.stopSending() }
        for row in offline.waiting where row.problem == nil {
            do {
                _ = try await deliver(row.method, row.path, row.fields, key: row.id)
                offline.sent(row.id)
            } catch let failure as APIError {
                if failure.unreachable || [401, 408, 429].contains(failure.status) { return }
                // The first try did arrive; only its answer was lost.
                if ["IDEMPOTENCY_KEY_REUSED", "IDEMPOTENCY_ALREADY_COMMITTED"].contains(failure.code) { offline.sent(row.id) }
                else { offline.refuse(row.id, failure.message) }
            } catch { return }
        }
        for note in offline.closedDrafts {
            guard let draft = offline.draft(note), let now = try? await fresh("/api/library/\(note)/live", as: NoteSnapshot.self) else { continue }
            let text = TextOT.merge(base: draft.base, local: draft.text, server: now.text)
            var body: [String: Any] = ["clientId": "ios-" + UUID().uuidString.lowercased(), "baseSeq": now.seq]
            if text != now.text { body["op"] = TextOT.json(TextOT.diff(now.text, text)) }
            if draft.title != draft.baseTitle { body["title"] = draft.title }
            if body.count > 2, (try? await deliver("POST", "/api/library/\(note)/live", body)) == nil { continue }
            offline.keep(nil, for: note)
        }
    }

    private func deliver(_ method: String, _ path: String, _ body: [String: Any]?, raw: Data? = nil, headers: [String: String] = [:],
                         key: String = UUID().uuidString.lowercased(), timeout: TimeInterval? = nil, retried: Bool = false) async throws -> Data {
        let route = String(path.split(separator: "?", maxSplits: 1).first ?? "")
        var request = makeRequest(method, path)
        if method != "GET" {
            if let raw {
                request.httpBody = raw
            } else {
                request.httpBody = try JSONSerialization.data(withJSONObject: body ?? [:])
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            if route.hasPrefix("/api/") && !Self.csrfExempt.contains(route) {
                request.setValue(try await csrf(), forHTTPHeaderField: "X-Cluster-CSRF")
            }
            if !route.hasPrefix("/api/auth/") {
                request.setValue(key, forHTTPHeaderField: "X-Cluster-Idempotency-Key")
            }
        }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        if raw != nil { request.timeoutInterval = 120 } else if let timeout { request.timeoutInterval = timeout }
        let data: Data
        let response: URLResponse
        do { (data, response) = try await session.data(for: request) }
        catch {
            if Task.isCancelled { throw CancellationError() }
            throw APIError(status: 0, code: "OFFLINE", message: "Couldn't reach your Cluster server.")
        }
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        if status == 403, !retried, http?.value(forHTTPHeaderField: "x-cluster-csrf-invalid") == "1" {
            setCSRF(nil)
            return try await deliver(method, path, body, raw: raw, headers: headers, key: key, timeout: timeout, retried: true)
        }
        if Self.sessionChanging.contains(route) { setCSRF(nil) }
        guard (200..<300).contains(status) else {
            if status == 401 && !route.hasPrefix("/api/auth/") { setCSRF(nil); onSignedOut?() }
            let failure = APIError.decoding(status, data)
            // It wants to know it's you: ask, then do what was asked. A read never brings that up by itself.
            if let needs = failure.confirmation, let onConfirm, method != "GET", !retried, !route.hasPrefix("/api/auth/reauth") {
                try await onConfirm(needs)
                return try await deliver(method, path, body, raw: raw, headers: headers, timeout: timeout, retried: true)
            }
            throw failure
        }
        return data
    }

    /// Downloads a server file to a temporary location named like the original.
    func download(_ path: String, fileName: String) async throws -> URL {
        let (temporary, response) = try await session.download(for: makeRequest("GET", path))
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw APIError(status: (response as? HTTPURLResponse)?.statusCode ?? 0, code: "DOWNLOAD", message: "Couldn't download that file.")
        }
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let destination = folder.appending(path: fileName)
        try FileManager.default.moveItem(at: temporary, to: destination)
        return destination
    }

    /// Stages a local file with the server's resumable upload sessions and
    /// returns the upload ID to attach to a Library item.
    func upload(_ file: URL, name: String, mimeType: String, progress: @escaping (Double) -> Void) async throws -> String {
        struct Session: Decodable { let uploadId: String; let receivedBytes: Int64?; let chunkSize: Int?; let transferMode: String?; let totalParts: Int? }
        struct Received: Decodable { let receivedBytes: Int64 }
        let size = (try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value ?? 0
        let session = try await call("POST", "/api/uploads", ["fileName": name, "totalBytes": size, "contentType": mimeType], as: Session.self)
        if session.transferMode == "direct" {
            try await uploadDirect(file, uploadId: session.uploadId, size: size, partSize: session.chunkSize, totalParts: session.totalParts, progress: progress)
            try await call("POST", "/api/uploads/\(session.uploadId)/complete")
            return session.uploadId
        }
        let chunkSize = max(256 * 1024, min(8 * 1024 * 1024, session.chunkSize ?? 4 * 1024 * 1024))
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var offset = session.receivedBytes ?? 0
        while offset < size {
            try Task.checkCancellation()
            try handle.seek(toOffset: UInt64(offset))
            let chunk = try handle.read(upToCount: chunkSize) ?? Data()
            guard !chunk.isEmpty else { break }
            let end = offset + Int64(chunk.count)
            let data = try await send("PUT", "/api/uploads/\(session.uploadId)/chunks", nil, raw: chunk, headers: [
                "Content-Type": "application/octet-stream",
                "Content-Range": "bytes \(offset)-\(end - 1)/\(size)",
            ])
            let received = try decode(data, as: Received.self).receivedBytes
            guard received > offset else { throw APIError(status: 0, code: "UPLOAD_OFFSET", message: "The upload stalled. Try again.") }
            offset = received
            progress(Double(offset) / Double(max(size, 1)))
        }
        try await call("POST", "/api/uploads/\(session.uploadId)/complete")
        return session.uploadId
    }

    /// Object storage: each part goes straight to a URL the server signs, then
    /// the server records the part's ETag.
    private func uploadDirect(_ file: URL, uploadId: String, size: Int64, partSize: Int?, totalParts: Int?,
                              progress: @escaping (Double) -> Void) async throws {
        struct Part: Decodable { let url: String?; let sizeBytes: Int64?; let completed: Bool? }
        let requested: Int = partSize ?? 16 * 1024 * 1024
        let part = Int64(Swift.max(5 * 1024 * 1024, requested))
        let estimated = Int((size + part - 1) / part)
        let parts: Int = Swift.max(1, totalParts ?? estimated)
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        for number in 1...parts {
            try Task.checkCancellation()
            let start = Int64(number - 1) * part
            let signed = try await get("/api/uploads/\(uploadId)/parts/\(number)/url", as: Part.self)
            if signed.completed != true {
                guard let address = signed.url, let url = URL(string: address) else {
                    throw APIError(status: 0, code: "UPLOAD_DIRECT_URL_MISSING", message: "The server didn't return an upload address.")
                }
                try handle.seek(toOffset: UInt64(start))
                let length: Int64 = Swift.min(signed.sizeBytes ?? part, size - start)
                let chunk = try handle.read(upToCount: Int(length)) ?? Data()
                var request = URLRequest(url: url)
                request.httpMethod = "PUT"
                request.timeoutInterval = 300
                let (_, response) = try await URLSession.shared.upload(for: request, from: chunk)
                let http = response as? HTTPURLResponse
                guard let http, (200..<300).contains(http.statusCode) else {
                    throw APIError(status: http?.statusCode ?? 0, code: "UPLOAD_DIRECT_PART_FAILED", message: "Storage rejected part \(number) of the upload.")
                }
                guard let etag = http.value(forHTTPHeaderField: "ETag")?.nonEmpty else {
                    throw APIError(status: 502, code: "UPLOAD_DIRECT_ETAG_UNAVAILABLE", message: "Storage didn't return the part's ETag.")
                }
                try await call("POST", "/api/uploads/\(uploadId)/parts/\(number)/complete", ["etag": etag, "sizeBytes": chunk.count])
            }
            let sent: Int64 = Swift.min(size, start + part)
            progress(Double(sent) / Double(Swift.max(size, Int64(1))))
        }
    }

    /// Sends one chunk of a chat picture or video to the offset the server expects.
    func putChunk(_ path: String, _ chunk: Data) async throws -> Data {
        try await send("PUT", path, nil, raw: chunk, headers: ["Content-Type": "application/octet-stream"])
    }

    /// The server's live stream (Server-Sent Events): chat, tickets, notifications.
    func stream(_ path: String) async throws -> URLSession.AsyncBytes {
        var request = makeRequest("GET", path)
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        // The server pings every 25 seconds; silence longer than this means the stream died.
        request.timeoutInterval = 75
        let (bytes, response) = try await session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            if status == 401 { onSignedOut?() }
            throw APIError(status: status, code: "STREAM", message: "Live updates aren't available.")
        }
        return bytes
    }

    /// Cookies for players (AVFoundation) that don't share the URL session.
    var cookies: [HTTPCookie] { HTTPCookieStorage.shared.cookies(for: baseURL) ?? [] }

    private func csrf() async throws -> String {
        if let token = lock.withLock({ csrfToken }) { return token }
        struct Token: Decodable { let token: String }
        let token = try decode(try await deliver("GET", "/api/auth/csrf", nil), as: Token.self).token
        setCSRF(token)
        return token
    }

    private func setCSRF(_ token: String?) { lock.withLock { csrfToken = token } }
}

/// What the app shares with its widgets: the server address and session
/// cookie, kept in a keychain group both targets can read. No App Group or
/// portal setup is needed for a team-prefixed keychain group.
enum SharedStore {
    static let serverKey = "cluster.server"
    static var serverURL: URL? { UserDefaults.standard.string(forKey: serverKey).flatMap(URL.init(string:)) }

    /// `device` is missing from copies saved by older versions.
    private struct Session: Codable { let server: String; let cookies: [[String: String]]; let device: String? }

    /// No access group is named: new items go to the first group in the entitlements, which is
    /// the shared one, and lookups cover every group the target can read.
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "cluster.session",
                                               kSecAttrAccount as String: "current"]

    /// Called by the app whenever its session changes.
    static func save(server: URL?) {
        SecItemDelete(query as CFDictionary)
        guard let server, let data = pack(server: server, cookies: HTTPCookieStorage.shared.cookies(for: server) ?? [], device: ClusterAPI.deviceID) else { return }
        var item = query
        item[kSecValueData as String] = data
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }

    static func pack(server: URL, cookies: [HTTPCookie], device: String) -> Data? {
        let cookies = cookies.map { cookie in
            Dictionary(uniqueKeysWithValues: (cookie.properties ?? [:]).compactMap { entry -> (String, String)? in
                let text = entry.value as? String ?? (entry.value as? Date).map(ClusterDate.string)
                return text.map { (entry.key.rawValue, $0) }
            })
        }
        return try? JSONEncoder().encode(Session(server: server.absoluteString, cookies: cookies, device: device))
    }

    /// The app's session for widgets, shortcuts and lock-screen buttons, if it has signed in.
    static func load() -> ClusterAPI? {
        var item = query
        item[kSecReturnData as String] = true
        var result: AnyObject?
        guard SecItemCopyMatching(item as CFDictionary, &result) == errSecSuccess, let data = result as? Data, let session = unpack(data) else { return nil }
        return ClusterAPI(baseURL: session.server, cookies: session.cookies, device: session.device)
    }

    static func unpack(_ data: Data) -> (server: URL, cookies: [HTTPCookie], device: String?)? {
        guard let session = try? JSONDecoder().decode(Session.self, from: data), let server = URL(string: session.server) else { return nil }
        let cookies = session.cookies.compactMap { fields -> HTTPCookie? in
            var properties: [HTTPCookiePropertyKey: Any] = [:]
            for (key, value) in fields {
                if key == HTTPCookiePropertyKey.expires.rawValue {
                    if let date = ClusterDate.parse(value) { properties[.expires] = date }
                } else {
                    properties[HTTPCookiePropertyKey(key)] = value
                }
            }
            return HTTPCookie(properties: properties)
        }
        return (server, cookies, session.device)
    }
}

enum ClusterDate {
    private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private static let plain = ISO8601DateFormatter()
    private static let day: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withFullDate]
        return formatter
    }()

    static func parse(_ raw: String) -> Date? {
        fractional.date(from: raw) ?? plain.date(from: raw) ?? day.date(from: raw)
    }

    static func string(_ date: Date) -> String { fractional.string(from: date) }

    /// The day a date-only value means. The web saves those as midnight UTC, which reads as
    /// the evening before in America, so midnight UTC is taken as that day wherever you are.
    static func calendarDay(_ date: Date) -> Date {
        var utc = Calendar(identifier: .gregorian)
        utc.timeZone = TimeZone(identifier: "UTC") ?? .current
        guard utc.startOfDay(for: date) == date else { return Calendar.current.startOfDay(for: date) }
        return Calendar.current.date(from: utc.dateComponents([.year, .month, .day], from: date)) ?? date
    }
}

extension JSONDecoder {
    static let cluster: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let raw = try container.decode(String.self)
            guard let date = ClusterDate.parse(raw) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unreadable date \(raw)")
            }
            return date
        }
        return decoder
    }()
}

extension String {
    var nonEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
