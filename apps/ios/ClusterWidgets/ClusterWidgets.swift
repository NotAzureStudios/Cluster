import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

@main
struct ClusterWidgetBundle: WidgetBundle {
    var body: some Widget {
        UpNextWidget()
        InboxWidget()
        MessagesWidget()
        AnnouncementsWidget()
        LibraryWidget()
        StatusWidget()
        TimerLiveActivity()
        MeetingLiveActivity()
        if #available(iOS 18.0, *) { ClusterControls().body }
    }
}

struct UpNextEntry: TimelineEntry {
    let date: Date
    let snapshot: WidgetSnapshot
}

struct UpNextProvider: TimelineProvider {
    func placeholder(in context: Context) -> UpNextEntry { UpNextEntry(date: .now, snapshot: .sample) }

    func getSnapshot(in context: Context, completion: @escaping (UpNextEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(UpNextEntry(date: .now, snapshot: await WidgetSnapshot.load())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<UpNextEntry>) -> Void) {
        Task {
            let entry = UpNextEntry(date: .now, snapshot: await WidgetSnapshot.load())
            completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(20 * 60))))
        }
    }
}

struct UpNextWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "UpNext", provider: UpNextProvider()) { entry in
            UpNextEntryView(entry: entry)
                .containerBackground(for: .widget) { WidgetBackdrop() }
        }
        .configurationDisplayName("Up next")
        .description("Your open tasks, what's due and your next event.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

private struct UpNextEntryView: View {
    @Environment(\.widgetFamily) private var family
    let entry: UpNextEntry
    var body: some View { UpNextWidgetView(snapshot: entry.snapshot, family: family) }
}

struct TimerLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimerAttributes.self) { context in
            TimerLockScreenView(title: context.attributes.title, project: context.attributes.project, startedAt: context.state.startedAt)
                .activityBackgroundTint(Color.black.opacity(0.35))
                .widgetURL(URL(string: "cluster://time"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label("Clocked in", systemImage: "timer").font(Brand.font(13, .bold)).foregroundStyle(Color.clusterAccent)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(timerInterval: context.state.startedAt...Date.distantFuture, countsDown: false)
                        .font(.system(size: 20, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 110)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(context.attributes.title).font(Brand.font(15, .bold)).lineLimit(1)
                        if let project = context.attributes.project { Text(project).font(.cCaption).foregroundStyle(.secondary) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                Image(systemName: "timer").foregroundStyle(Color.clusterAccent)
            } compactTrailing: {
                Text(timerInterval: context.state.startedAt...Date.distantFuture, countsDown: false)
                    .monospacedDigit()
                    .frame(maxWidth: 56)
            } minimal: {
                Image(systemName: "timer").foregroundStyle(Color.clusterAccent)
            }
            .widgetURL(URL(string: "cluster://time"))
            .keylineTint(Color.clusterAccent)
        }
    }
}

struct MeetingLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: MeetingAttributes.self) { context in
            MeetingLockScreenView(attributes: context.attributes, state: context.state)
                .activityBackgroundTint(Color.black.opacity(0.35))
                .widgetURL(URL(string: "cluster://calendar"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Label(context.state.phase == "live" ? "Now" : "Starting", systemImage: "calendar")
                        .font(Brand.font(13, .bold)).foregroundStyle(Color.clusterAccent)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    MeetingClock(state: context.state)
                        .font(.system(size: 20, weight: .semibold, design: .rounded))
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: 110)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HStack(alignment: .center) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(context.attributes.title).font(Brand.font(15, .bold)).lineLimit(1)
                            if let detail = MeetingLockScreenView.detail(context.attributes) { Text(detail).font(.cCaption).foregroundStyle(.secondary).lineLimit(1) }
                        }
                        Spacer(minLength: 8)
                        if let join = context.attributes.joinURL.flatMap(URL.init(string:)) {
                            Link(destination: join) { Label("Join", systemImage: "video.fill").font(Brand.font(13, .bold)) }
                                .buttonStyle(.borderedProminent).tint(Color.clusterAccent)
                        }
                    }
                }
            } compactLeading: {
                Image(systemName: "calendar").foregroundStyle(Color.clusterAccent)
            } compactTrailing: {
                MeetingClock(state: context.state).frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "calendar").foregroundStyle(Color.clusterAccent)
            }
            .widgetURL(URL(string: "cluster://calendar"))
            .keylineTint(Color.clusterAccent)
        }
    }
}

// MARK: Studio widgets

struct StudioEntry: TimelineEntry {
    let date: Date
    let snapshot: StudioSnapshot
}

struct StudioProvider: TimelineProvider {
    let kind: StudioSnapshot.Kind
    var refresh: TimeInterval = 15 * 60

    func placeholder(in context: Context) -> StudioEntry { StudioEntry(date: .now, snapshot: .sample) }

    func getSnapshot(in context: Context, completion: @escaping (StudioEntry) -> Void) {
        if context.isPreview { return completion(placeholder(in: context)) }
        Task { completion(StudioEntry(date: .now, snapshot: await StudioSnapshot.load(kind))) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<StudioEntry>) -> Void) {
        Task {
            let entry = StudioEntry(date: .now, snapshot: await StudioSnapshot.load(kind))
            completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(refresh))))
        }
    }
}

private struct StudioEntryView<Content: View>: View {
    @Environment(\.widgetFamily) private var family
    let entry: StudioEntry
    let content: (StudioSnapshot, WidgetFamily) -> Content
    var body: some View {
        content(entry.snapshot, family).containerBackground(for: .widget) { WidgetBackdrop() }
    }
}

struct InboxWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "Inbox", provider: StudioProvider(kind: .inbox)) { entry in
            StudioEntryView(entry: entry) { InboxWidgetView(snapshot: $0, family: $1) }
        }
        .configurationDisplayName("Inbox")
        .description("Your latest notifications.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular])
    }
}

struct MessagesWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "Messages", provider: StudioProvider(kind: .messages)) { entry in
            StudioEntryView(entry: entry) { MessagesWidgetView(snapshot: $0, family: $1) }
        }
        .configurationDisplayName("Messages")
        .description("Unread conversations and the latest messages.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular])
    }
}

struct LibraryWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "Library", provider: StudioProvider(kind: .library, refresh: 30 * 60)) { entry in
            StudioEntryView(entry: entry) { LibraryWidgetView(snapshot: $0, family: $1) }
        }
        .configurationDisplayName("Library")
        .description("Files and notes you worked on recently.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct AnnouncementsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "Announcements", provider: StudioProvider(kind: .announcements)) { entry in
            StudioEntryView(entry: entry) { AnnouncementsWidgetView(snapshot: $0, family: $1) }
        }
        .configurationDisplayName("Announcements")
        .description("New announcements and ones waiting for your OK.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryRectangular])
    }
}

struct StatusWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ServiceStatus", provider: StudioProvider(kind: .status, refresh: 10 * 60)) { entry in
            StudioEntryView(entry: entry) { StatusWidgetView(snapshot: $0, family: $1) }
        }
        .configurationDisplayName("Service status")
        .description("Whether your Cluster server and its services are healthy. For admins.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular])
    }
}

// MARK: Control Center, Lock Screen and Action button

@available(iOS 18.0, *)
struct ClockControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.azurestudios.cluster.clock", provider: ClockControlProvider()) { clockedIn in
            ControlWidgetToggle("Time clock", isOn: clockedIn, action: ToggleClockIntent()) { on in
                Label(on ? "Clocked in" : "Clocked out", systemImage: on ? "timer.circle.fill" : "timer")
            }
            .tint(.clusterAccent)
        }
        .displayName("Clock In or Out")
        .description("Start or stop your Cluster timer. Face ID confirms it.")
    }
}

@available(iOS 18.0, *)
struct ClockControlProvider: ControlValueProvider {
    var previewValue: Bool { false }
    func currentValue() async throws -> Bool { await ClockState.active() != nil }
}

@available(iOS 18.0, *)
struct ScanControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.azurestudios.cluster.scan") {
            ControlWidgetButton(action: ScanLabelIntent()) { Label("Scan Label", systemImage: "qrcode.viewfinder") }
        }
        .displayName("Scan Inventory Label")
    }
}

@available(iOS 18.0, *)
struct NewNoteControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.azurestudios.cluster.note") {
            ControlWidgetButton(action: NewNoteIntent()) { Label("New Note", systemImage: "square.and.pencil") }
        }
        .displayName("New Cluster Note")
    }
}

@available(iOS 18.0, *)
struct SearchControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.azurestudios.cluster.search") {
            ControlWidgetButton(action: SearchClusterIntent()) { Label("Search Cluster", systemImage: "magnifyingglass") }
        }
        .displayName("Search Cluster")
    }
}

@available(iOS 18.0, *)
struct InboxControl: ControlWidget {
    var body: some ControlWidgetConfiguration {
        StaticControlConfiguration(kind: "dev.azurestudios.cluster.inbox") {
            ControlWidgetButton(action: OpenInboxIntent()) { Label("Cluster Inbox", systemImage: "bell") }
        }
        .displayName("Cluster Inbox")
    }
}

/// Controls need iOS 18; WidgetBundle builders take one availability check.
@available(iOS 18.0, *)
struct ClusterControls: WidgetBundle {
    var body: some Widget {
        ClockControl()
        ScanControl()
        NewNoteControl()
        SearchControl()
        InboxControl()
    }
}
