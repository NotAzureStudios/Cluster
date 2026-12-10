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
        "requiresAcknowledgement":true,"publishedAt":"2026-11-28T10:16:41.026Z","author":{"id":"u1","name":"Alex","avatarUrl":null},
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
        "comments":[{"id":"m1","body":"On it","createdAt":"2026-11-28T20:27:49.504Z","user":{"id":"u1","username":"alex","displayName":"Alex"}}]}
        """, as: CardDetail.self)
        XCTAssertEqual(card.list?.boardId, "b1")
        XCTAssertEqual(card.checklistItems?.first?.text, "Repro")
        XCTAssertEqual(card.comments?.first?.user?.name, "Alex")
    }

    func testTicket() throws {
        let list = try decode("""
        {"ok":true,"manager":true,"tickets":[{"id":"t1","code":"K5AQ-KZPX","audience":"player","kind":"bug","category":null,"priority":"high",
        "title":"Raft falls through","status":"open","contactName":"Sam","lastActivityAt":"2026-12-10T15:03:48.235Z","createdAt":"2026-12-10T14:03:48.235Z",
        "awaitingStudio":true,"preview":"Near the pier","attachments":1,"assignee":null,"team":null,"department":null,"project":{"id":"p1","name":"Azure Archipelago"}}]}
        """, as: TicketList.self)
        XCTAssertTrue(list.tickets[0].active)
        XCTAssertEqual(list.tickets[0].project?.name, "Azure Archipelago")
        let detail = try decode("""
        {"id":"r1","code":"X7WQ-NENV","audience":"client","kind":"request","priority":"normal","title":"Logo on end card","body":"Brand guide attached.",
        "status":"waiting","contactName":"Rowan Hale","contactEmail":null,"projectId":null,"cardId":null,"assigneeUserId":"u1","createdAt":"2026-11-28T10:16:41.026Z",
        "attachments":[{"id":"a1","name":"guide.png","type":"image/png","size":1484,"url":"/api/studio/tickets/r1/attachments/a1"}],
        "messages":[{"id":"m1","authorKind":"studio","author":"Alex","body":"On it.","createdAt":"2026-11-28T10:16:52.572Z"}]}
        """, as: TicketDetail.self)
        XCTAssertTrue(detail.messages[0].fromStudio)
        XCTAssertEqual(detail.attachments?.first?.isVideo, false)
        XCTAssertEqual(TicketStatus.label(detail.status), "Waiting on them")
    }

    func testChat() throws {
        let list = try decode("""
        {"ok":true,"conversations":[{"id":"c1","kind":"group","iconId":"icon:tabler:users","color":"#8b6bff","named":true,"title":"Crew",
        "people":[{"id":"u2","name":"Jules","avatarUrl":null},{"id":"u3","name":"Rowan","avatarUrl":null,"external":true}],"basic":true,
        "lastMessageAt":"2026-12-10T16:20:00.000Z","unread":2,"priority":false,"settings":{"readReceipts":null,"typing":false,"mutedUntil":"9999-12-31T00:00:00.000Z"},"preview":"Hi"}]}
        """, as: ChatConversationList.self)
        XCTAssertTrue(list.conversations[0].isGroup)
        XCTAssertTrue(list.conversations[0].muted)
        XCTAssertEqual(list.conversations[0].people[1].external, true)
        let thread = try decode("""
        {"ok":true,"basic":false,"more":false,"seen":[{"id":"u2","name":"Jules","avatarUrl":null,"lastReadAt":"2026-12-10T16:21:00.000Z"}],"messages":[
        {"id":"m1","conversationId":"c1","createdAt":"2026-12-10T16:01:00.000Z","editedAt":null,"priority":"high","deleted":false,"body":"Here",
        "author":{"id":"u1","name":"Alex","avatarUrl":null},"replyTo":{"id":"m0","author":"Jules","body":"Where?","deleted":false},
        "reactions":[{"emoji":"👍","count":1,"mine":true,"names":["Alex"]}],
        "attachments":[{"id":"a1","name":"clip.mov","type":"video/quicktime","size":1000,"url":"/api/chat/attachments/a1"}],
        "objects":[{"kind":"card","id":"k1","title":"Fix dock","detail":"Card · Delivery","projectId":"p1"},{"kind":"contact","id":"ct1","title":"Dana","detail":"Producer","projectId":null}],
        "pendingAttachments":0}]}
        """, as: ChatThread.self)
        let message = thread.messages[0]
        XCTAssertTrue(message.important)
        XCTAssertTrue(message.attachments[0].isVideo)
        XCTAssertEqual(message.objects.map(\.key), ["card:k1", "contact:ct1"])
        XCTAssertEqual(Route.object(message.objects[0]), .card(id: "k1"))
        XCTAssertEqual(Route.object(message.objects[1]), .contact(id: "ct1"))
        XCTAssertNil(Route.object(ChatObject(kind: "whiteboard", id: "w", title: "W", detail: "", projectId: nil, avatarUrl: nil)))
        let live = try decode(#"{"kind":"typing","conversationId":"c1","person":{"id":"u2","name":"Jules","avatarUrl":null}}"#, as: ChatLiveEvent.self)
        XCTAssertEqual(live.conversation, "c1")
    }

    func testContact() throws {
        let list = try decode("""
        {"ok":true,"sharing":true,"contacts":[{"id":"ct1","name":"Dana Okafor","company":"Brightline","role":"Producer",
        "emails":[{"label":"Work","value":"dana@example.com"}],"phones":[{"label":"Mobile","value":"+1 555 010"}],"website":"","address":"",
        "birthday":"--04-12","notes":"","shared":false,"owner":{"id":"u1","name":"Alex"},"mine":true,"canEdit":true,"canDelete":true,"updatedAt":"2026-12-10T16:23:15.336Z"}]}
        """, as: ContactList.self)
        XCTAssertEqual(list.contacts[0].subtitle, "Producer · Brightline")
        XCTAssertNotNil(ContactDetailView.birthday(list.contacts[0].birthday))
        XCTAssertEqual(ContactsView.letter("dana"), "D")
        XCTAssertEqual(ContactsView.letter("4 Players"), "#")
        XCTAssertEqual(ContactDetailView.digits("+1 (555) 010-77"), "+155501077")
        XCTAssertEqual(ContactDraft(list.contacts[0]).body["shared"] as? Bool, false)
    }

    func testNotificationRoutes() throws {
        let page = try decode("""
        {"items":[{"id":"n1","title":"Jules mentioned you","read":false,"entityType":"chat_conversation","entityId":"c1","actor":"Jules"},
        {"id":"n2","title":"New reply on a ticket","read":true,"entityType":"portal_request","entityId":"t1"},{"id":"n3","title":"Card moved","read":true,"cardId":"k1"}]}
        """, as: NotificationPage.self)
        XCTAssertEqual(NotificationsView.route(page.items[0]), .conversation(id: "c1", title: "Jules"))
        XCTAssertEqual(NotificationsView.route(page.items[1]), .ticket(id: "t1"))
        XCTAssertNil(NotificationsView.route(page.items[2]))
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

    func testForms() throws {
        let list = try decode("""
        {"forms":[{"form":{"id":"f1","key":"equipment","title":"Equipment","description":null,"purpose":"general"},
        "version":{"id":"v1","formId":"f1","version":1,"status":"published","schema":{"fields":[{"id":"q","label":"Q","description":"","type":"short_text","required":true,"options":[]}]},
        "settings":{"allowDrafts":true,"dueAt":null}},"lastSubmission":null,"assigned":true,"required":true,"dueAt":"2026-12-12",
        "dueState":"upcoming","savedDraft":null,"acceptingResponses":true,"canSubmit":true}]}
        """, as: FormList.self)
        XCTAssertTrue(list.forms[0].isToDo)
        XCTAssertNotNil(list.forms[0].dueAt)
        let draft = try decode("""
        {"draft":{"formVersionId":"v1","answers":{"a":"x","b":3,"c":true,"d":["one"]},"revision":2,"updatedAt":"2026-12-09T10:00:00.000Z","stale":false}}
        """, as: FormDraft.self)
        XCTAssertEqual(draft.draft?.answers, ["a": .text("x"), "b": .number(3), "c": .flag(true), "d": .list(["one"])])
    }

    func testFormVisibility() {
        func field(_ id: String, _ type: String, required: Bool = false, when: FormField.Condition? = nil) -> FormField {
            FormField(id: id, label: id, description: nil, type: type, required: required, options: nil, visibleWhen: when)
        }
        let fields = [
            field("kit", "multi_select"),
            field("serial", "short_text", required: true, when: .init(fieldId: "kit", equals: .text("Dev kit"))),
            field("agree", "checkbox"),
            field("why", "long_text", when: .init(fieldId: "agree", equals: .flag(false))),
            field("deep", "short_text", when: .init(fieldId: "serial", equals: .text("X1"))),
        ]
        XCTAssertEqual(FormLogic.visible(fields, [:]), ["kit", "agree", "why"])
        let answers: [String: FormValue] = ["kit": .list(["Dev kit"]), "agree": .flag(true), "why": .text("stale"), "serial": .text("X1")]
        XCTAssertEqual(FormLogic.visible(fields, answers), ["kit", "serial", "agree", "deep"])
        XCTAssertEqual(Set(FormLogic.payload(fields, answers).keys), ["kit", "serial", "agree"])
        XCTAssertEqual(FormLogic.missing(fields, ["kit": .list(["Dev kit"])])?.id, "serial")
        XCTAssertNil(FormLogic.missing(fields, ["kit": .list(["Laptop"])]))
    }
}
