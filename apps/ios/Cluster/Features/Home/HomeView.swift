import SwiftUI
import WidgetKit

private struct HomeSnapshot {
    let banners: [Banner]
    let upNext: [AssignedCard]
    let today: [ScheduledItem]
    let unread: Int
    let dueToday: Int
    let overdue: Int
    let open: Int
    let active: TimeEntry?
    let timeTracking: Bool
}

struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var showingMe = false
    @State private var scanning = false
    @State private var unreadNotifications = 0

    var body: some View {
        NavigationStack {
            Loader(load: load) { home, reload in
                List {
                    Section {
                        GlassGroup(spacing: 8) {
                            HStack(spacing: 8) {
                                Glance(value: home.dueToday, label: "Due today", icon: "sun.max.fill", tint: .clusterAccent)
                                Glance(value: home.overdue, label: "Overdue", icon: "exclamationmark.circle.fill", tint: home.overdue > 0 ? .red : nil)
                                Glance(value: home.unread, label: "Unread", icon: "megaphone.fill", tint: home.unread > 0 ? .purple : nil)
                            }
                        }
                        .listRowBackground(Color.clear)
                        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                    } header: {
                        Text(Date.now.formatted(.dateTime.weekday(.wide).month(.wide).day()))
                            .font(.cFootnote)
                            .textCase(nil)
                    }
                    if home.timeTracking {
                        Section {
                            TimeClockRow(active: home.active, reload: reload)
                            NavigationLink(value: Route.time) {
                                Label("Hours, breaks and schedule", systemImage: "calendar.badge.clock")
                            }
                        }
                    }
                    if model.user?.isAdmin == true {
                        Section {
                            NavigationLink(value: Route.approvals) {
                                Label("Approvals", systemImage: "checkmark.seal")
                            }
                            NavigationLink(value: Route.studioHealth) {
                                Label("Studio health", systemImage: "waveform.path.ecg")
                            }
                        }
                    }
                    if !home.banners.isEmpty {
                        Section { ForEach(home.banners) { BannerRow(banner: $0) } }
                    }
                    if home.unread > 0 {
                        Section {
                            NavigationLink(value: Route.announcements) {
                                Label(home.unread == 1 ? "1 unread announcement" : "\(home.unread) unread announcements", systemImage: "megaphone.fill")
                                    .font(.cHeadline)
                            }
                        }
                    }
                    Section("Today") {
                        if home.today.isEmpty {
                            EmptyNote(text: "Nothing scheduled")
                        } else {
                            ForEach(home.today) { ScheduleRow(item: $0) }
                        }
                    }
                    Section("Up next") {
                        if home.upNext.isEmpty {
                            EmptyNote(text: "No open tasks")
                        } else {
                            ForEach(home.upNext) { card in
                                NavigationLink(value: Route.card(id: card.id)) { TaskRow(card: card) }
                            }
                        }
                    }
                }
            }
            .navigationTitle(Format.greeting(model.user?.name))
            .toolbar {
                ToolbarItem(placement: .topBarLeading) { StudioMark(height: 22) }
                ToolbarItemGroup(placement: .topBarTrailing) {
                    CreateMenuButton()
                    NavigationLink(value: Route.search) { Image(systemName: "magnifyingglass") }
                        .accessibilityLabel("Search")
                    Button { scanning = true } label: { Image(systemName: "qrcode.viewfinder") }
                        .accessibilityLabel("Scan an inventory label")
                    NavigationLink(value: Route.notifications) {
                        Image(systemName: unreadNotifications > 0 ? "bell.badge" : "bell")
                            .symbolRenderingMode(.palette)
                            .foregroundStyle(unreadNotifications > 0 ? Color.red : Color.primary, Color.primary)
                    }
                    .accessibilityLabel(unreadNotifications > 0 ? "Notifications, \(unreadNotifications) unread" : "Notifications")
                    Button { showingMe = true } label: {
                        if let user = model.user {
                            Avatar(name: user.name, url: user.avatarUrl, accent: user.personalAccentColor, size: 30)
                        }
                    }
                    .accessibilityLabel("Your profile")
                }
            }
            .onAppear {
                // Also refreshes after returning from Notifications.
                Task { unreadNotifications = (try? await model.client.get("/api/notifications/summary", as: NotificationSummary.self))?.summary.unread ?? 0 }
            }
            .sheet(isPresented: $showingMe) { MeView() }
            .fullScreenCover(isPresented: $scanning) { ScanView() }
            .onChange(of: model.scanRequested, initial: true) { _, asked in if asked { model.scanRequested = false; scanning = true } }
            .clusterRoutes()
        }
    }

    private func load() async throws -> HomeSnapshot {
        let api = model.client
        async let banners = api.get("/api/announcements/banners", as: BannerList.self)
        async let work = api.get("/api/team/assignments?scope=mine", as: [Assignment].self)
        async let feed = api.get("/api/announcements", as: AnnouncementFeed.self)
        async let time = try? api.get("/api/time/active", as: ActiveTime.self)
        let (bannerList, assignments, announcements) = try await (banners, work, feed)
        let clock = await time
        await LiveTimer.sync(clock?.active)
        WidgetCenter.shared.reloadAllTimelines()
        let calendar = Calendar.current
        let today = assignments.flatMap { ($0.calendarEvents ?? []) + ($0.scheduleBlocks ?? []) }
            .filter { calendar.isDateInToday($0.startsAt) }
            .sorted { $0.startsAt < $1.startsAt }
        let open = assignments.flatMap(\.cards).filter { $0.done != true }
        let upNext = open.sorted { ($0.dueDate ?? .distantFuture) < ($1.dueDate ?? .distantFuture) }.prefix(5)
        let startOfToday = calendar.startOfDay(for: .now)
        return HomeSnapshot(banners: bannerList.banners, upNext: Array(upNext), today: today, unread: announcements.unread.count,
                            dueToday: open.filter { $0.dueDate.map(calendar.isDateInToday) ?? false }.count,
                            overdue: open.filter { ($0.dueDate ?? .distantFuture) < startOfToday }.count,
                            open: open.count, active: clock?.active, timeTracking: clock != nil)
    }
}

private struct Glance: View {
    let value: Int
    let label: String
    let icon: String
    let tint: Color?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: icon).font(.system(size: 15, weight: .semibold)).foregroundStyle(tint ?? .secondary)
            Text("\(value)").font(Brand.font(26, .bold, relativeTo: .title)).contentTransition(.numericText())
            Text(label).font(.cCaption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .clusterGlass(in: RoundedRectangle(cornerRadius: 22, style: .continuous), tint: tint?.opacity(0.18))
        .accessibilityElement(children: .combine)
    }
}

struct BannerRow: View {
    let banner: Banner
    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: banner.priority == "urgent" ? "exclamationmark.triangle.fill" : "megaphone.fill")
                .foregroundStyle(Priority.color(banner.priority))
                .font(.system(size: 18))
            VStack(alignment: .leading, spacing: 4) {
                Text(banner.title).font(.cHeadline)
                Text(Format.markdown(banner.body)).font(.cFootnote).foregroundStyle(.secondary)
                if let ends = banner.bannerEndsAt {
                    Text("Until \(ends.formatted(date: .abbreviated, time: .shortened))").font(.cCaption).foregroundStyle(.tertiary)
                }
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(Priority.color(banner.priority).opacity(0.12))
    }
}

struct ScheduleRow: View {
    let item: ScheduledItem
    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .trailing, spacing: 2) {
                Text(Format.time(item.startsAt)).font(.cFootnote)
                if let ends = item.endsAt { Text(Format.time(ends)).font(.cCaption).foregroundStyle(.secondary) }
            }
            .frame(width: 64, alignment: .trailing)
            RoundedRectangle(cornerRadius: 2).fill(Color.clusterAccent).frame(width: 3)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title).font(.cBody)
                if let project = item.projectName { Text(project).font(.cCaption).foregroundStyle(.secondary) }
            }
        }
        .padding(.vertical, 2)
    }
}

struct TaskRow: View {
    let card: AssignedCard
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                if card.isTicket == true { Image(systemName: "ticket").font(.system(size: 12)).foregroundStyle(.secondary) }
                Text(card.title).font(.cBody).strikethrough(card.done == true).lineLimit(2)
            }
            HStack(spacing: 8) {
                if let label = Priority.label(card.priority) { Pill(text: label, color: Priority.color(card.priority)) }
                if let due = card.dueDate {
                    Label(Format.due(due), systemImage: "calendar")
                        .font(.cCaption)
                        .foregroundStyle(due < Calendar.current.startOfDay(for: .now) && card.done != true ? Color.red : Color.secondary)
                }
                if let project = card.projectName {
                    Text(project).font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .padding(.vertical, 2)
    }
}
