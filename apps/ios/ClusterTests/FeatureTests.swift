import XCTest
@testable import Cluster

/// Forms and Packets: payloads trimmed from a real Cluster server, plus the
/// form branching rules the app mirrors.
final class FeatureTests: XCTestCase {
    private func decode<T: Decodable>(_ json: String, as type: T.Type) throws -> T {
        try JSONDecoder.cluster.decode(T.self, from: Data(json.utf8))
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
        let expected: [String: FormValue] = ["a": .text("x"), "b": .number(3), "c": .flag(true), "d": .list(["one"])]
        XCTAssertEqual(draft.draft?.answers, expected)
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

    func testMediaQuery() throws {
        XCTAssertEqual(MediaQuery.value("place", in: "beach near:\u{201C}santa monica\u{201D} taken:2026"), "santa monica")
        XCTAssertEqual(MediaQuery.words("red car taken:2025 near:\"new york\" https://example.com"), "red car https://example.com")
        XCTAssertEqual(MediaQuery.setting("taken", to: "last month", in: "red date:2025 car"), "red car taken:\"last month\"")
        XCTAssertEqual(MediaQuery.setting("taken", to: "", in: "red date:2025 car"), "red car")
        XCTAssertEqual(MediaQuery.setting("time", to: "night", in: ""), "time:night")
        let facets = try decode("""
        {"ok":true,"years":[{"value":"2026","count":3}],"places":[{"value":"Paris, France","count":2},{"value":"Paris, Texas, United States","count":1}],"cameras":[],"tags":[]}
        """, as: MediaFacets.self)
        XCTAssertEqual(facets.towns.map(\.value), ["Paris"])
        let page = try decode("""
        {"items":[{"id":"v","title":"Clip","type":"file","mimeGroup":"video","matchSeconds":10.4}],"pagination":{"cursor":null,"hasMore":false}}
        """, as: LibraryPage.self)
        XCTAssertEqual(page.items[0].matchSeconds, 10.4)
    }

    func testPictureForSearch() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let large = UIGraphicsImageRenderer(size: CGSize(width: 2000, height: 1000), format: format).image { $0.fill(CGRect(x: 0, y: 0, width: 2000, height: 1000)) }
        let picture = try XCTUnwrap(LibraryPicture(large))
        XCTAssertEqual(picture.image?.size, CGSize(width: 1024, height: 512))
        XCTAssertTrue(picture.data?.hasPrefix("data:image/jpeg;base64,") == true)
    }

    func testPackets() throws {
        let list = try decode("""
        {"ok":true,"canCreate":true,"packets":[{"id":"p1","definitionId":"d1","title":"Welcome","description":"","kind":"onboarding","cover":{"color":"#2f7fb8","itemId":null},
        "projectId":null,"live":true,"version":2,"publishedAt":"2026-12-31T05:34:42.893Z","updatedAt":"2026-12-31T05:34:42.893Z","partCount":5,"done":2,"finishedAt":null,"openedAt":null,
        "required":true,"needsMe":true,"dueAt":"2027-01-07T05:34:42.902Z","canEdit":false}]}
        """, as: PacketList.self)
        XCTAssertTrue(list.packets[0].needsMe)
        XCTAssertFalse(list.packets[0].isDone)
        let reading = try decode("""
        {"ok":true,"packet":{"id":"p1","title":"Welcome","description":"","kind":"onboarding","cover":{"color":null,"image":false},"projectId":null},"version":2,"publishedAt":"2026-12-31T05:34:42.893Z",
        "publishedBy":null,"canEdit":false,"canDownload":true,"news":{"note":"New tools page","changes":[{"kind":"added","type":"note","title":"Tools"}]},
        "parts":[{"id":"s","kind":"section","type":"section","title":"Start here","note":"","url":null,"itemId":null,"policyId":null,"mimeType":null,"extension":null,"sizeBytes":null,"hasFile":false,"done":false},
        {"id":"v","kind":"item","type":"file","title":"Cutting","note":"","url":null,"itemId":"i","policyId":null,"mimeType":"video/mp4","extension":"mp4","sizeBytes":2924886,"hasFile":true,"done":true}],
        "ticks":true,"partId":"v","finishedAt":null,"required":true,"dueAt":null}
        """, as: PacketReading.self)
        XCTAssertTrue(reading.parts[0].isSection)
        XCTAssertEqual(reading.parts[1].symbol, "film")
        XCTAssertEqual(reading.news?.changes.first?.kind, "added")
        let policy = try decode("""
        {"ok":true,"policy":{"id":"x","title":"Privacy","versionId":"v","versionLabel":"1","text":"Keep it private.","mode":"signature","accepted":false,"acceptedAt":null,"formDocument":null}}
        """, as: PacketContent.self)
        XCTAssertEqual(policy.policy?.mode, "signature")
    }

    func testTextOT() {
        // UTF-16 offsets, as the server counts them.
        let op = TextOT.diff("héllo 👋", "héllo there 👋")
        XCTAssertEqual(TextOT.json(op).count, 3)
        XCTAssertEqual(TextOT.apply("héllo 👋", op), "héllo there 👋")
        XCTAssertEqual(TextOT.apply("a👋b", TextOT.diff("a👋b", "ab")), "ab")
        // Both sides edited the same base: each keeps its change.
        XCTAssertEqual(TextOT.merge(base: "The dock at dusk", local: "The wooden dock at dusk", server: "The dock at night"), "The wooden dock at night")
        XCTAssertEqual(TextOT.merge(base: "x", local: "x", server: "y"), "y")
        XCTAssertEqual(TextOT.merge(base: "x", local: "xA", server: "x"), "xA")
        // Same spot: this side's insert goes first, as on the server.
        XCTAssertEqual(TextOT.merge(base: "", local: "A", server: "B"), "AB")
    }

    func testLineMerge() {
        // Written offline while someone else changed lines above and below: all three survive.
        XCTAssertEqual(TextOT.merge(base: "one\ntwo\nthree\nfour", local: "one\ntwo\nthree and a half\nfour", server: "ONE\ntwo\nthree\nFOUR"), "ONE\ntwo\nthree and a half\nFOUR")
        for (from, to) in [("a\nb\nc", "a\nx\nc\n"), ("", "a\nb"), ("a\nb\n", ""), ("a\n\nb", "b\n\na"), ("x", "x\n"), ("a\nb\na\nb", "b\na")] {
            XCTAssertEqual(TextOT.apply(from, TextOT.diffByLine(from, to)), to)
        }
    }

    func testOffline() throws {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let server = URL(string: "https://studio.example.com")!
        let store = OfflineStore(server: server, person: "u1", root: root)

        XCTAssertTrue(OfflineStore.keeps("/api/chat/conversations?limit=2") && OfflineStore.keeps("/api/me"))
        for path in ["/api/admin/users", "/api/me/inventory", "/api/library/f1/permissions", "/api/search?q=a"] { XCTAssertFalse(OfflineStore.keeps(path), path) }
        XCTAssertTrue(OfflineStore.canWait("PATCH", "/api/checklist/i1", ["completed": true]))
        XCTAssertFalse(OfflineStore.canWait("PATCH", "/api/checklist/waiting-1", ["completed": true]))
        XCTAssertFalse(OfflineStore.canWait("POST", "/api/time/start", [:]))
        XCTAssertFalse(OfflineStore.canWait("POST", "/api/admin/approvals/a1/decision", [:]))
        XCTAssertFalse(OfflineStore.canWait("POST", "/api/chat/conversations/c1/messages", ["body": "", "attachments": [["name": "a.jpg"]]]))

        store.save("/api/me", Data(#"{"user":{"id":"u1","username":"alex","displayName":"Alex"}}"#.utf8))
        store.save("/api/cards/k1", Data(#"{"id":"k1","listId":"todo","title":"Dock","checklistItems":[{"id":"i1","text":"Planks","completed":false}],"comments":[]}"#.utf8))
        _ = store.wait("PATCH", "/api/checklist/i1", ["completed": true], key: "a")
        _ = store.wait("POST", "/api/cards/k1/checklist", ["text": "Rope"], key: "b")
        _ = store.wait("POST", "/api/cards/k1/move", ["listId": "done", "expectedRevision": 4], key: "c")
        let reply = store.wait("POST", "/api/chat/conversations/c1/messages", ["body": "On my way", "attachments": [Any]()], key: "d")
        XCTAssertEqual(try JSONDecoder.cluster.decode(ChatSent.self, from: reply).message.author.name, "Alex")

        // The card reads as it will be once they're sent, also after a restart.
        let again = OfflineStore(server: server, person: "u1", root: root)
        let card = try JSONDecoder.cluster.decode(CardDetail.self, from: again.withWaiting("/api/cards/k1", try XCTUnwrap(again.copy("/api/cards/k1"))))
        XCTAssertEqual(card.checklistItems?.map(\.completed), [true, false])
        XCTAssertEqual(card.listId, "done")
        XCTAssertNil(again.waiting[2].fields["expectedRevision"])
        let thread = try JSONDecoder.cluster.decode(ChatThread.self, from: again.withWaiting("/api/chat/conversations/c1/messages", Data(#"{"basic":false,"seen":[],"messages":[],"more":false}"#.utf8)))
        XCTAssertTrue(thread.messages.first?.isWaiting == true)
        let board = again.withWaiting("/api/boards/b1", Data(#"{"id":"b1","name":"Raft","lists":[{"id":"todo","title":"To do","cards":[{"id":"k1","listId":"todo","title":"Dock"}]},{"id":"done","title":"Done","cards":[]}]}"#.utf8))
        XCTAssertEqual(try JSONDecoder.cluster.decode(Board.self, from: board).lists.map { $0.cards?.count }, [0, 1])

        // Signing out removes what was read, not what's unsent; someone else sees neither.
        again.forget()
        XCTAssertNil(again.copy("/api/cards/k1"))
        XCTAssertEqual(again.waiting.count, 4)
        XCTAssertTrue(OfflineStore(server: server, person: "u2", root: root).waiting.isEmpty)
    }

    func testSearch() throws {
        let found = try decode("""
        {"users":[],"results":[{"id":"c1","kind":"comment","title":"second probe","detail":"Azure · Island","projectId":"p1",
        "resource":{"kind":"card","id":"card1","projectId":"p1"},"flags":[],"score":40},
        {"id":"u1","kind":"person","title":"Mara Quill","detail":"Art","resource":{"kind":"user","id":"u1"},"avatarUrl":null},
        {"id":"t1","kind":"timeline","title":"Milestone","projectId":"p1","projectName":"Azure","resource":{"kind":"timeline","id":"t1","projectId":"p1"}},
        {"id":"x1","kind":"mystery","title":"Unknown","resource":null}]}
        """, as: SearchResults.self).results
        XCTAssertEqual(SearchView.route(found[0]), .card(id: "card1"))
        XCTAssertEqual(SearchView.route(found[1]), .person(id: "u1"))
        XCTAssertEqual(SearchView.route(found[2]), .project(id: "p1", name: "Azure"))
        XCTAssertNil(SearchView.route(found[3]))
        XCTAssertEqual(SearchView.groups(found).map(\.title), ["People", "Work", "Schedule", "More"])
    }

    func testPasskeyEncoding() {
        let bytes = Data([0xfb, 0xff, 0x00, 0x10, 0x3e])
        XCTAssertEqual(bytes.base64URL, "-_8AED4")
        XCTAssertEqual(Data(base64URL: "-_8AED4"), bytes)
        XCTAssertTrue(Passkeys.supported(host: "Cluster.AzureStudios.dev"))
        XCTAssertFalse(Passkeys.supported(host: "studio.example.com"), "only domains in the app's entitlement")
        let request = try? JSONDecoder().decode(Passkeys.Request.self, from: Data(#"{"challenge":"abc","rpId":"cluster.azurestudios.dev","allowCredentials":[{"id":"AQID","type":"public-key"}]}"#.utf8))
        XCTAssertEqual(request?.allowCredentials?.first?.id, "AQID")
    }

    func testSignInRoutesSkipCSRF() {
        // Before sign-in there is no session, so asking for a CSRF token fails
        // with "Login required." Every sign-in step must go without one.
        for route in ["/api/auth/login", "/api/auth/mfa/challenge", "/api/auth/passkeys/login/start",
                      "/api/auth/passkeys/login/verify", "/api/auth/mfa/passkeys/challenge",
                      "/api/auth/biometric/login/start", "/api/auth/biometric/login/verify"] {
            XCTAssertTrue(ClusterAPI.csrfExempt.contains(route), "\(route) runs before there is a session")
            XCTAssertTrue(ClusterAPI.sessionChanging.contains(route), "\(route) can start a session")
        }
        XCTAssertFalse(ClusterAPI.csrfExempt.contains("/api/auth/logout"), "signing out needs the session's token")
    }

    func testIdentityConfirmation() {
        let refused = APIError.decoding(428, Data(#"{"ok":false,"code":"AUTH_REAUTH_REQUIRED","error":"Confirm your identity.","reauthenticationPurpose":"server_configuration","reauthenticationReasonMode":"optional","pinAllowed":true,"passwordAllowed":true,"passkeyAvailable":false}"#.utf8))
        XCTAssertEqual(refused.confirmation, Confirmation(purpose: "server_configuration", pinAllowed: true, passwordAllowed: true, passkeyAvailable: false, reasonRequired: false))
        XCTAssertEqual(refused.confirmation?.typed, true)
        let passkeyOnly = APIError.decoding(428, Data(#"{"code":"AUTH_REAUTH_REQUIRED","reauthenticationPurpose":"context_secret_export","reauthenticationReasonMode":"required","pinAllowed":false,"passwordAllowed":false,"passkeyAvailable":true}"#.utf8))
        XCTAssertEqual(passkeyOnly.confirmation?.typed, false)
        XCTAssertEqual(passkeyOnly.confirmation?.reasonRequired, true)
        XCTAssertNil(APIError.decoding(403, Data(#"{"code":"FORBIDDEN","reauthenticationPurpose":"mfa"}"#.utf8)).confirmation)
    }

    func testMessageDetectors() {
        let text = MessageDetectors.text("Review Friday at 3pm, mail alex@studio.dev or 555-123-4567")
        let links = text.runs.compactMap { $0.link }
        XCTAssertTrue(links.contains { $0.host == "date" }, "dates are tappable")
        XCTAssertTrue(links.contains { $0.host == "email" }, "emails are tappable")
        XCTAssertTrue(links.contains { $0.host == "phone" }, "phone numbers are tappable")
        let item = MessageDetectors.item(from: DetectedItem(kind: .date, text: "Friday at 3pm").url)
        XCTAssertEqual(item?.kind, .date); XCTAssertTrue(item?.hasTime ?? false); XCTAssertNotNil(item?.date)
        XCTAssertFalse(MessageDetectors.hasTime("Dec 18"))
    }

    func testNoteTables() {
        let blocks = NoteReader.blocks("Intro\n\n| Asset | Owner |\n| --- | :-: |\n| Dock \\| crate | Alex |\n| Raft |\n\nAfter")
        XCTAssertEqual(blocks, [.text("Intro"), .table(header: ["Asset", "Owner"], rows: [["Dock | crate", "Alex"], ["Raft"]]), .text("After")])
        XCTAssertEqual(NoteReader.blocks("A | B\n---"), [.text("A | B"), .rule], "a rule without bars isn't a table")
        let list = NoteReader.blocks("# Plan\n- [x] Dock\n  - Crates\n3. Raft\n> Keep it short\n![Pier](library:abcdefgh1){video 50% left}")
        XCTAssertEqual(list, [
            .heading(1, "Plan"),
            .list([.init(depth: 0, marker: "•", checked: true, text: "Dock", line: 1), .init(depth: 1, marker: "•", checked: nil, text: "Crates", line: 2), .init(depth: 0, marker: "3.", checked: nil, text: "Raft", line: 3)]),
            .quote("Keep it short"), .media(id: "abcdefgh1", caption: "Pier", video: true, width: 50, align: "left"),
        ])
        XCTAssertEqual(NoteReader.toggling("a\n- [ ] b", line: 1), "a\n- [x] b")
        XCTAssertEqual(String(NoteInline.text("**Bold** and [red]{red} {-s12345678:old-}{+s12345678:new+}").characters), "Bold and red oldnew")
    }

    func testIconPaths() {
        // A tabler circle is two arcs; its box should be the circle's.
        let circle = SVGPath.path("M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0").boundingRect
        XCTAssertEqual(circle.minX, 3, accuracy: 0.05); XCTAssertEqual(circle.maxX, 21, accuracy: 0.05)
        XCTAssertEqual(circle.minY, 3, accuracy: 0.05); XCTAssertEqual(circle.maxY, 21, accuracy: 0.05)
        // Compact numbers: ".5.5" is two numbers, "1-2" is two numbers.
        let compact = SVGPath.path("M.5.5l1-2h3v4z").boundingRect
        XCTAssertEqual(compact.minX, 0.5, accuracy: 0.001); XCTAssertEqual(compact.maxX, 4.5, accuracy: 0.001)
        XCTAssertEqual(compact.minY, -1.5, accuracy: 0.001); XCTAssertEqual(compact.maxY, 2.5, accuracy: 0.001)
        // Stroke icons inherit paint from their group; brand icons are filled.
        let stroked = SVGGlyph.parse(#"<g fill="none" stroke="currentColor" stroke-width="2"><path d="M0 0h24"/></g>"#, width: 24, height: 24)
        XCTAssertEqual(stroked.shapes.count, 1); XCTAssertFalse(stroked.shapes[0].fill); XCTAssertEqual(stroked.shapes[0].stroke, 2)
        let filled = SVGGlyph.parse(#"<path fill="currentColor" d="M0 0h24v24z"/>"#, width: 24, height: 24)
        XCTAssertTrue(filled.shapes[0].fill); XCTAssertNil(filled.shapes[0].stroke)
    }

    func testServerOverview() throws {
        struct Reply: Decodable { let owner: Bool; let overview: ServerOverview }
        let reply = try decode("""
        {"ok":true,"owner":false,"overview":{"schema":1,"writtenAt":"2026-12-25T09:00:00.000Z","version":"2.8.1","startedAt":"2026-12-22T09:00:00.000Z",
        "address":"https://cluster.example.com:8443","people":1,"updates":{"state":"warn","release":"2.8.2","installAt":null,"problem":"The updater isn't set up."},
        "backup":{"state":"warn","lastAt":null,"tested":false,"problem":"No backup yet."},
        "storage":{"state":"warn","freeBytes":1000000000,"totalBytes":2000000000,"fullInDays":21,"problem":null},
        "access":{"state":"off","checkedAt":null,"certificateExpiresAt":null,"problem":"No web address is set."},"problems":[]}}
        """, as: Reply.self)
        XCTAssertNil(reply.overview.work)
        let work = try decode(#"{"running":[{"key":"media","label":"3 previews","progress":42}],"queued":6,"pausedUntil":null}"#, as: ServerOverview.Work.self)
        XCTAssertEqual(work.running.first?.progress, 42)
        XCTAssertEqual(reply.overview.host, "cluster.example.com")
        XCTAssertEqual(reply.overview.peopleOnline, "1 person online")
        XCTAssertEqual(reply.overview.backupDetail, "No backup yet.")
        XCTAssertTrue(reply.overview.storageDetail.hasSuffix("full in about 3 weeks"))
        XCTAssertEqual(ServerView.updateDetail(reply.overview.updates), "The updater isn't set up.")
        let update = try decode(#"{"ok":true,"state":"installing","message":"x","step":"Backing up the database","progress":35}"#, as: ServerUpdate.self)
        XCTAssertTrue(update.moving)
    }

    func testFolderLook() {
        XCTAssertEqual(FolderLook.symbol("icon:tabler:photo"), "photo")
        XCTAssertEqual(FolderLook.symbol("icon:simple-icons:github"), "folder.fill")
        XCTAssertEqual(FolderLook.symbol(nil), "folder.fill")
    }

    func testChannelStats() throws {
        XCTAssertEqual(Metric.change(120, 100)!, 0.2, accuracy: 0.0001)
        XCTAssertNil(Metric.change(5, 0))
        XCTAssertEqual(Metric.duration(199), "3:19")
        XCTAssertEqual(Metric.signed(0), "0")
        let data = try decode("""
        {"ok":true,"channel":{"id":"c1","channelId":"UC","title":"Azure Studios","handle":"@azurestudios","thumbnailUrl":null,"subscriberCount":4820,
        "videoCount":10,"viewCount":183400,"status":"reauth","lastError":"Connect again.","lastSyncedAt":"2026-12-04T16:56:31.133Z"},"days":28,"lastDay":"2026-12-02",
        "totals":{"current":{"views":36039,"watchHours":1922.1,"subscribers":364,"avgViewSeconds":199,"likes":1120},
        "previous":{"views":28061,"watchHours":1496.6,"subscribers":364,"avgViewSeconds":200,"likes":1120}},
        "series":[{"day":"2026-11-05","views":503,"watchMinutes":1610,"subscribers":11}],
        "videos":[{"videoId":"demo0abc","channelId":"c1","title":"Raft","publishedAt":"2026-12-04T16:56:31.143Z","thumbnailUrl":null,"durationSeconds":480,
        "privacyStatus":"public","views":30000,"likes":900,"comments":120,"views28d":8000,"watchMinutes28d":24000,"avgViewSeconds28d":200,
        "avgViewPercent28d":52,"subscribersGained28d":40,"projectId":null}]}
        """, as: ChannelAnalytics.self)
        XCTAssertEqual(data.series.first?.date, ClusterDate.parse("2026-11-05"))
        XCTAssertEqual(data.videos.first?.avgViewPercent28d, 52)
    }

    func testInventory() throws {
        let mine = try decode("""
        {"ok":true,"allocations":[{"id":"a1","quantity":1,"status":"active","assignedAt":"2026-12-10T10:01:17.430Z","revokedAt":null,"expiresAt":null,
        "dueAt":null,"lastUsedAt":null,"idleNoticeAt":null,"asset":{"id":"x","title":"Adobe Creative Cloud","kind":"license","provider":"Adobe",
        "status":"active","photoExt":null,"url":null,"reference":null,"location":"Online","notes":null,"warrantyUntil":null,
        "renewsOn":"2026-12-09T12:00:00.000Z","revision":1},"effectiveStatus":"active"}],"nextCursor":null}
        """, as: MyAllocations.self)
        XCTAssertEqual(mine.allocations.first?.asset.symbol, "key.horizontal")
        XCTAssertFalse(mine.allocations[0].asset.isEquipment)
        XCTAssertEqual(InventoryApprovalsView.operation("seat_extend"), "Seat extension")
    }

    func testPushTargets() {
        let card = PushTarget(userInfo: ["aps": ["alert": ["title": "Card commented"]],
                                         "cluster": ["entityType": "card", "entityId": "c1", "cardId": "c1", "projectId": "p1"]])
        XCTAssertEqual(card.route, .card(id: "c1"))
        XCTAssertEqual(PushTarget(entityType: "chat_conversation", entityId: "x", actor: "Jules").route, .conversation(id: "x", title: "Jules"))
        XCTAssertEqual(PushTarget(entityType: "packet", entityId: "pk", title: "Starter pack").route, .packet(id: "pk", title: "Starter pack"))
        XCTAssertEqual(PushTarget(projectId: "p1", projectName: "Azure").route, .project(id: "p1", name: "Azure"))
        XCTAssertNil(PushTarget(userInfo: [:]).route)
    }

    /// The code shared with the web is in the app and works there.
    @MainActor
    func testEngine() throws {
        let grid = try XCTUnwrap(Engine.call("grid"))
        _ = grid.invokeMethod("load", withArguments: [#"{"title":"Budget","seq":0,"epoch":"e","doc":{"version":1,"sheets":[{"id":"s1","name":"Sheet 1","rows":200,"cols":26,"cells":{"0:0":{"v":"2"},"1:0":{"v":"$40"}}}]}}"#])
        XCTAssertEqual(grid.invokeMethod("type", withArguments: ["s1", 2, 0, "=SUM(A1:A2"])?.toBool(), true)
        let cells: [GridCellView] = try XCTUnwrap(Engine.decode(grid.invokeMethod("cells", withArguments: ["s1", 0, 0, 5, 5])))
        XCTAssertEqual(cells.map(\.text), ["2", "$40.00", "42"])
        let state: GridState = try XCTUnwrap(Engine.decode(grid.invokeMethod("state", withArguments: [])))
        XCTAssertTrue(state.canUndo && state.pending)
        let deck: DeckDocument = try XCTUnwrap(Engine.read("deckOpen", ""))
        XCTAssertEqual(deck.slides.count, 1)
        let laid: DeckDocument = try XCTUnwrap(Engine.read("deckLayout", Engine.text(deck), deck.slides[0].id, "two-column"))
        XCTAssertEqual(laid.slides[0].elements.count, 3)
        XCTAssertEqual(DeckLook.all?.themes.isEmpty, false)
        XCTAssertEqual(GridAddress.name(GridPoint(row: 9, col: 27)), "AB10")
    }

    @MainActor
    func testNoteTyping() {
        let typing = NoteTyping(), view = UITextView()
        typing.view = view
        view.text = "One\nTwo"
        typing.selection = NSRange(location: 0, length: 3)
        typing.wrap("**")
        XCTAssertEqual(view.text, "**One**\nTwo")
        typing.selection = view.selectedRange
        typing.wrap("**")
        XCTAssertEqual(view.text, "One\nTwo")
        typing.selection = NSRange(location: 0, length: 7)
        typing.list(.tasks)
        XCTAssertEqual(view.text, "- [ ] One\n- [ ] Two")
        typing.selection = NSRange(location: 1, length: 0)
        typing.heading(2)
        XCTAssertEqual(view.text, "## One\n- [ ] Two")
    }

    @MainActor
    func testSceneWriting() {
        let names = StoryNames([.init(id: "m", kind: "character", name: "Mira", aliases: ["Captain"], color: "#ff8fab"), .init(id: "o", kind: "character", name: "Odd", aliases: [], color: nil), .init(id: "l", kind: "place", name: "Mirror Bay", aliases: [], color: nil)])
        let said = names.spoken("captain (quietly): Where's the raft?")
        XCTAssertEqual(said?.name, "Mira")
        XCTAssertEqual(said?.how, "quietly")
        XCTAssertEqual(said?.words, "Where's the raft?")
        XCTAssertEqual(names.spoken("LOUDSPEAKER: Last boat.")?.name, "LOUDSPEAKER")
        XCTAssertNil(names.spoken("She said: nothing"))
        XCTAssertEqual(names.suggestions(for: "mi").map(\.name), ["Mira"])
        XCTAssertEqual(names.suggestions(for: "").count, 2)
        XCTAssertTrue(names.suggestions(for: "Mira: hi").isEmpty)

        let typing = NoteTyping(), view = UITextView()
        typing.view = view
        typing.names = names
        view.text = "Rain.\n\nMi"
        typing.selection = NSRange(location: 9, length: 0)
        XCTAssertEqual(typing.speakers.map(\.name), ["Mira"])
        typing.speak("Mira")
        XCTAssertEqual(view.text, "Rain.\n\nMira: ")
        view.text = "We built one."
        typing.selection = NSRange(location: 4, length: 0)
        typing.otherSide()
        XCTAssertEqual(view.text, "We built one.\n\n> ")
    }

    func testScriptRows() {
        let script = "## Hook\n\nEleven years **ago**.\n\n> Dark lighthouse\n\n## Main\n\n> Just a picture\n\nOne two three.\n\n\u{200b}\n\n> \u{200b}"
        XCTAssertEqual(ScriptText.rows(script), [.init(said: "Eleven years ago.", shown: "Dark lighthouse", section: "Hook"), .init(said: "", shown: "Just a picture", section: "Main"), .init(said: "One two three.", shown: "", section: "Main")])
        XCTAssertEqual(ScriptText.spoken(script), 6)
        XCTAssertEqual(ScriptText.clock(375), "2:30")
    }

    func testSavedReplyGaps() {
        XCTAssertEqual(SavedReply.unfilled("Fixed in {version}."), "{version}")
        XCTAssertNil(SavedReply.unfilled("Fixed in {it}."))
    }

    func testPlainPreview() {
        XCTAssertEqual(Format.plain("# Vertical slice\n- [x] Lighting pass\n- [ ] **Audio** pass"), "Vertical slice · Lighting pass · Audio pass")
        XCTAssertEqual(Format.plain("Just one line"), "Just one line")
        XCTAssertEqual(Format.plain("\n\n"), "")
    }
}
