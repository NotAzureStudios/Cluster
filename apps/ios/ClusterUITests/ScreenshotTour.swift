import XCTest

/// Walks the app in demo mode and keeps a screenshot of each screen. CI
/// publishes them with the build so changes can be reviewed visually.
final class ScreenshotTour: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() {
        continueAfterFailure = true
        app = XCUIApplication()
        app.launchArguments = ["-demo"]
        app.launch()
    }

    func testTour() {
        snap("01 Home")
        tab("Tasks"); snap("02 Tasks")
        tab("Projects"); snap("03 Projects")
        if tap(app.collectionViews.cells.firstMatch) {
            snap("04 Project")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Project Delivery'")).firstMatch) {
                snap("05 Board")
                if tap(app.collectionViews.cells.element(boundBy: 0)) { snap("06 Card") }
            }
        }
        tab("Chat"); snap("07 Chat")
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Announcements'")).firstMatch) {
            snap("08 Announcements")
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Requests'")).firstMatch) {
            snap("09 Requests")
            if tap(app.collectionViews.cells.element(boundBy: 1)) { snap("10 Request") }
        }
        tab("Me"); snap("11 Me")
    }

    /// A fresh install opens on the connect screen.
    func testConnectScreen() {
        let fresh = XCUIApplication()
        fresh.launchArguments = ["-cluster.server", ""]
        app.terminate()
        fresh.launch()
        sleep(3)
        let shot = XCTAttachment(screenshot: fresh.screenshot())
        shot.name = "00 Connect"
        shot.lifetime = .keepAlways
        add(shot)
    }

    private func tab(_ name: String) { _ = tap(app.tabBars.buttons[name]) }

    @discardableResult
    private func tap(_ element: XCUIElement) -> Bool {
        guard element.waitForExistence(timeout: 8) else {
            XCTFail("Missing \(element)")
            return false
        }
        element.tap()
        return true
    }

    private func snap(_ name: String) {
        sleep(2)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
