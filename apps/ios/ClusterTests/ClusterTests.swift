import XCTest
@testable import Cluster

/// Payloads trimmed from a real Cluster server, so contract drift shows up here.
final class DecodingTests: XCTestCase {
    private func decode<T: Decodable>(_ json: String, as type: T.Type) throws -> T {
        try JSONDecoder.cluster.decode(T.self, from: Data(json.utf8))
    }

    func testAnnouncementFeed() throws {
        let feed = try decode("""
        {"manager":true,"announcements":[{"id":"a1","title":"Server maintenance","body":"Down **tonight**","priority":"urgent",
        "requiresAcknowledgement":true,"publishedAt":"2026-11-28T10:16:41.026Z","author":{"id":"u1","name":"Brady","avatarUrl":null},
        "deliveryId":"d1","read":false,"acknowledgedAt":null,"homeBanner":true,"bannerActive":true,"channels":["studio"],
        "audience":{"mode":"all","targets":[]},"reach":{"delivered":4,"read":2,"acknowledged":1}}]}
        """, as: AnnouncementFeed.self)
        XCTAssertTrue(feed.manager)
        XCTAssertEqual(feed.unread.map(\.id), ["a1"])
        XCTAssertTrue(feed.announcements[0].needsAcknowledgement)
        XCTAssertEqual(feed.announcements[0].reach?.delivered, 4)
    }

    func testAssignments() throws {
        let rows = try decode("""
        [{"user":{"id":"u1"},"projects":[],"cards":[{"id":"c1","title":"Island day/night cycle","priority":"high",
        "dueDate":"2026-11-24T09:18:44.355Z","boardId":"b1","projectId":"p1","boardName":"Delivery","projectName":"Azure Archipelago",
        "isTicket":false,"done":true},{"id":"c2","title":"No date","priority":"medium","dueDate":null,"boardId":"b1","projectId":"p1",
        "boardName":"Delivery","projectName":"Azure Archipelago","isTicket":true}],
        "calendarEvents":[{"id":"e1","title":"Standup","startsAt":"2026-11-28T15:00:00.000Z","endsAt":"2026-11-28T15:15:00.000Z","projectName":null}],
        "scheduleBlocks":[]}]
        """, as: [Assignment].self)
        XCTAssertEqual(rows[0].cards.count, 2)
        XCTAssertEqual(rows[0].cards[0].done, true)
        XCTAssertNil(rows[0].cards[1].done)
        XCTAssertEqual(rows[0].calendarEvents?.first?.title, "Standup")
    }

    func testBoardAndCard() throws {
        let board = try decode("""
        {"id":"b1","name":"Delivery","projectId":"p1","lists":[
        {"id":"l2","title":"Done","isDone":true,"position":4,"archived":false,"cards":[]},
        {"id":"l1","title":"Doing","isDone":false,"position":1,"archived":false,"cards":[
        {"id":"c1","listId":"l1","title":"Bug hunt","priority":"medium","dueDate":null,"labels":["gameplay"],"position":2,
        "archived":false,"revision":1,"workItemKind":"card","assignee":{"id":"u2","username":"mara","displayName":"Mara Quill"}}]}]}
        """, as: Board.self)
        XCTAssertEqual(board.openLists.map(\.id), ["l1", "l2"])
        XCTAssertEqual(board.openLists[0].openCards.first?.assignee?.name, "Mara Quill")

        let card = try decode("""
        {"id":"c1","listId":"l1","title":"Bug hunt","description":"","priority":"high","dueDate":"2026-11-24T09:18:44.355Z",
        "labels":["gameplay"],"revision":2,"assignee":null,"list":{"id":"l1","title":"Doing","boardId":"b1","isDone":false},
        "checklistItems":[{"id":"i1","cardId":"c1","text":"Repro","completed":false,"position":0}],
        "comments":[{"id":"m1","body":"On it","createdAt":"2026-11-28T20:27:49.504Z","user":{"id":"u1","username":"brady","displayName":"Brady"}}]}
        """, as: CardDetail.self)
        XCTAssertEqual(card.list?.boardId, "b1")
        XCTAssertEqual(card.checklistItems?.first?.text, "Repro")
        XCTAssertEqual(card.comments?.first?.user?.name, "Brady")
    }

    func testPortalRequest() throws {
        let detail = try decode("""
        {"id":"r1","code":"X7WQ-NENV","audience":"client","kind":"request","title":"Logo on end card","body":"Brand guide attached.",
        "status":"waiting","contactName":"Rowan Hale","contactEmail":null,"projectId":null,"cardId":null,"createdAt":"2026-11-28T10:16:41.026Z",
        "messages":[{"id":"m1","authorKind":"studio","author":"Brady","body":"On it.","createdAt":"2026-11-28T10:16:52.572Z"}]}
        """, as: PortalRequestDetail.self)
        XCTAssertTrue(detail.messages[0].fromStudio)
        XCTAssertEqual(RequestStatus.label(detail.status), "Waiting")
    }

    func testLoginNeedingMFA() throws {
        let login = try decode("""
        {"ok":true,"mfaRequired":true,"challenge":"abcdefghijklmnopqrstuvwxyz0123456789","expiresAt":"2026-11-28T10:16:41.026Z",
        "recoveryAvailable":true,"minimumFactorStrength":"mfa"}
        """, as: LoginResponse.self)
        XCTAssertEqual(login.mfaRequired, true)
        XCTAssertNil(login.user)
    }
}

final class CoreTests: XCTestCase {
    func testAddressNormalization() throws {
        XCTAssertEqual(try ClusterAPI.normalize("studio.example.com/").absoluteString, "https://studio.example.com")
        XCTAssertEqual(try ClusterAPI.normalize(" http://10.0.0.5:3000 ").absoluteString, "http://10.0.0.5:3000")
        XCTAssertThrowsError(try ClusterAPI.normalize("   "))
    }

    func testDates() {
        XCTAssertNotNil(ClusterDate.parse("2026-11-28T20:27:49.504Z"))
        XCTAssertNotNil(ClusterDate.parse("2026-11-28T20:27:49Z"))
        XCTAssertNotNil(ClusterDate.parse("2026-11-28"))
        XCTAssertNil(ClusterDate.parse("soon"))
    }

    func testInventoryLabel() {
        XCTAssertEqual(InventoryLabel.assetID(from: "https://studio.example.com/#inventory/assets/cmx0abc123"), "cmx0abc123")
        XCTAssertEqual(InventoryLabel.assetID(from: "http://10.0.0.5:4477/app/#inventory/assets/abc_D-9/"), "abc_D-9")
        XCTAssertNil(InventoryLabel.assetID(from: "https://example.com/#library"))
        XCTAssertNil(InventoryLabel.assetID(from: "https://studio.example.com/#inventory/assets/../admin"))
    }

    func testServerErrorMessage() {
        let error = APIError.decoding(403, Data(#"{"ok":false,"code":"FORBIDDEN","error":"You can't edit this card."}"#.utf8))
        XCTAssertEqual(error.localizedDescription, "You can't edit this card.")
        XCTAssertEqual(error.code, "FORBIDDEN")
    }

    func testTaskGrouping() {
        let now = ClusterDate.parse("2026-11-28T12:00:00Z")!
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        func card(_ id: String, _ due: String?, done: Bool? = nil) -> AssignedCard {
            AssignedCard(id: id, title: id, priority: nil, dueDate: due.flatMap(ClusterDate.parse), boardId: nil, projectId: nil,
                         boardName: nil, projectName: nil, isTicket: nil, done: done)
        }
        let groups = TaskGroup.group([
            card("late", "2026-11-27T09:00:00Z"), card("today", "2026-11-28T18:00:00Z"), card("soon", "2026-12-01T09:00:00Z"),
            card("later", "2026-12-20T09:00:00Z"), card("none", nil), card("finished", "2026-11-20T09:00:00Z", done: true),
        ], now: now, calendar: calendar)
        XCTAssertEqual(groups.map(\.title), ["Overdue", "Today", "This week", "Later", "No date", "Done"])
        XCTAssertEqual(groups.map { $0.cards.map(\.id) }, [["late"], ["today"], ["soon"], ["later"], ["none"], ["finished"]])
    }
}
