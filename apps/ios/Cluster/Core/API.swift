import Foundation

struct APIError: LocalizedError, Equatable {
    let status: Int
    let code: String?
    let message: String
    var errorDescription: String? { message }

    static func decoding(_ status: Int, _ data: Data) -> APIError {
        struct Body: Decodable { let error: String?; let code: String? }
        let body = try? JSONDecoder().decode(Body.self, from: data)
        let fallback = status == 0 ? "Couldn't reach the server." : HTTPURLResponse.localizedString(forStatusCode: status).capitalized
        return APIError(status: status, code: body?.code, message: body?.error?.nonEmpty ?? fallback)
    }
}

/// Talks to one Cluster server the way the web app does: a session cookie,
/// a CSRF token on writes and an idempotency key on retryable writes. It
/// identifies as a native client, so the server skips browser origin checks.
final class ClusterAPI: @unchecked Sendable {
    let baseURL: URL
    var onSignedOut: (@Sendable () -> Void)?
    private let session: URLSession
    private let lock = NSLock()
    private var csrfToken: String?

    private static let csrfExempt: Set<String> = ["/api/auth/login", "/api/auth/mfa/challenge"]
    private static let sessionChanging: Set<String> = ["/api/auth/login", "/api/auth/mfa/challenge", "/api/auth/logout"]

    static let deviceID: String = {
        let key = "cluster.deviceId"
        if let existing = UserDefaults.standard.string(forKey: key) { return existing }
        let created = UUID().uuidString.lowercased()
        UserDefaults.standard.set(created, forKey: key)
        return created
    }()

    init(baseURL: URL) {
        self.baseURL = baseURL
        let configuration = URLSessionConfiguration.default
        configuration.httpCookieStorage = .shared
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

    func call<T: Decodable>(_ method: String, _ path: String, _ body: [String: Any]? = nil, as type: T.Type) async throws -> T {
        try decode(try await send(method, path, body), as: T.self)
    }

    func call(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws {
        _ = try await send(method, path, body)
    }

    func decode<T: Decodable>(_ data: Data, as type: T.Type) throws -> T {
        do { return try JSONDecoder.cluster.decode(T.self, from: data) }
        catch {
            #if DEBUG
            print("Cluster decode \(T.self) failed:", error)
            #endif
            throw APIError(status: 0, code: "DECODE", message: "This server sent something the app couldn't read. Update the app or the server.")
        }
    }

    private func send(_ method: String, _ path: String, _ body: [String: Any]?, retried: Bool = false) async throws -> Data {
        let route = String(path.split(separator: "?", maxSplits: 1).first ?? "")
        var request = URLRequest(url: url(for: path))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("ios", forHTTPHeaderField: "X-Cluster-Client-Host")
        request.setValue("2", forHTTPHeaderField: "X-Cluster-Client-Protocol")
        request.setValue(Self.deviceID, forHTTPHeaderField: "X-Cluster-Device-Id")
        request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-Client-Request-Id")
        if method != "GET" {
            request.httpBody = try JSONSerialization.data(withJSONObject: body ?? [:])
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if route.hasPrefix("/api/") && !Self.csrfExempt.contains(route) {
                request.setValue(try await csrf(), forHTTPHeaderField: "X-Cluster-CSRF")
            }
            if !route.hasPrefix("/api/auth/") {
                request.setValue(UUID().uuidString.lowercased(), forHTTPHeaderField: "X-Cluster-Idempotency-Key")
            }
        }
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
            return try await send(method, path, body, retried: true)
        }
        if Self.sessionChanging.contains(route) { setCSRF(nil) }
        guard (200..<300).contains(status) else {
            if status == 401 && !route.hasPrefix("/api/auth/") { setCSRF(nil); onSignedOut?() }
            throw APIError.decoding(status, data)
        }
        return data
    }

    private func csrf() async throws -> String {
        if let token = lock.withLock({ csrfToken }) { return token }
        struct Token: Decodable { let token: String }
        let token = try decode(try await send("GET", "/api/auth/csrf", nil), as: Token.self).token
        setCSRF(token)
        return token
    }

    private func setCSRF(_ token: String?) { lock.withLock { csrfToken = token } }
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
