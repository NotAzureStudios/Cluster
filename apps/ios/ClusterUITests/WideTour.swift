import XCTest

/// Wide screens show a list and what's open together: iPad here, iPhone Duo
/// when it's open. A folded Duo gets its own few screenshots.
final class WideTour: XCTestCase {
    private var app: XCUIApplication!
    private let device = ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] ?? ""

    override func setUpWithError() throws { continueAfterFailure = true }

    @MainActor private func start() {
        app = XCUIApplication()
        app.launchArguments = ["-demo"]
        app.launch()
    }

    @MainActor func testListAndDetailTogether() throws {
        try XCTSkipUnless(device.contains("iPad"), "needs a wide screen")
        XCUIDevice.shared.orientation = .landscapeLeft
        start()
        snap("Wide 01 Home")
        tab("Tasks"); snap("Wide 02 Tasks")
        tab("Projects"); tap("Azure Archipelago"); snap("Wide 03 Project")
        tab("Library"); tap("Inventory"); snap("Wide 04 Inventory")
        tab("Chat"); tap("Jules"); snap("Wide 05 Chat")
        XCTAssertTrue(row("Announcements").isHittable, "the list stays beside the conversation")
        tap("Tickets"); snap("Wide 06 Tickets")
        XCTAssertTrue(row("Jules").isHittable, "opening something else replaces the detail")
        XCUIDevice.shared.orientation = .portrait
        snap("Wide 07 Upright")
    }

    @MainActor func testFoldedDuo() throws {
        try XCTSkipUnless(device.contains("Duo"), "needs an iPhone Duo")
        start()
        snap("Duo 01 Home")
        tab("Tasks"); snap("Duo 02 Tasks")
        tab("Chat"); snap("Duo 03 Chat")
        tap("Jules"); snap("Duo 04 Conversation")
    }

    @MainActor private func row(_ name: String) -> XCUIElement { app.buttons.matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch }

    @MainActor private func tap(_ name: String) {
        let element = row(name)
        guard element.waitForExistence(timeout: 15) else { return XCTFail("Missing \(name)") }
        element.tap()
    }

    @MainActor private func tab(_ name: String) {
        let bar = app.tabBars.buttons[name]
        if bar.waitForExistence(timeout: 5) { bar.tap() } else { app.buttons[name].firstMatch.tap() }
    }

    @MainActor private func snap(_ name: String) {
        sleep(2)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
