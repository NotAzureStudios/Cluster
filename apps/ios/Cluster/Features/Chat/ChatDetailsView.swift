import QuickLook
import SwiftUI

/// Everything around one chat: its note, who's in it, what was kept, its files, your own settings and what it does by itself.
struct ChatDetailsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let conversation: ChatConversation
    let changed: () async -> Void
    let jump: (String) -> Void

    @State private var details: ChatDetails?
    @State private var error: String?
    @State private var note = ""
    @State private var editingNote = false
    @State private var adding = false
    @State private var leaving: ChatPerson?
    // Set from the conversation before the first render, so opening the sheet saves nothing.
    @State private var mute: String
    @State private var receipts: String
    @State private var typing: String
    @State private var priority: Bool
    @State private var name: String

    init(conversation: ChatConversation, changed: @escaping () async -> Void, jump: @escaping (String) -> Void) {
        self.conversation = conversation
        self.changed = changed
        self.jump = jump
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
    private var path: String { "/api/chat/conversations/\(conversation.id)" }
    /// People can be added to groups and to chats with someone outside; a project's or team's chat follows its members.
    private var open: Bool { ["group", "outside"].contains(conversation.kind) && !conversation.basic }

    var body: some View {
        NavigationStack {
            Form {
                if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
                if !conversation.basic { noteSection }
                if let details, !conversation.basic { keptSection(details) }
                mine
                if conversation.isNamedGroup && !conversation.basic {
                    Section("Group") {
                        TextField("Group name", text: $name).onSubmit { rename() }
                        if name != conversation.title { Button("Save name") { rename() } }
                    }
                }
                peopleSection
            }
            .navigationTitle(conversation.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .clusterRoutes()
            .sheet(isPresented: $adding) {
                AddPeopleView(skip: Set((details?.people ?? conversation.people).map(\.id)), studioOnly: conversation.kind == "outside") { ids in
                    run { try await model.client.call("POST", "\(path)/people", ["userIds": ids]) }
                }
            }
            .sheet(isPresented: $editingNote) {
                TextSheet(title: "Note at the top", prompt: "Everyone here sees it", text: note) { text in patch(["note": text.nonEmpty ?? NSNull() as Any]) }
            }
            .confirmationDialog(leaving?.id == model.user?.id ? "Leave this chat? Someone has to add you back." : "Remove \(leaving?.name ?? "them")? They stop seeing new messages.",
                                isPresented: Binding(get: { leaving != nil }, set: { if !$0 { leaving = nil } }), titleVisibility: .visible, presenting: leaving) { person in
                Button(person.id == model.user?.id ? "Leave" : "Remove", role: .destructive) {
                    run { try await model.client.call("DELETE", "\(path)/people/\(person.id)") }
                    if person.id == model.user?.id { dismiss() }
                }
            }
        }
        .task { await load() }
    }

    // MARK: Sections

    private var noteSection: some View {
        Section {
            Button { note = details?.note?.text ?? ""; editingNote = true } label: {
                Label {
                    if let note = details?.note {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(note.text).foregroundStyle(Color.primary)
                            Text([note.by, Format.relative(note.at)].compactMap { $0?.nonEmpty }.joined(separator: " · ")).font(.cCaption).foregroundStyle(Color.secondary)
                        }
                    } else {
                        Text("Add a note everyone sees")
                    }
                } icon: { Image(systemName: "pin.fill") }
            }
        }
    }

    private func keptSection(_ details: ChatDetails) -> some View {
        Section {
            NavigationLink { KeptMessagesView(messages: details.kept, jump: go) } label: { row("Pinned and decided", "checkmark.seal", details.kept.count) }
                .disabled(details.kept.isEmpty)
            NavigationLink { ChatFilesView(files: details.files, jump: go) } label: { row("Files", "folder", details.files.count) }
                .disabled(details.files.isEmpty)
            NavigationLink { ChatSearchView(conversationId: conversation.id) { found in go(found.threadId ?? found.id) } } label: { Label("Search", systemImage: "magnifyingglass") }
            if !details.scheduled.isEmpty {
                NavigationLink { ScheduledMessagesView(messages: details.scheduled) { await load() } } label: { row("Waiting to send", "clock", details.scheduled.count) }
            }
            if details.canManage && conversation.kind != "outside" {
                NavigationLink { ChatSetupView(details: details, isAdmin: model.user?.isAdmin == true) { await load(); await changed() } } label: { Label("Set up", systemImage: "slider.horizontal.3") }
            }
        }
    }

    private func row(_ title: String, _ icon: String, _ count: Int) -> some View {
        HStack { Label(title, systemImage: icon); Spacer(); Text("\(count)").foregroundStyle(.secondary) }
    }

    @ViewBuilder private var mine: some View {
        Section {
            Picker("Mute", selection: $mute) {
                ForEach(Self.mutes, id: \.0) { Text($0.1).tag($0.0) }
                if mute == "custom" { Text("Until \(conversation.settings?.mutedUntil?.formatted(date: .abbreviated, time: .shortened) ?? "later")").tag("custom") }
            }
            .onChange(of: mute) { _, value in save(["mutedUntil": muteUntil(value)]) }
            if !conversation.basic {
                Picker("Read receipts", selection: $receipts) { choices }
                    .onChange(of: receipts) { _, value in save(["readReceipts": setting(value)]) }
                Picker("Typing", selection: $typing) { choices }
                    .onChange(of: typing) { _, value in save(["typing": setting(value)]) }
            }
            if !conversation.isGroup, let person = conversation.people.first {
                Toggle("Priority person", isOn: $priority)
                    .onChange(of: priority) { _, value in Task { await setPriority(person.id, value) } }
            }
        } footer: {
            Text("Important messages, and messages from your priority people, still reach you when it's muted.")
        }
    }

    private var peopleSection: some View {
        Section("People") {
            if open { Button("Add someone", systemImage: "person.badge.plus") { adding = true } }
            ForEach(details?.people ?? conversation.people) { person in
                NavigationLink(value: Route.person(id: person.id)) {
                    HStack {
                        Avatar(name: person.name, url: person.avatarUrl, size: 28)
                        Text(person.name)
                        if person.external == true { Pill(text: "Outside", color: .secondary) }
                    }
                }
                .swipeActions {
                    if open && person.id != model.user?.id && (details?.canRemove == true || conversation.kind == "outside") {
                        Button("Remove", role: .destructive) { leaving = person }
                    }
                }
            }
            if open, let me = details?.people.first(where: { $0.id == model.user?.id }) {
                Button("Leave chat", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) { leaving = me }
            }
        }
    }

    @ViewBuilder private var choices: some View {
        Text("Default").tag("default")
        Text("On").tag("on")
        Text("Off").tag("off")
    }

    // MARK: Changes

    private func go(_ messageId: String) { dismiss(); jump(messageId) }

    private func load() async {
        guard !conversation.basic else { return }
        do { details = try await model.client.get("\(path)/details", as: ChatDetails.self) } catch { self.error = error.localizedDescription }
    }

    private func run(_ work: @escaping () async throws -> Void) {
        Task {
            do { try await work(); error = nil } catch { self.error = error.localizedDescription }
            await load()
            await changed()
        }
    }

    private func patch(_ body: [String: Any]) { run { try await model.client.call("PATCH", path, body) } }
    private func rename() { if name != conversation.title { patch(["title": name.trimmingCharacters(in: .whitespaces)]) } }
    private func setting(_ value: String) -> Any { value == "default" ? NSNull() : value == "on" }

    private func muteUntil(_ value: String) -> Any {
        if value == "forever" { return "9999-12-31T00:00:00.000Z" }
        guard let seconds = Self.mutes.first(where: { $0.0 == value })?.2 else { return NSNull() }
        return ClusterDate.string(Date.now.addingTimeInterval(seconds))
    }

    private func save(_ body: [String: Any]) {
        if body["mutedUntil"] != nil && mute == "custom" { return }
        Task {
            do { try await model.client.call("PATCH", "\(path)/settings", body); error = nil } catch { self.error = "That setting didn't save." }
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
}

/// Reads one preference value whatever its JSON type; only string lists are used.
struct AnyDecodable: Decodable {
    let strings: [String]?
    init(from decoder: Decoder) throws {
        strings = try? decoder.singleValueContainer().decode([String].self)
    }
}

/// One line of a message somewhere else: who, when and what.
struct MessageLine: View {
    let author: String
    let at: Date?
    let text: String
    var icon: String? = nil
    var place: String? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
                if let icon { Image(systemName: icon).font(.system(size: 10)).foregroundStyle(Color.clusterAccent) }
                Text(author).font(.cCaption).bold()
                if let place { Text(place).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
                Spacer(minLength: 6)
                Text(Format.relative(at)).font(.cCaption).foregroundStyle(.secondary)
            }
            Text(text).font(.cCallout).lineLimit(3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

private struct KeptMessagesView: View {
    let messages: [ChatMessage]
    let jump: (String) -> Void

    var body: some View {
        List(messages) { message in
            Button { jump(message.threadId ?? message.id) } label: {
                MessageLine(author: message.author.name, at: message.createdAt, text: message.body.nonEmpty ?? message.attachments.first?.name ?? message.objects.first?.title ?? "Attachment",
                            icon: message.decided == nil ? "pin.fill" : "checkmark.seal.fill")
            }
            .buttonStyle(.plain)
        }
        .navigationTitle("Pinned and decided")
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct ChatFilesView: View {
    @Environment(AppModel.self) private var model
    let files: [ChatDetails.File]
    let jump: (String) -> Void
    @State private var preview: URL?
    @State private var video: ChatVideo?
    @State private var error: String?

    var body: some View {
        List {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            ForEach(files) { file in
                Button { open(file) } label: {
                    HStack(spacing: 12) {
                        thumbnail(file)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.name).font(.cBody).lineLimit(1)
                            Text([file.by, Format.relative(file.at)].compactMap { $0?.nonEmpty }.joined(separator: " · ")).font(.cCaption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .swipeActions { Button("Show in chat", systemImage: "bubble.left") { jump(file.messageId) }.tint(.clusterAccent) }
                .contextMenu { Button("Show in chat", systemImage: "bubble.left") { jump(file.messageId) } }
            }
        }
        .navigationTitle("Files")
        .navigationBarTitleDisplayMode(.inline)
        .quickLookPreview($preview)
        .fullScreenCover(item: $video) { StreamingVideo(path: $0.id) }
    }

    @ViewBuilder private func thumbnail(_ file: ChatDetails.File) -> some View {
        Group {
            if file.type.hasPrefix("image/"), let api = model.api {
                AsyncImage(url: api.url(for: file.url)) { $0.resizable().scaledToFill() } placeholder: { Color(.tertiarySystemFill) }
            } else {
                Image(systemName: file.type.hasPrefix("video/") ? "film.fill" : "doc.fill").foregroundStyle(Color.clusterAccent)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.clusterAccent.opacity(0.14))
            }
        }
        .frame(width: 44, height: 44)
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    private func open(_ file: ChatDetails.File) {
        if file.type.hasPrefix("video/") { video = ChatVideo(id: file.url); return }
        Task {
            do { preview = try await model.client.download(file.url, fileName: file.name) } catch { self.error = error.localizedDescription }
        }
    }
}

private struct ScheduledMessagesView: View {
    @Environment(AppModel.self) private var model
    @State var messages: [ChatDetails.Scheduled]
    let changed: () async -> Void
    @State private var moving: ChatDetails.Scheduled?
    @State private var date = Date.now
    @State private var error: String?

    var body: some View {
        List {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            if messages.isEmpty { EmptyNote(text: "Nothing waiting") }
            ForEach(messages) { message in
                VStack(alignment: .leading, spacing: 3) {
                    Label(message.error ?? message.sendAt.formatted(date: .abbreviated, time: .shortened), systemImage: message.error == nil ? "clock" : "exclamationmark.triangle")
                        .font(.cCaption).foregroundStyle(message.error == nil ? Color.secondary : .orange)
                    Text(message.body).font(.cCallout).lineLimit(4)
                }
                .swipeActions {
                    Button("Don't send", role: .destructive) { Task { await cancel(message) } }
                    Button("Change time") { date = max(message.sendAt, .now); moving = message }
                }
                .contextMenu {
                    Button("Change time", systemImage: "clock") { date = max(message.sendAt, .now); moving = message }
                    Button("Don't send", systemImage: "trash", role: .destructive) { Task { await cancel(message) } }
                }
            }
        }
        .navigationTitle("Waiting to send")
        .navigationBarTitleDisplayMode(.inline)
        .sheet(item: $moving) { message in
            NavigationStack {
                Form { WhenPicker(date: $date) }
                    .navigationTitle("Send at")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) { Button("Cancel") { moving = nil } }
                        ToolbarItem(placement: .confirmationAction) { Button("Save") { Task { await move(message) } } }
                    }
            }
            .presentationDetents([.medium])
        }
    }

    private func cancel(_ message: ChatDetails.Scheduled) async {
        do {
            try await model.client.call("DELETE", "/api/chat/scheduled/\(message.id)")
            messages.removeAll { $0.id == message.id }
        } catch { self.error = error.localizedDescription }
        await changed()
    }

    private func move(_ message: ChatDetails.Scheduled) async {
        do {
            try await model.client.call("PATCH", "/api/chat/scheduled/\(message.id)", ["sendAt": ClusterDate.string(date)])
            messages = messages.map { $0.id == message.id ? ChatDetails.Scheduled(id: $0.id, body: $0.body, sendAt: date, error: nil) : $0 }.sorted { $0.sendAt < $1.sendAt }
        } catch { self.error = error.localizedDescription }
        moving = nil
        await changed()
    }
}

/// What a chat does by itself: a project's updates, a check-in, disappearing messages, Discord.
private struct ChatSetupView: View {
    @Environment(AppModel.self) private var model
    @State var details: ChatDetails
    let isAdmin: Bool
    let changed: () async -> Void

    private struct Channels: Decodable {
        struct Channel: Decodable, Identifiable { let id: String; let name: String; let group: String? }
        let connected: Bool
        let channels: [Channel]
    }
    private static let updates = [("build", "New builds"), ("review", "Videos to review"), ("bug", "Bugs and ideas from players"), ("card", "Cards that get done")]
    @State private var asking = false
    @State private var checkIn = ChatCheckIn(question: "", days: [1, 2, 3, 4, 5], time: "10:00", tz: TimeZone.current.identifier)
    @State private var channels: Channels?
    @State private var error: String?

    private var path: String { "/api/chat/conversations/\(details.id)" }

    var body: some View {
        Form {
            if let error { Text(error).font(.cFootnote).foregroundStyle(.red) }
            if details.space?.kind == "project" {
                Section("Updates from the project") {
                    ForEach(Self.updates, id: \.0) { key, label in
                        Toggle(label, isOn: Binding(get: { details.updates?.contains(key) == true }, set: { on in
                            patch(["updates": (details.updates ?? []).filter { $0 != key } + (on ? [key] : [])])
                        }))
                    }
                }
            }
            Section("Check-in") {
                Toggle("Ask everyone a question", isOn: Binding(get: { details.checkIn != nil || asking }, set: { on in
                    asking = on
                    if !on && details.checkIn != nil { patch(["checkIn": NSNull()]) }
                }))
                if details.checkIn != nil || asking { checkInFields }
            }
            Section {
                Picker("Messages disappear", selection: Binding(get: { details.expireDays ?? 0 }, set: { patch(["expireDays": $0 == 0 ? NSNull() : $0 as Any]) })) {
                    Text("Never").tag(0)
                    ForEach([1, 7, 30, 90], id: \.self) { Text($0 == 1 ? "After a day" : "After \($0) days").tag($0) }
                    if let days = details.expireDays, ![1, 7, 30, 90].contains(days) { Text("After \(days) days").tag(days) }
                }
            } footer: { Text("Everyone here is told when this changes.") }
            if isAdmin && ["group", "space"].contains(details.kind) { discord }
        }
        .navigationTitle("Set up")
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { if let set = details.checkIn { checkIn = set } }
        .task {
            if isAdmin, details.discord == nil { channels = try? await model.client.get("/api/chat/discord/channels", as: Channels.self) }
        }
    }

    @ViewBuilder private var checkInFields: some View {
        TextField("What are you working on today?", text: $checkIn.question, axis: .vertical)
        HStack(spacing: 5) {
            ForEach(0..<7, id: \.self) { day in
                let on = checkIn.days.contains(day)
                Button { checkIn.days = on ? checkIn.days.filter { $0 != day } : (checkIn.days + [day]).sorted() } label: {
                    Text(Calendar.current.veryShortWeekdaySymbols[day]).font(.cFootnote).bold()
                        .frame(maxWidth: .infinity, minHeight: 36)
                        .foregroundStyle(on ? Color.black : Color.primary)
                        .background(on ? Color.clusterAccent : Color(.tertiarySystemFill), in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Calendar.current.weekdaySymbols[day])
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        DatePicker("At", selection: Binding(get: { Self.clock(checkIn.time) }, set: { checkIn.time = Self.text($0) }), displayedComponents: .hourAndMinute)
        if checkIn != details.checkIn {
            Button("Save") { patch(["checkIn": ["question": checkIn.question.trimmingCharacters(in: .whitespacesAndNewlines), "days": checkIn.days, "time": checkIn.time, "tz": checkIn.tz] as [String: Any]]) }
                .disabled(checkIn.question.trimmingCharacters(in: .whitespacesAndNewlines).count < 3 || checkIn.days.isEmpty)
        }
    }

    private var discord: some View {
        Section {
            if let linked = details.discord {
                // Borderless, so only the button unlinks: in a Form a plain button takes the whole row.
                HStack { Label("#\(linked.name ?? "channel")", systemImage: "link"); Spacer(); Button("Unlink", role: .destructive) { link(nil) }.buttonStyle(.borderless) }
                if let problem = linked.error { Text(problem).font(.cFootnote).foregroundStyle(.orange) }
            } else if let channels {
                if channels.connected {
                    Picker("Channel", selection: Binding(get: { "" }, set: { if !$0.isEmpty { link($0) } })) {
                        Text("Not linked").tag("")
                        ForEach(channels.channels) { Text("#\($0.name)\($0.group.map { " (\($0))" } ?? "")").tag($0.id) }
                    }
                } else {
                    Text("Connect the Discord bot in Settings first.").font(.cFootnote).foregroundStyle(.secondary)
                }
            }
        } header: { Text("Discord") } footer: { Text("Messages show in both places.") }
    }

    private static func clock(_ time: String) -> Date {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 10, minute: parts.last ?? 0, second: 0, of: .now) ?? .now
    }
    private static func text(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }

    private func link(_ channel: String?) { run { try await model.client.call("PUT", "\(path)/discord", ["channelId": channel ?? NSNull() as Any]) } }
    private func patch(_ body: [String: Any]) { run { try await model.client.call("PATCH", path, body) } }

    private func run(_ work: @escaping () async throws -> Void) {
        Task {
            do { try await work(); error = nil; asking = false } catch { self.error = error.localizedDescription }
            if let fresh = try? await model.client.get("\(path)/details", as: ChatDetails.self) { details = fresh }
            await changed()
        }
    }
}

private struct AddPeopleView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let skip: Set<String>
    let studioOnly: Bool
    let add: ([String]) -> Void
    @State private var query = ""
    @State private var picked = Set<String>()

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/chat/people", as: ChatPeople.self).people }) { people, _ in
                let shown = people.filter { person in
                    !skip.contains(person.id) && !(studioOnly && person.type != nil) && (query.nonEmpty.map { "\(person.name) \(person.username ?? "")".localizedCaseInsensitiveContains($0) } ?? true)
                }
                List {
                    if shown.isEmpty { EmptyNote(text: "No one to add") }
                    ForEach(shown) { person in
                        let on = picked.contains(person.id)
                        Button { if on { picked.remove(person.id) } else { picked.insert(person.id) } } label: {
                            HStack(spacing: 12) {
                                Avatar(name: person.name, url: person.avatarUrl, size: 32)
                                Text(person.name)
                                Spacer()
                                if let type = person.type { Pill(text: type == "client" ? "Client" : "Contractor", color: .secondary) }
                                Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Color.clusterAccent : Color.secondary)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                .searchable(text: $query, prompt: "Name or username")
            }
            .navigationTitle("Add people")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) { Button("Add") { add(Array(picked)); dismiss() }.disabled(picked.isEmpty) }
            }
        }
    }
}

// MARK: Catch up

/// What someone missed, sorted from the messages themselves.
struct CatchUpView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let conversationId: String
    let since: Date?
    let jump: (String) -> Void
    @State private var days = 0

    var body: some View {
        NavigationStack {
            Loader(load: load) { value, _ in
                List {
                    Section {
                        Picker("Since", selection: $days) {
                            Text("New").tag(0)
                            Text("Day").tag(1)
                            Text("Week").tag(7)
                        }
                        .pickerStyle(.segmented)
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets())
                    }
                    if value.total == 0 && value.updates.isEmpty {
                        EmptyNote(text: "Nothing new")
                    } else {
                        HStack(spacing: 6) {
                            HStack(spacing: -8) { ForEach(value.people.prefix(5)) { Avatar(name: $0.name, url: $0.avatarUrl, size: 26) } }
                            Text("\(value.total) \(value.total == 1 ? "message" : "messages") from \(value.people.count == 1 ? value.people[0].name : "\(value.people.count) people")").font(.cFootnote)
                        }
                        .accessibilityElement(children: .combine)
                    }
                    section("For you", value.forYou)
                    section("Decided", value.decisions)
                    section("Unanswered questions", value.questions)
                    section("Open polls", value.polls)
                    section("In the project", value.updates)
                    if !value.files.isEmpty {
                        Section("Files") { ForEach(value.files) { file in Button(file.name, systemImage: "doc") { go(file.messageId) } } }
                    }
                    if !value.links.isEmpty {
                        Section("Links") {
                            ForEach(value.links, id: \.self) { link in
                                if let url = URL(string: link) { Link(link.replacingOccurrences(of: "^https?://", with: "", options: .regularExpression), destination: url).lineLimit(1) }
                            }
                        }
                    }
                }
            }
            .id(days)
            .listSectionSpacing(.compact)
            .navigationTitle("Catch up")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .presentationDetents([.medium, .large])
    }

    @ViewBuilder private func section(_ title: String, _ items: [ChatCatchUp.Item]) -> some View {
        if !items.isEmpty {
            Section(title) {
                ForEach(items) { item in
                    Button { go(item.threadId ?? item.id) } label: { MessageLine(author: item.author.name, at: item.at, text: item.text) }.buttonStyle(.plain)
                }
            }
        }
    }

    private func go(_ id: String) { dismiss(); jump(id) }

    private func load() async throws -> ChatCatchUp {
        let from = days == 0 ? since : Date.now.addingTimeInterval(Double(-days) * 86_400)
        let query = from.map { "?since=" + (ClusterDate.string($0).addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "") } ?? ""
        return try await model.client.get("/api/chat/conversations/\(conversationId)/catch-up\(query)", as: ChatCatchUp.self)
    }
}

// MARK: Search and reminders

/// Messages in one chat, or in every chat you're in.
struct ChatSearchView: View {
    @Environment(AppModel.self) private var model
    var conversationId: String?
    let open: (ChatFound) -> Void
    @State private var query = ""
    @State private var has = ""
    @State private var found: [ChatFound]?

    private struct Page: Decodable { let results: [ChatFound] }

    var body: some View {
        List {
            Picker("Only", selection: $has) {
                Text("All").tag("")
                Text("Files").tag("file")
                Text("Links").tag("link")
                Text("Polls").tag("poll")
                Text("Decided").tag("decision")
            }
            .pickerStyle(.segmented)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets())
            if let found, found.isEmpty { EmptyNote(text: "No matches") }
            ForEach(found ?? []) { row in
                Button { open(row) } label: {
                    MessageLine(author: row.author.name, at: row.createdAt, text: row.text, place: conversationId != nil || row.conversation == row.author.name ? nil : row.conversation)
                }
                .buttonStyle(.plain)
            }
        }
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: conversationId == nil ? "In every chat" : "In this chat")
        .task(id: "\(has) \(query)") { await search() }
        .navigationTitle("Search")
        .navigationBarTitleDisplayMode(.inline)
    }

    private func search() async {
        let term = query.trimmingCharacters(in: .whitespaces)
        guard term.count >= 2 || !has.isEmpty else { found = nil; return }
        try? await Task.sleep(for: .milliseconds(250))
        guard !Task.isCancelled else { return }
        var path = "/api/chat/search?q=\(term.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")"
        if !has.isEmpty { path += "&has=\(has)" }
        if let conversationId { path += "&conversationId=\(conversationId)" }
        let results = (try? await model.client.get(path, as: Page.self).results) ?? []
        if !Task.isCancelled { found = results }
    }
}

struct ChatRemindersView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let open: (ChatReminder) -> Void

    private struct Page: Decodable { let reminders: [ChatReminder] }

    var body: some View {
        NavigationStack {
            Loader(load: { try await model.client.get("/api/chat/reminders", as: Page.self).reminders }) { reminders, reload in
                List {
                    if reminders.isEmpty { EmptyNote(text: "Hold a message and choose Remind me") }
                    ForEach(reminders) { reminder in
                        Button { dismiss(); open(reminder) } label: {
                            VStack(alignment: .leading, spacing: 3) {
                                Label(reminder.at.formatted(date: .abbreviated, time: .shortened), systemImage: "clock").font(.cCaption).foregroundStyle(Color.clusterAccent)
                                Text("\(reminder.author): \(reminder.text)").font(.cCallout).lineLimit(2)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .swipeActions {
                            Button("Remove", role: .destructive) {
                                Task { try? await model.client.call("DELETE", "/api/chat/reminders/\(reminder.id)"); await reload() }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Reminders")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

/// A few lines of text to change, with Save.
struct TextSheet: View {
    @Environment(\.dismiss) private var dismiss
    let title: String
    let prompt: String
    @State var text: String
    let save: (String) -> Void
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            Form { TextField(prompt, text: $text, axis: .vertical).lineLimit(5...14).focused($focused) }
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Save") { save(text); dismiss() } }
                }
                .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }
}
