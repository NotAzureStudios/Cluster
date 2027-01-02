import XCTest

/// Walks the app in demo mode and keeps a screenshot of each screen. CI
/// publishes them with the build so changes can be reviewed visually.
final class ScreenshotTour: XCTestCase {
    private var app: XCUIApplication!

    override func setUpWithError() throws {
        // The other simulators have a tour of their own: WideTour.
        let device = ProcessInfo.processInfo.environment["SIMULATOR_DEVICE_NAME"] ?? ""
        try XCTSkipIf(device.contains("iPad") || device.contains("Duo"))
        continueAfterFailure = true
        app = XCUIApplication()
        app.launchArguments = ["-demo"]
        app.launch()
    }

    func testTour() {
        executionTimeAllowance = 1140
        snap("01 Home")
        if tap(app.buttons["Notifications, 3 unread"]) {
            snap("02 Notifications")
            back()
        }
        if tap(app.buttons["Your profile"]) {
            snap("03 Me")
            _ = tap(app.buttons["Done"])
        }
        if tap(app.buttons["Clock in"]), tap(app.buttons["Start"]) {
            snap("03a PIN pad")
            _ = tap(app.buttons["Close"])
            _ = tap(app.buttons["Cancel"])
        }
        tab("Tasks"); snap("04 Tasks")
        if tap(app.buttons["Calendar"]) { snap("05 Calendar") }
        tab("Projects"); snap("06 Projects")
        if tap(app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Channels'")).firstMatch) {
            snap("35 Channels")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Azure Studios'")).firstMatch) { snap("36 Channel"); back() }
            back()
        }
        // The Channels row sits above the projects: open a project by name.
        if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Azure Archipelago'")).firstMatch) {
            snap("07 Project")
            if tap(app.buttons["Story"]) {
                snap("70 Story")
                if tap(app.buttons["Characters"]) { snap("71 Characters"); if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Mira'")).firstMatch) { snap("72 Character"); _ = tap(app.buttons["Done"]) } }
                if tap(app.buttons["Outline"]), tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'apprentice'")).firstMatch) {
                    snap("73 Scene")
                    if tap(app.buttons["Edit"]) { app.textViews.firstMatch.tap(); snap("74 Writing a scene") }
                    _ = tap(app.buttons["Close"])
                }
                back()
            }
            if tap(app.buttons["Script"]) {
                snap("75 Scripts")
                if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Lighthouse trailer'")).firstMatch) {
                    snap("76 Script")
                    if tap(app.buttons["More"]), tap(app.buttons["Shots to cards"]) { snap("77 Shots to cards"); _ = tap(app.buttons["Cancel"]) }
                    _ = tap(app.buttons["Close"])
                }
                back()
            }
            let board = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Project Delivery'")).firstMatch
            for _ in 0..<4 where !board.isHittable { app.swipeUp() }
            if tap(board) {
                snap("08 Board")
                if tap(app.collectionViews.cells.element(boundBy: 0)) {
                    snap("09 Card")
                    if tap(app.buttons["Edit"]) { snap("10 Edit card"); _ = tap(app.buttons["Cancel"]) }
                    // A card hides the tab bar for its comment box.
                    back()
                }
            }
        }
        tab("Library"); snap("11 Library")
        if tap(app.buttons["Search options"]) {
            snap("11a Library search options")
            if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Time of day'")).firstMatch) {
                snap("11b Library time of day")
                _ = tap(app.buttons["Night"])
                snap("11c Library filtered")
                if tap(app.buttons["Search options"]) { _ = tap(app.buttons["Clear filters"]) }
            }
        }
        let picture = app.buttons.matching(NSPredicate(format: "label CONTAINS 'UI_Inventory_Mock'")).firstMatch
        for _ in 0..<4 where !picture.isHittable { app.swipeUp() }
        if picture.exists {
            picture.press(forDuration: 1.2)
            if tap(app.buttons["Find similar pictures"]) {
                snap("11d Similar pictures")
                _ = tap(app.buttons["Stop searching with this picture"])
            }
        }
        tab("Chat"); snap("12 Chat")
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Announcements'")).firstMatch) {
            snap("13 Announcements")
            back()
        }
        // People and Contacts are in the menu at the top left of Chat.
        if tap(app.buttons["People, contacts and reminders"].firstMatch), tap(app.buttons["People"]) {
            snap("14 People")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Mara'")).firstMatch) { snap("15 Profile") }
            back()
            back()
        }
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Tickets'")).firstMatch) {
            snap("16 Tickets")
            if tap(app.collectionViews.cells.element(boundBy: 1)) {
                snap("17 Ticket")
                if tap(app.buttons["Saved replies"]) { snap("17c Saved replies"); _ = tap(app.buttons["Cancel"]) }
                if tap(app.buttons["More"]) { snap("17a Ticket menu"); if tap(app.buttons["Edit what players see"]) { snap("17b Ticket for players"); _ = tap(app.buttons["Cancel"]) } }
                back()
            }
            back()
        }
        if tap(app.buttons["People, contacts and reminders"].firstMatch), tap(app.buttons["Contacts"]) {
            snap("18 Contacts")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Dana'")).firstMatch) { snap("19 Contact"); back() }
            back()
        }
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Jules'")).firstMatch) {
            snap("20 Conversation")
            if tap(app.buttons["Catch up"]) { snap("20a Catch up"); _ = tap(app.buttons["Done"]) }
            if tap(app.buttons["Attach or share"]), tap(app.buttons["Poll"]) { snap("20b New poll"); _ = tap(app.buttons["Cancel"]) }
            if tap(app.buttons["Chat details"]) {
                snap("21 Chat details")
                if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Set up'")).firstMatch) { snap("21a Chat setup"); back() }
                _ = tap(app.buttons["Done"])
            }
            back()
        }
        if tap(app.buttons["New message"]) { snap("22 New message"); _ = tap(app.buttons["Cancel"]) }
        tab("Tasks")
        let segment = app.segmentedControls.buttons["Tasks"]
        if segment.waitForExistence(timeout: 3) { segment.tap() }
        // Forms is in the Tasks More menu.
        if tap(app.navigationBars.buttons["More"].firstMatch), tap(app.buttons["Forms"]) {
            snap("23 Forms")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Equipment check-in'")).firstMatch) {
                snap("24 Form")
                app.swipeUp()
                snap("25 Form bottom")
                back()
            }
            back()
        }
        tab("Library")
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Packets'")).firstMatch) {
            snap("26 Packets")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'New starter pack'")).firstMatch) {
                snap("27 Packet")
                if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Tools and accounts'")).firstMatch) { snap("27b Packet part"); back() }
                if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Island map'")).firstMatch) { snap("27c Packet whiteboard"); back() }
                back()
            }
            back()
        }
        if tap(app.buttons["Add"]) {
            if tap(app.buttons["New folder"]) { snap("28a New folder"); _ = tap(app.buttons["Cancel"]) }
        }
        let folderRow = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Packets'")).element(boundBy: 1)
        if folderRow.waitForExistence(timeout: 3) {
            folderRow.press(forDuration: 1.2)
            snap("28b Folder menu")
            // Away from the menu, which can sit over the middle of the screen.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.08)).tap()
        }
        if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Inventory'")).firstMatch) {
            snap("37 Inventory")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Camera kit A'")).firstMatch) { snap("38 Item"); back() }
            if tap(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Approvals'")).firstMatch) { snap("39 Approvals"); back() }
            back()
        }
        create("Level design notes") {
            snap("28 Note")
            if tap(app.buttons["Edit"]) {
                app.textViews.firstMatch.tap()
                snap("28c Writing a note")
            }
            if tap(app.buttons["More"]), tap(app.buttons["Comments"]) { snap("28d Note comments"); _ = tap(app.buttons["Done"]) }
        }
        create("Trailer budget") {
            snap("50 Grid")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.34)).doubleTap()
            snap("51 Typing in a grid")
            if tap(app.buttons["Cancel"]), tap(app.buttons["Format"]) { snap("52 Grid format"); _ = tap(app.buttons["Done"]) }
        }
        create("Island pitch") {
            snap("53 Deck")
            if tap(app.buttons["Azure Archipelago"]) { snap("54 Deck text") }
            // Present is the first thing in the deck's More menu.
            if tap(app.navigationBars.buttons["More"].firstMatch), tap(app.buttons["Present"]) { snap("55 Presenting"); app.swipeLeft(); snap("56 Next slide"); app.swipeDown(velocity: .fast) }
        }
        create("Island palette") { snap("57 Palette") }
        create("Azure Archipelago Whiteboard") { 
            snap("60 Whiteboard")
            if tap(app.buttons["Draw"]) {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.6)).press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.7)))
                snap("61 Whiteboard pen")
            }
            app.pinch(withScale: 2, velocity: 2)
            snap("62 Whiteboard zoomed")
        }
        create("Playtest feedback") {
            snap("58 Form builder")
            if tap(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Where did you get stuck'")).firstMatch) { snap("59 Question"); _ = tap(app.buttons["Done"]) }
            if tap(app.buttons["Preview"]) { snap("62a Form preview") }
            if tap(app.buttons["Settings"]) { app.swipeUp(); snap("62b Form settings") }
        }
        tab("Home")
        if tap(app.buttons["Search"]) {
            let field = app.searchFields.firstMatch
            if field.waitForExistence(timeout: 5) { field.tap(); field.typeText("dock") }
            // The first keyboard use shows a typing tip over the results.
            if app.buttons["Continue"].waitForExistence(timeout: 2) { app.buttons["Continue"].tap() }
            snap("29 Search")
            back()
        }
        tab("Tasks")
        let calendarSegment = app.segmentedControls.buttons["Calendar"]
        if calendarSegment.waitForExistence(timeout: 3) { calendarSegment.tap() }
        if tap(app.buttons["New event"]) { snap("30 New event"); _ = tap(app.buttons["Cancel"]) }
        root("Projects")
        if tap(app.buttons["New project"]) { snap("31 New project"); _ = tap(app.buttons["Cancel"]) }
        root("Home")
        if tap(app.buttons["Your profile"]) {
            snap("32 Me")
            // The Home toolbar behind the sheet has a Notifications button too: use the sheet's list.
            if tap(app.collectionViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Status'")).firstMatch) { snap("34 Status"); back() }
            // Notifications sits under Account in the menu, below the first screen.
            app.collectionViews.firstMatch.swipeUp()
            if tap(app.collectionViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Notifications'")).firstMatch) {
                XCTAssertTrue(app.staticTexts["Needs you"].waitForExistence(timeout: 20), "Notification settings didn't load")
                snap("33 Notification settings")
                back()
            }
            if tap(app.collectionViews.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Server'")).firstMatch) {
                snap("40 Server")
                if tap(app.collectionViews.buttons.matching(NSPredicate(format: "label CONTAINS 'Updates'")).firstMatch) { snap("41 Server update"); back() }
                back()
            }
            _ = tap(app.buttons["Done"])
        }
    }

    private func back() {
        let button = app.navigationBars.buttons.element(boundBy: 0)
        if button.waitForExistence(timeout: 3) { button.tap() }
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

    /// Opens something from the Library, looks around and closes it.
    private func create(_ title: String, _ look: () -> Void) {
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
        // It can sit above where the last one left the list.
        for _ in 0..<3 where !row.isHittable { app.swipeDown(velocity: .fast) }
        for _ in 0..<5 where !row.isHittable { app.swipeUp() }
        guard tap(row) else { return }
        look()
        _ = tap(app.buttons["Close"])
        sleep(1)
    }

    private func tab(_ name: String) { _ = tap(app.tabBars.buttons[name]) }

    /// A tab at its first screen: tapping the selected tab again pops to it.
    private func root(_ name: String) {
        tab(name)
        app.tabBars.buttons[name].tap()
        sleep(1)
    }

    @discardableResult
    private func tap(_ element: XCUIElement) -> Bool {
        guard element.waitForExistence(timeout: 15) else {
            XCTFail("After \(last): missing \(element)")
            return false
        }
        element.tap()
        return true
    }

    private var last = "launch"
    private func snap(_ name: String) {
        last = name
        sleep(2)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
