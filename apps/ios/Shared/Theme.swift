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

/// Comfortaa throughout, scaled with Dynamic Type.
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

    static func font(_ size: CGFloat, _ weight: Weight = .medium, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom(weight.fontName, size: size, relativeTo: style)
    }

    static func uiFont(_ size: CGFloat, _ weight: Weight, _ style: UIFont.TextStyle) -> UIFont {
        let base = UIFont(name: weight.fontName, size: size) ?? .systemFont(ofSize: size, weight: .semibold)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: base)
    }

    static func applyAppearance() {
        let tab = [NSAttributedString.Key.font: uiFont(10, .semibold, .caption2)]
        UISegmentedControl.appearance().setTitleTextAttributes([.font: uiFont(13, .semibold, .footnote)], for: .normal)
        if #available(iOS 26.0, *) {
            // Fonts only: a custom bar appearance would replace Liquid Glass.
            UINavigationBar.appearance().titleTextAttributes = [.font: uiFont(17, .bold, .headline)]
            UINavigationBar.appearance().largeTitleTextAttributes = [.font: uiFont(34, .bold, .largeTitle)]
            UITabBarItem.appearance().setTitleTextAttributes(tab, for: .normal)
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
        UITabBarItem.appearance().setTitleTextAttributes(tab, for: .normal)
    }
}

extension Font {
    static let cBody = Brand.font(16, .medium, relativeTo: .body)
    static let cCallout = Brand.font(15, .medium, relativeTo: .callout)
    static let cHeadline = Brand.font(16, .bold, relativeTo: .headline)
    static let cTitle = Brand.font(22, .bold, relativeTo: .title2)
    static let cFootnote = Brand.font(13, .medium, relativeTo: .footnote)
    static let cCaption = Brand.font(11, .semibold, relativeTo: .caption)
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

    static func greeting(_ name: String?) -> String {
        let hour = Calendar.current.component(.hour, from: .now)
        let part = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"
        guard let first = name?.split(separator: " ").first else { return part }
        return "\(part), \(first)"
    }
}
