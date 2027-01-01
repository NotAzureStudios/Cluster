import PhotosUI
import SwiftUI
import UIKit

/// Edits a Library note live with everyone else who has it open. Edits are
/// sent as they settle; the server merges them with others' in order, and
/// others' edits are pulled in every few seconds.
struct NoteEditor: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let itemId: String

    @State private var title = ""
    @State private var text = ""
    @State private var serverTitle = ""
    @State private var serverText = ""
    @State private var seq = 0
    @State private var loaded = false
    @State private var readOnly = false
    @State private var reading = true
    @State private var typing = NoteTyping()
    @State private var photo: PhotosPickerItem?
    @State private var pickingPhoto = false
    @State private var adding = false
    @State private var linking = false
    @State private var address = ""
    @State private var sharing = false
    @State private var commenting: CommentAnchor?
    @State private var video: ChatVideo?
    @State private var notice: String?
    @State private var status: String?
    @State private var error: String?
    @State private var sending = false
    @State private var clientId = "ios-" + UUID().uuidString.lowercased()
    /// Set when the note is a scene or a video's script.
    @State private var script: NoteScript?
    @State private var review: ProjectParts.Review?
    @State private var canWrite = false
    @State private var shooting = false

    private struct Saved: Decodable { let seq: Int }
    private var path: String { "/api/library/\(itemId)/live" }
    private var dirty: Bool { text != serverText || title != serverTitle }
    private var locked: Bool { script?.status == "locked" }
    private var fixed: Bool { readOnly || locked }

    var body: some View {
        NavigationStack {
            Group {
                if loaded {
                    VStack(alignment: .leading, spacing: 0) {
                        TextField("Title", text: $title)
                            .font(.cTitle)
                            .disabled(fixed)
                            .padding(.horizontal, 16)
                            .padding(.top, 8)
                            .padding(.bottom, 4)
                        if let script { ScriptBar(script: script, review: review, canWrite: canWrite && !readOnly) { await settle($0) } }
                        if reading || fixed {
                            ScrollView {
                                reader
                                    .font(.cCallout)
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(16)
                            }
                        } else {
                            NoteTextView(text: $text, typing: typing)
                                .safeAreaInset(edge: .bottom, spacing: 0) { VStack(spacing: 0) { if script?.kind == "scene" { SpeakerBar(typing: typing) }; NoteFormatBar(typing: typing, script: script?.kind, adding: adding, photo: { pickingPhoto = true }, link: { address = UIPasteboard.general.hasURLs ? UIPasteboard.general.url?.absoluteString ?? "" : ""; linking = true }, comment: comment) } }
                        }
                    }
                } else if let error {
                    ContentUnavailableView("Couldn't open this note", systemImage: "doc.text", description: Text(error))
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .clusterScreen()
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button("Close", systemImage: "xmark") { Task { await close() } } }
                ToolbarItem(placement: .principal) { Text(status ?? "").font(.cCaption).foregroundStyle(.secondary) }
                if loaded {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        if !fixed {
                            Button(reading ? "Edit" : "Read", systemImage: reading ? "pencil" : "book") { reading.toggle() }
                        }
                        Menu("More", systemImage: "ellipsis.circle") {
                            Button("Comments", systemImage: "bubble.left.and.bubble.right") { commenting = CommentAnchor() }
                            Button("Share link", systemImage: "link") { sharing = true }
                            if let script, canWrite { scriptMenu(script) }
                            Section(words) {}
                        }
                    }
                }
            }
        }
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .any(of: [.images, .videos]))
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task { await add(item) }
        }
        .sheet(isPresented: $shooting) { if let script { ShotsSheet(scriptId: script.id, markdown: text) { notice = $0 } } }
        .sheet(isPresented: $sharing) { ShareLinkSheet(itemId: itemId, title: title) }
        .sheet(item: $commenting) { NoteCommentsView(itemId: itemId, anchor: $0) }
        .fullScreenCover(item: $video) { StreamingVideo(path: $0.id) }
        .alert("Link", isPresented: $linking) {
            TextField("https://", text: $address).keyboardType(.URL).textInputAutocapitalization(.never)
            Button("Add") { if let address = address.nonEmpty { typing.link(address) } }
            Button("Cancel", role: .cancel) {}
        }
        .alert(notice ?? "", isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {}
        .interactiveDismissDisabled(dirty)
        .task { await run() }
        .onDisappear { offline?.noteClosed(itemId) }
    }

    private var media: (String) -> URL {
        let client = model.client, itemId = itemId
        return { client.url(for: "/api/library/\(itemId)/media/\($0)") }
    }
    @ViewBuilder private var reader: some View {
        let toggle: ((Int) -> Void)? = fixed ? nil : { line in text = NoteReader.toggling(text, line: line) }, play: (String) -> Void = { video = ChatVideo(id: $0) }
        if text.replacingOccurrences(of: "\u{200b}", with: "").nonEmpty == nil { NoteReader(markdown: script == nil ? "This note is empty." : "Nothing written yet.") }
        else if script?.kind == "scene" { SceneReader(markdown: text, names: typing.names ?? StoryNames([]), media: media, toggle: toggle, play: play) }
        else if script?.kind == "video" { ScriptReader(markdown: text) }
        else { NoteReader(markdown: text, media: media, toggle: toggle, play: play) }
    }

    // MARK: Scenes and scripts

    @ViewBuilder private func scriptMenu(_ script: NoteScript) -> some View {
        let picked = typing.selectedText.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        Section {
            if script.kind == "video" { Button("Shots to cards", systemImage: "rectangle.stack.badge.plus") { shooting = true } }
            Button(picked.isEmpty ? script.kind == "scene" ? "Make a card for the scene" : "Make a card for the script" : "Make a card from this", systemImage: "rectangle.badge.plus") {
                Task { do { notice = "Card added to \(try await StoryActions(client: model.client).cards(from: script.id, [["title": String((picked.nonEmpty ?? title).prefix(200))]]).boardName)" } catch { notice = error.localizedDescription } }
            }
            if script.kind == "scene", !picked.isEmpty, picked.count <= 60, typing.names?.member(picked) == nil {
                Button("Add \(picked) as a character", systemImage: "person.badge.plus") {
                    Task { do { try await model.client.call("POST", "/api/projects/\(script.projectId)/story/entries", ["kind": "character", "name": picked]); await meetCast(script) } catch { notice = error.localizedDescription } }
                }
            }
        }
    }

    private func learn(_ next: NoteScript?) async {
        let first = script == nil
        if let next, next.status == "locked", !locked, dirty { text = serverText; title = serverTitle; offline?.keep(nil, for: itemId) }
        script = next
        guard let next else { return }
        let parts = try? await model.client.fresh("/api/projects/\(next.projectId)/setup", as: ProjectParts.self)
        canWrite = parts?.canContribute == true
        review = parts?.reviews.first { $0.subject == (next.kind == "scene" ? "scene" : "script") }
        if first, next.kind == "scene" { await meetCast(next) }
    }
    private func meetCast(_ script: NoteScript) async {
        struct Cast: Decodable { let entries: [StoryNames.Member] }
        if let cast = try? await model.client.get("/api/projects/\(script.projectId)/story/cast", as: Cast.self) { typing.names = StoryNames(cast.entries) }
    }
    /// Locks this version, starts the next draft, or asks for the review.
    private func settle(_ step: ScriptBar.Step) async {
        guard let script else { return }
        do {
            if dirty && !fixed { await send() }
            switch step {
            case .lock: try await model.client.call("PATCH", "/api/project-scripts/\(script.id)", ["status": "locked"])
            case .draft: try await model.client.call("PATCH", "/api/project-scripts/\(script.id)", ["status": "draft"])
            case .ask(let key): try await model.client.call("POST", "/api/projects/\(script.projectId)/reviews", ["key": key, "subjectId": script.id])
            }
            if let snapshot = try? await model.client.fresh(path, as: NoteSnapshot.self) { await learn(snapshot.script) }
        } catch { notice = error.localizedDescription }
    }

    private var words: String {
        let count = text.split { $0.isWhitespace || $0.isNewline }.count
        if script?.kind == "video" { return "\(ScriptText.clock(ScriptText.spoken(text))) spoken" }
        return "\(count) \(count == 1 ? "word" : "words"), \(max(1, count / 230)) min read"
    }

    private func comment() {
        let quote = String(typing.selectedText.prefix(500)), range = typing.selection
        commenting = quote.nonEmpty == nil ? CommentAnchor() : CommentAnchor(quote: quote, start: range.location, end: range.location + range.length)
    }

    /// Uploads a photo or video with the note and puts it where the caret is.
    private func add(_ item: PhotosPickerItem) async {
        adding = true
        defer { adding = false }
        struct Added: Decodable { let ref: String; let kind: String }
        do {
            let file: URL, type: String
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }), let movie = try await item.loadTransferable(type: PickedMovie.self) {
                file = movie.url
                type = movie.url.pathExtension.lowercased() == "mov" ? "video/quicktime" : "video/mp4"
            } else if let data = try await item.loadTransferable(type: Data.self) {
                let gif = item.supportedContentTypes.contains { $0.conforms(to: .gif) }
                file = FileManager.default.temporaryDirectory.appending(path: "Photo \(Format.fileStamp()).\(gif ? "gif" : "jpg")")
                try (gif ? data : UIImage(data: data)?.jpegData(compressionQuality: 0.88) ?? data).write(to: file)
                type = gif ? "image/gif" : "image/jpeg"
            } else { throw APIError(status: 0, code: "PHOTO", message: "Couldn't read that item from Photos.") }
            let upload = try await model.client.upload(file, name: file.lastPathComponent, mimeType: type) { _ in }
            let added = try await model.client.call("POST", "/api/library/\(itemId)/media", ["uploadId": upload, "originalName": file.lastPathComponent, "mimeType": type], as: Added.self)
            typing.block("![](\(added.ref))" + (added.kind == "video" ? "{video}" : ""))
        } catch { notice = error.localizedDescription }
    }

    private func run() async {
        do {
            offline?.noteOpened(itemId)
            let snapshot = try await model.client.get(path, as: NoteSnapshot.self)
            title = snapshot.title; serverTitle = snapshot.title
            text = snapshot.text; serverText = snapshot.text
            seq = snapshot.seq
            // Typing from last time that never reached the server, on top of what it has now.
            if let draft = offline?.draft(itemId) {
                text = TextOT.merge(base: draft.base, local: draft.text, server: snapshot.text)
                if draft.title != draft.baseTitle { title = draft.title }
            }
            reading = text.replacingOccurrences(of: "\u{200b}", with: "").replacing(#/(?m)^(#{1,6} .*|>\s*)$/#, with: "").nonEmpty != nil
            loaded = true
            if snapshot.script != nil { Task { await learn(snapshot.script) } }
        } catch {
            self.error = error.localizedDescription
            return
        }
        var idle = 0
        while !Task.isCancelled {
            try? await Task.sleep(for: .milliseconds(700))
            if Task.isCancelled { break }
            if dirty && !fixed { idle = 0; await send() }
            else { idle += 1; if idle % 5 == 0 { await pull() } }
        }
    }

    private func send() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        let sentText = text, sentTitle = title, base = seq
        var body: [String: Any] = ["clientId": clientId, "baseSeq": base]
        if sentText != serverText { body["op"] = TextOT.json(TextOT.diff(serverText, sentText)) }
        if sentTitle != serverTitle { body["title"] = sentTitle }
        // Only a slow save says so: a quick one would make the bar flicker.
        let slow = Task { try? await Task.sleep(for: .seconds(1)); if !Task.isCancelled { status = "Saving…" } }
        defer { slow.cancel() }
        do {
            let saved = try await model.client.call("POST", path, body, as: Saved.self)
            serverTitle = sentTitle
            if saved.seq == base + 1 {
                serverText = sentText
                seq = saved.seq
            } else {
                // Others' edits landed in between: ours is already merged in.
                await pull(base: sentText)
            }
            status = "Saved"
            keep()
        } catch let failure as APIError where failure.status == 409 {
            await pull()
        } catch let failure as APIError where failure.status == 423 {
            // Someone locked it meanwhile.
            text = serverText; title = serverTitle
            status = "Locked"
            await pull()
        } catch let failure as APIError where failure.status == 403 {
            readOnly = true
            text = serverText; title = serverTitle
            status = "View only"
            offline?.keep(nil, for: itemId)
        } catch {
            status = "Offline, kept here"
            keep()
        }
    }

    private var offline: OfflineStore? { model.api?.offline }

    /// Keeps what isn't sent yet on this device; once it all is, the note itself.
    private func keep() {
        guard loaded, let offline else { return }
        if dirty {
            offline.keep(OfflineStore.NoteDraft(base: serverText, baseTitle: serverTitle, text: text, title: title), for: itemId)
        } else {
            offline.keep(nil, for: itemId)
            if let data = try? JSONSerialization.data(withJSONObject: ["text": serverText, "title": serverTitle, "seq": seq]) { offline.save(path, data) }
        }
    }

    /// Brings in the server's text, keeping anything typed here since `base`.
    private func pull(base: String? = nil) async {
        guard let snapshot = try? await model.client.fresh(path, as: NoteSnapshot.self) else { return }
        if snapshot.script != script { await learn(snapshot.script) }
        guard snapshot.seq != seq || snapshot.text != serverText || base != nil else { return }
        text = TextOT.merge(base: base ?? serverText, local: text, server: snapshot.text)
        if title == serverTitle { title = snapshot.title }
        serverText = snapshot.text
        serverTitle = snapshot.title
        seq = snapshot.seq
    }

    private func close() async {
        keep()
        if dirty && !fixed && !model.offline { await send() }
        dismiss()
    }
}

/// Formatting above the keyboard.
private struct NoteFormatBar: View {
    let typing: NoteTyping
    /// "scene" or "video".
    let script: String?
    let adding: Bool
    let photo: () -> Void
    let link: () -> Void
    let comment: () -> Void

    var body: some View {
        // Formatting scrolls; Undo, Redo and Hide keyboard stay put at the end.
        HStack(spacing: 0) {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 2) {
                if script == "video" { button("Said or on screen", "film") { typing.otherSide() }; Divider().frame(height: 22) }
                Menu {
                    Picker("Style", selection: Binding(get: { _ = typing.selection; return typing.headingLevel }, set: { typing.heading($0) })) {
                        Text("Text").tag(0)
                        Text("Big heading").tag(1)
                        Text("Heading").tag(2)
                        Text("Small heading").tag(3)
                    }
                } label: { Image(systemName: "textformat.size").frame(width: 42, height: 40) }
                    .accessibilityLabel("Style")
                button("Bold", "bold") { typing.wrap("**") }
                button("Italic", "italic") { typing.wrap("*") }
                button("Strikethrough", "strikethrough") { typing.wrap("~~") }
                button("Highlight", "highlighter") { typing.wrap("==") }
                Divider().frame(height: 22)
                button("Tasks", "checklist") { typing.list(.tasks) }
                button("Bullets", "list.bullet") { typing.list(.bullets) }
                button("Numbers", "list.number") { typing.list(.numbers) }
                button("Outdent", "decrease.indent") { typing.indent(false) }
                button("Indent", "increase.indent") { typing.indent(true) }
                Divider().frame(height: 22)
                if adding { ProgressView().frame(width: 42, height: 40) } else { button("Photo or video", "photo") { photo() } }
                button("Link", "link") { link() }
                button("Comment", "text.bubble") { comment() }
                Menu {
                    Button("Quote", systemImage: "text.quote") { typing.list(.quote) }
                    Button("Code", systemImage: "chevron.left.forwardslash.chevron.right") { if typing.selectedText.contains("\n") || typing.selectedText.isEmpty { typing.block("```\n\(typing.selectedText)\n```") } else { typing.wrap("`") } }
                    Button("Table", systemImage: "tablecells") { typing.block("| One | Two |\n| --- | --- |\n|  |  |") }
                    Button("Line", systemImage: "minus") { typing.block("---") }
                } label: { Image(systemName: "plus").frame(width: 42, height: 40) }
                    .accessibilityLabel("Insert")
            }
            .padding(.horizontal, 8)
        }
        .mask(LinearGradient(stops: [.init(color: .black, location: 0.9), .init(color: .clear, location: 1)], startPoint: .leading, endPoint: .trailing))
            Divider().frame(height: 22)
            HStack(spacing: 0) {
                button("Undo", "arrow.uturn.backward") { typing.view?.undoManager?.undo(); typing.changed() }
                button("Redo", "arrow.uturn.forward") { typing.view?.undoManager?.redo(); typing.changed() }
                if typing.active { button("Hide keyboard", "keyboard.chevron.compact.down") { typing.view?.resignFirstResponder() } }
            }
            .padding(.trailing, 4)
        }
        .font(.body.weight(.medium))
        .padding(.vertical, 3)
        .background(.bar)
    }

    private func button(_ label: String, _ symbol: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) { Image(systemName: symbol).frame(width: 42, height: 40).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel(label)
    }
}

/// The words a comment is about; empty for the whole note.
struct CommentAnchor: Identifiable { var quote = "", start = 0, end = 0; var id: String { "\(start)-\(end)" } }

/// What people said about a note, with replies.
private struct NoteCommentsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let itemId: String
    @State var anchor: CommentAnchor
    @State private var replying: Comment?
    @State private var showDone = false
    @State private var error: String?

    private struct Comment: Decodable, Identifiable, Hashable {
        struct Anchor: Decodable, Hashable { let kind: String?; let quote: String?; let label: String? }
        let id: String
        let body: String
        let createdAt: Date?
        let revision: Int
        let resolved: Bool
        let deletedAt: Date?
        let guestName: String?
        let user: Person?
        let anchor: Anchor?
        let replies: [Comment]?
        var author: String { guestName?.nonEmpty ?? user?.name ?? "Someone" }
    }
    private struct Page: Decodable { let items: [Comment] }

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/entity-comments?entityType=library&entityId=\(itemId)&limit=50&replies=true", as: Page.self).items.filter { $0.deletedAt == nil || $0.replies?.contains { $0.deletedAt == nil } == true } }) { all, reload in
                let shown = all.filter { showDone || !$0.resolved }
                List {
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    if shown.isEmpty { EmptyNote(text: all.isEmpty ? "No comments yet" : "Everything's resolved") }
                    ForEach(shown) { thread in
                        VStack(alignment: .leading, spacing: 10) {
                            if let quote = thread.anchor?.quote?.nonEmpty { Text(quote).font(.cFootnote).foregroundStyle(.secondary).lineLimit(2).padding(.horizontal, 10).padding(.vertical, 6).background(Color.yellow.opacity(0.16), in: RoundedRectangle(cornerRadius: 8, style: .continuous)) }
                            line(thread)
                            ForEach((thread.replies ?? []).filter { $0.deletedAt == nil }) { line($0).padding(.leading, 20) }
                            HStack(spacing: 16) {
                                Button("Reply") { replying = thread }
                                Button(thread.resolved ? "Reopen" : "Resolve") {
                                    Task { await change(reload) { try await model.client.call("PATCH", "/api/entity-comments/\(thread.id)", ["resolved": !thread.resolved, "expectedRevision": thread.revision]) } }
                                }
                            }
                            .font(.cCaption)
                            .buttonStyle(.borderless)
                        }
                        .opacity(thread.resolved ? 0.6 : 1)
                    }
                }
                .safeAreaInset(edge: .bottom) {
                    VStack(alignment: .leading, spacing: 0) {
                        if let about = replying.map({ "Replying to \($0.author)" }) ?? anchor.quote.nonEmpty.map({ "About “\($0.prefix(60))”" }) {
                            HStack { Text(about).font(.cCaption).lineLimit(1); Spacer(); Button("Clear", systemImage: "xmark.circle.fill") { replying = nil; anchor = CommentAnchor() }.labelStyle(.iconOnly) }.foregroundStyle(.secondary).padding(.horizontal, 20).padding(.top, 8)
                        }
                        Composer(placeholder: replying == nil ? "Comment" : "Reply") { text in
                            var body: [String: Any] = ["entityType": "library", "entityId": itemId, "body": text, "parentCommentId": replying?.id ?? NSNull() as Any, "mentionedUserIds": [String]()]
                            if replying == nil, let quote = anchor.quote.nonEmpty {
                                let label = "“\(quote.count > 60 ? quote.prefix(60) + "…" : Substring(quote))”"
                                body["anchor"] = ["kind": "note-text", "ids": ["q" + UUID().uuidString.lowercased().prefix(12)], "label": label, "quote": quote, "start": anchor.start, "end": anchor.end] as [String: Any]
                            }
                            try await model.client.call("POST", "/api/entity-comments", body)
                            replying = nil
                            anchor = CommentAnchor()
                            await reload()
                        }
                    }
                    .background(.bar)
                }
            }
            .navigationTitle("Comments")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { Button(showDone ? "Hide resolved" : "Show resolved", systemImage: showDone ? "checkmark.circle.fill" : "checkmark.circle") { showDone.toggle() } }
                ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
            }
        }
    }

    private func line(_ comment: Comment) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Avatar(name: comment.author, url: comment.user?.avatarUrl, size: 26)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) { Text(comment.author).font(.cCaption).bold(); Text(Format.relative(comment.createdAt)).font(.cCaption).foregroundStyle(.secondary) }
                Text(comment.deletedAt == nil ? Format.markdown(comment.body) : AttributedString("Deleted")).font(.cCallout)
            }
        }
    }

    private func change(_ reload: () async -> Void, _ work: () async throws -> Void) async {
        do { try await work(); error = nil } catch { self.error = error.localizedDescription }
        await reload()
    }
}
