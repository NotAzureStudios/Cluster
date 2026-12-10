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

    func testPackets() throws {
        let list = try decode("""
        {"root":{"id":"r"},"packets":[{"id":"p1","title":"Audit Packet","description":null,"type":"folder",
        "packetDefinition":{"id":"d1","kind":"knowledge","versionLabel":"1.1","audience":{"mode":"all","targets":[]},"completionMode":"acknowledge",
        "completionFormId":null,"required":true,"dueDays":null,"recertifyDays":null,"recordCompletion":false,"updatedAt":"2026-12-10T11:23:30.518Z"},
        "completion":null,"completionState":"pending","completionForm":null,"completionFormSubmissionId":null,"canAuthor":true,
        "metadata":{"packet":true,"folderIcon":"icon:tabler:notes","folderColor":"#7aa8ff"}}]}
        """, as: PacketList.self)
        XCTAssertTrue(list.packets[0].needsAction)
        let releases = try decode("""
        {"ok":true,"releases":[{"releaseId":"r1","versionLabel":"1.1","publishedAt":"2026-12-10T11:23:30.797Z","contentsCount":2,
        "deliveryStatus":"partially_available","requiredAcknowledgment":{"dueAt":null,"assignedAt":"2026-12-10T11:23:37.188Z","acknowledgedAt":null}}]}
        """, as: PacketReleases.self)
        XCTAssertNotNil(releases.releases[0].requiredAcknowledgment)
        let catalog = try decode("""
        {"ok":true,"catalog":{"releaseId":"r1","versionLabel":"1.1","publishedAt":"2026-12-10T11:23:30.797Z","manifestSha256":"4f73",
        "distributionPolicy":"derived_only","publicationWatermarkLabel":"","contents":[{"position":1,"title":"Studio handbook","kind":"note",
        "sizeBytes":null,"downloadable":true,"previewOnly":false,"format":"txt"}],"deliveryStatus":"partially_available"}}
        """, as: PacketCatalogResponse.self)
        XCTAssertEqual(catalog.catalog.contents.first?.format, "txt")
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
}
