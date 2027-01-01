import SwiftUI
import UIKit

/// A date, email or phone number found in a message.
struct DetectedItem: Identifiable, Equatable {
    enum Kind: String { case date, email, phone }
    let kind: Kind
    let text: String
    var date: Date?
    var hasTime = false
    var id: String { "\(kind.rawValue):\(text)" }

    var url: URL {
        var parts = URLComponents()
        parts.scheme = "cluster-detect"
        parts.host = kind.rawValue
        parts.queryItems = [URLQueryItem(name: "t", value: text)]
        return parts.url!
    }
}

enum MessageDetectors {
    private static let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.date.rawValue
        | NSTextCheckingResult.CheckingType.phoneNumber.rawValue | NSTextCheckingResult.CheckingType.link.rawValue)

    /// The message as styled text, with dates, emails and phone numbers as links the bubble handles.
    static func text(_ markdown: String) -> AttributedString {
        var attributed = Format.markdown(markdown)
        let plain = String(attributed.characters)
        let range = NSRange(plain.startIndex..., in: plain)
        for match in detector?.matches(in: plain, range: range) ?? [] {
            guard let found = Range(match.range, in: plain),
                  let lower = AttributedString.Index(found.lowerBound, within: attributed),
                  let upper = AttributedString.Index(found.upperBound, within: attributed) else { continue }
            let text = String(plain[found])
            let item: DetectedItem? = switch match.resultType {
            case .date: DetectedItem(kind: .date, text: text, date: match.date, hasTime: hasTime(text))
            case .phoneNumber: DetectedItem(kind: .phone, text: match.phoneNumber ?? text)
            case .link where match.url?.scheme == "mailto": DetectedItem(kind: .email, text: match.url?.absoluteString.replacingOccurrences(of: "mailto:", with: "") ?? text)
            default: nil
            }
            if let item {
                attributed[lower..<upper].link = item.url
                attributed[lower..<upper].underlineStyle = .init(pattern: .dot, color: nil)
            } else if match.resultType == .link, let url = match.url, ["http", "https"].contains(url.scheme ?? "") {
                attributed[lower..<upper].link = url
            }
        }
        return attributed
    }

    /// The first date someone wrote, for an event or a reminder made from it.
    static func firstDate(in text: String) -> DetectedItem? {
        let matches = detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)) ?? []
        guard let match = matches.first(where: { $0.resultType == .date }), let found = Range(match.range, in: text) else { return nil }
        return DetectedItem(kind: .date, text: String(text[found]), date: match.date, hasTime: hasTime(String(text[found])))
    }

    static func item(from url: URL) -> DetectedItem? {
        guard url.scheme == "cluster-detect", let kind = url.host.flatMap(DetectedItem.Kind.init(rawValue:)),
              let text = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "t" })?.value else { return nil }
        guard kind == .date else { return DetectedItem(kind: kind, text: text) }
        let match = detector?.firstMatch(in: text, range: NSRange(text.startIndex..., in: text))
        return DetectedItem(kind: .date, text: text, date: match?.date, hasTime: hasTime(text))
    }

    static func hasTime(_ text: String) -> Bool {
        text.range(of: #"\d:\d\d|\d\s?(am|pm|a\.m\.|p\.m\.)|noon|midnight|tonight"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    static func addToCalendar(_ item: DetectedItem, message: String, api: ClusterAPI) async throws {
        guard let start = item.date else { return }
        let calendar = Calendar.current
        let begins = item.hasTime ? start : calendar.startOfDay(for: start)
        let ends = item.hasTime ? begins.addingTimeInterval(3600) : calendar.date(byAdding: .day, value: 1, to: begins)!
        var title = message.replacingOccurrences(of: item.text, with: "").replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters))
        if title.isEmpty { title = "Event" }
        try await api.call("POST", "/api/calendar/events", [
            "title": String(title.prefix(120)), "eventType": "event", "allDay": !item.hasTime,
            "startsAt": ClusterDate.string(begins), "endsAt": ClusterDate.string(ends), "timezone": TimeZone.current.identifier,
            "visibility": "private", "attendeeIds": [String](), "reminderAudience": "owner", "reminderMinutes": item.hasTime ? 15 as Any : NSNull(),
        ])
    }

    static func saveContact(_ item: DetectedItem, api: ClusterAPI) async throws {
        let name = item.kind == .email
            ? item.text.split(separator: "@").first.map { $0.replacingOccurrences(of: #"[._-]+"#, with: " ", options: .regularExpression).capitalized } ?? item.text
            : item.text
        let entry = [["label": "", "value": item.text]]
        try await api.call("POST", "/api/contacts", item.kind == .email ? ["name": name, "emails": entry] : ["name": name, "phones": entry])
    }
}

/// A text field that opens on the emoji keyboard; the first emoji typed is the pick.
struct EmojiField: UIViewRepresentable {
    let onPick: (String) -> Void

    final class Field: UITextField {
        override var textInputMode: UITextInputMode? { UITextInputMode.activeInputModes.first { $0.primaryLanguage == "emoji" } ?? super.textInputMode }
    }

    func makeUIView(context: Context) -> Field {
        let field = Field()
        field.placeholder = "Pick an emoji"
        field.textAlignment = .center
        field.font = .systemFont(ofSize: 44)
        field.tintColor = .clear
        field.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        DispatchQueue.main.async { field.becomeFirstResponder() }
        return field
    }

    func updateUIView(_ uiView: Field, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(onPick: onPick) }

    final class Coordinator: NSObject {
        let onPick: (String) -> Void
        init(onPick: @escaping (String) -> Void) { self.onPick = onPick }
        @objc func changed(_ field: UITextField) {
            guard let first = field.text?.first(where: { $0.unicodeScalars.contains { $0.properties.isEmojiPresentation || $0.properties.isEmoji && $0.value > 0x238C } }) else { field.text = ""; return }
            onPick(String(first))
        }
    }
}
