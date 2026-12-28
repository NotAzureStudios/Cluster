import SwiftUI
import WidgetKit

/// Data for the Inbox, Messages, Library, Announcements and Service status
/// widgets, loaded with the app's shared session. Each kind fails on its own:
/// an error leaves that widget empty rather than signed out.
struct StudioSnapshot {
    struct Health: Decodable {
        struct Operational: Decodable { let state: String; let checks: [Check] }
        struct Check: Decodable, Hashable { let key: String; let status: String; let detail: String? }
        let version: String?
        let operational: Operational
    }

    var signedIn = true
    var notifications: [NotificationItem] = []
    var unreadNotifications = 0
    var conversations: [ChatConversation] = []
    var library: [LibraryItem] = []
    var announcements: [Announcement] = []
    var health: Health?
    /// The server answered 403: service status is for admins.
    var healthRestricted = false

    var unreadMessages: Int { conversations.filter { !$0.muted }.reduce(0) { $0 + $1.unread } }
    var waitingAnnouncements: [Announcement] { announcements.filter { $0.deliveryId != nil && (!$0.read || $0.needsAcknowledgement) } }

    enum Kind { case inbox, messages, library, announcements, status }

    static func load(_ kind: Kind) async -> StudioSnapshot {
        guard let session = SharedStore.load() else { return StudioSnapshot(signedIn: false) }
        let api = ClusterAPI(baseURL: session.server, cookies: session.cookies)
        var snapshot = StudioSnapshot()
        do {
            switch kind {
            case .inbox:
                let page = try await api.get("/api/notifications?limit=6", as: NotificationPage.self)
                snapshot.notifications = page.items
                snapshot.unreadNotifications = page.summary?.unread ?? page.items.filter { !$0.read }.count
            case .messages:
                snapshot.conversations = try await api.get("/api/chat/conversations", as: ChatConversationList.self).conversations
                    .sorted { ($0.unread > 0 ? 0 : 1, -($0.lastMessageAt ?? .distantPast).timeIntervalSince1970) < ($1.unread > 0 ? 0 : 1, -($1.lastMessageAt ?? .distantPast).timeIntervalSince1970) }
            case .library:
                snapshot.library = try await api.get("/api/library/workspace?section=recent&scope=all&limit=8&status=active&includeContext=0", as: LibraryPage.self).items.filter { !$0.isFolder }
            case .announcements:
                snapshot.announcements = try await api.get("/api/announcements", as: AnnouncementFeed.self).announcements
            case .status:
                snapshot.health = try await api.get("/api/admin/operations/health", as: Health.self)
            }
        } catch let error as APIError where error.status == 401 {
            return StudioSnapshot(signedIn: false)
        } catch let error as APIError where error.status == 403 && kind == .status {
            snapshot.healthRestricted = true
        } catch {}
        return snapshot
    }

    static let sample: StudioSnapshot = {
        func note(_ id: String, _ title: String, _ message: String, _ minutes: Double, read: Bool = false, entity: String = "card") -> NotificationItem {
            NotificationItem(id: id, entityType: entity, entityId: id, title: title, message: message, category: "work", priority: "medium", read: read,
                             createdAt: .now.addingTimeInterval(-minutes * 60), projectId: nil, projectName: "Azure Archipelago", cardId: id, actor: "Jules",
                             requiresAction: false, acknowledgedAt: nil, tool: nil)
        }
        func person(_ id: String, _ name: String) -> ChatPerson { ChatPerson(id: id, name: name, avatarUrl: nil, external: false) }
        func chat(_ id: String, _ title: String, _ preview: String, unread: Int, _ minutes: Double, group: Bool = false) -> ChatConversation {
            ChatConversation(id: id, kind: group ? "group" : "direct", title: title, color: nil, named: group, people: [person(id, title)], basic: false,
                             lastMessageAt: .now.addingTimeInterval(-minutes * 60), unread: unread, priority: false, settings: nil, preview: preview)
        }
        func file(_ id: String, _ title: String, _ type: String, ext: String?, group: String?, _ hours: Double) -> LibraryItem {
            LibraryItem(id: id, title: title, type: type, mimeType: nil, mimeGroup: group, previewKind: nil, extension: ext, sizeBytes: nil, fileUrl: nil,
                        externalUrl: nil, childCount: nil, updatedAt: .now.addingTimeInterval(-hours * 3600), snippet: nil, owner: nil, revision: 1,
                        folderColor: nil, folderIcon: nil)
        }
        func post(_ id: String, _ title: String, ack: Bool, read: Bool, _ hours: Double) -> Announcement {
            Announcement(id: id, title: title, body: "", priority: ack ? "high" : "normal", requiresAcknowledgement: ack, publishedAt: .now.addingTimeInterval(-hours * 3600),
                         author: .init(id: "a", name: "Alex", avatarUrl: nil), deliveryId: "d\(id)", read: read, acknowledgedAt: nil, homeBanner: nil, bannerActive: nil, reach: nil)
        }
        return StudioSnapshot(
            notifications: [note("1", "Jules commented on Island day/night cycle", "Does the moon need its own light?", 4), note("2", "New reply on a ticket", "Raft falls through the ocean", 38, entity: "portal_request"),
                            note("3", "Footstep audio pass is due today", "Azure Archipelago", 95, read: true), note("4", "Jules assigned you Equipment check-in", "Studio", 240, read: true)],
            unreadNotifications: 3,
            conversations: [chat("c1", "Jules", "Pushed the dock lighting fix", unread: 2, 3), chat("c2", "Art team", "New key art drafts are up", unread: 5, 22, group: true),
                            chat("c3", "Mara Quill", "Thanks!", unread: 0, 180)],
            library: [file("l1", "Level design notes", "note", ext: nil, group: nil, 1), file("l2", "Dock_Moodboard", "file", ext: "png", group: "image", 3),
                      file("l3", "Trailer v4", "file", ext: "mp4", group: "video", 20), file("l4", "Studio handbook", "file", ext: "pdf", group: "document", 50)],
            announcements: [post("1", "Playtest moved to Friday", ack: true, read: false, 2), post("2", "New build on Steam", ack: false, read: false, 26),
                            post("3", "Holiday schedule", ack: false, read: true, 70)],
            health: Health(version: "2.2.91", operational: .init(state: "healthy", checks: [
                .init(key: "database", status: "pass", detail: nil), .init(key: "storage", status: "pass", detail: nil), .init(key: "requests", status: "pass", detail: nil),
                .init(key: "event-loop", status: "pass", detail: nil), .init(key: "memory", status: "warn", detail: nil), .init(key: "background-tasks", status: "pass", detail: nil)])))
    }()
}

// MARK: Shared pieces

private struct WidgetHeader: View {
    let title: String
    let symbol: String
    var count: Int?
    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: symbol).font(.system(size: 12, weight: .bold)).foregroundStyle(Color.clusterAccent)
            Text(title).font(Brand.font(12, .bold)).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            if let count, count > 0 {
                Text("\(count)").font(Brand.font(12, .bold)).foregroundStyle(.white).padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Color.clusterAccent, in: Capsule())
            }
        }
    }
}

private struct SignedOutWidget: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: "person.crop.circle.badge.exclamationmark").font(.title3).foregroundStyle(Color.clusterAccent)
            Text("Open Cluster to sign in").font(.cFootnote)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}

private struct Initials: View {
    let name: String
    var size: CGFloat = 26
    var body: some View {
        let letters = name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined()
        Text(letters.isEmpty ? "?" : letters.uppercased())
            .font(.system(size: size * 0.4, weight: .bold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            // Stable per name (hashValue changes between launches).
            .background(Color(hue: Double(name.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) % 360 }) / 360, saturation: 0.45, brightness: 0.75), in: Circle())
    }
}

private func rows(for family: WidgetFamily) -> Int {
    switch family { case .systemSmall: 2; case .systemMedium: 3; default: 6 }
}

private func relative(_ date: Date?) -> String {
    guard let date else { return "" }
    return date.formatted(.relative(presentation: .numeric, unitsStyle: .narrow))
}

// MARK: Inbox

struct InboxWidgetView: View {
    let snapshot: StudioSnapshot
    let family: WidgetFamily

    var body: some View {
        Group {
            if !snapshot.signedIn { SignedOutWidget() }
            else if family == .accessoryCircular {
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Image(systemName: "bell.fill").font(.system(size: 11))
                        Text("\(snapshot.unreadNotifications)").font(.system(size: 20, weight: .bold, design: .rounded))
                    }
                }
            } else if family == .accessoryRectangular {
                VStack(alignment: .leading, spacing: 1) {
                    Text(snapshot.unreadNotifications == 1 ? "1 unread" : "\(snapshot.unreadNotifications) unread").font(.headline).widgetAccentable()
                    ForEach(snapshot.notifications.prefix(2)) { Text($0.title).font(.caption).lineLimit(1) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(alignment: .leading, spacing: 6) {
                    WidgetHeader(title: "Inbox", symbol: "bell.fill", count: snapshot.unreadNotifications)
                    if snapshot.notifications.isEmpty {
                        Spacer(minLength: 0)
                        Text("You're all caught up").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    ForEach(snapshot.notifications.prefix(rows(for: family))) { item in
                        Link(destination: URL(string: "cluster://notification/\(item.id)")!) {
                            HStack(alignment: .top, spacing: 6) {
                                Circle().fill(item.read ? Color.clear : Color.clusterAccent).frame(width: 6, height: 6).padding(.top, 5)
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(item.title).font(Brand.font(13, .semibold)).lineLimit(1)
                                    Text([item.quote ?? item.message, relative(item.createdAt)].compactMap { $0?.nonEmpty }.joined(separator: " · ")).font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1)
                                }
                            }
                            .foregroundStyle(.primary)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .tint(.primary)
        .widgetURL(URL(string: "cluster://inbox"))
    }
}

// MARK: Messages

struct MessagesWidgetView: View {
    let snapshot: StudioSnapshot
    let family: WidgetFamily

    var body: some View {
        Group {
            if !snapshot.signedIn { SignedOutWidget() }
            else if family == .accessoryCircular {
                ZStack {
                    AccessoryWidgetBackground()
                    VStack(spacing: 0) {
                        Image(systemName: "bubble.left.and.bubble.right.fill").font(.system(size: 10))
                        Text("\(snapshot.unreadMessages)").font(.system(size: 20, weight: .bold, design: .rounded))
                    }
                }
            } else if family == .systemSmall {
                VStack(alignment: .leading, spacing: 6) {
                    WidgetHeader(title: "Messages", symbol: "bubble.left.and.bubble.right.fill", count: snapshot.unreadMessages)
                    Spacer(minLength: 0)
                    HStack(spacing: -8) {
                        ForEach(snapshot.conversations.prefix(4)) { Initials(name: $0.title, size: 30).overlay(Circle().stroke(.background, lineWidth: 2)) }
                    }
                    if let first = snapshot.conversations.first {
                        Text(first.title).font(Brand.font(13, .bold)).lineLimit(1)
                        Text(first.preview ?? "").font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(2)
                    } else {
                        Text("No messages yet").font(.cFootnote).foregroundStyle(.secondary)
                    }
                }
            } else {
                VStack(alignment: .leading, spacing: 7) {
                    WidgetHeader(title: "Messages", symbol: "bubble.left.and.bubble.right.fill", count: snapshot.unreadMessages)
                    ForEach(snapshot.conversations.prefix(rows(for: family))) { conversation in
                        Link(destination: URL(string: "cluster://chat/\(conversation.id)")!) {
                            HStack(spacing: 8) {
                                Initials(name: conversation.title)
                                VStack(alignment: .leading, spacing: 0) {
                                    Text(conversation.title).font(Brand.font(13, conversation.unread > 0 ? .bold : .semibold)).lineLimit(1)
                                    Text(conversation.preview ?? "").font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                                }
                                Spacer(minLength: 4)
                                if conversation.unread > 0 {
                                    Text("\(conversation.unread)").font(Brand.font(11, .bold)).foregroundStyle(.white).padding(.horizontal, 6).padding(.vertical, 1)
                                        .background(Color.clusterAccent, in: Capsule())
                                }
                            }
                            .foregroundStyle(.primary)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .tint(.primary)
        .widgetURL(URL(string: "cluster://chat"))
    }
}

// MARK: Library

struct LibraryWidgetView: View {
    let snapshot: StudioSnapshot
    let family: WidgetFamily

    private func symbol(_ item: LibraryItem) -> String {
        if item.type == "note" { return "doc.text" }
        switch item.mimeGroup ?? "" {
        case "image": return "photo"
        case "video": return "film"
        case "audio": return "waveform"
        default: return item.extension == "pdf" ? "doc.richtext" : "doc"
        }
    }

    var body: some View {
        Group {
            if !snapshot.signedIn { SignedOutWidget() }
            else {
                VStack(alignment: .leading, spacing: 7) {
                    WidgetHeader(title: "Recent", symbol: "books.vertical.fill")
                    if snapshot.library.isEmpty {
                        Spacer(minLength: 0)
                        Text("Nothing opened yet").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    if family == .systemMedium {
                        Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                            ForEach(Array(stride(from: 0, to: min(snapshot.library.count, 4), by: 2)), id: \.self) { index in
                                GridRow {
                                    ForEach(snapshot.library[index..<min(index + 2, snapshot.library.count)]) { tile($0) }
                                }
                            }
                        }
                    } else {
                        ForEach(snapshot.library.prefix(rows(for: family))) { item in
                            Link(destination: URL(string: "cluster://library/\(item.id)")!) {
                                HStack(spacing: 8) {
                                    Image(systemName: symbol(item)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.clusterAccent).frame(width: 18)
                                    Text(item.title).font(Brand.font(13, .semibold)).lineLimit(1)
                                    Spacer(minLength: 4)
                                    if family != .systemSmall { Text(relative(item.updatedAt)).font(.system(size: 10)).foregroundStyle(.secondary) }
                                }
                                .foregroundStyle(.primary)
                            }
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .tint(.primary)
        .widgetURL(URL(string: "cluster://library"))
    }

    private func tile(_ item: LibraryItem) -> some View {
        Link(destination: URL(string: "cluster://library/\(item.id)")!) {
            HStack(spacing: 6) {
                Image(systemName: symbol(item)).font(.system(size: 13, weight: .semibold)).foregroundStyle(Color.clusterAccent)
                Text(item.title).font(Brand.font(12, .semibold)).lineLimit(2)
                Spacer(minLength: 0)
            }
            .padding(8)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .foregroundStyle(.primary)
        }
    }
}

// MARK: Announcements

struct AnnouncementsWidgetView: View {
    let snapshot: StudioSnapshot
    let family: WidgetFamily

    var body: some View {
        Group {
            if !snapshot.signedIn { SignedOutWidget() }
            else if family == .accessoryRectangular {
                VStack(alignment: .leading, spacing: 1) {
                    Label("\(snapshot.waitingAnnouncements.count) new", systemImage: "megaphone.fill").font(.headline).widgetAccentable()
                    if let first = snapshot.waitingAnnouncements.first { Text(first.title).font(.caption).lineLimit(2) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(alignment: .leading, spacing: 7) {
                    WidgetHeader(title: "Announcements", symbol: "megaphone.fill", count: snapshot.waitingAnnouncements.count)
                    let shown = (snapshot.waitingAnnouncements + snapshot.announcements.filter { item in !snapshot.waitingAnnouncements.contains { $0.id == item.id } })
                    if shown.isEmpty {
                        Spacer(minLength: 0)
                        Text("No announcements").font(.cFootnote).foregroundStyle(.secondary)
                    }
                    ForEach(shown.prefix(family == .systemSmall ? 2 : family == .systemMedium ? 3 : 5)) { item in
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(spacing: 4) {
                                if item.needsAcknowledgement { Image(systemName: "exclamationmark.circle.fill").font(.system(size: 10)).foregroundStyle(.orange) }
                                Text(item.title).font(Brand.font(13, item.read ? .semibold : .bold)).lineLimit(family == .systemSmall ? 2 : 1)
                            }
                            Text([item.author?.name, relative(item.publishedAt), item.needsAcknowledgement ? "Needs your OK" : nil].compactMap { $0 }.joined(separator: " · "))
                                .font(.system(size: 10)).foregroundStyle(item.needsAcknowledgement ? Color.orange : .secondary).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .widgetURL(URL(string: "cluster://announcements"))
    }
}

// MARK: Service status

struct StatusWidgetView: View {
    let snapshot: StudioSnapshot
    let family: WidgetFamily

    static func color(_ status: String) -> Color {
        switch status { case "pass", "healthy": .green; case "warn", "degraded": .orange; default: .red }
    }

    private var state: String { snapshot.health?.operational.state ?? "unknown" }
    private var label: String {
        switch state { case "healthy": "All systems normal"; case "degraded": "Degraded"; case "unknown": "No data"; default: "Down" }
    }

    var body: some View {
        Group {
            if !snapshot.signedIn { SignedOutWidget() }
            else if snapshot.healthRestricted {
                VStack(alignment: .leading, spacing: 6) {
                    WidgetHeader(title: "Service status", symbol: "server.rack")
                    Spacer(minLength: 0)
                    Text("Service status is for admins.").font(.cFootnote).foregroundStyle(.secondary)
                }
            } else if family == .accessoryCircular {
                ZStack {
                    AccessoryWidgetBackground()
                    Image(systemName: state == "healthy" ? "checkmark.circle.fill" : "exclamationmark.triangle.fill").font(.system(size: 22)).widgetAccentable()
                }
            } else if family == .accessoryRectangular {
                VStack(alignment: .leading, spacing: 1) {
                    Label(label, systemImage: "server.rack").font(.headline).widgetAccentable()
                    Text((snapshot.health?.operational.checks ?? []).filter { $0.status != "pass" }.map(\.key).joined(separator: ", ").nonEmpty ?? "Every check passing").font(.caption).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                VStack(alignment: .leading, spacing: 7) {
                    WidgetHeader(title: "Service status", symbol: "server.rack")
                    HStack(spacing: 6) {
                        Circle().fill(Self.color(state)).frame(width: 10, height: 10)
                        Text(label).font(Brand.font(family == .systemSmall ? 15 : 17, .bold)).lineLimit(2)
                    }
                    let checks = snapshot.health?.operational.checks ?? []
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), alignment: .leading), count: family == .systemSmall ? 1 : 2), alignment: .leading, spacing: 4) {
                        ForEach(checks.prefix(family == .systemSmall ? 3 : 8), id: \.key) { check in
                            HStack(spacing: 5) {
                                Circle().fill(Self.color(check.status)).frame(width: 6, height: 6)
                                Text(check.key.replacingOccurrences(of: "-", with: " ").capitalized).font(.system(size: 11)).lineLimit(1)
                            }
                        }
                    }
                    Spacer(minLength: 0)
                    if let version = snapshot.health?.version { Text("Cluster \(version)").font(.system(size: 10)).foregroundStyle(.secondary) }
                }
            }
        }
        .widgetURL(URL(string: "cluster://status"))
    }
}
