import PhotosUI
import QuickLook
import SwiftUI
import UniformTypeIdentifiers

private let quickReactions = ["👍", "❤️", "😂", "🎉", "👀", "✅"]

struct ChatVideo: Identifiable { let id: String }

/// One conversation: messages as bubbles (yours on the right), live while it's open.
struct ConversationView: View {
    @Environment(AppModel.self) private var model
    let conversationId: String
    let title: String

    @State private var conversation: ChatConversation?
    @State private var messages: [ChatMessage] = []
    @State private var seen: [ChatThread.Seen] = []
    @State private var basic = false
    @State private var more = false
    @State private var loaded = false
    @State private var error: String?
    @State private var handled = 0
    @State private var typing: [String: Date] = [:]
    @State private var replying: ChatMessage?
    @State private var editing: ChatMessage?
    @State private var settingsOpen = false
    @State private var preview: URL?
    @State private var video: ChatVideo?

    private var me: String { model.user?.id ?? "" }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 3) {
                    if more {
                        Button("Earlier messages") { Task { await loadEarlier() } }
                            .font(.cCaption)
                            .padding(.vertical, 8)
                    }
                    if loaded && messages.isEmpty { EmptyNote(text: "Say hello").padding(.top, 120) }
                    ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                        let previous = index > 0 ? messages[index - 1] : nil
                        if previous.map({ !Calendar.current.isDate($0.createdAt, inSameDayAs: message.createdAt) }) ?? true {
                            Text(message.createdAt.formatted(.dateTime.weekday(.wide).month().day()))
                                .font(.cCaption).foregroundStyle(.secondary).padding(.top, 12).padding(.bottom, 4)
                        }
                        let first = previous == nil || previous?.author.id != message.author.id || message.createdAt.timeIntervalSince(previous!.createdAt) > 300
                        MessageBubble(
                            message: message, mine: message.author.id == me, first: first, group: conversation?.isGroup == true, basic: basic,
                            seenBy: seenLine(for: message),
                            react: { emoji in Task { await act { try await model.client.call("POST", "/api/chat/messages/\(message.id)/reactions", ["emoji": emoji]) } } },
                            reply: { replying = message; editing = nil },
                            edit: { editing = message; replying = nil },
                            delete: { Task { await act { try await model.client.call("DELETE", "/api/chat/messages/\(message.id)") } } },
                            jump: { id in withAnimation { proxy.scrollTo(id, anchor: .center) } },
                            open: open
                        )
                        .id(message.id)
                        .padding(.top, first ? 6 : 0)
                    }
                    if let line = typingLine {
                        Text(line).font(.cCaption).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 44).padding(.top, 4)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.last?.id) { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
        }
        .clusterScreen()
        .overlay {
            if !loaded {
                if let error {
                    ContentUnavailableView("Couldn't load", systemImage: "wifi.exclamationmark", description: Text(error))
                } else {
                    ProgressView()
                }
            }
        }
        .safeAreaInset(edge: .bottom) {
            ChatComposer(conversationId: conversationId, basic: basic, replying: $replying, editing: $editing) { sent in
                merge([sent])
            }
        }
        .navigationTitle(conversation?.title ?? title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { settingsOpen = true } label: { Image(systemName: conversation?.muted == true ? "bell.slash" : "ellipsis.circle") }
                    .disabled(conversation == nil)
                    .accessibilityLabel("Conversation settings")
            }
        }
        .sheet(isPresented: $settingsOpen) {
            if let conversation {
                ConversationSettingsView(conversation: conversation) { await loadConversation() }
            }
        }
        .task { await load() }
        .onChange(of: model.chatLog.last?.id) { applyLive() }
        .onChange(of: model.cameBack) { Task { await refresh() } }
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { link in StreamingVideo(path: link.id) }
    }

    // MARK: Loading

    private func load() async {
        handled = model.chatLog.last?.id ?? 0
        do {
            let thread = try await model.client.get("/api/chat/conversations/\(conversationId)/messages", as: ChatThread.self)
            messages = thread.messages
            seen = thread.seen
            basic = thread.basic
            more = thread.more
            loaded = true
            await markRead()
        } catch {
            self.error = error.localizedDescription
        }
        await loadConversation()
    }

    private func loadConversation() async {
        if let list = try? await model.client.get("/api/chat/conversations", as: ChatConversationList.self) {
            conversation = list.conversations.first { $0.id == conversationId }
        }
    }

    private func loadEarlier() async {
        guard let oldest = messages.first else { return }
        let before = ClusterDate.string(oldest.createdAt).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        if let thread = try? await model.client.get("/api/chat/conversations/\(conversationId)/messages?before=\(before)", as: ChatThread.self) {
            more = thread.more
            merge(thread.messages)
        }
    }

    /// The latest page again, after a change made here (the live stream may be down).
    private func refresh() async {
        if let thread = try? await model.client.get("/api/chat/conversations/\(conversationId)/messages", as: ChatThread.self) {
            // Ones that waited are here under their own id now, or still waiting.
            messages.removeAll(where: \.isWaiting)
            merge(thread.messages)
            seen = thread.seen
        }
    }

    private func act(_ change: () async throws -> Void) async {
        do { try await change() } catch { self.error = error.localizedDescription }
        await refresh()
    }

    private func merge(_ incoming: [ChatMessage]) {
        var byId = Dictionary(uniqueKeysWithValues: messages.map { ($0.id, $0) })
        for message in incoming where message.conversationId == conversationId { byId[message.id] = message }
        messages = byId.values.sorted { $0.createdAt < $1.createdAt }
    }

    private func markRead() async {
        try? await model.client.call("POST", "/api/chat/conversations/\(conversationId)/read")
        await model.refreshBadges()
    }

    // MARK: Live

    private func applyLive() {
        let fresh = model.chatLog.filter { $0.id > handled }
        handled = model.chatLog.last?.id ?? handled
        var read = false
        for entry in fresh where entry.event.conversation == conversationId {
            let event = entry.event
            switch event.kind {
            case "message", "updated":
                if let message = event.message {
                    merge([message])
                    if event.kind == "message", message.author.id != me { read = true; typing[message.author.name] = nil }
                }
            case "typing":
                if let person = event.person, person.id != me {
                    let until = Date.now.addingTimeInterval(6)
                    typing[person.name] = until
                    Task {
                        try? await Task.sleep(for: .seconds(6.2))
                        if let current = typing[person.name], current <= .now { typing[person.name] = nil }
                    }
                }
            case "seen":
                if let person = event.person, let at = event.at {
                    seen.removeAll { $0.id == person.id }
                    seen.append(ChatThread.Seen(id: person.id, name: person.name, avatarUrl: person.avatarUrl, lastReadAt: at))
                }
            case "conversation":
                Task { await loadConversation() }
            default:
                break
            }
        }
        if read { Task { await markRead() } }
    }

    private var typingLine: String? {
        let names = typing.filter { $0.value > .now }.map(\.key).sorted()
        guard !names.isEmpty else { return nil }
        return names.count == 1 ? "\(names[0]) is typing…" : "\(names.joined(separator: ", ")) are typing…"
    }

    /// "Seen" under your latest message, from people who share read receipts.
    private func seenLine(for message: ChatMessage) -> String? {
        guard message.author.id == me, message.id == messages.last(where: { $0.author.id == me })?.id else { return nil }
        let readers = seen.filter { ($0.lastReadAt ?? .distantPast) >= message.createdAt }
        guard !readers.isEmpty else { return nil }
        return conversation?.isGroup == true ? "Seen by \(readers.map(\.name).joined(separator: ", "))" : "Seen"
    }

    private func open(_ attachment: MediaAttachment) {
        if attachment.isVideo { video = ChatVideo(id: attachment.url); return }
        Task {
            do { preview = try await model.client.download(attachment.url, fileName: attachment.name) }
            catch { self.error = error.localizedDescription }
        }
    }
}

// MARK: Message

private struct MessageBubble: View {
    @Environment(AppModel.self) private var model
    let message: ChatMessage
    let mine: Bool
    let first: Bool
    let group: Bool
    let basic: Bool
    let seenBy: String?
    let react: (String) -> Void
    let reply: () -> Void
    let edit: () -> Void
    let delete: () -> Void
    let jump: (String) -> Void
    let open: (MediaAttachment) -> Void
    @State private var detail: DetectedItem?
    @State private var pickingEmoji = false
    @State private var failure: String?

    var body: some View {
        HStack(alignment: .bottom, spacing: 8) {
            if !mine {
                if first { Avatar(name: message.author.name, url: message.author.avatarUrl, size: 30) } else { Color.clear.frame(width: 30, height: 1) }
            }
            VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
                if first {
                    HStack(spacing: 6) {
                        if !mine && group { Text(message.author.name).font(.cCaption).foregroundStyle(.secondary) }
                        Text(Format.time(message.createdAt)).font(.cCaption).foregroundStyle(.tertiary)
                    }
                }
                if message.important {
                    Label("Important", systemImage: "exclamationmark.triangle.fill").font(.cCaption).foregroundStyle(.orange)
                }
                if let quote = message.replyTo {
                    Button { jump(quote.id) } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "arrowshape.turn.up.left.fill").font(.system(size: 9))
                            Text(quote.author).font(.cCaption).bold()
                            Text(quote.deleted ? "Deleted message" : quote.body).font(.cCaption).lineLimit(1)
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10).padding(.vertical, 5)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
                if message.deleted {
                    Text("Message deleted").font(.cCallout).italic().foregroundStyle(.secondary)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.secondary.opacity(0.3)))
                } else if !message.body.isEmpty {
                    Text(MessageDetectors.text(message.body))
                        .environment(\.openURL, OpenURLAction { url in
                            guard let item = MessageDetectors.item(from: url) else { return .systemAction }
                            detail = item
                            return .handled
                        })
                        .font(.cCallout)
                        .foregroundStyle(mine ? Color.black : Color.primary)
                        .tint(mine ? Color.black : Color.clusterAccent)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(mine ? Color.clusterAccent : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay {
                            if message.important { RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.orange, lineWidth: 1.5) }
                        }
                        .contextMenu { menu }
                }
                if !message.attachments.isEmpty {
                    MediaStrip(attachments: message.attachments, alignment: mine ? .trailing : .leading, open: open)
                        .contextMenu { menu }
                }
                if let pending = message.pendingAttachments, pending > 0 {
                    Text("Uploading \(pending) file\(pending == 1 ? "" : "s")…").font(.cCaption).foregroundStyle(.secondary)
                }
                ForEach(message.objects, id: \.key) { object in
                    ObjectCard(object: object)
                }
                if !message.reactions.isEmpty {
                    HStack(spacing: 4) {
                        ForEach(message.reactions, id: \.emoji) { reaction in
                            Button { react(reaction.emoji) } label: {
                                Text("\(reaction.emoji) \(reaction.count)").font(.cCaption)
                                    .padding(.horizontal, 8).padding(.vertical, 4)
                                    .background(reaction.mine ? Color.clusterAccent.opacity(0.25) : Color(.tertiarySystemFill), in: Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(reaction.emoji), \(reaction.names.joined(separator: ", "))")
                        }
                    }
                }
                if message.editedAt != nil && !message.deleted { Text("Edited").font(.cCaption).foregroundStyle(.tertiary) }
                if message.isWaiting { Label("Sends when you're back online", systemImage: "clock").font(.cCaption).foregroundStyle(.secondary) }
                if let seenBy { Text(seenBy).font(.cCaption).foregroundStyle(.secondary) }
            }
            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
            .padding(mine ? .leading : .trailing, 44)
        }
        .confirmationDialog(detail?.text ?? "", isPresented: Binding(get: { detail != nil }, set: { if !$0 { detail = nil } }), titleVisibility: .visible, presenting: detail) { item in
            if item.kind == .date && item.date != nil { Button("Add to calendar") { run { try await MessageDetectors.addToCalendar(item, message: message.body, api: model.client) } } }
            if item.kind == .email, let mail = URL(string: "mailto:\(item.text)") { Button("Email") { UIApplication.shared.open(mail) } }
            if item.kind != .date { Button("Save as contact") { run { try await MessageDetectors.saveContact(item, api: model.client) } } }
            Button("Copy") { UIPasteboard.general.string = item.text }
        }
        .sheet(isPresented: $pickingEmoji) {
            EmojiField { emoji in pickingEmoji = false; react(emoji) }
                .frame(height: 80)
                .padding()
                .presentationDetents([.height(140)])
        }
        .alert("Couldn't do that", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {} message: { Text(failure ?? "") }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        Task {
            do { try await work(); UINotificationFeedbackGenerator().notificationOccurred(.success) }
            catch { failure = error.localizedDescription }
        }
    }

    @ViewBuilder
    private var menu: some View {
        if !basic {
            Menu("React") {
                ForEach(quickReactions, id: \.self) { emoji in Button(emoji) { react(emoji) } }
                Button("Any emoji", systemImage: "face.smiling") { pickingEmoji = true }
            }
            Button("Reply", systemImage: "arrowshape.turn.up.left") { reply() }
        }
        if !message.body.isEmpty {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.body }
        }
        if mine && !message.body.isEmpty {
            Button("Edit", systemImage: "pencil") { edit() }
        }
        if mine {
            Button("Delete", systemImage: "trash", role: .destructive) { delete() }
        }
    }
}

/// Something from Cluster sent in a message; tapping it opens it.
struct ObjectCard: View {
    let object: ChatObject

    var body: some View {
        let content = HStack(spacing: 10) {
            Symbol(name: Self.symbol(object), size: 17)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Color.clusterAccent)
                .frame(width: 30, height: 30)
                .background(Color.clusterAccent.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            VStack(alignment: .leading, spacing: 1) {
                Text(object.title).font(.cFootnote).bold().lineLimit(1)
                Text(object.detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 4)
            if Route.object(object) != nil { Image(systemName: "chevron.right").font(.system(size: 11, weight: .semibold)).foregroundStyle(.tertiary) }
        }
        .padding(8)
        .frame(maxWidth: 260)
        .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 14, style: .continuous))

        if let route = Route.object(object) {
            NavigationLink(value: route) { content }.buttonStyle(.plain)
        } else {
            content.accessibilityHint("Open it in Cluster on the web")
        }
    }

    static func symbol(_ object: ChatObject) -> String {
        switch object.kind {
        case "project": "square.stack.3d.up.fill"
        case "board": "cluster.board"
        case "card": "rectangle.portrait.on.rectangle.portrait.fill"
        case "whiteboard": "cluster.whiteboard"
        case "packet": "doc.on.doc.fill"
        case "user": "person.crop.circle.fill"
        case "contact": "person.text.rectangle.fill"
        default: object.detail.hasPrefix("Folder") ? "folder.fill" : "doc.fill"
        }
    }
}

// MARK: Composer

private struct OutgoingFile: Identifiable {
    let id = UUID()
    let url: URL
    let name: String
    let type: String
    let size: Int64
    let thumbnail: UIImage?
}

private struct ChatComposer: View {
    @Environment(AppModel.self) private var model
    let conversationId: String
    let basic: Bool
    @Binding var replying: ChatMessage?
    @Binding var editing: ChatMessage?
    let sent: (ChatMessage) -> Void

    @State private var text = ""
    @State private var files: [OutgoingFile] = []
    @State private var objects: [ChatObject] = []
    @State private var important = false
    @State private var busy = false
    @State private var error: String?
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickingPhotos = false
    @State private var sharing = false
    @State private var lastTyping = Date.distantPast
    @FocusState private var focused: Bool

    private var canSend: Bool { !busy && (text.nonEmpty != nil || (editing == nil && (!files.isEmpty || !objects.isEmpty))) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error { Text(error).font(.cCaption).foregroundStyle(.red).padding(.horizontal, 8) }
            if let target = editing ?? replying {
                HStack(spacing: 8) {
                    Image(systemName: editing != nil ? "pencil" : "arrowshape.turn.up.left.fill").foregroundStyle(Color.clusterAccent)
                    Text(editing != nil ? "Editing" : "Replying to \(target.author.name)").font(.cCaption).bold()
                    Text(target.body).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                    Spacer()
                    Button { if editing != nil { text = "" }; editing = nil; replying = nil } label: { Image(systemName: "xmark.circle.fill") }
                        .foregroundStyle(.secondary)
                        .accessibilityLabel("Cancel")
                }
                .padding(.horizontal, 10)
            }
            if !files.isEmpty || !objects.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(files) { file in
                            ZStack(alignment: .topTrailing) {
                                Group {
                                    if let thumbnail = file.thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() }
                                    else { Image(systemName: "video.fill").frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.black.opacity(0.7)) }
                                }
                                .frame(width: 56, height: 56)
                                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                                Button { files.removeAll { $0.id == file.id } } label: { Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6)) }
                                    .padding(2)
                                    .accessibilityLabel("Remove \(file.name)")
                            }
                        }
                        ForEach(objects, id: \.key) { object in
                            Button { objects.removeAll { $0.key == object.key } } label: {
                                Label { Text(object.title) } icon: { Symbol(name: ObjectCard.symbol(object), size: 14) }.font(.cCaption).lineLimit(1)
                            }
                            .glassButton()
                            .controlSize(.small)
                            .accessibilityHint("Removes it")
                        }
                    }
                    .padding(.horizontal, 4)
                }
            }
            GlassGroup(spacing: 10) {
                HStack(alignment: .bottom, spacing: 8) {
                    if !basic && editing == nil {
                        Menu {
                            Button("Photos and videos", systemImage: "photo.on.rectangle") { pickingPhotos = true }
                            Button("From Cluster", systemImage: "link") { sharing = true }
                            Toggle(isOn: $important) { Label("Important", systemImage: "exclamationmark.triangle") }
                        } label: {
                            Image(systemName: important ? "exclamationmark.triangle.fill" : "plus")
                                .font(.system(size: 17, weight: .bold))
                                .foregroundStyle(important ? Color.orange : Color.primary)
                                .frame(width: 30, height: 30)
                        }
                        .glassButton()
                        .buttonBorderShape(.circle)
                        .accessibilityLabel(important ? "Attach or share. Marked important" : "Attach or share")
                    }
                    TextField(basic ? "Message (text only)" : "Message", text: $text, axis: .vertical)
                        .font(.cBody)
                        .lineLimit(1...6)
                        .focused($focused)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .clusterGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: true)
                        .onChange(of: text) { _, value in pingTyping(value) }
                    Button { submit() } label: {
                        Image(systemName: busy ? "ellipsis" : editing != nil ? "checkmark" : "arrow.up")
                            .font(.system(size: 17, weight: .bold))
                            .frame(width: 30, height: 30)
                    }
                    .glassButton(prominent: true)
                    .buttonBorderShape(.circle)
                    .disabled(!canSend)
                    .accessibilityLabel(editing != nil ? "Save" : "Send")
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .onChange(of: editing?.id) { if let editing { text = editing.body; focused = true } }
        .onChange(of: replying?.id) { if replying != nil { focused = true } }
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
        .onChange(of: photos) { _, picked in
            guard !picked.isEmpty else { return }
            let items = picked
            photos = []
            Task { for item in items { await add(item) } }
        }
        .sheet(isPresented: $sharing) {
            ShareObjectSheet { object in
                if !objects.contains(where: { $0.key == object.key }) && objects.count < 10 { objects.append(object) }
            }
        }
    }

    private func pingTyping(_ value: String) {
        guard !basic, !value.isEmpty, Date.now.timeIntervalSince(lastTyping) > 4 else { return }
        lastTyping = .now
        Task { try? await model.client.call("POST", "/api/chat/conversations/\(conversationId)/typing") }
    }

    /// A picked photo becomes a JPEG (GIFs stay GIFs); a video keeps its file.
    private func add(_ item: PhotosPickerItem) async {
        do {
            if item.supportedContentTypes.contains(where: { $0.conforms(to: .movie) }),
               let movie = try await item.loadTransferable(type: PickedMovie.self) {
                let ext = movie.url.pathExtension.lowercased()
                let type = ext == "mp4" || ext == "m4v" ? "video/mp4" : ext == "mov" ? "video/quicktime" : ""
                guard !type.isEmpty else { error = "Send videos as MP4 or MOV."; return }
                let size = (try FileManager.default.attributesOfItem(atPath: movie.url.path)[.size] as? NSNumber)?.int64Value ?? 0
                guard size <= 300 * 1024 * 1024 else { error = "Videos can be up to 300 MB."; return }
                files.append(OutgoingFile(url: movie.url, name: movie.url.lastPathComponent, type: type, size: size, thumbnail: nil))
            } else if let data = try await item.loadTransferable(type: Data.self) {
                let gif = item.supportedContentTypes.contains { $0.conforms(to: .gif) }
                let image = UIImage(data: data)
                let body = gif ? data : (image?.jpegData(compressionQuality: 0.85) ?? data)
                guard body.count <= 20 * 1024 * 1024 else { error = "Pictures can be up to 20 MB."; return }
                let name = "Photo \(Format.fileStamp())-\(files.count + 1).\(gif ? "gif" : "jpg")"
                let url = FileManager.default.temporaryDirectory.appending(path: name)
                try body.write(to: url)
                files.append(OutgoingFile(url: url, name: name, type: gif ? "image/gif" : "image/jpeg", size: Int64(body.count),
                                          thumbnail: image?.preparingThumbnail(of: CGSize(width: 120, height: 120))))
            }
            error = nil
        } catch {
            self.error = "Couldn't read that item from Photos."
        }
    }

    private func submit() {
        guard canSend else { return }
        busy = true
        error = nil
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            do {
                if let editing {
                    try await model.client.call("PATCH", "/api/chat/messages/\(editing.id)", ["body": body])
                    self.editing = nil
                } else {
                    var payload: [String: Any] = [
                        "body": body,
                        "attachments": files.map { ["name": $0.name, "type": $0.type, "size": $0.size] as [String: Any] },
                        "objects": objects.map { ["kind": $0.kind, "id": $0.id] },
                        "priority": important ? "high" : "normal",
                    ]
                    if let replying { payload["replyToId"] = replying.id }
                    let result = try await model.client.call("POST", "/api/chat/conversations/\(conversationId)/messages", payload, as: ChatSent.self)
                    sent(result.message)
                    model.refreshWaiting()
                    let uploading = files
                    replying = nil
                    files = []
                    objects = []
                    important = false
                    text = ""
                    for (file, upload) in zip(uploading, result.uploads) { try await send(file, to: upload.id) }
                }
                text = ""
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }

    /// Sends a file in 4 MB chunks at the offset the server expects.
    private func send(_ file: OutgoingFile, to attachmentId: String) async throws {
        struct Received: Decodable { let received: Int64 }
        let handle = try FileHandle(forReadingFrom: file.url)
        defer { try? handle.close() }
        var offset: Int64 = 0
        while offset < file.size {
            try handle.seek(toOffset: UInt64(offset))
            let chunk = try handle.read(upToCount: 4 * 1024 * 1024) ?? Data()
            guard !chunk.isEmpty else { break }
            let data = try await model.client.putChunk("/api/chat/attachments/\(attachmentId)?offset=\(offset)", chunk)
            let received = try model.client.decode(data, as: Received.self).received
            guard received > offset else { throw APIError(status: 0, code: "UPLOAD_OFFSET", message: "The upload stalled. Try again.") }
            offset = received
        }
    }
}

// MARK: Sharing

/// Find a project, board, card, file, person or contact to send.
private struct ShareObjectSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let picked: (ChatObject) -> Void
    @State private var query = ""
    @State private var results: [ChatObject] = []
    @State private var searching = false

    private struct SearchResult: Decodable { let kind: String; let id: String; let title: String; let detail: String?; let projectId: String? }
    private struct SearchPage: Decodable { let results: [SearchResult] }
    private static let kinds = ["project": "project", "board": "board", "card": "card", "ticket": "card", "whiteboard": "whiteboard", "file": "library", "packet": "packet"]

    var body: some View {
        NavigationStack {
            List {
                if query.trimmingCharacters(in: .whitespaces).count < 2 {
                    EmptyNote(text: "Search projects, boards, cards, files, people and contacts")
                } else if searching && results.isEmpty {
                    ProgressView().frame(maxWidth: .infinity)
                } else if results.isEmpty {
                    EmptyNote(text: "No matches")
                }
                ForEach(results, id: \.key) { object in
                    Button { picked(object); dismiss() } label: {
                        HStack(spacing: 12) {
                            Symbol(name: ObjectCard.symbol(object)).foregroundStyle(Color.clusterAccent).frame(width: 24)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(object.title).font(.cBody).lineLimit(1)
                                Text(object.detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Search")
            .task(id: query) { await search() }
            .navigationTitle("Share")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
    }

    private func search() async {
        let term = query.trimmingCharacters(in: .whitespaces)
        guard term.count >= 2 else { results = []; return }
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled else { return }
        searching = true
        defer { searching = false }
        let encoded = term.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        async let found = try? model.client.get("/api/command/search?q=\(encoded)&limit=30", as: SearchPage.self).results
        async let people = try? model.client.get("/api/chat/people", as: ChatPeople.self).people
        async let contacts = try? model.client.get("/api/contacts?q=\(encoded)&limit=5", as: ContactList.self).contacts
        let matchedPeople = (await people ?? []).filter { "\($0.name) \($0.username ?? "")".localizedCaseInsensitiveContains(term) }.prefix(5)
            .map { ChatObject(kind: "user", id: $0.id, title: $0.name, detail: $0.type == "client" ? "Client" : $0.type == "contractor" ? "Contractor" : "Person", projectId: nil, avatarUrl: $0.avatarUrl) }
        let matchedContacts = (await contacts ?? []).map { ChatObject(kind: "contact", id: $0.id, title: $0.name, detail: $0.subtitle.nonEmpty ?? "Contact", projectId: nil, avatarUrl: nil) }
        let matched = (await found ?? []).compactMap { row -> ChatObject? in
            guard let kind = Self.kinds[row.kind] else { return nil }
            return ChatObject(kind: kind, id: row.id, title: row.title, detail: row.detail ?? "", projectId: row.projectId, avatarUrl: nil)
        }
        guard !Task.isCancelled else { return }
        results = Array(matchedPeople) + matchedContacts + matched
    }
}

// MARK: Settings

/// Your own settings for one conversation: mute, read receipts, typing, priority person, group name.
private struct ConversationSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let conversation: ChatConversation
    let changed: () async -> Void

    // Set from the conversation before the first render, so opening the sheet saves nothing.
    @State private var mute: String
    @State private var receipts: String
    @State private var typing: String
    @State private var priority: Bool
    @State private var name: String
    @State private var error: String?

    init(conversation: ChatConversation, changed: @escaping () async -> Void) {
        self.conversation = conversation
        self.changed = changed
        let until = conversation.settings?.mutedUntil
        _mute = State(initialValue: until.map { $0 <= .now ? "off" : Calendar.current.component(.year, from: $0) > 9000 ? "forever" : "custom" } ?? "off")
        _receipts = State(initialValue: conversation.settings?.readReceipts.map { $0 ? "on" : "off" } ?? "default")
        _typing = State(initialValue: conversation.settings?.typing.map { $0 ? "on" : "off" } ?? "default")
        _priority = State(initialValue: conversation.priority == true)
        _name = State(initialValue: conversation.title)
    }

    private static let mutes: [(String, String, TimeInterval?)] = [
        ("off", "Off", nil), ("1h", "1 hour", 3_600), ("8h", "8 hours", 28_800), ("1d", "1 day", 86_400), ("1w", "1 week", 604_800), ("forever", "Until I unmute", nil),
    ]

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("Mute", selection: $mute) {
                        ForEach(Self.mutes, id: \.0) { Text($0.1).tag($0.0) }
                        if mute == "custom" { Text("Until \(conversation.settings?.mutedUntil?.formatted(date: .abbreviated, time: .shortened) ?? "later")").tag("custom") }
                    }
                    .onChange(of: mute) { _, value in save(["mutedUntil": muteUntil(value)]) }
                } footer: {
                    Text("Important messages, and messages from your priority people, still reach you.")
                }
                if !conversation.basic {
                    Section("Privacy") {
                        Picker("Read receipts", selection: $receipts) { choices }
                            .onChange(of: receipts) { _, value in save(["readReceipts": setting(value)]) }
                        Picker("Typing", selection: $typing) { choices }
                            .onChange(of: typing) { _, value in save(["typing": setting(value)]) }
                    }
                }
                if !conversation.isGroup, let person = conversation.people.first {
                    Section {
                        Toggle("Priority person", isOn: $priority)
                            .onChange(of: priority) { _, value in Task { await setPriority(person.id, value) } }
                    } footer: {
                        Text("\(person.name)'s chat stays at the top and reaches you when muted.")
                    }
                }
                if conversation.isGroup && !conversation.basic {
                    Section("Group") {
                        TextField("Group name", text: $name)
                            .onSubmit { rename() }
                        Button("Save name") { rename() }.disabled(name == conversation.title)
                    }
                }
                Section("People") {
                    ForEach(conversation.people) { person in
                        NavigationLink(value: Route.person(id: person.id)) {
                            HStack { Avatar(name: person.name, url: person.avatarUrl, size: 28); Text(person.name) }
                        }
                    }
                }
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            }
            .navigationTitle(conversation.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .clusterRoutes()
        }
    }

    @ViewBuilder private var choices: some View {
        Text("Default").tag("default")
        Text("On").tag("on")
        Text("Off").tag("off")
    }

    private func setting(_ value: String) -> Any { value == "default" ? NSNull() : value == "on" }

    private func muteUntil(_ value: String) -> Any {
        if value == "forever" { return "9999-12-31T00:00:00.000Z" }
        guard let seconds = Self.mutes.first(where: { $0.0 == value })?.2 else { return NSNull() }
        return ClusterDate.string(Date.now.addingTimeInterval(seconds))
    }

    private func save(_ body: [String: Any]) {
        if body["mutedUntil"] != nil && mute == "custom" { return }
        Task {
            do { try await model.client.call("PATCH", "/api/chat/conversations/\(conversation.id)/settings", body); error = nil }
            catch { self.error = "That setting didn't save." }
            await changed()
        }
    }

    private func setPriority(_ personId: String, _ on: Bool) async {
        struct Preferences: Decodable { let preferences: [String: AnyDecodable] }
        do {
            let current = try await model.client.get("/api/me/preferences", as: Preferences.self)
            var list = current.preferences["userChatPriorityPeople"]?.strings ?? []
            list.removeAll { $0 == personId }
            if on { list.append(personId) }
            try await model.client.call("PATCH", "/api/me/preferences", ["preferences": ["userChatPriorityPeople": list]])
            error = nil
        } catch {
            self.error = "That setting didn't save."
        }
        await changed()
    }

    private func rename() {
        guard name != conversation.title else { return }
        Task {
            do { try await model.client.call("PATCH", "/api/chat/conversations/\(conversation.id)", ["title": name.trimmingCharacters(in: .whitespaces)]); error = nil }
            catch { self.error = error.localizedDescription }
            await changed()
        }
    }
}

/// Reads one preference value whatever its JSON type; only string lists are used.
struct AnyDecodable: Decodable {
    let strings: [String]?
    init(from decoder: Decoder) throws {
        strings = try? decoder.singleValueContainer().decode([String].self)
    }
}
