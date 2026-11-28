import SwiftUI

private struct ChatSnapshot {
    let feed: AnnouncementFeed
    let awaiting: Int
}

struct ChatView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        NavigationStack {
            Loader(load: load) { chat, _ in
                List {
                    NavigationLink(value: Route.announcements) {
                        ChannelRow(title: "Announcements", icon: "megaphone.fill",
                                   detail: chat.feed.announcements.first?.title, badge: chat.feed.unread.count)
                    }
                    if chat.feed.manager {
                        NavigationLink(value: Route.requests) {
                            ChannelRow(title: "Requests", icon: "tray.full.fill", detail: "Players and clients", badge: chat.awaiting)
                        }
                    }
                    NavigationLink(value: Route.people) {
                        ChannelRow(title: "People", icon: "person.2.fill", detail: "Your studio, contractors and clients", badge: 0)
                    }
                }
            }
            .navigationTitle("Chat")
            .clusterRoutes()
        }
    }

    private func load() async throws -> ChatSnapshot {
        let feed = try await model.client.get("/api/announcements", as: AnnouncementFeed.self)
        guard feed.manager else { return ChatSnapshot(feed: feed, awaiting: 0) }
        let requests = try? await model.client.get("/api/studio/portal-requests?status=active", as: PortalRequestList.self)
        return ChatSnapshot(feed: feed, awaiting: requests?.requests.filter(\.awaitingStudio).count ?? 0)
    }
}

private struct ChannelRow: View {
    let title: String
    let icon: String
    let detail: String?
    let badge: Int
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 16))
                .foregroundStyle(Color.clusterAccent)
                .frame(width: 36, height: 36)
                .background(Color.clusterAccent.opacity(0.15), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.cHeadline)
                if let detail { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer()
            if badge > 0 {
                Text("\(badge)").font(.cCaption).foregroundStyle(.white)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .background(Color.clusterAccent, in: Capsule())
            }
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
                HStack(spacing: 6) {
                    Text(item.author?.name ?? "Studio").font(.cHeadline)
                    Text(Format.relative(item.publishedAt)).font(.cCaption).foregroundStyle(.secondary)
                    if item.priority == "high" || item.priority == "urgent" {
                        Pill(text: item.priority == "urgent" ? "Urgent" : "Important", color: Priority.color(item.priority))
                    }
                    if item.bannerActive == true { Pill(text: "On Home") }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.title).font(.cHeadline)
                    Text(Format.markdown(item.body)).font(.cCallout)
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
