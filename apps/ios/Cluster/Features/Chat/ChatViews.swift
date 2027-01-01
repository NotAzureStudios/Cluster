import SwiftUI

private struct ChatSnapshot {
    let feed: AnnouncementFeed
    let conversations: [ChatConversation]
}

private struct ChatSection {
    let title: String
    let rows: [ChatConversation]
}

struct ChatView: View {
    @Environment(AppModel.self) private var model
    @State private var path = SplitPath()
    @State private var composing = false
    @State private var searching = false
    @State private var reminders = false
    @State private var changes = 0

    var body: some View {
        SplitStack(path: $path, nothing: "No conversation open", symbol: "bubble.left.and.bubble.right") {
            Loader(load: load) { chat, reload in
                List {
                    Section {
                        RouteLink(value: Route.announcements) {
                            ChannelRow(title: "Announcements", icon: "megaphone.fill", detail: chat.feed.announcements.first?.title, badge: chat.feed.unread.count)
                        }
                        if model.ticketsAvailable {
                            RouteLink(value: Route.tickets) {
                                ChannelRow(title: "Tickets", icon: "ticket.fill", detail: "Players and clients", badge: model.ticketsWaiting)
                            }
                        }
                    }
                    if chat.conversations.isEmpty { Section("Messages") { EmptyNote(text: "No messages yet") } }
                    ForEach(sections(chat.conversations), id: \.title) { section in
                        Section(section.title) {
                            ForEach(section.rows) { conversation in
                                RouteLink(value: Route.conversation(id: conversation.id, title: conversation.title)) {
                                    ConversationRow(conversation: conversation)
                                }
                            }
                        }
                    }
                }
                // New messages, edits and reads change the list; typing doesn't. A burst
                // of them loads once, a moment after the last.
                .onChange(of: model.chatLog.last?.id) {
                    guard let kind = model.chatLog.last?.event.kind, kind != "typing", kind != "seen" else { return }
                    changes += 1
                }
                .task(id: changes) {
                    guard changes > 0 else { return }
                    try? await Task.sleep(for: .milliseconds(400))
                    guard !Task.isCancelled else { return }
                    await reload()
                }
            }
            .navigationTitle("Chat")
            .toolbar {
                // People and contacts aren't chats: they sit here instead of above the messages.
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Button("People", systemImage: "person.2") { path.open(.people) }
                        Button("Contacts", systemImage: "person.text.rectangle") { path.open(.contacts) }
                        Button("Reminders", systemImage: "clock") { reminders = true }
                    } label: {
                        Image(systemName: "person.2")
                    }
                    .accessibilityLabel("People, contacts and reminders")
                }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("Search messages", systemImage: "magnifyingglass") { searching = true }
                    Button("New message", systemImage: "square.and.pencil") { composing = true }
                }
            }
            .sheet(isPresented: $reminders) {
                ChatRemindersView { path.open(.chatMessage(conversation: $0.conversationId, title: "Chat", id: $0.messageId)) }
            }
            .sheet(isPresented: $searching) {
                NavigationStack {
                    ChatSearchView { found in
                        searching = false
                        path.open(.chatMessage(conversation: found.conversationId, title: found.conversation ?? "Chat", id: found.threadId ?? found.id))
                    }
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { searching = false } } }
                }
            }
            .sheet(isPresented: $composing) {
                NewConversationView { id, title in path.open(.conversation(id: id, title: title)) }
            }
        }
    }

    /// People first, then the chats of projects and teams, then people outside: unanswered and unclaimed ones on top.
    private func sections(_ all: [ChatConversation]) -> [ChatSection] {
        let projects = all.filter { $0.space?.kind == "project" }
        let teams = all.filter { $0.space != nil && $0.space?.kind != "project" }
        let people = all.filter { $0.kind == "direct" || $0.kind == "group" }
        let open = all.filter { $0.kind == "outside" && $0.ticket?.done != true }
        let outside: [ChatConversation] = (0...3).flatMap { place in open.filter { rank($0) == place } }
        let sections = [
            ChatSection(title: "Messages", rows: people), ChatSection(title: "Projects", rows: projects),
            ChatSection(title: "Teams", rows: teams), ChatSection(title: "Outside", rows: outside),
        ]
        return sections.filter { !$0.rows.isEmpty }
    }

    private func rank(_ row: ChatConversation) -> Int {
        if row.unread > 0 { return 0 }
        guard let holder = row.ticket?.assigneeUserId else { return 2 }
        return holder == model.user?.id ? 1 : 3
    }

    private func load() async throws -> ChatSnapshot {
        async let feed = model.client.get("/api/announcements", as: AnnouncementFeed.self)
        async let conversations = try? model.client.get("/api/chat/conversations", as: ChatConversationList.self).conversations
        let result = ChatSnapshot(feed: try await feed, conversations: await conversations ?? [])
        Task { await model.refreshBadges() }
        return result
    }
}

struct ConversationRow: View {
    let conversation: ChatConversation

    var body: some View {
        HStack(spacing: 12) {
            ConversationAvatar(conversation: conversation, size: 40)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(conversation.title).font(conversation.unread > 0 ? .cHeadline : .cBody).lineLimit(1)
                    if conversation.priority == true { Image(systemName: "star.fill").font(.caption).foregroundStyle(.yellow).accessibilityLabel("Priority") }
                    if conversation.muted { Image(systemName: "bell.slash.fill").font(.caption).foregroundStyle(.secondary).accessibilityLabel("Muted") }
                    Spacer(minLength: 6)
                    Text(Format.relative(conversation.lastMessageAt)).font(.cCaption).foregroundStyle(.secondary).fixedSize()
                }
                HStack {
                    if let ticket = conversation.ticket { Text(ticket.code).font(.cFootnote).foregroundStyle(Color.clusterAccent) }
                    Text(conversation.preview?.nonEmpty ?? (conversation.basic ? "Text only" : "No messages yet"))
                        .font(.cFootnote).foregroundStyle(.secondary).lineLimit(2)
                    Spacer(minLength: 6)
                    CountBadge(count: conversation.unread, color: conversation.muted ? .secondary : .clusterAccent)
                }
            }
        }
        .padding(.vertical, 2)
    }
}

/// A person's picture, or for a group a symbol in the group's color.
struct ConversationAvatar: View {
    let conversation: ChatConversation
    var size: CGFloat = 40

    var body: some View {
        if conversation.isGroup || conversation.people.count != 1 {
            Image(systemName: conversation.kind == "outside" ? (conversation.ticket?.kind == "contact" ? "envelope.fill" : "bubble.left.fill") : conversation.space?.kind == "project" ? "square.stack.3d.up.fill" : "person.3.fill")
                .font(.system(size: size * 0.36, weight: .semibold))
                .foregroundStyle(Color(hex: conversation.color) ?? .clusterAccent)
                .frame(width: size, height: size)
                // A rounded square, like every avatar in Cluster.
                .background((Color(hex: conversation.color) ?? .clusterAccent).opacity(0.18), in: RoundedRectangle(cornerRadius: size * 0.26, style: .continuous))
                .accessibilityHidden(true)
        } else {
            Avatar(name: conversation.people[0].name, url: conversation.people[0].avatarUrl, size: size)
        }
    }
}

/// Pick one person for a direct message, or several (with a name) for a group.
struct NewConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let started: (String, String) -> Void
    @State private var query = ""
    @State private var picked: [ChatPeople.Entry] = []
    @State private var title = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/chat/people", as: ChatPeople.self).people }) { people, _ in
                let shown = query.nonEmpty.map { term in people.filter { "\($0.name) \($0.username ?? "")".localizedCaseInsensitiveContains(term) } } ?? people
                List {
                    if !picked.isEmpty {
                        Section {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    ForEach(picked) { person in
                                        Button { picked.removeAll { $0.id == person.id } } label: {
                                            Label(person.name, systemImage: "xmark").labelStyle(TrailingIconLabel())
                                        }
                                        .font(.cCaption)
                                        .glassButton()
                                        .controlSize(.small)
                                    }
                                }
                            }
                            if picked.count > 1 { TextField("Group name (optional)", text: $title) }
                        } footer: {
                            if picked.contains(where: { $0.type != nil }) { Text("Chats with clients and contractors are text only.") }
                        }
                    }
                    if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                    Section {
                        if shown.isEmpty { EmptyNote(text: "No one matches") }
                        ForEach(shown) { person in
                            let chosen = picked.contains { $0.id == person.id }
                            Button {
                                if chosen { picked.removeAll { $0.id == person.id } } else { picked.append(person) }
                            } label: {
                                HStack(spacing: 12) {
                                    Avatar(name: person.name, url: person.avatarUrl, size: 34)
                                    VStack(alignment: .leading, spacing: 1) {
                                        Text(person.name).font(.cBody)
                                        if let username = person.username { Text("@\(username)").font(.cCaption).foregroundStyle(.secondary) }
                                    }
                                    Spacer()
                                    if let type = person.type { Pill(text: type == "client" ? "Client" : "Contractor", color: .secondary) }
                                    Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
                                        .foregroundStyle(chosen ? Color.clusterAccent : Color.secondary)
                                }
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                .searchable(text: $query, prompt: "Name or username")
            }
            .navigationTitle("New message")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button(picked.count > 1 ? "Start group" : "Start") { start() }.disabled(picked.isEmpty)
                    }
                }
            }
        }
    }

    private func start() {
        busy = true
        error = nil
        Task {
            do {
                struct Created: Decodable { let id: String }
                var body: [String: Any] = ["userIds": picked.map(\.id)]
                if picked.count > 1, let name = title.nonEmpty { body["title"] = name }
                let created = try await model.client.call("POST", "/api/chat/conversations", body, as: Created.self)
                let name = picked.count > 1 ? (title.nonEmpty ?? picked.map(\.name).joined(separator: ", ")) : picked[0].name
                dismiss()
                started(created.id, name)
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }
}

private struct TrailingIconLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) { configuration.title; configuration.icon.imageScale(.small) }
    }
}

private struct ChannelRow: View {
    let title: String
    let icon: String
    let detail: String?
    let badge: Int
    var body: some View {
        HStack(spacing: 12) {
            // The same 40pt as a conversation's avatar, so titles line up down the list.
            Image(systemName: icon)
                .font(.body)
                .foregroundStyle(Color.clusterAccent)
                .frame(width: 40, height: 40)
                .background(Color.clusterAccent.opacity(0.15), in: RoundedRectangle(cornerRadius: 40 * 0.26, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.cHeadline)
                if let detail { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer()
            CountBadge(count: badge)
        }
        .padding(.vertical, 2)
    }
}

struct AnnouncementsView: View {
    @Environment(AppModel.self) private var model
    @State private var composing = false
    @State private var marked = Set<String>()

    var body: some View {
        Loader(load: { try await model.client.get("/api/announcements", as: AnnouncementFeed.self) }) { feed, reload in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    if feed.announcements.isEmpty { EmptyNote(text: "No announcements yet").padding(.top, 80) }
                    ForEach(Array(feed.announcements.reversed())) { item in
                        AnnouncementBubble(item: item, manager: feed.manager) {
                            guard let delivery = item.deliveryId else { return }
                            try? await model.client.call("POST", "/api/notifications/acknowledge", ["ids": [delivery], "acknowledged": true])
                            await reload()
                        }
                    }
                }
                .padding()
            }
            .defaultScrollAnchor(.bottom)
            .task(id: feed.unread.map(\.id)) { await markRead(feed) }
            .toolbar {
                if feed.manager {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button { composing = true } label: { Image(systemName: "square.and.pencil") }
                            .accessibilityLabel("New announcement")
                    }
                }
            }
            .sheet(isPresented: $composing) {
                ComposeAnnouncementView { await reload() }
            }
        }
        .navigationTitle("Announcements")
        .navigationBarTitleDisplayMode(.inline)
    }

    /// Opening the channel reads it, like the web app.
    private func markRead(_ feed: AnnouncementFeed) async {
        let ids = feed.unread.compactMap(\.deliveryId).filter { !marked.contains($0) }
        guard !ids.isEmpty else { return }
        marked.formUnion(ids)
        try? await model.client.call("POST", "/api/notifications/read", ["ids": ids, "read": true])
    }
}

private struct AnnouncementBubble: View {
    let item: Announcement
    let manager: Bool
    let acknowledge: () async -> Void
    @State private var busy = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Avatar(name: item.author?.name ?? "Studio", url: item.author?.avatarUrl, size: 32)
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(item.author?.name ?? "Studio").font(.cFootnote.weight(.semibold)).foregroundStyle(.secondary).lineLimit(1)
                    Text(Format.relative(item.publishedAt)).font(.cFootnote).foregroundStyle(.tertiary).fixedSize()
                }
                VStack(alignment: .leading, spacing: 6) {
                    // Tags above the title, so the name line never squeezes.
                    if item.priority == "high" || item.priority == "urgent" || item.bannerActive == true {
                        HStack(spacing: 6) {
                            if item.priority == "high" || item.priority == "urgent" {
                                Pill(text: item.priority == "urgent" ? "Urgent" : "Important", color: Priority.color(item.priority))
                            }
                            if item.bannerActive == true { Pill(text: "On Home") }
                        }
                    }
                    Text(item.title).font(.cHeadline)
                    Text(Format.markdown(item.body)).font(.cBody)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color(.secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                if item.needsAcknowledgement {
                    Button {
                        busy = true
                        Task { await acknowledge(); busy = false }
                    } label: {
                        Label("Acknowledge", systemImage: "checkmark.seal")
                    }
                    .glassButton(prominent: true)
                    .controlSize(.small)
                    .disabled(busy)
                } else if item.requiresAcknowledgement, item.acknowledgedAt != nil {
                    Label("Acknowledged", systemImage: "checkmark.seal.fill").font(.cCaption).foregroundStyle(.secondary)
                }
                if manager, let reach = item.reach, reach.delivered > 0 {
                    Text("Read by \(reach.read) of \(reach.delivered)" + (item.requiresAcknowledgement ? " · \(reach.acknowledged) acknowledged" : ""))
                        .font(.cCaption)
                        .foregroundStyle(.secondary)
                }
            }
        }
    }
}

struct ComposeAnnouncementView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let posted: () async -> Void

    @State private var title = ""
    @State private var message = ""
    @State private var priority = "normal"
    @State private var requireAck = false
    @State private var channels: Set<String> = ["studio"]
    @State private var onHome = false
    @State private var homeUntilEnabled = false
    @State private var homeUntil = Date.now.addingTimeInterval(86_400)
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Title", text: $title).font(.cHeadline)
                    TextField("Message", text: $message, axis: .vertical).lineLimit(4...12)
                }
                Section("Post to") {
                    ForEach([("studio", "Studio"), ("client", "Clients"), ("player", "Players")], id: \.0) { channel in
                        Toggle(channel.1, isOn: Binding(get: { channels.contains(channel.0) }, set: { on in
                            if on { channels.insert(channel.0) } else if channels.count > 1 { channels.remove(channel.0) }
                        }))
                    }
                }
                Section {
                    Picker("Priority", selection: $priority) {
                        Text("Normal").tag("normal")
                        Text("Important").tag("high")
                        Text("Urgent").tag("urgent")
                    }
                    Toggle("Require acknowledgement", isOn: $requireAck)
                    Toggle("Show on Home", isOn: $onHome)
                    if onHome {
                        Toggle("Until", isOn: $homeUntilEnabled)
                        if homeUntilEnabled { DatePicker("Ends", selection: $homeUntil, in: Date.now...) }
                    }
                } footer: {
                    if let error { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("New announcement")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if busy { ProgressView() } else {
                        Button("Post") { post() }.disabled(title.nonEmpty == nil || message.nonEmpty == nil)
                    }
                }
            }
        }
    }

    private func post() {
        guard let title = title.nonEmpty, let body = message.nonEmpty else { return }
        busy = true
        error = nil
        Task {
            do {
                struct Created: Decodable { let id: String }
                let payload: [String: Any] = [
                    "createIntentId": UUID().uuidString.lowercased(),
                    "title": title, "body": body, "priority": priority,
                    "requiresAcknowledgement": requireAck, "discordDeliveryRequested": false,
                    "audience": ["mode": "all", "targets": [String]()] as [String: Any],
                    "channels": ["studio", "client", "player"].filter(channels.contains),
                    "homeBanner": onHome,
                    "bannerEndsAt": onHome && homeUntilEnabled ? ClusterDate.string(homeUntil) as Any : NSNull() as Any,
                ]
                let created = try await model.client.call("POST", "/api/studio-systems/announcements", payload, as: Created.self)
                try await model.client.call("POST", "/api/studio-systems/announcements/\(created.id)/publish")
                await posted()
                dismiss()
            } catch {
                self.error = error.localizedDescription
            }
            busy = false
        }
    }
}
