import SwiftUI

struct NotificationsView: View {
    @Environment(AppModel.self) private var model
    @State private var unreadOnly = false

    var body: some View {
        Loader(load: { try await model.client.get("/api/notifications?limit=60&includeRead=true", as: NotificationPage.self) }) { page, reload in
            let items = page.items.filter { !unreadOnly || !$0.read }
            List {
                if items.isEmpty { EmptyNote(text: unreadOnly ? "No unread notifications" : "No notifications") }
                ForEach(Self.days(items)) { day in
                    Section(day.title) {
                        ForEach(day.items) { item in
                            row(item, reload: reload)
                        }
                    }
                }
            }
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Menu {
                        Toggle("Unread only", isOn: $unreadOnly)
                        Button("Mark all as read", systemImage: "checkmark.circle") {
                            let ids = page.items.filter { !$0.read }.map(\.id)
                            Task { await mark(ids, reload: reload) }
                        }
                        .disabled(page.items.allSatisfy(\.read))
                    } label: {
                        Image(systemName: "ellipsis")
                    }
                }
            }
        }
        .navigationTitle("Notifications")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private func row(_ item: NotificationItem, reload: @escaping () async -> Void) -> some View {
        let content = NotificationRow(item: item)
        Group {
            if let route = Self.route(item) {
                NavigationLink(value: route) { content }
                    .simultaneousGesture(TapGesture().onEnded { if !item.read { Task { await mark([item.id], reload: reload) } } })
            } else if let card = item.cardId {
                NavigationLink(value: Route.card(id: card)) { content }
                    .simultaneousGesture(TapGesture().onEnded { if !item.read { Task { await mark([item.id], reload: reload) } } })
            } else if let project = item.projectId {
                NavigationLink(value: Route.project(id: project, name: item.projectName ?? "Project")) { content }
                    .simultaneousGesture(TapGesture().onEnded { if !item.read { Task { await mark([item.id], reload: reload) } } })
            } else {
                Button { if !item.read { Task { await mark([item.id], reload: reload) } } } label: { content }
                    .buttonStyle(.plain)
            }
        }
        .swipeActions(edge: .leading) {
            Button { Task { await mark([item.id], read: !item.read, reload: reload) } } label: {
                Label(item.read ? "Unread" : "Read", systemImage: item.read ? "circle.fill" : "checkmark.circle")
            }
            .tint(.clusterAccent)
        }
        .swipeActions(edge: .trailing) {
            Button(role: .destructive) {
                Task {
                    try? await model.client.call("POST", "/api/notifications/dismiss", ["ids": [item.id]])
                    await reload()
                }
            } label: { Label("Dismiss", systemImage: "xmark") }
        }
    }

    /// Chat mentions open the conversation; ticket updates open the ticket.
    static func route(_ item: NotificationItem) -> Route? {
        guard let id = item.entityId else { return nil }
        switch item.entityType {
        case "chat_conversation": return .conversation(id: id, title: item.actor ?? "Chat")
        case "portal_request": return .ticket(id: id)
        case "studio_form": return .forms
        case "packet": return .packet(id: id, title: item.message ?? "Packet")
        default: return nil
        }
    }

    private func mark(_ ids: [String], read: Bool = true, reload: () async -> Void) async {
        guard !ids.isEmpty else { return }
        try? await model.client.call("POST", "/api/notifications/read", ["ids": ids, "read": read])
        await reload()
    }

    struct Day: Identifiable { let title: String; let items: [NotificationItem]; var id: String { title } }

    static func days(_ items: [NotificationItem]) -> [Day] {
        let calendar = Calendar.current
        let grouped = Dictionary(grouping: items) { item -> String in
            guard let date = item.createdAt else { return "Earlier" }
            if calendar.isDateInToday(date) { return "Today" }
            if calendar.isDateInYesterday(date) { return "Yesterday" }
            return date > calendar.date(byAdding: .day, value: -7, to: .now)! ? "This week" : "Earlier"
        }
        return ["Today", "Yesterday", "This week", "Earlier"].compactMap { key in grouped[key].map { Day(title: key, items: $0) } }
    }
}

private struct NotificationRow: View {
    let item: NotificationItem

    private var icon: String {
        switch item.tool ?? item.category {
        case "tickets": "ticket.fill"
        case "inbox": "bubble.left.fill"
        case "boards", "work": "cluster.board"
        case "whiteboards": "cluster.whiteboard"
        case "builds", "delivery": "shippingbox.fill"
        case "announcements": "megaphone.fill"
        default: "bell.fill"
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Symbol(name: icon, size: 16)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Priority.color(item.priority == "normal" ? nil : item.priority))
                .frame(width: 32, height: 32)
                .background(Color.clusterAccent.opacity(0.12), in: Circle())
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(item.title).font(item.read ? Font.cBody : Font.cHeadline).lineLimit(2)
                    Spacer(minLength: 6)
                    Text(Format.relative(item.createdAt)).font(.cCaption).foregroundStyle(.secondary)
                }
                if let message = item.message?.nonEmpty {
                    Text(message).font(.cFootnote).foregroundStyle(.secondary).lineLimit(3)
                }
                let context = [item.actor, item.projectName].compactMap { $0?.nonEmpty }.joined(separator: " · ")
                if !context.isEmpty { Text(context).font(.cCaption).foregroundStyle(.tertiary) }
            }
            if !item.read {
                Circle().fill(Color.clusterAccent).frame(width: 8, height: 8).padding(.top, 6)
            }
        }
        .padding(.vertical, 3)
        .contentShape(Rectangle())
    }
}
