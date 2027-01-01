import SwiftUI

struct DeckElement: Codable, Identifiable, Equatable {
    var id: String
    var kind: String
    var x: Double, y: Double, w: Double, h: Double
    var text: String?
    var role: String?
    var size: Double?
    var bold: Bool?, italic: Bool?
    var align: String?
    var color: String?
    var bullets: Bool?
    var ref: String?
    var fit: String?
    var shape: String?
    var fill: String?

    var mediaId: String? { ref.map { $0.replacingOccurrences(of: "library:", with: "") }?.nonEmpty }
    var rect: CGRect { CGRect(x: x, y: y, width: w, height: h) }
}

struct DeckSlide: Codable, Identifiable, Equatable {
    var id: String
    var layout: String
    var background: String?
    var notes: String?
    var hidden: Bool?
    var elements: [DeckElement]
}

struct DeckTheme: Codable, Equatable { var id: String, background: String, text: String, accent: String, font: String }

struct DeckDocument: Codable, Equatable {
    var v: Int
    var aspect: String
    var transition: String
    var theme: DeckTheme
    var slides: [DeckSlide]

    var ratio: CGFloat { aspect == "4:3" ? 4 / 3 : 16 / 9 }
    /// The slides people see when presenting.
    var shown: [DeckSlide] { let shown = slides.filter { $0.hidden != true }; return shown.isEmpty ? Array(slides.prefix(1)) : shown }
}

struct DeckLook: Decodable {
    struct Theme: Decodable, Identifiable { let theme: DeckTheme; let label: String; var id: String { theme.id } }
    struct Layout: Decodable, Identifiable { let id: String; let label: String }
    let themes: [Theme]
    let layouts: [Layout]
    @MainActor static let all: DeckLook? = Engine.read("deckLook")
}

/// One open deck: what's on the slides, undo, and saving as you go.
@MainActor @Observable
final class DeckModel {
    enum Status: Equatable { case loading, saved, saving, offline, readOnly, failed(String) }

    let id: String
    private let client: ClusterAPI
    private(set) var deck: DeckDocument?
    private(set) var title = ""
    private(set) var status = Status.loading
    var notice: String?
    var slideId: String?
    var selected: String?
    private var revision = 0
    private var stored: DeckDocument?
    private var past: [DeckDocument] = []
    private var future: [DeckDocument] = []
    private var dirtyDeck = false
    private var dirtyTitle = false
    private var saving = false
    private var timer: Task<Void, Never>?

    private struct Item: Decodable { let title: String; let body: String?; let revision: Int? }
    private var path: String { "/api/library/\(id)" }

    /// Where a picture of this deck is.
    let url: (String) -> URL

    init(id: String, client: ClusterAPI) {
        self.id = id
        self.client = client
        url = { client.url(for: "/api/library/\(id)/media/\($0)") }
    }

    var canEdit: Bool { deck != nil && status != .readOnly }
    var canUndo: Bool { past.count > 1 || past.last.map { $0 != deck } ?? false }
    var canRedo: Bool { !future.isEmpty }
    var slide: DeckSlide? { deck?.slides.first { $0.id == slideId } ?? deck?.slides.first }
    var element: DeckElement? { slide?.elements.first { $0.id == selected } }

    func load() async {
        do {
            let item = try await client.get(path, as: Item.self)
            adopt(item)
            status = .saved
        } catch {
            status = .failed((error as? APIError).map { [403, 404].contains($0.status) ? "This deck isn't here anymore, or it isn't shared with you." : $0.localizedDescription } ?? error.localizedDescription)
        }
    }
    private func adopt(_ item: Item) {
        deck = Engine.read("deckOpen", item.body ?? "")
        stored = deck
        title = item.title
        revision = item.revision ?? 0
        past = []; future = []
        if slide == nil || !(deck?.slides.contains { $0.id == slideId } ?? false) { slideId = deck?.slides.first?.id }
        selected = nil
    }

    // MARK: Changing

    /// One change that can be undone. `together` joins it to the one before, for a drag or typing.
    func change(together: Bool = false, _ edit: (inout DeckDocument) -> Void) {
        guard canEdit, var next = deck else { return }
        edit(&next)
        guard next != deck, let deck else { return }
        if !together { past.append(deck); if past.count > 100 { past.removeFirst() } }
        future = []
        self.deck = next
        dirtyDeck = true
        schedule()
    }
    /// Starts something that `together` changes continue.
    func begin() { if canEdit, let deck, past.last != deck { past.append(deck) } }

    func changeSlide(together: Bool = false, _ edit: (inout DeckSlide) -> Void) {
        guard let id = slide?.id else { return }
        change(together: together) { deck in if let index = deck.slides.firstIndex(where: { $0.id == id }) { edit(&deck.slides[index]) } }
    }
    func changeElement(_ id: String? = nil, together: Bool = false, _ edit: (inout DeckElement) -> Void) {
        guard let id = id ?? selected else { return }
        changeSlide(together: together) { slide in if let index = slide.elements.firstIndex(where: { $0.id == id }) { edit(&slide.elements[index]) } }
    }
    func undo() {
        while past.last == deck { past.removeLast() }
        guard canEdit, let deck, let next = past.popLast() else { return }
        future.append(deck)
        show(next)
    }
    func redo() {
        guard canEdit, let deck, let next = future.popLast() else { return }
        past.append(deck)
        show(next)
    }
    private func show(_ next: DeckDocument) {
        deck = next
        if !next.slides.contains(where: { $0.id == slideId }) { slideId = next.slides.first?.id }
        selected = nil
        dirtyDeck = true
        schedule()
    }
    func rename(_ name: String) { guard canEdit, let name = name.nonEmpty, name != title else { return }; title = name; dirtyTitle = true; schedule() }

    // MARK: Slides

    func addSlide(_ layout: String) {
        guard let deck, deck.slides.count < 300, let made: DeckSlide = Engine.read("deckSlide", layout) else { return }
        let index = (deck.slides.firstIndex { $0.id == slide?.id } ?? deck.slides.count - 1) + 1
        change { $0.slides.insert(made, at: index) }
        slideId = made.id
        selected = nil
    }
    func duplicateSlide(_ id: String) {
        guard let deck, let index = deck.slides.firstIndex(where: { $0.id == id }) else { return }
        var copy = deck.slides[index]
        copy.id = newId("s")
        copy.elements = copy.elements.map { var element = $0; element.id = newId("e"); return element }
        change { $0.slides.insert(copy, at: index + 1) }
        slideId = copy.id
    }
    func deleteSlide(_ id: String) {
        guard let deck, let index = deck.slides.firstIndex(where: { $0.id == id }) else { return }
        let blank: DeckSlide? = deck.slides.count == 1 ? Engine.read("deckSlide", "title") : nil
        change { deck in deck.slides.remove(at: index); if let blank { deck.slides.append(blank) } }
        if let slides = self.deck?.slides, !slides.contains(where: { $0.id == slideId }) { slideId = slides[min(index, slides.count - 1)].id }
        selected = nil
    }
    func moveSlide(_ id: String, before other: String?) {
        guard id != other else { return }
        change { deck in
            guard let from = deck.slides.firstIndex(where: { $0.id == id }) else { return }
            let slide = deck.slides.remove(at: from)
            let to = other.flatMap { target in deck.slides.firstIndex { $0.id == target } } ?? deck.slides.count
            deck.slides.insert(slide, at: to)
        }
    }
    func shiftSlide(_ id: String, by step: Int) {
        change { deck in
            guard let from = deck.slides.firstIndex(where: { $0.id == id }), deck.slides.indices.contains(from + step) else { return }
            deck.slides.swapAt(from, from + step)
        }
    }
    func apply(layout: String) {
        guard let deck, let slide, let next: DeckDocument = Engine.read("deckLayout", Engine.text(deck), slide.id, layout) else { return }
        change { $0 = next }
        selected = nil
    }

    // MARK: Elements

    private func newId(_ prefix: String) -> String { Engine.call("deckNewId", prefix)?.toString() ?? prefix + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "") }
    private func add(_ element: DeckElement?) {
        guard let element, (slide?.elements.count ?? 60) < 60 else { return }
        changeSlide { $0.elements.append(element) }
        selected = element.id
    }
    func addText(_ role: String) { add(Engine.read("deckText", role)) }
    func addShape(_ shape: String) { add(Engine.read("deckShape", shape)) }
    /// Uploads a picture with the deck, and puts it in `replacing` or on the slide.
    func addPicture(_ data: Data, replacing element: String? = nil) async {
        guard canEdit, let image = UIImage(data: data), let jpeg = image.pngIfClear ?? image.jpegData(compressionQuality: 0.88) else { notice = "That picture couldn't be read."; return }
        let png = image.pngIfClear != nil, name = "Slide picture \(Format.fileStamp()).\(png ? "png" : "jpg")", type = png ? "image/png" : "image/jpeg"
        let file = FileManager.default.temporaryDirectory.appending(path: name)
        struct Added: Decodable { let ref: String }
        do {
            try jpeg.write(to: file)
            let upload = try await client.upload(file, name: name, mimeType: type) { _ in }
            let added = try await client.call("POST", "\(path)/media", ["uploadId": upload, "originalName": name, "mimeType": type], as: Added.self)
            if let element { changeElement(element) { $0.ref = added.ref } }
            else { add(Engine.read("deckImage", added.ref, Double(image.size.width / max(1, image.size.height)), Double(deck?.ratio ?? 16 / 9))) }
        } catch { notice = error.localizedDescription }
    }
    func duplicateElement() {
        guard var copy = element else { return }
        copy.id = newId("e"); copy.x += 2; copy.y += 2
        add(copy)
    }
    func deleteElement() { guard let id = selected else { return }; changeSlide { $0.elements.removeAll { $0.id == id } }; selected = nil }
    /// Later elements draw on top.
    func arrange(front: Bool) {
        guard let element else { return }
        changeSlide { slide in
            slide.elements.removeAll { $0.id == element.id }
            slide.elements.insert(element, at: front ? slide.elements.count : 0)
        }
    }

    // MARK: Saving

    private func schedule() {
        guard timer == nil else { return }
        timer = Task {
            try? await Task.sleep(for: .milliseconds(900))
            timer = nil
            await save()
        }
    }
    func save() async {
        guard canEdit, !saving, dirtyDeck || dirtyTitle, let sent = deck else { return }
        saving = true
        status = .saving
        let sentDeck = dirtyDeck, sentTitle = dirtyTitle
        dirtyDeck = false; dirtyTitle = false
        var body: [String: Any] = ["expectedRevision": revision]
        if sentDeck { body["body"] = Engine.text(sent) }
        if sentTitle { body["title"] = title }
        do {
            let saved = try await client.call("PATCH", path, body, as: Item.self)
            revision = saved.revision ?? revision + 1
            if sentDeck { stored = sent }
            status = .saved
        } catch {
            if sentDeck { dirtyDeck = true }
            if sentTitle { dirtyTitle = true }
            await settle(error)
        }
        saving = false
        if dirtyDeck || dirtyTitle, status != .readOnly {
            try? await Task.sleep(for: .seconds(status == .offline ? 5 : 0.3))
            schedule()
        }
    }
    private func settle(_ error: Error) async {
        guard let failure = error as? APIError, failure.status != 0, failure.status < 500 else { status = .offline; return }
        if failure.status == 403 { status = .readOnly; notice = "You can look at this deck but not change it."; return }
        guard failure.status == 409, let current = try? await client.fresh(path, as: Item.self) else { dirtyDeck = false; dirtyTitle = false; status = .saved; notice = failure.localizedDescription; return }
        let theirs: DeckDocument? = Engine.read("deckOpen", current.body ?? "")
        if theirs == stored {
            // Only something else about it changed, like a move: the slides go again.
            revision = current.revision ?? revision
            status = .saving
        } else {
            dirtyDeck = false; dirtyTitle = false
            adopt(current)
            status = .saved
            notice = "Someone else changed this deck at the same time, so it now shows their version. Your last change wasn't kept."
        }
    }
}

extension UIImage {
    /// PNG data when parts of the picture are see-through.
    var pngIfClear: Data? {
        guard let alpha = cgImage?.alphaInfo, ![.none, .noneSkipLast, .noneSkipFirst].contains(alpha) else { return nil }
        return pngData()
    }
}
