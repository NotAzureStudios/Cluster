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
        let studio = StudioSnapshot.sample
        render("Widget inbox", InboxWidgetView(snapshot: studio, family: .systemMedium), width: 364, height: 170)
        render("Widget messages", MessagesWidgetView(snapshot: studio, family: .systemMedium), width: 364, height: 170)
        render("Widget messages small", MessagesWidgetView(snapshot: studio, family: .systemSmall), width: 170, height: 170)
        render("Widget announcements", AnnouncementsWidgetView(snapshot: studio, family: .systemMedium), width: 364, height: 170)
        render("Widget library", LibraryWidgetView(snapshot: studio, family: .systemMedium), width: 364, height: 170)
        render("Widget status", StatusWidgetView(snapshot: studio, family: .systemMedium), width: 364, height: 170)
        render("Widget status small", StatusWidgetView(snapshot: studio, family: .systemSmall), width: 170, height: 170)
        let meeting = MeetingAttributes(key: "la1", title: "Lighting review", location: "Studio B", joinURL: "https://meet.example.com/x", project: "Azure Archipelago")
        render("Meeting soon", MeetingLockScreenView(attributes: meeting, state: .init(startsAt: .now.addingTimeInterval(540), endsAt: .now.addingTimeInterval(2340), phase: "upcoming")),
               width: 364, height: 130, dark: true)
        render("Meeting now", MeetingLockScreenView(attributes: meeting, state: .init(startsAt: .now.addingTimeInterval(-600), endsAt: .now.addingTimeInterval(1200), phase: "live")),
               width: 364, height: 130, dark: true)
    }

    /// The server's push-to-start payload decodes into the activity's types.
    func testMeetingPayloadDecodes() throws {
        let json = """
        {"startsAt":787152600,"endsAt":787153500,"phase":"upcoming"}
        """
        let state = try JSONDecoder().decode(MeetingAttributes.ContentState.self, from: Data(json.utf8))
        XCTAssertEqual(state.startsAt, Date(timeIntervalSinceReferenceDate: 787152600))
        let attributes = try JSONDecoder().decode(MeetingAttributes.self, from: Data(#"{"key":"la1","title":"Standup","location":null,"joinURL":"https://meet.example.com/x","project":null}"#.utf8))
        XCTAssertEqual(attributes.joinURL, "https://meet.example.com/x")
    }
}
