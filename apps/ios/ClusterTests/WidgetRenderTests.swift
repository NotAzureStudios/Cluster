import SwiftUI
import WidgetKit
import XCTest
@testable import Cluster

/// Renders the widgets and the Live Activity so CI can publish what they look
/// like; WidgetKit surfaces can't be screenshotted from a UI test.
@MainActor
final class WidgetRenderTests: XCTestCase {
    private func render<V: View>(_ name: String, _ view: V, width: CGFloat, height: CGFloat, dark: Bool = false) {
        let framed = view
            .padding(16)
            .frame(width: width, height: height)
            .background(Color(dark ? .black : .white))
            .background(WidgetBackdrop())
            .clipShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
            .environment(\.colorScheme, dark ? .dark : .light)
        let renderer = ImageRenderer(content: framed)
        renderer.scale = 3
        guard let image = renderer.uiImage else { return XCTFail("\(name) did not render") }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testWidgets() {
        render("Widget small", UpNextWidgetView(snapshot: .sample, family: .systemSmall), width: 170, height: 170)
        render("Widget medium", UpNextWidgetView(snapshot: .sample, family: .systemMedium), width: 364, height: 170)
        render("Widget large", UpNextWidgetView(snapshot: .sample, family: .systemLarge), width: 364, height: 382)
        render("Widget lock screen", UpNextWidgetView(snapshot: .sample, family: .accessoryRectangular), width: 172, height: 76, dark: true)
        render("Live Activity", TimerLockScreenView(title: "Footstep audio pass", project: "Azure Archipelago",
                                                    startedAt: .now.addingTimeInterval(-4980)), width: 364, height: 100, dark: true)
    }
}
