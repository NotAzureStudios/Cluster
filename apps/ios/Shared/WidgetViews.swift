import SwiftUI
import WidgetKit

/// What the widgets show, loaded with the app's shared session.
struct WidgetSnapshot {
    var signedIn = true
    var tasks: [AssignedCard] = []
    var dueToday = 0
    var overdue = 0
    var nextEvent: CalendarEvent?

    static let sample = WidgetSnapshot(
        tasks: [
            AssignedCard(id: "1", title: "Footstep audio pass", priority: "high", dueDate: .now, boardId: nil, projectId: nil,
                         boardName: nil, projectName: "Azure Archipelago", isTicket: false, done: false),
            AssignedCard(id: "2", title: "Fix lighting on dock", priority: "medium", dueDate: .now.addingTimeInterval(86_400), boardId: nil,
                         projectId: nil, boardName: nil, projectName: "Azure Archipelago", isTicket: false, done: false),
            AssignedCard(id: "3", title: "Trailer end card", priority: "urgent", dueDate: .now.addingTimeInterval(3 * 86_400), boardId: nil,
                         projectId: nil, boardName: nil, projectName: "Launch Trailer", isTicket: false, done: false),
            AssignedCard(id: "4", title: "Raft building UI", priority: "low", dueDate: nil, boardId: nil, projectId: nil,
                         boardName: nil, projectName: "Azure Archipelago", isTicket: false, done: false),
        ],
        dueToday: 1, overdue: 0,
        nextEvent: CalendarEvent(id: "e", title: "Sprint review", startsAt: .now.addingTimeInterval(5400), endsAt: nil, allDay: false,
                                 color: "#57c1ff", location: "Studio", project: nil))

    static func load() async -> WidgetSnapshot {
        guard let session = SharedStore.load() else { return WidgetSnapshot(signedIn: false) }
        let api = ClusterAPI(baseURL: session.server, cookies: session.cookies)
        let calendar = Calendar.current
        let start = calendar.startOfDay(for: .now)
        let end = calendar.date(byAdding: .day, value: 2, to: start)!
        do {
            let cards = try await api.get("/api/team/assignments?scope=mine", as: [Assignment].self).flatMap(\.cards).filter { $0.done != true }
            let events = (try? await api.get("/api/calendar/events?start=\(ClusterDate.string(start))&end=\(ClusterDate.string(end))", as: [CalendarEvent].self)) ?? []
            return WidgetSnapshot(
                tasks: cards.sorted { ($0.dueDate ?? .distantFuture) < ($1.dueDate ?? .distantFuture) },
                dueToday: cards.filter { $0.dueDate.map(calendar.isDateInToday) ?? false }.count,
                overdue: cards.filter { ($0.dueDate ?? .distantFuture) < start }.count,
                nextEvent: events.filter { ($0.endsAt ?? $0.startsAt) > .now }.min { $0.startsAt < $1.startsAt })
        } catch let error as APIError where error.status == 401 {
            return WidgetSnapshot(signedIn: false)
        } catch {
            return WidgetSnapshot()
        }
    }
}

struct UpNextWidgetView: View {
    let snapshot: WidgetSnapshot
    let family: WidgetFamily

    var body: some View {
        Group {
            if !snapshot.signedIn {
                signedOut
            } else {
                switch family {
                case .accessoryCircular: circular
                case .accessoryRectangular: rectangular
                case .accessoryInline: inline
                case .systemSmall: small
                case .systemMedium: medium
                default: large
                }
            }
        }
        .widgetURL(URL(string: "cluster://tasks"))
    }

    private var signedOut: some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: "person.crop.circle.badge.exclamationmark").font(.title3).foregroundStyle(Color.clusterAccent)
            Text("Open Cluster to sign in").font(.cFootnote)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    // MARK: Lock Screen

    private var circular: some View {
        ZStack {
            AccessoryWidgetBackground()
            VStack(spacing: 0) {
                Text("\(snapshot.dueToday)").font(.system(size: 22, weight: .bold, design: .rounded))
                Text("today").font(.system(size: 9, weight: .semibold))
            }
        }
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(snapshot.dueToday == 1 ? "1 due today" : "\(snapshot.dueToday) due today").font(.headline).widgetAccentable()
            if let first = snapshot.tasks.first { Text(first.title).font(.caption).lineLimit(1) }
            if let event = snapshot.nextEvent { Text("\(Format.time(event.startsAt)) \(event.title)").font(.caption).lineLimit(1) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private var inline: some View {
        if let event = snapshot.nextEvent {
            Text("\(Format.time(event.startsAt)) · \(event.title)")
        } else {
            Text(snapshot.tasks.isEmpty ? "No open tasks" : "\(snapshot.tasks.count) open tasks")
        }
    }

    // MARK: Home Screen

    private var small: some View {
        VStack(alignment: .leading, spacing: 4) {
            header
            Spacer(minLength: 0)
            Text("\(snapshot.tasks.count)").font(Brand.font(36, .bold)).contentTransition(.numericText())
            Text(snapshot.tasks.count == 1 ? "open task" : "open tasks").font(.cCaption).foregroundStyle(.secondary)
            if let first = snapshot.tasks.first {
                Text(first.title).font(Brand.font(13, .semibold)).lineLimit(2).padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var medium: some View {
        HStack(alignment: .top, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                header
                Spacer(minLength: 0)
                stat(snapshot.dueToday, "Due today", tint: .clusterAccent)
                stat(snapshot.overdue, "Overdue", tint: snapshot.overdue > 0 ? Color.red : Color.secondary)
            }
            .frame(width: 92, alignment: .leading)
            VStack(alignment: .leading, spacing: 7) {
                if snapshot.tasks.isEmpty { Text("All caught up").font(.cFootnote).foregroundStyle(.secondary) }
                ForEach(snapshot.tasks.prefix(3)) { taskLine($0) }
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var large: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                header
                Spacer()
                stat(snapshot.dueToday, "today", tint: .clusterAccent, compact: true)
                stat(snapshot.overdue, "overdue", tint: snapshot.overdue > 0 ? Color.red : Color.secondary, compact: true)
            }
            if let event = snapshot.nextEvent {
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 2).fill(Color(hex: event.color) ?? .clusterAccent).frame(width: 3, height: 28)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(event.title).font(Brand.font(13, .bold)).lineLimit(1)
                        Text(event.allDay == true ? "All day" : Format.time(event.startsAt)).font(.cCaption).foregroundStyle(.secondary)
                    }
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            if snapshot.tasks.isEmpty { Text("All caught up").font(.cFootnote).foregroundStyle(.secondary) }
            ForEach(snapshot.tasks.prefix(6)) { taskLine($0) }
            Spacer(minLength: 0)
        }
    }

    private var header: some View {
        Label("Up next", systemImage: "checklist")
            .font(Brand.font(12, .bold))
            .foregroundStyle(Color.clusterAccent)
    }

    private func stat(_ value: Int, _ label: String, tint: Color, compact: Bool = false) -> some View {
        VStack(alignment: compact ? .center : .leading, spacing: 0) {
            Text("\(value)").font(Brand.font(compact ? 16 : 22, .bold)).foregroundStyle(tint)
            Text(label).font(.cCaption).foregroundStyle(.secondary)
        }
    }

    private func taskLine(_ card: AssignedCard) -> some View {
        HStack(alignment: .top, spacing: 8) {
            // Tick it off right here: moves the card to its board's Done column.
            Button(intent: CompleteCardIntent(cardId: card.id)) {
                Image(systemName: "circle").font(.system(size: 15, weight: .medium)).foregroundStyle(Priority.color(card.priority))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Complete \(card.title)")
            VStack(alignment: .leading, spacing: 1) {
                Text(card.title).font(Brand.font(13, .semibold)).lineLimit(1)
                Text([card.dueDate.map(Format.due), card.projectName].compactMap { $0 }.joined(separator: " · "))
                    .font(.cCaption)
                    .foregroundStyle(card.dueDate.map { $0 < Calendar.current.startOfDay(for: .now) } == true ? Color.red : Color.secondary)
                    .lineLimit(1)
            }
        }
    }
}

/// The soft brand glow used as the widget background.
struct WidgetBackdrop: View {
    var body: some View {
        LinearGradient(colors: [Color.clusterAccent.opacity(0.22), Color(red: 0.55, green: 0.42, blue: 1).opacity(0.14), .clear],
                       startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// Lock Screen and banner presentation of the time-tracking Live Activity.
struct TimerLockScreenView: View {
    let title: String
    let project: String?
    let startedAt: Date

    var body: some View {
        HStack(spacing: 14) {
            Image(systemName: "timer")
                .font(.system(size: 20, weight: .semibold))
                .foregroundStyle(Color.clusterAccent)
                .frame(width: 44, height: 44)
                .background(Color.clusterAccent.opacity(0.18), in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(Brand.font(15, .bold)).lineLimit(1)
                Text(project ?? "Clocked in").font(.cCaption).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 8)
            Text(timerInterval: startedAt...Date.distantFuture, countsDown: false)
                .font(.system(size: 26, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(width: 118, alignment: .trailing)
        }
        .padding(16)
    }
}

/// Counts down to the start, then down to the end once it's live.
struct MeetingClock: View {
    let state: MeetingAttributes.ContentState
    var body: some View {
        Group {
            if state.phase == "live" {
                Text(timerInterval: state.startsAt...max(state.endsAt, state.startsAt.addingTimeInterval(60)), countsDown: true)
            } else if state.phase == "ended" {
                Text("Ended")
            } else {
                Text(timerInterval: Date.now...max(state.startsAt, Date.now), countsDown: true)
            }
        }
        .monospacedDigit()
    }
}

struct MeetingLockScreenView: View {
    let attributes: MeetingAttributes
    let state: MeetingAttributes.ContentState

    static func detail(_ attributes: MeetingAttributes) -> String? {
        [attributes.location, attributes.project].compactMap { $0 }.joined(separator: " · ").nonEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: "calendar")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Color.clusterAccent)
                    .frame(width: 38, height: 38)
                    .background(Color.clusterAccent.opacity(0.18), in: Circle())
                VStack(alignment: .leading, spacing: 2) {
                    Text(attributes.title).font(Brand.font(16, .bold)).lineLimit(2).minimumScaleFactor(0.85)
                    if let detail = Self.detail(attributes) { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
                }
                Spacer(minLength: 8)
                VStack(alignment: .trailing, spacing: 0) {
                    Text(state.phase == "live" ? "Ends in" : state.phase == "ended" ? "" : "Starts in").font(.cCaption).foregroundStyle(.secondary)
                    MeetingClock(state: state).font(.system(size: 22, weight: .semibold, design: .rounded)).multilineTextAlignment(.trailing).frame(maxWidth: 80, alignment: .trailing)
                }
            }
            HStack(spacing: 10) {
                if state.phase == "live" {
                    ProgressView(timerInterval: state.startsAt...max(state.endsAt, state.startsAt.addingTimeInterval(60)), countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
                        .tint(Color.clusterAccent)
                } else {
                    Text(state.startsAt, style: .time).font(.cCaption).foregroundStyle(.secondary)
                    Spacer()
                }
                if let join = attributes.joinURL.flatMap(URL.init(string:)) {
                    Link(destination: join) {
                        Label("Join", systemImage: "video.fill").font(Brand.font(13, .bold)).padding(.horizontal, 12).padding(.vertical, 6)
                            .background(Color.clusterAccent, in: Capsule()).foregroundStyle(.white)
                    }
                }
            }
        }
        .padding(16)
    }
}
