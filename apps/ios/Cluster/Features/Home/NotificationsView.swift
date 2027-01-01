import SwiftUI

/// Notifications, with what can be done about each one on it. Layout and order are
/// the person's own, the same as on the web.
struct NotificationsView: View {
    @Environment(AppModel.self) private var model
    @State private var filter = "all"
    @State private var writing: Writing?
    @State private var words = ""
    @State private var later: NotificationItem?
    @State private var problem: String?

    struct Writing { let item: NotificationItem; let action: NotificationAction }

    static let filters = [("all", "All"), ("unread", "Unread"), ("needs", "Needs you"), ("messages", "Messages"), ("following", "Following"), ("studio", "Studio"), ("system", "System"), ("snoozed", "Snoozed")]

    var body: some View {
        Loader(key: filter, load: { try await model.client.get("/api/notifications/feed?limit=60&filter=\(filter)&tz=\(TimeZone.current.identifier)", as: NotificationFeed.self) }) { feed, reload in
            list(feed, reload)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) { menu(feed, reload) }
            }
            .alert(writing?.action.label ?? "", isPresented: Binding(get: { writing != nil }, set: { if !$0 { writing = nil } }), presenting: writing) { entry in
                TextField(entry.action.input?.placeholder ?? "", text: $words)
                Button(entry.action.id == "reply" ? "Send" : entry.action.label) { let text = words; Task { await run(entry.item, entry.action, text, reload) } }
                Button("Cancel", role: .cancel) {}
            } message: { entry in Text(entry.item.quote ?? entry.item.title) }
            .confirmationDialog("Remind me", isPresented: Binding(get: { later != nil }, set: { if !$0 { later = nil } }), titleVisibility: .visible, presenting: later) { item in
                ForEach(SnoozeTime.choices()) { time in
                    Button(time.label) { change("snooze", ["ids": item.ids, "until": ClusterDate.string(time.at)], reload) }
                }
            }
        }
        .navigationTitle(Self.filters.first { $0.0 == filter && filter != "all" }?.1 ?? "Notifications")
        .navigationBarTitleDisplayMode(.inline)
        .alert("That didn't go through", isPresented: Binding(get: { problem != nil }, set: { if !$0 { problem = nil } })) {} message: { Text(problem ?? "") }
    }

    // MARK: Rows

    private func list(_ feed: NotificationFeed, _ reload: @escaping () async -> Void) -> some View {
        List {
            if let until = feed.pausedUntil {
                HStack {
                    Label("Paused until \(until.formatted(date: .abbreviated, time: .shortened))", systemImage: "bell.slash").font(.cFootnote)
                    Spacer()
                    Button("Resume") { save(["notificationsPausedUntil": NSNull()], reload) }.font(.cFootnote).buttonStyle(.borderless)
                }
            }
            if feed.sections.isEmpty { EmptyNote(text: filter == "needs" ? "Nothing needs you" : "All caught up") }
            ForEach(feed.sections) { section in
                Section(section.label) {
                    ForEach(section.items) { item in row(item, feed.layout, reload) }
                }
            }
        }
    }

    @ViewBuilder
    private func actionButtons(_ item: NotificationItem, _ buttons: [NotificationAction], _ reload: @escaping () async -> Void) -> some View {
        ForEach(buttons) { action in
            actionButton(action) {
                if action.input != nil { words = ""; writing = Writing(item: item, action: action) }
                else { Task { await run(item, action, nil, reload) } }
            }
        }
    }

    @ViewBuilder
    private func row(_ item: NotificationItem, _ layout: NotificationFeed.Layout, _ reload: @escaping () async -> Void) -> some View {
        let buttons = (item.actions ?? []).filter { $0.menu != true }
        VStack(alignment: .leading, spacing: 8) {
            opening(item, reload) { NotificationRow(item: item, compact: layout.style == "compact", quotes: layout.quotes) }
            if !buttons.isEmpty, item.snoozedUntil == nil || filter != "snoozed" {
                // In a row while they fit; stacked when there are too many for a phone.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { actionButtons(item, buttons, reload) }
                    VStack(alignment: .leading, spacing: 8) { actionButtons(item, buttons, reload) }
                }
                .padding(.leading, 44)
            }
        }
        .swipeActions(edge: .leading) {
            Button { change("read", ["ids": item.ids, "read": !item.read], reload) } label: { Label(item.read ? "Unread" : "Read", systemImage: item.read ? "circle.fill" : "checkmark.circle") }
                .tint(.clusterAccent)
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) { change("dismiss", ["ids": item.ids], reload) } label: { Label("Dismiss", systemImage: "xmark") }
            if filter == "snoozed" {
                Button { change("snooze", ["ids": item.ids, "until": NSNull()], reload) } label: { Label("Bring back", systemImage: "bell") }
            } else {
                Button { later = item } label: { Label("Later", systemImage: "clock") }.tint(.indigo)
            }
        }
        .contextMenu {
            Button("Remind me later", systemImage: "clock") { later = item }
            if item.waiting { Button("Mark dealt with", systemImage: "checkmark") { change("acknowledge", ["ids": [item.id], "acknowledged": true], reload) } }
            ForEach((item.actions ?? []).filter { $0.menu == true }) { action in
                Button(action.label, systemImage: action.id == "unfollow" ? "bell.slash" : "bell") { Task { await run(item, action, nil, reload) } }
            }
        }
    }

    @ViewBuilder
    private func actionButton(_ action: NotificationAction, press: @escaping () -> Void) -> some View {
        if action.tone == "primary" {
            Button(action.label, action: press).buttonStyle(.borderedProminent).controlSize(.small)
        } else {
            Button(action.label, action: press).buttonStyle(.bordered).controlSize(.small)
        }
    }

    @ViewBuilder
    private func opening<Row: View>(_ item: NotificationItem, _ reload: @escaping () async -> Void, @ViewBuilder label: () -> Row) -> some View {
        let content = label()
        let target = Self.route(item) ?? item.cardId.map { Route.card(id: $0) } ?? item.projectId.map { Route.project(id: $0, name: item.projectName ?? "Project") }
        if let target {
            RouteLink(value: target) { content }
                .simultaneousGesture(TapGesture().onEnded { if !item.read { change("read", ["ids": item.ids, "read": true], reload) } })
        } else {
            Button { if !item.read { change("read", ["ids": item.ids, "read": true], reload) } } label: { content }.buttonStyle(.plain)
        }
    }

    private func menu(_ feed: NotificationFeed, _ reload: @escaping () async -> Void) -> some View {
        let unread = feed.sections.flatMap(\.items).filter { !$0.read && !$0.waiting }.flatMap(\.ids)
        return Menu {
            Picker("Show", selection: $filter) { ForEach(Self.filters, id: \.0) { Text($0.1).tag($0.0) } }.pickerStyle(.menu)
            Picker("Size", selection: layout("style", feed.layout.style, reload)) { Text("Cards").tag("cards"); Text("Compact").tag("compact") }.pickerStyle(.menu)
            Picker("Order", selection: layout("order", feed.layout.order, reload)) { Text("Needs you first").tag("needs"); Text("Newest first").tag("time"); Text("By project").tag("project") }.pickerStyle(.menu)
            if feed.pausedUntil == nil {
                Menu("Pause", systemImage: "bell.slash") {
                    ForEach(SnoozeTime.choices()) { time in Button(time.label) { save(["notificationsPausedUntil": ClusterDate.string(time.at)], reload) } }
                }
            }
            Button("Mark all as read", systemImage: "checkmark.circle") { change("read", ["ids": unread, "read": true], reload) }.disabled(unread.isEmpty)
        } label: {
            Image(systemName: filter == "all" ? "ellipsis" : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityLabel("Filter and layout")
    }

    private func layout(_ key: String, _ value: String, _ reload: @escaping () async -> Void) -> Binding<String> {
        Binding(get: { value }, set: { save(["notificationLayout": [key: $0]], reload) })
    }

    // MARK: Changes

    private func attempt(_ reload: @escaping () async -> Void, _ work: @escaping () async throws -> Void) {
        Task {
            do { try await work() } catch { problem = error.localizedDescription }
            await reload()
        }
    }

    private func change(_ what: String, _ body: [String: Any], _ reload: @escaping () async -> Void) {
        guard (body["ids"] as? [String])?.isEmpty == false else { return }
        attempt(reload) { try await model.client.call("POST", "/api/notifications/\(what)", body) }
    }

    private func save(_ values: [String: Any], _ reload: @escaping () async -> Void) {
        attempt(reload) { try await savePreferences(model, values) }
    }

    private func run(_ item: NotificationItem, _ action: NotificationAction, _ text: String?, _ reload: @escaping () async -> Void) async {
        var body = (action.body ?? [:]).mapValues(\.value)
        if let input = action.input {
            let written = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard written.count >= max(1, input.min ?? 1) else {
                if let least = input.min, !written.isEmpty { problem = "At least \(least) characters." }
                return
            }
            body[input.field] = written
        }
        do {
            try await model.client.call(action.method, action.path, body.isEmpty ? nil : body)
            if action.finishes == true {
                try await model.client.call("POST", item.waiting ? "/api/notifications/acknowledge" : "/api/notifications/read", item.waiting ? ["ids": [item.id], "acknowledged": true] : ["ids": item.ids, "read": true])
            }
            UINotificationFeedbackGenerator().notificationOccurred(.success)
        } catch { problem = error.localizedDescription }
        await reload()
    }

    /// Chat mentions open the conversation; ticket updates open the ticket.
    static func route(_ item: NotificationItem) -> Route? {
        guard let id = item.entityId else { return nil }
        switch item.entityType {
        case "chat_conversation": return .conversation(id: id, title: item.person?.name ?? item.actor ?? "Chat")
        case "portal_request": return .ticket(id: id)
        case "studio_form": return .forms
        case "library": return .libraryItem(id: id)
        case "packet": return .packet(id: id, title: item.message ?? "Packet")
        default: return nil
        }
    }
}

/// When a notification can come back, soonest first.
struct SnoozeTime: Identifiable {
    let label: String
    let at: Date
    var id: String { label }

    static func choices(_ now: Date = .now, calendar: Calendar = .current) -> [SnoozeTime] {
        func at(_ days: Int, _ hour: Int) -> Date {
            calendar.date(bySettingHour: hour, minute: 0, second: 0, of: calendar.date(byAdding: .day, value: days, to: now) ?? now) ?? now
        }
        let monday = (9 - calendar.component(.weekday, from: now)) % 7
        var times = [SnoozeTime(label: "In an hour", at: now.addingTimeInterval(3600))]
        if calendar.component(.hour, from: now) < 16 { times.append(SnoozeTime(label: "This evening", at: at(0, 18))) }
        times.append(SnoozeTime(label: "Tomorrow morning", at: at(1, 9)))
        if monday != 1 { times.append(SnoozeTime(label: "Monday morning", at: at(monday == 0 ? 7 : monday, 9))) }
        return times
    }
}

private struct NotificationRow: View {
    let item: NotificationItem
    let compact: Bool
    let quotes: Bool
    @State private var expanded = false

    private var icon: String {
        if item.entityType == "chat_conversation" || ["comment", "mention"].contains(item.signal) { return "bubble.left.fill" }
        if ["approval", "review"].contains(item.signal) { return "checkmark" }
        switch item.tool ?? item.category {
        case "tickets": return "ticket.fill"
        case "boards", "work": return "cluster.board"
        case "whiteboards": return "cluster.whiteboard"
        case "builds", "delivery": return "shippingbox.fill"
        case "calendar", "scheduler", "schedule": return "calendar"
        case "library": return "doc.fill"
        case "review", "youtube": return "video.fill"
        case "system": return "gearshape.fill"
        default: return "bell.fill"
        }
    }
    private var tint: Color { item.priority == "critical" ? .red : item.priority == "high" ? .yellow : .clusterAccent }

    /// When, or when it's coming back, and where.
    private var context: String {
        var parts: [String] = []
        if let back = item.snoozedUntil { parts.append("Back \(back.formatted(.dateTime.weekday().hour().minute()))") } else { parts.append(Format.relative(item.createdAt)) }
        if let project = item.projectName?.nonEmpty { parts.append(project) }
        return parts.joined(separator: " · ")
    }

    /// Names in bold, so a list reads as who and what.
    private var title: AttributedString {
        var text = AttributedString(item.title)
        for name in [item.person?.name ?? item.actor, item.subject] {
            if let name = name?.nonEmpty, let range = text.range(of: name) { text[range].font = Font.cHeadline }
        }
        return text
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            face
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.cBody).foregroundStyle(item.read && !item.waiting ? .secondary : .primary).lineLimit(compact ? 1 : 3)
                if quotes, let quote = item.quote?.nonEmpty {
                    if compact { Text(quote).font(.cFootnote).foregroundStyle(.secondary).lineLimit(1) }
                    else {
                        Text(quote).font(.cFootnote).lineLimit(4)
                            .padding(.horizontal, 10).padding(.vertical, 7)
                            .background(Color.primary.opacity(0.07), in: UnevenRoundedRectangle(topLeadingRadius: 4, bottomLeadingRadius: 11, bottomTrailingRadius: 11, topTrailingRadius: 11))
                    }
                } else if let message = item.message?.nonEmpty, item.quote == nil {
                    Text(message).font(.cFootnote).foregroundStyle(.secondary).lineLimit(compact ? 1 : 3)
                }
                HStack(spacing: 5) {
                    Text(context)
                        .font(.cCaption).foregroundStyle(.tertiary)
                    if let stack = item.stack, !stack.isEmpty {
                        Button(expanded ? "Less" : "\(stack.count) more") { withAnimation { expanded.toggle() } }.font(.cCaption).buttonStyle(.borderless)
                    }
                }
                if expanded { ForEach(item.stack ?? []) { entry in Text(entry.message ?? item.title).font(.cFootnote).foregroundStyle(.secondary).lineLimit(1) } }
            }
            Spacer(minLength: 0)
            if !item.read { Circle().fill(Color.clusterAccent).frame(width: 8, height: 8).padding(.top, 6).accessibilityLabel("Unread") }
        }
        .padding(.vertical, compact ? 0 : 3)
        .contentShape(Rectangle())
    }

    @ViewBuilder private var face: some View {
        if let person = item.person {
            Avatar(name: person.name, url: person.avatarUrl, size: 32)
                .overlay(alignment: .bottomTrailing) {
                    Symbol(name: icon, size: 9).font(.system(size: 8, weight: .bold)).foregroundStyle(.black)
                        .frame(width: 16, height: 16).background(tint, in: RoundedRectangle(cornerRadius: 5)).offset(x: 4, y: 4)
                }
                .accessibilityHidden(true)
        } else {
            Symbol(name: icon, size: 16).font(.system(size: 14, weight: .semibold)).foregroundStyle(tint)
                .frame(width: 32, height: 32).background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 9)).accessibilityHidden(true)
        }
    }
}
