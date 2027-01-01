import SwiftUI
import UIKit

extension Color {
    static let clusterAccent = Color(red: 87 / 255, green: 193 / 255, blue: 1)

    init?(hex: String?) {
        guard var value = hex?.trimmingCharacters(in: .whitespaces), value.hasPrefix("#") else { return nil }
        value.removeFirst()
        guard value.count == 6, let rgb = UInt32(value, radix: 16) else { return nil }
        self.init(red: Double((rgb >> 16) & 0xFF) / 255, green: Double((rgb >> 8) & 0xFF) / 255, blue: Double(rgb & 0xFF) / 255)
    }

    /// The same color, dark enough to read as text on a light screen.
    var forText: Color {
        let base = UIColor(self)
        return Color(uiColor: UIColor { traits in
            var (hue, saturation, brightness, alpha) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
            guard traits.userInterfaceStyle != .dark, base.getHue(&hue, saturation: &saturation, brightness: &brightness, alpha: &alpha) else { return base }
            return UIColor(hue: hue, saturation: min(1, saturation * 1.4), brightness: min(brightness, 0.62), alpha: alpha)
        })
    }
}

/// Comfortaa for titles, headers and figures; the system font for body and
/// detail text, which stays readable and narrow at small sizes. Both scale
/// with Dynamic Type.
enum Brand {
    enum Weight {
        case regular, medium, semibold, bold
        var fontName: String {
            switch self {
            case .regular: "Comfortaa-Regular"
            case .medium: "Comfortaa-Medium"
            case .semibold: "Comfortaa-SemiBold"
            case .bold: "Comfortaa-Bold"
            }
        }
    }

    /// Comfortaa: for titles, section headers and big figures only.
    static func font(_ size: CGFloat, _ weight: Weight = .medium, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(weight.fontName, size: size, relativeTo: style)
    }

    static func uiFont(_ size: CGFloat, _ weight: Weight, _ style: UIFont.TextStyle) -> UIFont {
        let base = UIFont(name: weight.fontName, size: size) ?? .systemFont(ofSize: size, weight: .semibold)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: base)
    }

    static func applyAppearance() {
        // Tab bars and segmented controls keep the system font: Comfortaa is
        // too wide for 5 tabs or 4 segments on a phone.
        if #available(iOS 26.0, *) {
            // Fonts only: a custom bar appearance would replace Liquid Glass.
            UINavigationBar.appearance().titleTextAttributes = [.font: uiFont(17, .bold, .headline)]
            UINavigationBar.appearance().largeTitleTextAttributes = [.font: uiFont(34, .bold, .largeTitle)]
            return
        }
        let standard = UINavigationBarAppearance()
        standard.configureWithDefaultBackground()
        let edge = UINavigationBarAppearance()
        edge.configureWithTransparentBackground()
        for appearance in [standard, edge] {
            appearance.titleTextAttributes = [.font: uiFont(17, .bold, .headline)]
            appearance.largeTitleTextAttributes = [.font: uiFont(32, .bold, .largeTitle)]
        }
        UINavigationBar.appearance().standardAppearance = standard
        UINavigationBar.appearance().compactAppearance = standard
        UINavigationBar.appearance().scrollEdgeAppearance = edge
    }
}

extension Font {
    // Body and detail text: the system font at Apple's text styles.
    static let cBody = Font.body
    static let cCallout = Font.callout
    static let cHeadline = Font.headline
    /// The second line of a row: who, when, where.
    static let cSubhead = Font.subheadline
    static let cFootnote = Font.footnote
    /// Small detail text. 13pt, the smallest size used for words you read.
    static let cCaption = Font.footnote
    /// Pills, badges and other tags.
    static let cTag = Font.caption.weight(.semibold)

    // Comfortaa, for titles and headers.
    static let cTitle = Brand.font(22, .bold, relativeTo: .title2)
    static let cLargeTitle = Brand.font(28, .bold, relativeTo: .title)
    /// A header above a group of rows, in the content.
    static let cSection = Brand.font(15, .bold, relativeTo: .subheadline)
    /// A big number on a stat tile.
    static let cFigure = Brand.font(24, .bold, relativeTo: .title2)
}

enum Priority {
    static func color(_ value: String?) -> Color {
        switch value {
        case "urgent": .red
        case "high": .orange
        case "low": .gray
        default: .clusterAccent
        }
    }

    static func label(_ value: String?) -> String? {
        switch value {
        case "urgent": "Urgent"
        case "high": "High"
        case "low": "Low"
        default: nil
        }
    }
}

enum Format {
    static func relative(_ date: Date?) -> String {
        guard let date else { return "" }
        if abs(date.timeIntervalSinceNow) < 60 { return "Just now" }
        return date.formatted(.relative(presentation: .named, unitsStyle: .abbreviated))
    }

    static func due(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "Today" }
        if calendar.isDateInTomorrow(date) { return "Tomorrow" }
        if calendar.isDateInYesterday(date) { return "Yesterday" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: .now), to: calendar.startOfDay(for: date)).day ?? 0
        if days > 0 && days < 7 { return date.formatted(.dateTime.weekday(.wide)) }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    /// "Today", "Tomorrow", "Wed" or "Dec 9": short enough for a time column.
    static func shortDay(_ date: Date) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "Today" }
        if calendar.isDateInTomorrow(date) { return "Tomorrow" }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: .now), to: calendar.startOfDay(for: date)).day ?? 0
        if days > 0 && days < 7 { return date.formatted(.dateTime.weekday(.abbreviated)) }
        return date.formatted(.dateTime.month(.abbreviated).day())
    }

    static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    /// "2026-11-28 18.04.31", for naming photos and videos taken in the app.
    static func fileStamp() -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyy-MM-dd HH.mm.ss"
        return formatter.string(from: .now)
    }

    static func markdown(_ text: String) -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
    }

    /// Markdown as one plain line, for a preview: "# Slice\n- [x] Lights" → "Slice · Lights".
    static func plain(_ markdown: String) -> String {
        let marks = try? NSRegularExpression(pattern: #"^\s*(#{1,6}\s+|>\s?|[-*•]\s+(\[[ xX]\]\s+)?|\d{1,4}[.)]\s+)"#)
        return markdown.split(whereSeparator: \.isNewline).compactMap { line -> String? in
            var text = String(line)
            if let marks { text = marks.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "") }
            text = text.replacingOccurrences(of: "**", with: "").replacingOccurrences(of: "__", with: "").replacingOccurrences(of: "`", with: "")
            return text.nonEmpty
        }
        .joined(separator: " · ")
    }

    static func greeting(_ name: String?) -> String {
        let hour = Calendar.current.component(.hour, from: .now)
        let part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"
        guard let first = name?.split(separator: " ").first else { return part }
        return "\(part), \(first)"
    }
}
