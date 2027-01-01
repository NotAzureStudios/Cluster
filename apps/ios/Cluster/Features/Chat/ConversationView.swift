import Combine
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
    @State private var outside = false
    @State private var member = true
    @State private var visiting = false
    @State private var note: String?
    @State private var thread: ChatMessage?
    @State private var reminding: ChatMessage?
    /// Shown as the replies under this message.
    var root: ChatMessage?
    /// The message to open at.
    var target: String?
    @State private var aim: String?
    /// Showing an older stretch, so what's new waits behind "Latest".
    @State private var older = false
    /// The bottom of the chat is on screen. New messages only pull you down
    /// when you're already there, or when you sent them.
    @State private var atEnd = true
    /// Kept in view after earlier messages load above it.
    @State private var keepInView: String?
    @State private var loadingEarlier = false
    @State private var pinnedForKeyboard = false
    @State private var since: Date?
    @State private var catchingUp = false
    @State private var making: MakeRequest?

    private var me: String { model.user?.id ?? "" }
    private var context: MakeContext {
        MakeContext(conversationId: conversationId, outside: outside, projectId: conversation?.space?.kind == "project" ? conversation?.space?.id : nil, people: conversation?.people ?? [], threadId: root?.id)
    }

    var body: some View {
        screen
        .sheet(item: $making) { request in
            MakeSheet(request: request, context: context) { message in if let message { merge([message]) } }
        }
        .sheet(isPresented: $catchingUp) { CatchUpView(conversationId: conversationId, since: since) { aim = $0 } }
        .sheet(item: $thread) { message in
            NavigationStack {
                ConversationView(conversationId: conversationId, title: "Thread", root: message)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { thread = nil } } }
                    .clusterRoutes()
            }
        }
        .confirmationDialog("Remind me", isPresented: Binding(get: { reminding != nil }, set: { if !$0 { reminding = nil } }), titleVisibility: .visible, presenting: reminding) { message in
            ForEach(WhenPicker.choices(), id: \.0) { label, date in
                Button(label) { Task { await act { try await model.client.call("PUT", "/api/chat/messages/\(message.id)/reminder", ["at": ClusterDate.string(date)]) } } }
            }
        }
    }

    /// The ticket this is the chat of, and the note at the top.
    @ViewBuilder private var banner: some View {
        if root == nil, conversation?.ticket != nil || note?.nonEmpty != nil {
            VStack(alignment: .leading, spacing: 6) {
                if let ticket = conversation?.ticket {
                    NavigationLink(value: Route.ticket(id: ticket.id)) {
                        HStack(spacing: 8) {
                            Text(ticket.code).bold().foregroundStyle(Color.clusterAccent)
                            Text(ticket.statusLabel)
                            Spacer()
                            Text(ticket.assignee ?? "Nobody has it").foregroundStyle(.secondary)
                            Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                        }
                    }
                    .buttonStyle(.plain)
                }
                if let note = note?.nonEmpty { Label(note, systemImage: "pin.fill").lineLimit(2) }
            }
            .font(.cFootnote)
            .padding(.horizontal).padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.bar)
        }
    }

    private var screen: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 3) {
                    if more {
                        // Loads as you reach the top; the button is there if it doesn't.
                        Button { Task { await loadEarlier() } } label: {
                            if loadingEarlier { ProgressView() } else { Text("Earlier messages") }
                        }
                        .font(.cFootnote)
                        .frame(minHeight: 44)
                        .onAppear { if loaded { Task { await loadEarlier() } } }
                    }
                    if loaded && messages.isEmpty { EmptyNote(text: "Say hello").padding(.top, 120) }
                    ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                        let previous = index > 0 ? messages[index - 1] : nil
                        if previous.map({ !Calendar.current.isDate($0.createdAt, inSameDayAs: message.createdAt) }) ?? true {
                            Text(message.createdAt.formatted(.dateTime.weekday(.wide).month().day()))
                                .font(.cFootnote.weight(.semibold)).foregroundStyle(.secondary).padding(.top, 14).padding(.bottom, 6)
                        }
                        let first = starts(message, after: previous)
                        bubble(message, first: first)
                        .id(message.id)
                        .padding(.top, first ? 6 : 0)
                        .background { if aim == message.id { RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.clusterAccent.opacity(0.18)) } }
                    }
                    if let line = typingLine {
                        Text(line).font(.cFootnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 38).padding(.top, 4)
                    }
                    Color.clear.frame(height: 1).id("end")
                        .onAppear { atEnd = true }
                        .onDisappear { atEnd = false }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.last?.id) {
                let mine = messages.last?.author.id == model.user?.id
                if aim == nil && !older && (atEnd || mine) { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
            }
            .task(id: aim) { await show(aim, proxy) }
            .task(id: keepInView) {
                guard let id = keepInView else { return }
                proxy.scrollTo(id, anchor: .top)
                keepInView = nil
            }
            .overlay(alignment: .bottomTrailing) {
                if older || (!atEnd && loaded && !messages.isEmpty) {
                    Button {
                        if older { Task { await latestPage() } } else { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
                    } label: {
                        Image(systemName: "arrow.down").font(.body.weight(.semibold)).frame(width: 30, height: 30)
                    }
                    .glassButton()
                    .buttonBorderShape(.circle)
                    .accessibilityLabel("Latest messages")
                    .padding(12)
                    .transition(.scale.combined(with: .opacity))
                }
            }
            .animation(.snappy, value: atEnd)
            // The keyboard covers the end of the chat: keep the latest message in view.
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in pinnedForKeyboard = atEnd }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
                if pinnedForKeyboard { withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
            }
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
            if visiting {
                Label("You're looking in as the owner. Everyone here was told.", systemImage: "info.circle").font(.cFootnote).padding().frame(maxWidth: .infinity).background(.bar)
            } else {
                ChatComposer(conversationId: conversationId, basic: basic, outside: outside, threadId: root?.id, replying: $replying, editing: $editing, context: context) { sent in
                    if older { Task { await latestPage() } } else { merge([sent]) }
                }
            }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            banner
        }
        .navigationTitle(root == nil ? conversation?.title ?? title : title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if root == nil, loaded, !basic, !visiting { ToolbarItem(placement: .topBarTrailing) { Button("Catch up", systemImage: "sparkles") { catchingUp = true } } }
            if root == nil, conversation?.member != false { ToolbarItem(placement: .topBarTrailing) {
                Button { settingsOpen = true } label: { Image(systemName: conversation?.muted == true ? "bell.slash" : "ellipsis.circle") }
                    .disabled(conversation == nil)
                    .accessibilityLabel("Chat details")
            } }
        }
        .sheet(isPresented: $settingsOpen) {
            if let conversation {
                ChatDetailsView(conversation: conversation, changed: { await loadConversation(); await refresh() }, jump: { aim = $0 })
            }
        }
        .task { await load() }
        .onChange(of: model.chatLog.last?.id) { applyLive() }
        .onChange(of: model.cameBack) { Task { await refresh() } }
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { link in StreamingVideo(path: link.id) }
    }

    private func bubble(_ message: ChatMessage, first: Bool) -> some View {
        MessageBubble(
            message: message, mine: message.author.id == me, first: first, group: conversation?.isGroup == true, basic: basic,
            seenBy: seenLine(for: message),
            react: { emoji in Task { await act { try await model.client.call("POST", "/api/chat/messages/\(message.id)/reactions", ["emoji": emoji]) } } },
            reply: { replying = message; editing = nil },
            edit: { editing = message; replying = nil },
            delete: { Task { await act { try await model.client.call("DELETE", "/api/chat/messages/\(message.id)") } } },
            jump: { id in aim = id },
            open: open,
            vote: { option in Task { await act { try await model.client.call("POST", "/api/chat/messages/\(message.id)/vote", ["option": option]) } } },
            openThread: root == nil && !outside && !basic ? { thread = message } : nil,
            make: basic ? nil : { kind in making = MakeRequest(kind: kind, text: message.body, message: message) },
            closePoll: { Task { await act { try await model.client.call("POST", "/api/chat/messages/\(message.id)/close-poll") } } },
            toggle: { what in Task { await act { try await model.client.call("POST", "/api/chat/messages/\(message.id)/\(what)") } } },
            remind: { reminding = message }
        )
    }

    // MARK: Loading

    private var latest: String { "/api/chat/conversations/\(conversationId)/messages" + (root.map { "?thread=\($0.id)" } ?? "") }

    /// The first of a run of messages by one person.
    private func starts(_ message: ChatMessage, after previous: ChatMessage?) -> Bool {
        guard let previous, previous.kind == message.kind, previous.author.id == message.author.id else { return true }
        return message.createdAt.timeIntervalSince(previous.createdAt) > 300
    }

    private func take(_ page: ChatThread) {
        seen = page.seen
        basic = page.basic
        outside = page.kind == "outside"
        member = page.member ?? true
        visiting = page.visiting ?? false
        note = page.note
    }

    private func load() async {
        handled = model.chatLog.last?.id ?? 0
        do {
            let page = try await model.client.get(latest, as: ChatThread.self)
            messages = page.messages.filter(belongs)
            take(page)
            more = root == nil && page.more
            since = page.lastReadAt
            loaded = true
            aim = target
            await markRead()
        } catch {
            self.error = error.localizedDescription
        }
        await loadConversation()
    }

    /// Scrolls to a message, fetching the stretch around it when it isn't here, and marks it for a moment.
    private func show(_ id: String?, _ proxy: ScrollViewProxy) async {
        guard let id, loaded else { return }
        if !messages.contains(where: { $0.id == id }) {
            guard let page = try? await model.client.get("/api/chat/conversations/\(conversationId)/messages?around=\(id)", as: ChatThread.self) else { aim = nil; return }
            messages = page.messages.filter(belongs)
            more = page.more
            older = page.newer == true
            try? await Task.sleep(for: .milliseconds(120))
        }
        withAnimation { proxy.scrollTo(id, anchor: .center) }
        try? await Task.sleep(for: .seconds(2))
        if !Task.isCancelled { withAnimation { aim = nil } }
    }

    private func latestPage() async {
        guard let page = try? await model.client.get(latest, as: ChatThread.self) else { return }
        older = false
        messages = page.messages.filter(belongs)
        more = page.more
        take(page)
    }

    private func loadConversation() async {
        if let list = try? await model.client.get("/api/chat/conversations", as: ChatConversationList.self) {
            conversation = list.conversations.first { $0.id == conversationId }
        }
    }

    private func loadEarlier() async {
        guard let oldest = messages.first, !loadingEarlier else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        let before = ClusterDate.string(oldest.createdAt).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        if let thread = try? await model.client.get("/api/chat/conversations/\(conversationId)/messages?before=\(before)", as: ChatThread.self) {
            more = thread.more
            merge(thread.messages)
            // Stay on the message you were reading instead of jumping.
            keepInView = oldest.id
        }
    }

    /// The latest page again, after a change made here (the live stream may be down).
    private func refresh() async {
        guard !older else { await refreshOlder(); return }
        if let page = try? await model.client.get(latest, as: ChatThread.self) {
            // Ones that waited are here under their own id now, or still waiting.
            messages.removeAll(where: \.isWaiting)
            merge(page.messages)
            take(page)
        }
    }

    /// The same after a change while reading an older stretch: only what's on screen.
    private func refreshOlder() async {
        guard let middle = messages.isEmpty ? nil : messages[messages.count / 2].id,
              let page = try? await model.client.get("/api/chat/conversations/\(conversationId)/messages?around=\(middle)", as: ChatThread.self) else { return }
        merge(page.messages)
    }

    private func act(_ change: () async throws -> Void) async {
        do { try await change() } catch { self.error = error.localizedDescription }
        await refresh()
    }

    private func merge(_ incoming: [ChatMessage]) {
        var byId = Dictionary(uniqueKeysWithValues: messages.map { ($0.id, $0) })
        for message in incoming where message.conversationId == conversationId && belongs(message) { byId[message.id] = message }
        messages = byId.values.sorted { $0.createdAt < $1.createdAt }
    }

    /// A thread shows its message and the replies; the chat shows everything else.
    private func belongs(_ message: ChatMessage) -> Bool { root.map { message.id == $0.id || message.threadId == $0.id } ?? (message.threadId == nil) }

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
                    if !older || messages.contains(where: { $0.id == message.id }) { merge([message]) }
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
                Task { await loadConversation(); await refresh() }
            // Reading a ticket's chat without being in it: only told that something changed.
            case "outside":
                if !member { Task { await refresh() } }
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
    let vote: (Int) -> Void
    let openThread: (() -> Void)?
    let make: ((MakeKind) -> Void)?
    let closePoll: () -> Void
    /// "pin" or "decision".
    let toggle: (String) -> Void
    let remind: () -> Void
    @State private var detail: DetectedItem?
    @State private var pickingEmoji = false
    @State private var failure: String?

    var body: some View {
        if message.isEvent { event } else { bubble }
    }

    /// Something Cluster says itself: who joined, a new build, a card that got done.
    private var event: some View {
        VStack(spacing: 5) {
            Text(message.body).font(.cCaption).foregroundStyle(.secondary).multilineTextAlignment(.center)
            ForEach(message.objects, id: \.key) { ObjectCard(object: $0) }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
    }

    private var bubbleColor: Color { message.isNote ? Color.orange.opacity(0.22) : mine ? Color.clusterAccent : Color(.secondarySystemGroupedBackground) }

    /// Important, studio-only, decision and pinned: small marks beside the
    /// name and time, not a line each.
    @ViewBuilder private var marks: some View {
        if message.important { Label("Important", systemImage: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
        if message.isNote { Label("Only the studio", systemImage: "lock.fill").foregroundStyle(.orange) }
        if message.decided != nil { Label("Decision", systemImage: "checkmark.seal.fill").labelStyle(.iconOnly).foregroundStyle(.green) }
        if message.pinned == true { Label("Pinned", systemImage: "pin.fill").labelStyle(.iconOnly).foregroundStyle(.secondary) }
    }

    private var hasMarks: Bool { message.important || message.isNote || message.decided != nil || message.pinned == true }

    @ViewBuilder private var extras: some View {
        if let poll = message.poll { PollView(poll: poll, vote: vote, close: mine ? closePoll : nil) }
        ForEach(message.files ?? []) { file in
            Label(file.line, systemImage: file.state == "blocked" ? "exclamationmark.triangle" : "arrow.triangle.2.circlepath").font(.cCaption).foregroundStyle(.secondary)
        }
        if let openThread, let thread = message.thread {
            Button("\(thread.count) \(thread.count == 1 ? "reply" : "replies")", systemImage: "bubble.left.and.bubble.right", action: openThread).font(.cCaption)
        } else if let openThread, message.kind == "checkin" {
            Button("Answer", systemImage: "bubble.left", action: openThread).font(.cCaption)
        }
    }

    private var bubble: some View {
        HStack(alignment: .bottom, spacing: 8) {
            if !mine {
                if first { Avatar(name: message.author.name, url: message.author.avatarUrl, size: 30) } else { Color.clear.frame(width: 30, height: 1) }
            }
            VStack(alignment: mine ? .trailing : .leading, spacing: 4) {
                if first || hasMarks {
                    HStack(spacing: 6) {
                        if first && !mine && group { Text(message.author.name).font(.cFootnote.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1) }
                        if first { Text(Format.time(message.createdAt)).font(.cFootnote).foregroundStyle(.tertiary) }
                        marks
                    }
                    .font(.cFootnote)
                    .padding(.horizontal, 4)
                }
                if let quote = message.replyTo {
                    Button { jump(quote.id) } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "arrowshape.turn.up.left.fill").font(.caption)
                            Text(quote.author).font(.cFootnote.weight(.semibold))
                            Text(quote.deleted ? "Deleted message" : quote.body).font(.cFootnote).lineLimit(1)
                        }
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .frame(minHeight: 32)
                        .background(Color(.tertiarySystemFill), in: Capsule())
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Reply to \(quote.author). Shows the message.")
                }
                if message.deleted {
                    Text("Message deleted").font(.cBody).italic().foregroundStyle(.secondary)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.secondary.opacity(0.3)))
                } else if !message.body.isEmpty {
                    // The same size as what you type, so text doesn't shrink when it's sent.
                    Text(MessageDetectors.text(message.body))
                        .environment(\.openURL, OpenURLAction { url in
                            guard let item = MessageDetectors.item(from: url) else { return .systemAction }
                            detail = item
                            return .handled
                        })
                        .font(.cBody)
                        .foregroundStyle(mine && !message.isNote ? Color.black : Color.primary)
                        .tint(mine && !message.isNote ? Color.black : Color.clusterAccent)
                        .padding(.horizontal, 12).padding(.vertical, 8)
                        .background(bubbleColor, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay {
                            if message.important { RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(Color.orange, lineWidth: 1.5) }
                        }
                }
                if !message.attachments.isEmpty {
                    MediaStrip(attachments: message.attachments, alignment: mine ? .trailing : .leading, open: open)
                }
                extras
                ForEach(message.objects, id: \.key) { object in
                    ObjectCard(object: object)
                }
                if !message.reactions.isEmpty {
                    FlowRow(spacing: 4, alignment: mine ? .trailing : .leading) {
                        ForEach(message.reactions, id: \.emoji) { reaction in
                            Button { react(reaction.emoji) } label: {
                                Text("\(reaction.emoji) \(reaction.count)").font(.cFootnote).monospacedDigit()
                                    .padding(.horizontal, 9)
                                    .frame(minHeight: 30)
                                    .background(reaction.mine ? Color.clusterAccent.opacity(0.25) : Color(.tertiarySystemFill), in: Capsule())
                                    .contentShape(Capsule())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(reaction.emoji), \(reaction.names.joined(separator: ", "))")
                        }
                    }
                }
                if message.isWaiting { Label("Sends when you're back online", systemImage: "clock").font(.cFootnote).foregroundStyle(.secondary) }
                // Edited and seen share one quiet line under the message.
                let footer = [message.editedAt != nil && !message.deleted ? "Edited" : nil, seenBy].compactMap { $0 }
                if !footer.isEmpty {
                    Text(footer.joined(separator: " · ")).font(.cFootnote).foregroundStyle(.secondary).padding(.horizontal, 4)
                }
            }
            // Every kind of message has the menu: text, pictures, polls and shared things.
            .contentShape(.contextMenuPreview, RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contextMenu { menu }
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
            // The first reactions as a row at the top of the menu, one tap each.
            ControlGroup {
                ForEach(quickReactions.prefix(4), id: \.self) { emoji in Button(emoji) { react(emoji) } }
            }
            Menu("More reactions", systemImage: "face.smiling") {
                ForEach(quickReactions.dropFirst(4), id: \.self) { emoji in Button(emoji) { react(emoji) } }
                Button("Any emoji", systemImage: "face.smiling") { pickingEmoji = true }
            }
            Button("Reply", systemImage: "arrowshape.turn.up.left") { reply() }
            if let openThread { Button("Reply in a thread", systemImage: "bubble.left.and.bubble.right", action: openThread) }
        }
        if !message.body.isEmpty {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = message.body }
        }
        if mine && !message.body.isEmpty {
            Button("Edit", systemImage: "pencil") { edit() }
        }
        if let make {
            Menu("Make", systemImage: "plus.square.on.square") {
                ForEach(MakeKind.fromMessage) { kind in Button(kind.label, systemImage: kind.icon) { make(kind) } }
            }
        }
        Button("Remind me", systemImage: "clock") { remind() }
        Button(message.pinned == true ? "Unpin" : "Pin", systemImage: "pin") { toggle("pin") }
        Button(message.decided == nil ? "Mark as decision" : "Not a decision", systemImage: "checkmark.seal") { toggle("decision") }
        if mine {
            Button("Delete", systemImage: "trash", role: .destructive) { delete() }
        }
    }
}

private struct PollView: View {
    let poll: ChatMessage.Poll
    let vote: (Int) -> Void
    /// For whoever asked.
    let close: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ForEach(Array(poll.options.enumerated()), id: \.offset) { index, option in
                Button { vote(index) } label: {
                    HStack {
                        if option.mine { Image(systemName: "checkmark").foregroundStyle(Color.clusterAccent) }
                        Text(option.label).font(.cFootnote)
                        Spacer(minLength: 12)
                        Text("\(option.count)").font(.cCaption).foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 12).padding(.vertical, 9)
                    .background(option.mine ? Color.clusterAccent.opacity(0.2) : Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(poll.closed)
            }
            HStack {
                Text("\(poll.voters) \(poll.voters == 1 ? "vote" : "votes")\(poll.closed ? " · closed" : poll.multiple == true ? " · pick any" : "")").foregroundStyle(.secondary)
                Spacer()
                if let close, !poll.closed { Button("Close poll", action: close) }
            }
            .font(.cCaption)
        }
        .frame(maxWidth: 260)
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
                Text(Self.detail(object)).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 4)
            if let live = object.live { Pill(text: live.state, color: live.tone == "good" ? .green : live.tone == "warning" ? .orange : live.tone == "info" ? .clusterAccent : .secondary) }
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

    /// An event's detail is when it starts.
    static func detail(_ object: ChatObject) -> String {
        guard object.kind == "event", let date = ClusterDate.parse(object.detail) else { return object.detail }
        return date.formatted(date: .abbreviated, time: .shortened)
    }

    static func symbol(_ object: ChatObject) -> String {
        switch object.kind {
        case "ticket": "ticket.fill"
        case "video": "film.fill"
        case "build": "shippingbox.fill"
        case "event": "calendar"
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
    /// The other side is outside the studio: a reply goes to them, a note stays here.
    var outside = false
    var threadId: String?
    @Binding var replying: ChatMessage?
    @Binding var editing: ChatMessage?
    let context: MakeContext
    let sent: (ChatMessage) -> Void

    @State private var text = ""
    @State private var files: [OutgoingFile] = []
    @State private var objects: [ChatObject] = []
    @State private var important = false
    @State private var note = false
    @State private var busy = false
    @State private var error: String?
    @State private var photos: [PhotosPickerItem] = []
    @State private var pickingPhotos = false
    @State private var sharing = false
    @State private var answering = false
    @State private var lastTyping = Date.distantPast
    @State private var people: [Handle]?
    @State private var making: MakeRequest?
    @FocusState private var focused: Bool

    private struct Handle: Decodable, Identifiable { let id: String; let name: String; let avatarUrl: String?; let username: String }
    private struct Handles: Decodable { let people: [Handle] }
    /// What's typed after an @ at the end of the message.
    private var mention: String? {
        guard !basic, let at = text.range(of: #"(^|\s)@[\w.-]*$"#, options: .regularExpression) else { return nil }
        return String(text[at].drop { $0 != "@" }.dropFirst())
    }
    private var suggestions: [Handle] {
        guard let mention else { return [] }
        return (people ?? []).filter { mention.isEmpty || $0.username.lowercased().hasPrefix(mention.lowercased()) || $0.name.localizedCaseInsensitiveContains(mention) }.prefix(6).map { $0 }
    }

    private var canSend: Bool { !busy && (text.nonEmpty != nil || (editing == nil && (!files.isEmpty || !objects.isEmpty))) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red).padding(.horizontal, 8) }
            if outside && editing == nil {
                // Short labels, so the two fit side by side on any phone.
                Picker("Who sees it", selection: $note) {
                    Text("Reply").tag(false)
                    Text("Studio note").tag(true)
                }
                .pickerStyle(.segmented)
                .accessibilityHint("A studio note is only seen by the studio")
            }
            if let target = editing ?? replying {
                HStack(spacing: 8) {
                    Image(systemName: editing != nil ? "pencil" : "arrowshape.turn.up.left.fill").foregroundStyle(Color.clusterAccent)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(editing != nil ? "Editing" : "Replying to \(target.author.name)").font(.cFootnote.weight(.semibold))
                        Text(target.body).font(.cFootnote).foregroundStyle(.secondary).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                    Button { if editing != nil { text = "" }; editing = nil; replying = nil } label: {
                        Image(systemName: "xmark.circle.fill").font(.title3).frame(width: 44, height: 44)
                    }
                    .foregroundStyle(.secondary)
                    .accessibilityLabel("Cancel")
                }
                .padding(.leading, 10)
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
                                Button { files.removeAll { $0.id == file.id } } label: {
                                    Image(systemName: "xmark.circle.fill").font(.title3).symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6))
                                        .frame(width: 34, height: 34, alignment: .topTrailing)
                                        .contentShape(Rectangle())
                                }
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
            if !suggestions.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(suggestions) { person in
                            Button { text.removeLast((mention ?? "").count); text += person.username + " " } label: {
                                HStack(spacing: 6) { Avatar(name: person.name, url: person.avatarUrl, size: 22); Text(person.name).font(.cFootnote) }
                            }
                            .glassButton()
                            .controlSize(.small)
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
                            if !outside || note { Button("From Cluster", systemImage: "link") { sharing = true } }
                            if outside && !note { Button("Saved replies", systemImage: "star") { answering = true } }
                            if !outside {
                                Button("Poll", systemImage: MakeKind.poll.icon) { making = MakeRequest(kind: .poll, text: text) }
                                Button("Event", systemImage: MakeKind.event.icon) { making = MakeRequest(kind: .event, text: text) }
                            }
                            if threadId == nil && !note && files.isEmpty && objects.isEmpty && text.nonEmpty != nil {
                                Button("Send later", systemImage: MakeKind.later.icon) { making = MakeRequest(kind: .later, text: text) }
                            }
                            if !outside { Toggle(isOn: $important) { Label("Important", systemImage: "exclamationmark.triangle") } }
                        } label: {
                            Image(systemName: important ? "exclamationmark.triangle.fill" : "plus")
                                .font(.body.weight(.bold))
                                .foregroundStyle(important ? Color.orange : Color.primary)
                                .frame(width: 30, height: 30)
                        }
                        .glassButton()
                        .buttonBorderShape(.circle)
                        .accessibilityLabel(important ? "Attach or share. Marked important" : "Attach or share")
                    }
                    TextField(basic ? "Message (text only)" : note && outside ? "Note" : "Message", text: $text, axis: .vertical)
                        .font(.cBody)
                        .lineLimit(1...6)
                        .focused($focused)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 11)
                        .clusterGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous), interactive: true)
                        .onChange(of: text) { _, value in pingTyping(value) }
                    Button { submit() } label: {
                        Group {
                            if busy { ProgressView() } else { Image(systemName: editing != nil ? "checkmark" : "arrow.up").font(.body.weight(.bold)) }
                        }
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
        .sheet(item: $making) { request in
            MakeSheet(request: request, context: context) { message in
                text = ""
                if let message { sent(message) }
            }
        }
        .task(id: mention != nil) {
            guard mention != nil, people == nil else { return }
            people = try? await model.client.get("/api/chat/conversations/\(conversationId)/handles", as: Handles.self).people
        }
        .onChange(of: editing?.id) { if let editing { text = editing.body; focused = true } }
        .onChange(of: replying?.id) { if replying != nil { focused = true } }
        .photosPicker(isPresented: $pickingPhotos, selection: $photos, maxSelectionCount: 10, matching: .any(of: [.images, .videos]))
        .onChange(of: photos) { _, picked in
            guard !picked.isEmpty else { return }
            let items = picked
            photos = []
            Task { for item in items { await add(item) } }
        }
        .sheet(isPresented: $answering) { SavedRepliesSheet(conversationId: conversationId, draft: text) { answer in text = [text.nonEmpty, answer].compactMap { $0 }.joined(separator: "\n\n"); focused = true } }
        .sheet(isPresented: $sharing) {
            ShareObjectSheet { object in
                if !objects.contains(where: { $0.key == object.key }) && objects.count < 10 { objects.append(object) }
            }
        }
    }

    private func pingTyping(_ value: String) {
        guard !basic, !(outside && note), !value.isEmpty, Date.now.timeIntervalSince(lastTyping) > 4 else { return }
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
        if outside, !note, let gap = SavedReply.unfilled(text) { error = "Fill in \(gap) first."; return }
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
                    if let threadId { payload["threadId"] = threadId }
                    if outside && note { payload["note"] = true }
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
struct ShareObjectSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var title = "Share"
    /// Only these kinds; nil for anything.
    var only: Set<String>?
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
                    EmptyNote(text: only == nil ? "Search projects, boards, cards, files, people and contacts" : "Type a name")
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
            .navigationTitle(title)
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
        results = (Array(matchedPeople) + matchedContacts + matched).filter { only?.contains($0.kind) != false }
    }
}
