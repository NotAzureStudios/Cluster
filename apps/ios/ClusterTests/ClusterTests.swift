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
        {"ok":true,"manager":true,"tickets":[{"id":"t1","number":142,"code":"#0142","audience":"player","kind":"bug","category":null,"priority":"high",
        "title":"Raft falls through","status":"new","statusLabel":"New","tone":"info","done":false,"visibility":"public","votes":3,"contactName":"Sam",
        "lastActivityAt":"2026-12-10T15:03:48.235Z","createdAt":"2026-12-10T14:03:48.235Z",
        "awaitingStudio":true,"preview":"Near the pier","attachments":1,"assignee":null,"team":null,"department":null,"project":{"id":"p1","name":"Azure Archipelago"}}]}
        """, as: TicketList.self)
        XCTAssertTrue(list.tickets[0].active)
        XCTAssertEqual(list.tickets[0].project?.name, "Azure Archipelago")
        XCTAssertEqual(list.tickets[0].votes, 3)
        let detail = try decode("""
        {"id":"r1","number":7,"code":"#0007","audience":"client","kind":"request","priority":"normal","title":"Logo on end card",
        "status":"waiting","statusLabel":"Waiting on them","statuses":[{"id":"open","label":"Open","tone":"info"},{"id":"waiting","label":"Waiting on them","tone":"warning"}],
        "visibility":"private","votes":0,"contactName":"Robin Vale","contactEmail":null,"projectId":null,"cardId":"k1","card":{"id":"k1","title":"Logo","list":"To do","done":false},
        "assigneeUserId":null,"assignee":null,"team":{"id":"t","name":"Art"},"department":null,"createdAt":"2026-11-28T10:16:41.026Z","history":[],
        "messages":[{"id":"m0","authorKind":"requester","author":null,"note":false,"body":"Brand guide attached.","createdAt":"2026-11-28T10:16:41.026Z",
        "attachments":[{"id":"a1","name":"guide.pdf","type":"application/pdf","size":1484,"url":"/api/chat/attachments/a1"}],"files":[{"id":"a2","name":"clip.mp4","state":"checking","note":null}]},
        {"id":"m1","authorKind":"studio","author":"Alex","note":true,"body":"On it.","createdAt":"2026-11-28T10:16:52.572Z","attachments":[],"files":[]}]}
        """, as: TicketDetail.self)
        XCTAssertTrue(detail.messages[1].fromStudio)
        XCTAssertEqual(detail.messages[1].note, true)
        XCTAssertEqual(detail.messages[0].attachments?.first?.isPicture, false)
        XCTAssertEqual(detail.messages[0].files?.first?.line, "Checking clip.mp4")
        XCTAssertEqual(detail.statuses?.map(\.label), ["Open", "Waiting on them"])
        XCTAssertEqual(detail.holder, "Art")
    }

    func testProjectAndOutsideChats() throws {
        let list = try decode("""
        {"ok":true,"conversations":[{"id":"c1","kind":"space","color":null,"named":true,"title":"Raft","space":{"kind":"project","id":"p1"},"ticket":null,"member":true,"count":3,
        "people":[{"id":"u2","name":"Jules","avatarUrl":null}],"basic":false,"lastMessageAt":null,"unread":0,"priority":false,"settings":null,"preview":null},
        {"id":"c2","kind":"outside","color":null,"named":true,"title":"Lost save","space":null,"ticket":{"id":"t1","number":9,"code":"#0009","kind":"support","statusLabel":"Open","done":false,
        "assigneeUserId":null,"assignee":null},"member":false,"count":0,"people":[],"basic":false,"lastMessageAt":null,"unread":0,"priority":false,"settings":null,"preview":null}]}
        """, as: ChatConversationList.self)
        XCTAssertEqual(list.conversations[0].space?.kind, "project")
        XCTAssertFalse(list.conversations[0].isNamedGroup)
        XCTAssertEqual(list.conversations[1].ticket?.code, "#0009")
        let message = try decode("""
        {"id":"m1","conversationId":"c1","createdAt":"2026-12-10T16:01:00.000Z","editedAt":null,"priority":"normal","deleted":false,"body":"What should we call it?",
        "author":{"id":"u2","name":"Jules","avatarUrl":null},"replyTo":null,"reactions":[],"attachments":[],"objects":[{"kind":"ticket","id":"t1","title":"Lost save","detail":"Support #0009","projectId":null,"live":{"state":"Open","tone":"info"}}],
        "kind":"poll","threadId":null,"thread":{"count":2},"poll":{"options":[{"label":"Raft","count":1,"mine":true}],"closed":false,"voters":1},"pinned":true,"decided":null,"files":[]}
        """, as: ChatMessage.self)
        XCTAssertEqual(message.poll?.options.first?.mine, true)
        XCTAssertEqual(message.thread?.count, 2)
        XCTAssertEqual(message.objects.first?.live?.state, "Open")
        XCTAssertEqual(Route.object(message.objects[0]), .ticket(id: "t1"))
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
        XCTAssertEqual(Route.object(ChatObject(kind: "whiteboard", id: "w", title: "W", detail: "", projectId: nil, avatarUrl: nil)), .whiteboard(id: "w", name: "W"))
        XCTAssertNil(Route.object(ChatObject(kind: "later", id: "x", title: "X", detail: "", projectId: nil, avatarUrl: nil)))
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

    /// Widgets use the app's session, so they have to say they're the same device: the server signs out a session a second one uses.
    func testWidgetsShareTheAppsSession() throws {
        let server = try XCTUnwrap(URL(string: "https://studio.example.com"))
        let cookie = try XCTUnwrap(HTTPCookie(properties: [.name: "__Host-cluster_session", .value: "abc", .domain: "studio.example.com", .path: "/", .secure: "TRUE",
                                                           .expires: Date(timeIntervalSinceNow: 86_400)]))
        let saved = try XCTUnwrap(SharedStore.unpack(try XCTUnwrap(SharedStore.pack(server: server, cookies: [cookie], device: "phone-1"))))
        XCTAssertEqual(saved.server, server)
        XCTAssertEqual(saved.cookies.map(\.name), ["__Host-cluster_session"])
        XCTAssertEqual(saved.cookies.map(\.value), ["abc"])
        XCTAssertEqual(ClusterAPI(baseURL: saved.server, cookies: saved.cookies, device: saved.device).device, "phone-1")
        XCTAssertEqual(ClusterAPI(baseURL: server).device, ClusterAPI.deviceID)
        // A copy saved by an older version doesn't know, so it says nothing instead of making one up.
        XCTAssertNil(ClusterAPI(baseURL: server, cookies: []).device)
    }

    func testNotificationFeed() throws {
        let feed = try decode("""
        {"ok":true,"layout":{"style":"compact","order":"needs","quotes":false,"panel":"side"},"pausedUntil":null,"nextCursor":null,"summary":{"unread":2},
        "sections":[{"key":"needs","label":"Needs you","items":[{"id":"n1","title":"Casey asked you to review Trailer","read":false,"requiresAction":true,"subject":"Trailer",
        "person":{"id":"u2","name":"Casey","avatarUrl":null},"actions":[{"id":"changes","label":"Ask for changes","method":"POST","path":"/api/review-assets/r1/decision",
        "body":{"decision":"changes","expectedVersionNumber":2},"input":{"field":"reason","placeholder":"What should change?"},"finishes":true}],
        "stack":[{"id":"n2","message":"Trailer","createdAt":"2026-12-28T10:00:00.000Z"}]}]}]}
        """, as: NotificationFeed.self)
        let item = feed.sections[0].items[0]
        XCTAssertTrue(item.waiting)
        XCTAssertEqual(item.ids, ["n1", "n2"])
        let action = try XCTUnwrap(item.actions?.first)
        XCTAssertEqual(action.body?["decision"]?.value as? String, "changes")
        XCTAssertEqual(action.input?.field, "reason")
        XCTAssertEqual(feed.layout.style, "compact")
    }

    func testSnoozeTimes() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        // Monday 28 December 2026, 10:00.
        let monday = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 28, hour: 10)))
        XCTAssertEqual(SnoozeTime.choices(monday, calendar: calendar).map(\.label), ["In an hour", "This evening", "Tomorrow morning", "Monday morning"])
        XCTAssertEqual(calendar.component(.day, from: SnoozeTime.choices(monday, calendar: calendar)[3].at), 4)
        let sunday = try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: 12, day: 27, hour: 20)))
        XCTAssertEqual(SnoozeTime.choices(sunday, calendar: calendar).map(\.label), ["In an hour", "Tomorrow morning"])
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
