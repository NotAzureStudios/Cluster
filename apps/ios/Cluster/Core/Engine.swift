import Foundation
import JavaScriptCore

/// Cluster's own code for grids, decks and forms, the same the web runs, so sums,
/// layouts and live edits come out alike. Built from `apps/ios/Engine`.
@MainActor
enum Engine {
    static let context: JSContext = {
        let context = JSContext()!
        context.exceptionHandler = { _, error in
            assertionFailure("Engine: \(error?.toString() ?? "unknown error")")
        }
        if let url = Bundle.main.url(forResource: "engine", withExtension: "js"), let code = try? String(contentsOf: url, encoding: .utf8) {
            context.evaluateScript(code)
        }
        return context
    }()

    /// Calls `Engine.<name>`.
    static func call(_ name: String, _ arguments: Any...) -> JSValue? {
        context.objectForKeyedSubscript("Engine")?.invokeMethod(name, withArguments: arguments)
    }

    static func read<T: Decodable>(_ name: String, _ arguments: Any..., as type: T.Type = T.self) -> T? {
        decode(context.objectForKeyedSubscript("Engine")?.invokeMethod(name, withArguments: arguments))
    }

    static func decode<T: Decodable>(_ value: JSValue?) -> T? {
        guard let text = value?.toString(), value?.isString == true else { return nil }
        return try? JSONDecoder().decode(T.self, from: Data(text.utf8))
    }

    static func text(_ value: some Encodable) -> String {
        (try? JSONEncoder().encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    }
}
