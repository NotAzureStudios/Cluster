import AVKit
import QuickLook
import SwiftUI

/// How each kind of packet looks without a picture.
enum PacketKind {
    static let all: [(key: String, label: String, symbol: String, color: String)] = [
        ("onboarding", "Onboarding", "door.left.hand.open", "#2f7fb8"), ("training", "Training", "graduationcap", "#7a5bd0"), ("guide", "Guide", "safari", "#c0692a"),
        ("policy", "Rules", "checkmark.shield", "#b0485b"), ("handoff", "Handoff", "shippingbox", "#1f8f6b"),
    ]
    static func of(_ key: String) -> (key: String, label: String, symbol: String, color: String) { all.first { $0.key == key } ?? all[2] }
}

/// A packet's front: its picture or color, with the name on it.
struct PacketCover: View {
    @Environment(AppModel.self) private var model
    let title: String
    let kind: String
    let color: String?
    /// Where its picture is, when it has one.
    var picture: String?
    var small = false

    var body: some View {
        let look = PacketKind.of(kind)
        ZStack(alignment: .bottomLeading) {
            let base = Color(hex: color) ?? Color(hex: look.color) ?? .clusterAccent
            base
            LinearGradient(colors: [.white.opacity(0.16), .clear, .black.opacity(0.5)], startPoint: .topTrailing, endPoint: .bottomLeading)
            if let picture, let api = model.api {
                Color.clear.overlay { AsyncImage(url: api.url(for: picture)) { $0.resizable().scaledToFill() } placeholder: { Color.clear } }
                if !small { LinearGradient(colors: [.clear, .black.opacity(0.85)], startPoint: .center, endPoint: .bottom) }
            } else {
                Image(systemName: look.symbol)
                    .font(.system(size: small ? 18 : 44, weight: small ? .semibold : .light))
                    .foregroundStyle(.white.opacity(small ? 0.9 : 0.35))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: small ? .center : .topTrailing)
                    .padding(small ? 0 : 12)
            }
            if !small {
                VStack(alignment: .leading, spacing: 2) {
                    Text(look.label).font(.cCaption).foregroundStyle(.white.opacity(0.85))
                    Text(title).font(.cHeadline).foregroundStyle(.white).lineLimit(4).multilineTextAlignment(.leading)
                }
                .padding(12)
            }
        }
        .aspectRatio(4.0 / 5.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: small ? 7 : 12, style: .continuous))
        .accessibilityHidden(true)
    }
}

/// How far along, as a ring.
struct PacketRing<Label: View>: View {
    let share: Double
    @ViewBuilder var label: Label

    var body: some View {
        ZStack {
            Circle().stroke(Color.primary.opacity(0.13), lineWidth: 3)
            Circle().trim(from: 0, to: share).stroke(share >= 1 ? Color.green : .clusterAccent, style: StrokeStyle(lineWidth: 3, lineCap: .round)).rotationEffect(.degrees(-90))
            label
        }
    }
}

/// Packets you can read, with the ones waiting on you first.
struct PacketsView: View {
    @Environment(AppModel.self) private var model
    @State private var creating = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/packets", as: PacketList.self) }) { list, reload in
            let mine = list.packets.filter(\.needsMe).sorted { ($0.dueAt ?? .distantFuture) < ($1.dueAt ?? .distantFuture) }
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if !mine.isEmpty {
                        Text("To finish").font(.cHeadline)
                        ForEach(mine) { packet in PacketLink(packet: packet) { PacketRow(packet: packet) } }
                    }
                    if list.packets.isEmpty { EmptyNote(text: "No packets shared with you").padding(.top, 60) }
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12, alignment: .top)], alignment: .leading, spacing: 16) {
                        ForEach(list.packets) { packet in PacketLink(packet: packet) { PacketTile(packet: packet) } }
                    }
                }
                .padding()
            }
            .toolbar {
                if list.canCreate {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { creating = true } label: { Image(systemName: "plus") }.accessibilityLabel("New packet")
                    }
                }
            }
            .sheet(isPresented: $creating) { NewPacketView { _ in await reload() } }
        }
        .navigationTitle("Packets")
        .navigationBarTitleDisplayMode(.inline)
    }
}

/// Drafts open for editing; everything else opens to read.
private struct PacketLink<Label: View>: View {
    let packet: Packet
    @ViewBuilder var label: Label
    var body: some View {
        if packet.live {
            RouteLink(value: Route.packet(id: packet.id, title: packet.title)) { label }.buttonStyle(.plain)
        } else {
            NavigationLink { PacketEditor(packetId: packet.id) } label: { label }.buttonStyle(.plain)
        }
    }
}

private struct PacketRow: View {
    let packet: Packet

    var body: some View {
        HStack(spacing: 12) {
            PacketCover(title: packet.title, kind: packet.kind, color: packet.cover?.color, picture: packet.picture, small: true).frame(width: 48)
            VStack(alignment: .leading, spacing: 2) {
                Text(packet.title).font(.cBody).lineLimit(2)
                Text(packet.dueAt.map { "Due \(Format.due($0))" } ?? "Required").font(.cCaption).foregroundStyle((packet.dueAt ?? .distantFuture) < .now ? Color.red : .secondary)
            }
            Spacer(minLength: 0)
            PacketRing(share: packet.partCount > 0 ? Double(packet.done) / Double(packet.partCount) : 0) { Text("\(packet.done)/\(packet.partCount)").font(.cCaption) }.frame(width: 42, height: 42)
        }
        .padding(10)
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(packet.title), \(packet.done) of \(packet.partCount) done")
    }
}

private struct PacketTile: View {
    let packet: Packet

    private var state: String {
        if !packet.live { return "Draft" }
        if packet.isDone { return "Done" }
        if packet.done > 0 { return "\(packet.done) of \(packet.partCount)" }
        return packet.partCount == 1 ? "1 part" : "\(packet.partCount) parts"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            PacketCover(title: packet.title, kind: packet.kind, color: packet.cover?.color, picture: packet.picture)
            HStack(spacing: 6) {
                if packet.isDone { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green) }
                Text(state)
                Spacer(minLength: 0)
                if let people = packet.people, people.total > 0 { Label("\(people.done)/\(people.total)", systemImage: "person.2") }
            }
            .font(.cCaption)
            .foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(packet.title)
    }
}

extension Packet {
    var picture: String? { cover?.itemId == nil ? nil : "/api/packets/\(id)/read/cover" }
}

/// One packet: its front, its parts, and where you stopped.
struct PacketView: View {
    @Environment(AppModel.self) private var model
    let packetId: String
    let title: String

    var body: some View {
        Loader(load: { try await model.client.get("/api/packets/\(packetId)/read", as: PacketReading.self) }) { reading, reload in
            PacketFront(packetId: packetId, reading: reading, reload: reload)
        }
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct PacketFront: View {
    let packetId: String
    let reading: PacketReading
    let reload: () async -> Void
    @State private var reader: Start?
    @State private var publishing = false

    private struct Start: Identifiable, Hashable { let id: String }
    private var steps: [PacketPart] { reading.parts.filter { !$0.isSection } }
    private var done: Int { steps.filter { $0.done == true }.count }

    var body: some View {
        List {
            Section {
                HStack(alignment: .top, spacing: 16) {
                    PacketCover(title: reading.packet.title, kind: reading.packet.kind, color: reading.packet.cover.color, picture: reading.packet.cover.image ? "/api/packets/\(packetId)/read/cover" : nil).frame(width: 128)
                    VStack(alignment: .leading, spacing: 10) {
                        if let about = reading.packet.description?.nonEmpty { Text(about).font(.cCallout).foregroundStyle(.secondary) }
                        if reading.finishedAt != nil { Label("Finished", systemImage: "checkmark.circle.fill").foregroundStyle(.green).font(.cBody) }
                        else {
                            Text(done > 0 ? "\(steps.count - done) left" : "\(steps.count) part\(steps.count == 1 ? "" : "s")").font(.cBody)
                            if let due = reading.dueAt { Text("Due \(Format.due(due))").font(.cCaption).foregroundStyle(due < .now ? Color.red : .secondary) }
                        }
                        Button(reading.finishedAt != nil ? "Read again" : done > 0 || reading.partId != nil ? "Continue" : "Start") { start() }
                            .buttonStyle(.borderedProminent)
                            .disabled(steps.isEmpty)
                    }
                }
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets(top: 8, leading: 4, bottom: 8, trailing: 4))
            }
            if let news = reading.news, !news.changes.isEmpty || news.note.nonEmpty != nil {
                Section("What changed") {
                    if let note = news.note.nonEmpty { Text(note).font(.cCallout) }
                    ForEach(news.changes, id: \.self) { PacketChangeRow(change: $0) }
                }
            }
            ForEach(chapters, id: \.id) { chapter in
                Section(chapter.title) {
                    ForEach(chapter.parts) { part in
                        Button { reader = Start(id: part.id) } label: {
                            HStack(spacing: 12) {
                                Image(systemName: part.done == true ? "checkmark.circle.fill" : "circle").foregroundStyle(part.done == true ? Color.green : .secondary)
                                Text(part.title).font(.cBody)
                                Spacer(minLength: 0)
                                Image(systemName: part.symbol).foregroundStyle(.secondary)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(part.title)\(part.done == true ? ", done" : "")")
                    }
                }
            }
        }
        .toolbar {
            if reading.canEdit {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        NavigationLink { PacketEditor(packetId: packetId) } label: { Label("Edit", systemImage: "pencil") }
                        NavigationLink { PacketPeopleView(packetId: packetId) } label: { Label("People", systemImage: "person.2") }
                        Button("Publish", systemImage: "paperplane") { publishing = true }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .accessibilityLabel("Packet tools")
                }
            }
        }
        .sheet(isPresented: $publishing) { PublishPacketSheet(packetId: packetId) { await reload() } }
        .navigationDestination(item: $reader) { start in
            PacketPages(packetId: packetId, reading: reading, at: start.id, changed: reload)
        }
    }

    private struct Chapter { let id: String; let title: String; var parts: [PacketPart] }
    private var chapters: [Chapter] {
        var list = [Chapter(id: "start", title: "", parts: [])]
        for part in reading.parts {
            if part.isSection { list.append(Chapter(id: part.id, title: part.title, parts: [])) } else { list[list.count - 1].parts.append(part) }
        }
        return list.filter { !$0.parts.isEmpty }
    }

    private func start() {
        let next = steps.first { $0.id == reading.partId && $0.done != true } ?? steps.first { $0.done != true } ?? steps.first
        if let next { reader = Start(id: next.id) }
    }
}

struct PacketChangeRow: View {
    let change: PacketChange
    var body: some View {
        HStack(spacing: 8) {
            Text(change.kind == "added" ? "New" : change.kind == "removed" ? "Removed" : "Changed").font(.cCaption)
                .foregroundStyle(change.kind == "added" ? Color.clusterAccent : change.kind == "removed" ? .secondary : .orange)
            Text(change.title).font(.cCallout)
        }
    }
}

extension PacketPart {
    var symbol: String {
        if let mime = mimeType {
            if mime.hasPrefix("image/") { return "photo" }
            if mime.hasPrefix("video/") { return "film" }
            if mime.hasPrefix("audio/") { return "waveform" }
        }
        switch type {
        case "note": return "note.text"
        case "deck": return "rectangle.on.rectangle"
        case "grid": return "tablecells"
        case "board": return "rectangle.split.3x1"
        case "whiteboard": return "scribble"
        case "form": return "list.bullet.rectangle"
        case "folder": return "folder"
        case "link": return "link"
        case "policy": return "checkmark.shield"
        default: return "doc"
        }
    }
}

/// Reading a packet a part at a time, ticking each one off.
private struct PacketPages: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let packetId: String
    let changed: () async -> Void
    @State private var reading: PacketReading
    @State private var at: String
    @State private var busy = false
    @State private var ready = true
    @State private var error: String?

    init(packetId: String, reading: PacketReading, at: String, changed: @escaping () async -> Void) {
        self.packetId = packetId
        _reading = State(initialValue: reading)
        _at = State(initialValue: at)
        self.changed = changed
    }

    private var base: String { "/api/packets/\(packetId)/read" }
    private var steps: [PacketPart] { reading.parts.filter { !$0.isSection } }
    private var index: Int { steps.firstIndex { $0.id == at } ?? 0 }

    var body: some View {
        if steps.isEmpty {
            ContentUnavailableView("Nothing to read", systemImage: "doc.text", description: Text("This packet has no pages yet."))
                .clusterScreen()
        } else {
            page
        }
    }

    private var page: some View {
        let part = steps[index], isDone = part.done == true, last = index == steps.count - 1
        return ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text(part.title).font(.cTitle)
                if let note = part.note?.nonEmpty { Text(note).font(.cCallout).foregroundStyle(.secondary) }
                PacketPartContent(base: base, part: part) { ready = $0 }.id(part.id)
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding()
            .frame(maxWidth: .infinity)
        }
        .clusterScreen()
        .id(part.id)
        .errorNotice($error)
        .navigationTitle("\(index + 1) of \(steps.count)")
        .navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
            // One set of glass buttons floating over the page, like the rest of the app.
            GlassGroup(spacing: 10) {
                HStack(spacing: 10) {
                    Button { go(index - 1) } label: { Image(systemName: "chevron.left").font(.body.weight(.semibold)).frame(width: 30, height: 30) }
                        .glassButton()
                        .buttonBorderShape(.circle)
                        .disabled(index == 0)
                        .accessibilityLabel("Back")
                    Spacer()
                    if isDone {
                        Button(last ? "Close" : "Next") { last ? dismiss() : go(index + 1) }.glassButton(prominent: true)
                    } else {
                        if !last { Button("Skip") { go(index + 1) }.glassButton() }
                        Button { Task { await tick(part) } } label: { Label(steps.filter { $0.done != true }.count == 1 ? "Finish" : "Done", systemImage: "checkmark") }
                            .glassButton(prominent: true)
                            .disabled(busy || !ready)
                    }
                }
                .controlSize(.large)
            }
            .padding(.horizontal).padding(.vertical, 8)
        }
        .task(id: at) { try? await model.client.call("PUT", base + "/place", ["partId": at]) }
        .onDisappear { Task { await changed() } }
    }

    private func go(_ to: Int) {
        guard steps.indices.contains(to) else { return }
        error = nil
        ready = true
        at = steps[to].id
    }

    private func tick(_ part: PacketPart) async {
        busy = true
        defer { busy = false }
        do {
            let result = try await model.client.call("POST", base + "/parts/\(part.id)/tick", ["done": true], as: PacketTicked.self)
            let done = Set(result.done)
            for spot in reading.parts.indices { reading.parts[spot].done = done.contains(reading.parts[spot].id) }
            error = nil
            if result.finishedAt != nil { dismiss() } else { go(index + 1) }
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// One part, open on the page where the phone can show it.
private struct PacketPartContent: View {
    @Environment(AppModel.self) private var model
    let base: String
    let part: PacketPart
    /// Forms and policies have to be sent or accepted before they can be ticked.
    let onReady: (Bool) -> Void

    @State private var content: PacketContent?
    @State private var error: String?
    @State private var preview: URL?
    @State private var opening: String?
    @State private var words = ""
    @State private var playing: ChatVideo?

    private var path: String { "\(base)/parts/\(part.id)" }
    private var media: (String) -> URL {
        let client = model.client, path = path
        return { client.url(for: "\(path)/media/\($0)") }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            if part.type == "file" { file }
            else if part.type == "link" { link }
            else if let content { loaded(content) }
            else if error == nil { ProgressView().frame(maxWidth: .infinity).padding(40) }
        }
        .task { if !["file", "link"].contains(part.type) { await load() } }
        .quickLookPreview($preview)
        .fullScreenCover(item: $playing) { StreamingVideo(path: $0.id) }
    }

    @ViewBuilder
    private var file: some View {
        let mime = part.mimeType ?? ""
        if mime.hasPrefix("image/"), let api = model.api {
            AsyncImage(url: api.url(for: path + "/file")) { $0.resizable().scaledToFit() } placeholder: { ProgressView().frame(maxWidth: .infinity).padding(40) }
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        } else if mime.hasPrefix("video/") || mime.hasPrefix("audio/") {
            PacketPlayer(path: path + "/file").aspectRatio(16 / 9, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        openButton(mime.hasPrefix("image/") || mime.hasPrefix("video/") ? "Save or share" : "Open", id: part.id, path: path + "/file?download=1", name: "\(part.title)\(part.extension.map { ".\($0.trimmingCharacters(in: ["."]))" } ?? "")", size: part.sizeBytes)
    }

    @ViewBuilder
    private var link: some View {
        if let address = part.url, let url = URL(string: address) {
            Link(destination: url) {
                HStack(spacing: 12) {
                    Image(systemName: "globe").foregroundStyle(Color.clusterAccent)
                    VStack(alignment: .leading) { Text(part.title).font(.cBody); Text(url.host() ?? address).font(.cCaption).foregroundStyle(.secondary) }
                    Spacer(minLength: 0)
                    Image(systemName: "arrow.up.right").foregroundStyle(.secondary)
                }
                .padding(14)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private func loaded(_ content: PacketContent) -> some View {
        switch part.type {
        case "note":
            if let text = content.text?.nonEmpty { NoteReader(markdown: text, media: media, play: { playing = ChatVideo(id: $0) }).font(.cBody).textSelection(.enabled) } else { EmptyNote(text: "This note is empty") }
        case "board":
            ForEach(content.board ?? []) { list in
                VStack(alignment: .leading, spacing: 6) {
                    Text(list.title).font(.cHeadline)
                    ForEach(list.cards) { card in Label(card.title, systemImage: card.done ? "checkmark.circle.fill" : "circle").font(.cBody).foregroundStyle(card.done ? .secondary : .primary) }
                }
            }
        case "folder":
            ForEach(content.files ?? []) { file in
                openButton(file.title, id: file.id, path: path + "/file?download=1&file=\(file.id)", name: file.originalName ?? file.title, size: file.sizeBytes)
            }
            if content.files?.isEmpty != false { EmptyNote(text: "This folder is empty") }
        case "policy":
            if let policy = content.policy { self.policy(policy) } else { EmptyNote(text: "This policy isn't published right now") }
        case "form":
            if let at = content.form?.submittedAt { Label("Sent \(at.formatted(date: .abbreviated, time: .omitted))", systemImage: "checkmark.circle.fill").foregroundStyle(.green) }
            else if let form = content.form?.document?.form { RouteLink(value: Route.form(key: form.key)) { Label("Fill in \(form.title)", systemImage: "list.bullet.rectangle") } }
            else { EmptyNote(text: "This form isn't open right now") }
        case "deck": PacketDeckView(path: path)
        case "grid": PacketGridView(path: path, title: part.title)
        case "whiteboard": PacketWhiteboardView(path: path, title: part.title)
        default: EmptyNote(text: "This part opens on the web")
        }
    }

    @ViewBuilder
    private func policy(_ policy: PacketContent.Policy) -> some View {
        NoteReader(markdown: policy.text).font(.cBody).textSelection(.enabled)
        if policy.accepted {
            if policy.mode != "none" { Label("Accepted", systemImage: "checkmark.seal.fill").foregroundStyle(.green) }
        } else if policy.mode == "acknowledge" {
            Button("I accept") { Task { await accept(["mode": "acknowledge"]) } }.buttonStyle(.bordered)
        } else if policy.mode == "initials" || policy.mode == "signature" {
            let signing = policy.mode == "signature"
            TextField(signing ? "Type your full name" : "Your initials", text: $words).textFieldStyle(.roundedBorder)
            Button(signing ? "Sign" : "Accept") { Task { await accept(["mode": policy.mode, policy.mode: words]) } }.buttonStyle(.bordered).disabled(words.nonEmpty == nil)
        } else {
            Text("This one is accepted with a form. Open it on the web.").font(.cFootnote).foregroundStyle(.secondary)
        }
    }

    private func openButton(_ label: String, id: String, path: String, name: String, size: Int64?) -> some View {
        Button {
            opening = id
            Task {
                do { preview = try await model.client.download(path, fileName: name.replacingOccurrences(of: "/", with: "-")); error = nil }
                catch { self.error = error.localizedDescription }
                opening = nil
            }
        } label: {
            HStack {
                Label(label, systemImage: "arrow.down.circle")
                Spacer(minLength: 0)
                if opening == id { ProgressView() } else if let size { Text(ByteCountFormatter.string(fromByteCount: size, countStyle: .file)).font(.cCaption).foregroundStyle(.secondary) }
            }
            .contentShape(Rectangle())
        }
        .disabled(opening != nil)
    }

    private func load() async {
        do {
            let next = try await model.client.get(path, as: PacketContent.self)
            content = next
            error = nil
            if part.type == "policy" { onReady(next.policy?.accepted ?? true) }
            if part.type == "form" { onReady(next.form?.document == nil || next.form?.submittedAt != nil) }
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func accept(_ body: [String: Any]) async {
        do { try await model.client.call("POST", path + "/accept", body); await load() } catch { self.error = error.localizedDescription }
    }
}

/// Plays a part's video or sound with the session cookie.
private struct PacketPlayer: View {
    @Environment(AppModel.self) private var model
    let path: String
    @State private var player: AVPlayer?

    var body: some View {
        ZStack {
            Color.black
            if let player { VideoPlayer(player: player) }
        }
        .onAppear {
            guard player == nil, let api = model.api else { return }
            player = AVPlayer(playerItem: AVPlayerItem(asset: AVURLAsset(url: api.url(for: path), options: [AVURLAssetHTTPCookiesKey: api.cookies])))
        }
        .onDisappear { player?.pause() }
    }
}

/// A packet's slides, one under the other, with Present for the full screen.
private struct PacketDeckView: View {
    @Environment(AppModel.self) private var model
    let path: String
    @State private var deck: DeckDocument?
    @State private var error: String?
    @State private var presenting = false
    @State private var width: CGFloat = 0

    private struct Content: Decodable { let deck: DeckDocument? }
    private var media: (String) -> URL {
        let client = model.client, path = path
        return { client.url(for: "\(path)/media/\($0)") }
    }

    var body: some View {
        VStack(spacing: 12) {
            if let deck {
                ForEach(deck.shown) { slide in
                    DeckSlideView(slide: slide, deck: deck, width: max(1, width), media: media).clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
                Button("Full screen", systemImage: "play.fill") { presenting = true }.glassButton()
            } else if let error { Text(error).font(.cFootnote).foregroundStyle(.red) } else { ProgressView().padding(40) }
        }
        .frame(maxWidth: .infinity)
        .background { GeometryReader { space in Color.clear.onAppear { width = space.size.width }.onChange(of: space.size.width) { _, next in width = next } } }
        .task { do { deck = try await model.client.get(path, as: Content.self).deck } catch { self.error = error.localizedDescription } }
        .fullScreenCover(isPresented: $presenting) { if let deck { DeckPresenter(deck: deck, start: nil, media: media) { _ in } } }
    }
}

private struct PacketGridView: View {
    @Environment(AppModel.self) private var model
    let path: String
    let title: String
    @State private var opened: Opened?
    @State private var busy = false
    @State private var error: String?

    private struct Opened: Identifiable { let id = UUID(); let document: [String: Any] }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { Task { await open() } } label: { HStack { Label("Open the grid", systemImage: "tablecells"); if busy { ProgressView() } } }.glassButton(prominent: true).disabled(busy)
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
        }
        .fullScreenCover(item: $opened) { GridReadView(document: $0.document, title: title) }
    }

    private func open() async {
        busy = true
        defer { busy = false }
        do {
            guard let document = try await model.client.json(path)["grid"] as? [String: Any] else { error = "This grid is empty."; return }
            opened = Opened(document: document)
        } catch { self.error = error.localizedDescription }
    }
}

/// A packet's whiteboard, whole; a tap opens it full screen.
private struct PacketWhiteboardView: View {
    @Environment(AppModel.self) private var model
    let path: String
    let title: String
    @State private var board: [String: Any]?
    @State private var error: String?
    @State private var open = false

    var body: some View {
        Group {
            if let board {
                Button { open = true } label: { WhiteboardReader(preview: board, still: true).aspectRatio(4 / 3, contentMode: .fit).clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous)) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open \(title) full screen")
                    .fullScreenCover(isPresented: $open) {
                        NavigationStack {
                            WhiteboardReader(preview: board).ignoresSafeArea(edges: .bottom).navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                                .toolbar { ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { open = false } } }
                        }
                    }
            } else if let error { Text(error).font(.cFootnote).foregroundStyle(.red) } else { ProgressView().frame(maxWidth: .infinity).padding(40) }
        }
        .task {
            do { if let found = try await model.client.json(path)["whiteboard"] as? [String: Any] { board = found } else { error = "This whiteboard isn't there anymore." } } catch { self.error = error.localizedDescription }
        }
    }
}
